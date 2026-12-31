/**
 * The tab-ui fixture's key store for the #700 states (e2e/fixtures/tab-ui/
 * key-store.ts): the first `generate` does what the plan says, the retry
 * gets a ready key at once, and the store serves the calls the product makes
 * (`generate`, `list`, `getByPublicKey`, `bindKeyIds`, `forget`) from memory.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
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

  it('makeReadyKeys builds two distinct non-extractable signing keys even when generateKey throws OperationError', async () => {
    const subtle = globalThis.crypto.subtle
    const generateSpy = vi
      .spyOn(subtle, 'generateKey')
      .mockRejectedValue(
        new DOMException('simulated Linux WebKit failure', 'OperationError')
      )
    try {
      const ready = await makeReadyKeys(2)
      expect(generateSpy).not.toHaveBeenCalled()
      expect(ready).toHaveLength(2)
      expect(ready[0]!.publicKey).not.toBe(ready[1]!.publicKey)
      const message = new Uint8Array([9, 8, 7, 6])
      for (const key of ready) {
        expect(key.privateKey.extractable).toBe(false)
        const signature = new Uint8Array(
          await subtle.sign('Ed25519', key.privateKey, message)
        )
        const pub = await subtle.importKey(
          'raw',
          new Uint8Array(key.raw),
          { name: 'Ed25519' },
          false,
          ['verify']
        )
        expect(await subtle.verify('Ed25519', pub, signature, message)).toBe(
          true
        )
      }
    } finally {
      generateSpy.mockRestore()
    }
  })
})
