/**
 * The page's cached WebCrypto Ed25519 answer keeps only an answer, never a
 * failed check (#764). Its own file, so its module context, and the cache,
 * start empty here: no other test can fill it first.
 */
import { afterEach, expect, it, vi } from 'vitest'

import { supportsWebCryptoEd25519 } from '../../lib/stellar/v2/tab'

afterEach(() => vi.restoreAllMocks())

it('a failed check of globalThis.crypto is not cached; a later answer is', async () => {
  const generateKey = vi.spyOn(globalThis.crypto.subtle, 'generateKey')
  generateKey.mockImplementationOnce(() =>
    Promise.reject(new DOMException('stand-in failure', 'OperationError'))
  )
  await expect(supportsWebCryptoEd25519()).rejects.toMatchObject({
    code: 'CRYPTO_UNAVAILABLE',
    detail: ['check.generateKey: OperationError'],
  })
  expect(generateKey).toHaveBeenCalledTimes(1)
  // Not cached: the next call checks again and gets the answer.
  expect(await supportsWebCryptoEd25519()).toBe(true)
  expect(generateKey).toHaveBeenCalledTimes(2)
  // The answer is cached: no further check.
  expect(await supportsWebCryptoEd25519()).toBe(true)
  expect(generateKey).toHaveBeenCalledTimes(2)
})
