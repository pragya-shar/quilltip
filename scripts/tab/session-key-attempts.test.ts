/**
 * Which WebCrypto failures select the fallback key, and which are retried
 * (#764). Only a definite "not supported" (no `subtle`, `NotSupportedError`)
 * or IndexedDB refusing the CryptoKey twice gives the extractable fallback;
 * any other failure is retried a bounded number of times, then the key step
 * fails with no key.
 *
 * Every test here passes a `Crypto` that is not `globalThis.crypto`, so none
 * of them reads or fills the page's cached answer, and they pass in any
 * order. The cache has its own file: session-key-cache.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  TabClientError,
  WEBCRYPTO_ATTEMPTS,
  WEBCRYPTO_RETRY_PAUSE_MS,
  createSessionKeyStore,
  supportsWebCryptoEd25519,
  type SessionKey,
  type SessionKeyStore,
  type SessionKeyStoreOptions,
} from '../../lib/stellar/v2/tab'
import { SCOPE, freshDb } from './helpers'

const realGenerateKey = crypto.subtle.generateKey.bind(crypto.subtle)

type Method = 'generateKey' | 'sign' | 'verify' | 'exportKey'
/** Replaces a method for chosen calls; return `undefined` to pass through. */
type Override = (call: number, args: unknown[]) => Promise<unknown> | undefined

/** A `Crypto` that is not `globalThis.crypto`, so nothing is cached. */
function fakeCrypto(overrides: Partial<Record<Method, Override>> = {}) {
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
      if (!(name in calls)) return real
      return (...args: unknown[]) => {
        calls[name] += 1
        return overrides[name]?.(calls[name], args) ?? real(...args)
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

/** A key pair whose private half IndexedDB cannot clone (it holds a function). */
const unclonable: Override = (_call, args) =>
  realGenerateKey(...(args as Parameters<SubtleCrypto['generateKey']>)).then(
    (pair) => ({
      privateKey: { sign: () => undefined },
      publicKey: (pair as CryptoKeyPair).publicKey,
    })
  )

/** generateKey calls 2n are the key of attempt n when every check passes. */
const unclonableOn =
  (...calls: number[]): Override =>
  (call, args) =>
    calls.includes(call) ? unclonable(call, args) : undefined

/**
 * No real waiting: records each pause and resolves at once. A third pause
 * means a fourth attempt, so it rejects: an unbounded retry fails the test
 * instead of spinning.
 */
function fakeSleep() {
  const pauses: number[] = []
  return {
    pauses,
    sleep: (ms: number) => {
      pauses.push(ms)
      return pauses.length > 2
        ? Promise.reject(new Error('a fourth attempt started'))
        : Promise.resolve()
    },
  }
}

function storeWith(cryptoImpl: Crypto, extra: SessionKeyStoreOptions = {}) {
  const db = freshDb()
  const { sleep } = fakeSleep()
  const options = { ...db, crypto: cryptoImpl, sleep, ...extra }
  return {
    store: createSessionKeyStore(options),
    reopen: () => createSessionKeyStore(options),
  }
}

/** Every way to read the backend: the handle, a list, and a reloaded store. */
async function backendsOf(
  store: SessionKeyStore,
  key: SessionKey,
  reopen: () => SessionKeyStore
) {
  const pick = (k: { backend: string; extractable: boolean }) => ({
    backend: k.backend,
    extractable: k.extractable,
  })
  return {
    handle: pick(key.info),
    listed: (await store.list(SCOPE)).map((k) => pick(k.info)),
    reloaded: (await reopen().list(SCOPE)).map((k) => pick(k.info)),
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
  const { store, reopen } = storeWith(cryptoImpl)
  const key = await store.generate(SCOPE)
  return backendsOf(store, key, reopen)
}

/** Generates expecting a failure; returns the error and what is stored. */
async function failedGenerate(
  cryptoImpl: Crypto,
  extra: SessionKeyStoreOptions = {}
) {
  const { store } = storeWith(cryptoImpl, extra)
  const error = await store.generate(SCOPE).then(
    () => null,
    (e: unknown) => e
  )
  return { error, stored: await store.list(SCOPE) }
}

function errorNameOf(error: unknown): string | undefined {
  const inner = error instanceof TabClientError ? error.cause : error
  return (inner as { name?: string } | undefined)?.name
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('the numbers: 3 attempts, pauses of 100 then 200 ms', () => {
  expect(WEBCRYPTO_ATTEMPTS).toBe(3)
  expect(WEBCRYPTO_RETRY_PAUSE_MS).toBe(100)
})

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
        const check = await supportsWebCryptoEd25519(fake).then(
          () => null,
          (e: unknown) => e
        )
        expect(check).toMatchObject({
          code: 'CRYPTO_UNAVAILABLE',
          detail: [`check.${step}: ${name}`],
        })
        calls[step] = 0
        const { error, stored } = await failedGenerate(fake)
        expect(error).toBeInstanceOf(TabClientError)
        expect(error).toMatchObject({
          code: 'CRYPTO_UNAVAILABLE',
          // The report's facts: attempt, step, error name. No key material.
          detail: [1, 2, 3].map((n) => `${n} check.${step}: ${name}`),
        })
        expect(((error as Error).cause as Error).name).toBe(name)
        expect(stored).toEqual([])
        // The bounded retry: one check per attempt, then it stops.
        expect(calls[step]).toBe(3)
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
    const { error, stored } = await failedGenerate(fake)
    expect(error).toMatchObject({
      code: 'CRYPTO_UNAVAILABLE',
      detail: [1, 2, 3].map((n) => `${n} check.extractable: Error`),
    })
    expect(stored).toEqual([])
  })

  it('a signature that does not verify is a failed check', async () => {
    const { crypto: fake } = fakeCrypto({
      verify: () => Promise.resolve(false),
    })
    const { error, stored } = await failedGenerate(fake)
    expect(error).toMatchObject({
      code: 'CRYPTO_UNAVAILABLE',
      detail: [1, 2, 3].map((n) => `${n} check.verify: Error`),
    })
    expect(stored).toEqual([])
  })

  it('a storage failure other than DataCloneError is thrown at once: one attempt, no key', async () => {
    const { crypto: fake, calls } = fakeCrypto()
    const add = vi
      .spyOn(IDBObjectStore.prototype, 'add')
      .mockImplementationOnce(() => {
        throw new DOMException('stand-in failure', 'QuotaExceededError')
      })
    const { error, stored } = await failedGenerate(fake)
    expect(error).toBeTruthy()
    expect(errorNameOf(error)).toBe('QuotaExceededError')
    // One check and one key: no second attempt, no fallback key.
    expect(calls.generateKey).toBe(2)
    expect(add).toHaveBeenCalledTimes(1)
    expect(stored).toEqual([])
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

  it('a failure on every try ends with no key; the next call is a new step', async () => {
    const { crypto: fake, calls } = fakeCrypto({
      sign: (call) => (call <= 3 ? fail('OperationError')() : undefined),
    })
    const { error, stored } = await failedGenerate(fake)
    expect(error).toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })
    expect(stored).toEqual([])
    expect(calls.sign).toBe(3)
    expect(await generateWith(fake)).toEqual(everywhere(WEBCRYPTO))
  })

  it('pauses between attempts on the fake clock: 100 ms, then 200 ms', async () => {
    const { crypto: fake } = fakeCrypto({ sign: fail('OperationError') })
    const { pauses, sleep } = fakeSleep()
    await failedGenerate(fake, { sleep })
    expect(pauses).toEqual([100, 200])
  })

  it('the default pause: no second attempt before 100 ms, no third before another 200 ms', async () => {
    // Only setTimeout is faked: the checks fail before IndexedDB is used.
    // A stand-in pair resolves at once, so only the clock decides when the
    // next attempt starts (Node's real generateKey finishes on a thread).
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const { crypto: fake, calls } = fakeCrypto({
      generateKey: () =>
        Promise.resolve({ privateKey: { extractable: false }, publicKey: {} }),
      sign: fail('OperationError'),
    })
    const store = createSessionKeyStore({ ...freshDb(), crypto: fake })
    const result = store.generate(SCOPE).then(
      () => null,
      (e: unknown) => e
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.sign).toBe(1)
    await vi.advanceTimersByTimeAsync(99)
    expect(calls.sign).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.sign).toBe(2)
    await vi.advanceTimersByTimeAsync(199)
    expect(calls.sign).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.sign).toBe(3)
    expect(await result).toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })
  })
})

describe('IndexedDB refusing the CryptoKey', () => {
  it('once: retried, and the second attempt stores the WebCrypto key', async () => {
    const { crypto: fake, calls } = fakeCrypto({
      generateKey: unclonableOn(2),
    })
    expect(await generateWith(fake)).toEqual(everywhere(WEBCRYPTO))
    expect(calls.generateKey).toBe(4)
  })

  it('twice: the fallback, as for an engine that cannot store a CryptoKey', async () => {
    const { crypto: fake, calls } = fakeCrypto({
      generateKey: unclonableOn(2, 4),
    })
    expect(await generateWith(fake)).toEqual(everywhere(NOBLE))
    expect(calls.generateKey).toBe(4)
  })

  it('a refusal uses an attempt: one refusal, then failed checks, is no key after 3 attempts', async () => {
    const { crypto: fake, calls } = fakeCrypto({
      generateKey: unclonableOn(2),
      // Attempt 1's check passes; attempts 2 and 3 fail theirs.
      sign: (call) => (call >= 2 ? fail('OperationError')() : undefined),
    })
    const { error, stored } = await failedGenerate(fake)
    expect(error).toMatchObject({
      code: 'CRYPTO_UNAVAILABLE',
      detail: [
        '1 store: DataCloneError',
        '2 check.sign: OperationError',
        '3 check.sign: OperationError',
      ],
    })
    expect(stored).toEqual([])
    expect(calls.sign).toBe(3)
  })
})

describe("whenNoProtectedKey: 'reject': no key where none can be protected", () => {
  const reject = { whenNoProtectedKey: 'reject' } as const

  it('no subtle, and NotSupportedError from each step: PROTECTED_KEY_UNSUPPORTED, no key', async () => {
    const engines = [
      {
        getRandomValues: crypto.getRandomValues.bind(crypto),
      } as unknown as Crypto,
      ...(['generateKey', 'sign', 'verify'] as const).map(
        (step) => fakeCrypto({ [step]: fail('NotSupportedError') }).crypto
      ),
    ]
    for (const engine of engines) {
      const { error, stored } = await failedGenerate(engine, reject)
      expect(error).toMatchObject({
        code: 'PROTECTED_KEY_UNSUPPORTED',
        detail: ['1 check: unsupported'],
      })
      expect(stored).toEqual([])
    }
  })

  it('IndexedDB refusing the CryptoKey twice: PROTECTED_KEY_UNSUPPORTED, no key', async () => {
    const { crypto: fake } = fakeCrypto({ generateKey: unclonableOn(2, 4) })
    const { error, stored } = await failedGenerate(fake, reject)
    expect(error).toMatchObject({
      code: 'PROTECTED_KEY_UNSUPPORTED',
      detail: [
        '1 store: DataCloneError',
        '2 store: DataCloneError',
        'store: refused twice',
      ],
    })
    expect(stored).toEqual([])
  })

  it('a failed attempt is still CRYPTO_UNAVAILABLE, not PROTECTED_KEY_UNSUPPORTED', async () => {
    const { crypto: fake } = fakeCrypto({ sign: fail('OperationError') })
    const { error, stored } = await failedGenerate(fake, reject)
    expect(error).toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })
    expect(stored).toEqual([])
  })

  it('a supported engine still gets its protected key', async () => {
    const { crypto: fake } = fakeCrypto()
    const { store, reopen } = storeWith(fake, reject)
    const key = await store.generate(SCOPE)
    expect(await backendsOf(store, key, reopen)).toEqual(everywhere(WEBCRYPTO))
  })

  it('forceFallback still makes the in-page key, for test fixtures', async () => {
    const { crypto: fake } = fakeCrypto()
    const { store, reopen } = storeWith(fake, {
      ...reject,
      forceFallback: true,
    })
    const key = await store.generate(SCOPE)
    expect(await backendsOf(store, key, reopen)).toEqual(everywhere(NOBLE))
  })
})

describe('the abort signal stops the attempts', () => {
  it('aborted during a failed attempt: no further attempt starts', async () => {
    const controller = new AbortController()
    const reason = new Error('the key step ran out of time')
    const { crypto: fake, calls } = fakeCrypto({
      sign: () => {
        controller.abort(reason)
        return fail('OperationError')()
      },
    })
    const { store } = storeWith(fake)
    await expect(
      store.generate(SCOPE, { signal: controller.signal })
    ).rejects.toBe(reason)
    expect(calls.sign).toBe(1)
    expect(await store.list(SCOPE)).toEqual([])
  })

  it('aborted while the key is made: nothing is stored', async () => {
    const controller = new AbortController()
    const { crypto: fake } = fakeCrypto({
      exportKey: () => {
        controller.abort()
        return undefined
      },
    })
    const { store } = storeWith(fake)
    await expect(
      store.generate(SCOPE, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(await store.list(SCOPE)).toEqual([])
  })

  it('already aborted: nothing runs', async () => {
    const { crypto: fake, calls } = fakeCrypto()
    const { store } = storeWith(fake)
    await expect(
      store.generate(SCOPE, { signal: AbortSignal.abort() })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls.generateKey).toBe(0)
  })
})
