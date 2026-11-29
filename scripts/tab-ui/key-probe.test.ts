/**
 * The Ed25519 support probe under the key step's time limit (#700). A probe
 * that never settles is not cached, so "Try again" runs a new probe and
 * succeeds in the same page. This file is its own module context: the probe
 * result is cached per page once a probe settles, and nothing here may
 * settle it before the stall.
 */
import { IDBFactory } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'

import { createSessionKeyStore } from '../../lib/stellar/v2/tab'
import { KeyStepTimeout, deviceKeyWithinLimit } from '../../lib/tab-ui/key-step'
import { READER, TAB } from '../tab/helpers'

const SCOPE = { tabContractId: TAB, readerAddress: READER }

it('a support probe that never settles stops the step at the limit; the retry runs a new probe and makes one key', async () => {
  const generateKey = vi.spyOn(globalThis.crypto.subtle, 'generateKey')
  // The probe's first call never settles.
  generateKey.mockImplementationOnce(() => new Promise<never>(() => {}))
  const store = createSessionKeyStore({
    indexedDB: new IDBFactory(),
    dbName: 'key-probe',
  })
  const step = () =>
    deviceKeyWithinLimit({
      store,
      scope: SCOPE,
      localKeys: [],
      refresh: async () => {},
      limitMs: 150,
    })

  await expect(step()).rejects.toBeInstanceOf(KeyStepTimeout)
  expect(generateKey).toHaveBeenCalledTimes(1)

  // The retry runs a new probe (one generateKey), then makes the key.
  const key = await step()
  expect(generateKey).toHaveBeenCalledTimes(3)
  expect(key.info.backend).toBe('webcrypto')
  const keys = async () =>
    (await store.list(SCOPE)).map((k) => k.info.publicKey)
  expect(await keys()).toEqual([key.info.publicKey])

  // The settled probe is cached: the next key needs one generateKey.
  const next = await step()
  expect(generateKey).toHaveBeenCalledTimes(4)
  expect((await keys()).sort()).toEqual(
    [key.info.publicKey, next.info.publicKey].sort()
  )
})

it('at the limit the key attempts stop: a check that fails after the limit starts no new attempt (#764)', async () => {
  let signs = 0
  let generateKeys = 0
  // The first check's sign settles, as a failure, only after the limit.
  const subtle = new Proxy(crypto.subtle, {
    get(target, prop) {
      const value = Reflect.get(target, prop)
      if (typeof value !== 'function') return value
      if (prop === 'sign')
        return (...args: Parameters<SubtleCrypto['sign']>) => {
          signs += 1
          return signs === 1
            ? new Promise((_, reject) =>
                setTimeout(
                  () => reject(new DOMException('late', 'OperationError')),
                  300
                )
              )
            : target.sign(...args)
        }
      if (prop === 'generateKey')
        return (...args: Parameters<SubtleCrypto['generateKey']>) => {
          generateKeys += 1
          return target.generateKey(...args)
        }
      return value.bind(target)
    },
  })
  const store = createSessionKeyStore({
    indexedDB: new IDBFactory(),
    dbName: 'key-probe-abort',
    crypto: {
      subtle,
      getRandomValues: crypto.getRandomValues.bind(crypto),
    } as unknown as Crypto,
    sleep: async () => {},
  })
  await expect(
    deviceKeyWithinLimit({
      store,
      scope: SCOPE,
      localKeys: [],
      refresh: async () => {},
      limitMs: 100,
    })
  ).rejects.toBeInstanceOf(KeyStepTimeout)
  // Past the late failure: without the stop, attempt 2 would start here.
  await new Promise((r) => setTimeout(r, 500))
  expect(signs).toBe(1)
  expect(generateKeys).toBe(1)
  expect(await store.list(SCOPE)).toEqual([])
})
