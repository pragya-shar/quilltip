/**
 * Which WebCrypto failures select the fallback key, and which are retried
 * (#764). Only a definite "not supported" (no `subtle`, `NotSupportedError`)
 * or IndexedDB refusing the CryptoKey twice gives the extractable fallback;
 * any other failure is retried a bounded number of times, then the key step
 * fails with no key.
 *
 * This file is its own module context: the page's cached answer starts empty
 * here, and only the tests that pass `globalThis.crypto` touch it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  TabClientError,
  WEBCRYPTO_ATTEMPTS,
  createSessionKeyStore,
  supportsWebCryptoEd25519,
  type SessionKey,
  type SessionKeyStore,
} from '../../lib/stellar/v2/tab'
import { SCOPE, freshDb } from './helpers'

/** The real method, captured before any test spies on it. */
const realGenerateKey = crypto.subtle.generateKey.bind(crypto.subtle)

type Method = 'generateKey' | 'sign' | 'verify' | 'exportKey'
/** Replaces a method for chosen calls; return `undefined` to pass through. */
type Override = (call: number, args: unknown[]) => Promise<unknown> | undefined

/** A `Crypto` that is not `globalThis.crypto`, so nothing is cached. */
function fakeCrypto(overrides: Partial<Record<Method, Override>>) {
  const calls: Record<Method, number> = {
    generateKey: 0,
    sign: 0,
    verify: 0,
    exportKey: 0,
  }
  const subtle = new Proxy(crypto.subtle, {
    get(target, prop) {
      const value = Reflect.get(target, prop)
      if (typeof value !== 'function') return value
      const real = value.bind(target) as (...args: unknown[]) => unknown
      const name = prop as Method
      const override = overrides[name]
      if (!(name in calls)) return real
      return (...args: unknown[]) => {
        calls[name] += 1
        return override?.(calls[name], args) ?? real(...args)
      }
    },
  })
  return {
    crypto: {
      subtle,
      getRandomValues: crypto.getRandomValues.bind(crypto),
    } as unknown as Crypto,
    calls,
  }
}

const fail = (name: string) => () =>
  Promise.reject(new DOMException('stand-in failure', name))

/** Every way to read the backend: the handle, a list, and a reloaded store. */
async function backendsOf(
  store: SessionKeyStore,
  key: SessionKey,
  reopen: () => SessionKeyStore
) {
  const listed = (await store.list(SCOPE)).map((k) => k.info)
  const reloaded = (await reopen().list(SCOPE)).map((k) => k.info)
  return {
    handle: { backend: key.info.backend, extractable: key.info.extractable },
    listed: listed.map((k) => ({
      backend: k.backend,
      extractable: k.extractable,
    })),
    reloaded: reloaded.map((k) => ({
      backend: k.backend,
      extractable: k.extractable,
    })),
  }
}

const WEBCRYPTO = { backend: 'webcrypto', extractable: false }
const NOBLE = { backend: 'noble', extractable: true }
const everywhere = (info: typeof WEBCRYPTO | typeof NOBLE) => ({
  handle: info,
  listed: [info],
  reloaded: [info],
})

async function generateWith(cryptoImpl: Crypto) {
  const db = freshDb()
  const store = createSessionKeyStore({ ...db, crypto: cryptoImpl })
  const key = await store.generate(SCOPE)
  return backendsOf(store, key, () =>
    createSessionKeyStore({ ...db, crypto: cryptoImpl })
  )
}

/** Generates expecting the bounded retry to fail; returns what is stored. */
async function failedGenerate(cryptoImpl: Crypto) {
  const store = createSessionKeyStore({ ...freshDb(), crypto: cryptoImpl })
  const error = await store.generate(SCOPE).then(
    () => null,
    (e: unknown) => e
  )
  return { error, stored: await store.list(SCOPE) }
}

afterEach(() => vi.restoreAllMocks())

describe('a definite "not supported" selects the fallback', () => {
  it('no subtle (an insecure context)', async () => {
    const noSubtle = {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    } as unknown as Crypto
    expect(await supportsWebCryptoEd25519(noSubtle)).toBe(false)
    expect(await generateWith(noSubtle)).toEqual(everywhere(NOBLE))
  })

  for (const step of ['generateKey', 'sign', 'verify'] as const) {
    it(`NotSupportedError from ${step}`, async () => {
      const { crypto: fake, calls } = fakeCrypto({
        [step]: fail('NotSupportedError'),
      })
      expect(await supportsWebCryptoEd25519(fake)).toBe(false)
      expect(await generateWith(fake)).toEqual(everywhere(NOBLE))
      // One check each: no retry after a definite answer.
      expect(calls[step]).toBe(2)
    })
  }
})

describe('any other failure is a failed attempt, never the fallback', () => {
  for (const step of ['generateKey', 'sign', 'verify'] as const) {
    for (const name of ['OperationError', 'UnknownError', 'TypeError']) {
      it(`${name} from ${step} on every attempt: no key, CRYPTO_UNAVAILABLE`, async () => {
        const { crypto: fake, calls } = fakeCrypto({ [step]: fail(name) })
        await expect(supportsWebCryptoEd25519(fake)).rejects.toMatchObject({
          code: 'CRYPTO_UNAVAILABLE',
        })
        calls[step] = 0
        const { error, stored } = await failedGenerate(fake)
        expect(error).toBeInstanceOf(TabClientError)
        expect(error).toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })
        expect(((error as Error).cause as Error).name).toBe(name)
        expect(stored).toEqual([])
        // The bounded retry: one check per attempt, then it stops.
        expect(calls[step]).toBe(WEBCRYPTO_ATTEMPTS)
      })
    }
  }

  it('a key that comes back extractable is a failed check', async () => {
    const { crypto: fake } = fakeCrypto({
      generateKey: (_call, args) =>
        realGenerateKey(args[0] as AlgorithmIdentifier, true, [
          'sign',
          'verify',
        ]),
    })
    await expect(supportsWebCryptoEd25519(fake)).rejects.toMatchObject({
      code: 'CRYPTO_UNAVAILABLE',
    })
    const { error, stored } = await failedGenerate(fake)
    expect(error).toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })
    expect(stored).toEqual([])
  })

  it('a signature that does not verify is a failed check', async () => {
    const { crypto: fake } = fakeCrypto({
      verify: () => Promise.resolve(false),
    })
    await expect(supportsWebCryptoEd25519(fake)).rejects.toMatchObject({
      code: 'CRYPTO_UNAVAILABLE',
    })
    const { error } = await failedGenerate(fake)
    expect(error).toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })
  })
})

describe('a failed attempt is retried', () => {
  it('the second attempt succeeds after a failed check', async () => {
    const { crypto: fake, calls } = fakeCrypto({
      generateKey: (call) =>
        call === 1 ? fail('OperationError')() : undefined,
    })
    expect(await generateWith(fake)).toEqual(everywhere(WEBCRYPTO))
    // Failed check, a new check, the key.
    expect(calls.generateKey).toBe(3)
  })

  it('a failure while making the key is retried too', async () => {
    const { crypto: fake, calls } = fakeCrypto({
      exportKey: (call) => (call === 1 ? fail('OperationError')() : undefined),
    })
    expect(await generateWith(fake)).toEqual(everywhere(WEBCRYPTO))
    expect(calls.exportKey).toBe(2)
  })

  it('a failed attempt on the last try still ends with no key', async () => {
    const { crypto: fake, calls } = fakeCrypto({
      sign: (call) =>
        call <= WEBCRYPTO_ATTEMPTS ? fail('OperationError')() : undefined,
    })
    const { error, stored } = await failedGenerate(fake)
    expect(error).toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })
    expect(stored).toEqual([])
    expect(calls.sign).toBe(WEBCRYPTO_ATTEMPTS)
    // The next call is a new step and succeeds.
    expect(await generateWith(fake)).toEqual(everywhere(WEBCRYPTO))
  })
})

describe('the page cache keeps only an answer', () => {
  it('a failed check of globalThis.crypto is not cached; a later answer is', async () => {
    const generateKey = vi.spyOn(globalThis.crypto.subtle, 'generateKey')
    generateKey.mockImplementationOnce(fail('OperationError'))
    await expect(supportsWebCryptoEd25519()).rejects.toMatchObject({
      code: 'CRYPTO_UNAVAILABLE',
    })
    expect(generateKey).toHaveBeenCalledTimes(1)
    // Not cached: the next call checks again and gets the answer.
    expect(await supportsWebCryptoEd25519()).toBe(true)
    expect(generateKey).toHaveBeenCalledTimes(2)
    // The answer is cached: no further check.
    expect(await supportsWebCryptoEd25519()).toBe(true)
    expect(generateKey).toHaveBeenCalledTimes(2)
  })
})

describe('IndexedDB refusing the CryptoKey', () => {
  /** A key whose private half IndexedDB cannot clone (it holds a function). */
  const unclonable = (_call: number, args: unknown[]) =>
    realGenerateKey(...(args as Parameters<SubtleCrypto['generateKey']>)).then(
      (pair) => ({
        privateKey: { sign: () => undefined },
        publicKey: (pair as CryptoKeyPair).publicKey,
      })
    )

  it('once: retried, and the second attempt stores the WebCrypto key', async () => {
    // The page's answer is settled ("supported"), so every generateKey call
    // below makes a key, with no check in between.
    expect(await supportsWebCryptoEd25519()).toBe(true)
    const generateKey = vi.spyOn(globalThis.crypto.subtle, 'generateKey')
    generateKey.mockImplementationOnce(
      (...args) =>
        unclonable(1, args) as unknown as ReturnType<
          SubtleCrypto['generateKey']
        >
    )
    const db = freshDb()
    const store = createSessionKeyStore(db)
    const key = await store.generate(SCOPE)
    expect(generateKey).toHaveBeenCalledTimes(2)
    expect(
      await backendsOf(store, key, () => createSessionKeyStore(db))
    ).toEqual(everywhere(WEBCRYPTO))
  })

  it('twice: the fallback, as for an engine that cannot store a CryptoKey', async () => {
    expect(await supportsWebCryptoEd25519()).toBe(true)
    const generateKey = vi.spyOn(globalThis.crypto.subtle, 'generateKey')
    generateKey.mockImplementation(
      (...args) =>
        unclonable(1, args) as unknown as ReturnType<
          SubtleCrypto['generateKey']
        >
    )
    const db = freshDb()
    const store = createSessionKeyStore(db)
    const key = await store.generate(SCOPE)
    expect(generateKey).toHaveBeenCalledTimes(2)
    expect(
      await backendsOf(store, key, () => createSessionKeyStore(db))
    ).toEqual(everywhere(NOBLE))
  })
})
