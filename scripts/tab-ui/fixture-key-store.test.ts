/**
 * The tab-ui fixture's key store for the #700 states (e2e/fixtures/tab-ui/
 * key-store.ts): the first `generate` does what the plan says, the retry
 * gets a ready key at once, and the store serves the calls the product makes
 * (`generate`, `list`, `getByPublicKey`, `bindKeyIds`, `forget`) from memory.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { keygenLines } from '../../e2e/fixtures/tab-ui/keygen-report'
import {
  KEYGEN_ATTEMPTS,
  makeReadyKeys,
  memoryKeyStore,
  newKeyStepLog,
} from '../../e2e/fixtures/tab-ui/key-store'

const SCOPE = { tabContractId: 'C'.repeat(56), readerAddress: 'G'.repeat(56) }
const OTHER = { ...SCOPE, readerAddress: 'H'.repeat(56) }
const settled = <T>(p: Promise<T>) =>
  Promise.race([
    p.then(() => true),
    new Promise((r) => setTimeout(r, 50, false)),
  ])

afterEach(() => vi.useRealTimers())

describe('the #700 fixture key store', () => {
  it('hang: the first generate never settles; the retry gets a ready key, listed, bound and signing', async () => {
    const ready = await makeReadyKeys(2)
    const log = newKeyStepLog()
    const store = memoryKeyStore({ generate: 'hang' }, log, () => ready)
    expect(await settled(store.generate(SCOPE))).toBe(false)
    const key = await store.generate(SCOPE)
    expect(log.generateCalls).toBe(2)
    expect(log.retry).toBe(key.info.publicKey)
    expect(log.given).toEqual([key.info.publicKey])
    expect(key.info).toMatchObject({ keyIds: [], extractable: false })
    expect((await store.list(SCOPE)).map((k) => k.info.publicKey)).toEqual([
      key.info.publicKey,
    ])
    expect(await store.list(OTHER)).toEqual([])
    const bound = await store.bindKeyIds(SCOPE, [
      { keyId: 7, publicKey: key.info.publicKey.toUpperCase() },
    ])
    expect(bound.map((k) => k.info.keyIds)).toEqual([[7]])
    expect((await store.get(SCOPE, 7))?.info.publicKey).toBe(key.info.publicKey)
    const server = {
      keyId: 7,
      publicKey: key.info.publicKey,
      validUntilLedger: 10_000_000,
      revoked: false,
    }
    expect(await store.status(SCOPE, server, 1)).toBe('ready')
    // The key signs with its real WebCrypto private key.
    const message = new Uint8Array([1, 2, 3])
    const signature = await key.sign(message)
    const publicKey = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(key.publicKey()),
      { name: 'Ed25519' },
      false,
      ['verify']
    )
    expect(
      await crypto.subtle.verify(
        'Ed25519',
        publicKey,
        new Uint8Array(signature),
        message
      )
    ).toBe(true)
    await store.forget(SCOPE, key.info.publicKey)
    expect(log.removed).toEqual([key.info.publicKey])
    expect(await store.list(SCOPE)).toEqual([])
    expect(await store.getByPublicKey(SCOPE, key.info.publicKey)).toBeNull()
  })

  it('late: the first key arrives after lateMs; the retry has its own key', async () => {
    const ready = await makeReadyKeys(2)
    const log = newKeyStepLog()
    const store = memoryKeyStore(
      { generate: 'late', lateMs: 30 },
      log,
      () => ready
    )
    const late = store.generate(SCOPE)
    const retry = await store.generate(SCOPE)
    expect(log.late).toBeNull()
    const lateKey = await late
    expect(log.late).toBe(lateKey.info.publicKey)
    expect(log.retry).toBe(retry.info.publicKey)
    expect(log.retry).not.toBe(log.late)
    expect(
      (await store.list(SCOPE)).map((k) => k.info.publicKey).sort()
    ).toEqual([lateKey.info.publicKey, retry.info.publicKey].sort())
  })

  it('probe-hang: the first support check never settles; the retry runs a new one, counted', async () => {
    const ready = await makeReadyKeys(1)
    const subtle = globalThis.crypto.subtle
    const own = Object.getOwnPropertyDescriptor(subtle, 'generateKey')
    try {
      const log = newKeyStepLog()
      const store = memoryKeyStore({ generate: 'probe-hang' }, log, () => ready)
      expect(await settled(store.generate(SCOPE))).toBe(false)
      expect(log.supportChecks).toBe(1)
      const key = await store.generate(SCOPE)
      expect(log.supportChecks).toBe(2)
      expect(log.retry).toBe(key.info.publicKey)
    } finally {
      if (own) Object.defineProperty(subtle, 'generateKey', own)
      else delete (subtle as unknown as Record<string, unknown>).generateKey
    }
  })
  it('probe-hang: a rejected support check in the retry is tried again, counted and printed (#658)', async () => {
    const ready = await makeReadyKeys(1)
    const subtle = globalThis.crypto.subtle
    const own = Object.getOwnPropertyDescriptor(subtle, 'generateKey')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Fresh modules: the library keeps a settled check's answer per page.
      vi.resetModules()
      const fresh = await import('../../e2e/fixtures/tab-ui/key-store')
      const log = fresh.newKeyStepLog()
      const store = fresh.memoryKeyStore(
        { generate: 'probe-hang' },
        log,
        () => ready
      )
      expect(await settled(store.generate(SCOPE))).toBe(false)
      // The retry's support check: its first generateKey rejects, as CI's
      // Linux WebKit's sometimes does; the fixture checks again.
      const stalling = subtle.generateKey
      let rejected = false
      subtle.generateKey = function (this: SubtleCrypto, ...args: unknown[]) {
        if (!rejected) {
          rejected = true
          log.supportChecks += 1
          return Promise.reject(
            new DOMException('rejected', 'OperationError')
          ) as never
        }
        return (stalling as (...a: unknown[]) => Promise<unknown>).apply(
          this,
          args
        )
      } as typeof stalling
      const key = await store.generate(SCOPE)
      expect(log.retry).toBe(key.info.publicKey)
      expect(log.supportChecks).toBe(3)
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        'FIXTURE-KEYGEN-CHECK-RETRIED attempt=1 error=OperationError',
      ])
    } finally {
      warn.mockRestore()
      if (own) Object.defineProperty(subtle, 'generateKey', own)
      else delete (subtle as unknown as Record<string, unknown>).generateKey
    }
  })
})

describe('the fixture’s ready keys when the engine rejects a key generation', () => {
  const rejectFirst = (times: number) => {
    const real = globalThis.crypto.subtle.generateKey.bind(
      globalThis.crypto.subtle
    )
    let calls = 0
    return vi
      .spyOn(globalThis.crypto.subtle, 'generateKey')
      .mockImplementation(((...args: Parameters<typeof real>) => {
        calls += 1
        if (calls <= times)
          return Promise.reject(new DOMException('rejected', 'OperationError'))
        return real(...args)
      }) as typeof real)
  }

  it('retries a generateKey that rejects once, notes it, and the start goes on with one fixed line', async () => {
    const spy = rejectFirst(1)
    try {
      const steps: string[] = []
      const keys = await makeReadyKeys(2, (step) => steps.push(step))
      expect(keys).toHaveLength(2)
      expect(spy).toHaveBeenCalledTimes(3)
      expect(steps).toEqual([
        'fixture keygen attempt 1 failed (OperationError), retried',
      ])
      expect(keygenLines(steps, 'webkit')).toEqual([
        'FIXTURE-KEYGEN-RETRIED engine=webkit attempt=1 error=OperationError',
      ])
    } finally {
      spy.mockRestore()
    }
  })

  it(`fails the start after ${KEYGEN_ATTEMPTS} rejected attempts, naming each failure`, async () => {
    const spy = rejectFirst(KEYGEN_ATTEMPTS)
    try {
      const steps: string[] = []
      await expect(
        makeReadyKeys(1, (step) => steps.push(step))
      ).rejects.toThrow(
        'generateKey failed 3 times (OperationError, OperationError, OperationError)'
      )
      expect(spy).toHaveBeenCalledTimes(KEYGEN_ATTEMPTS)
      expect(steps).toEqual([
        'fixture keygen attempt 1 failed (OperationError), retried',
        'fixture keygen attempt 2 failed (OperationError), retried',
        'fixture keygen failed 3 times (OperationError, OperationError, OperationError)',
      ])
      // Two retried attempts and the failed start: every rejection is counted.
      expect(keygenLines(steps, 'webkit')).toEqual([
        'FIXTURE-KEYGEN-RETRIED engine=webkit attempt=1 error=OperationError',
        'FIXTURE-KEYGEN-RETRIED engine=webkit attempt=2 error=OperationError',
        'FIXTURE-KEYGEN-FAILED engine=webkit errors=OperationError,OperationError,OperationError',
      ])
    } finally {
      spy.mockRestore()
    }
  })
})
