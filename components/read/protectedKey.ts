import { supportsWebCryptoEd25519 } from '@/lib/stellar/v2/tab/session-key'
import type { DeviceKind } from '@/lib/payments/types'

/**
 * Whether this browser can hold a protected quick-tip key: one that scripts
 * can use and never read (a non-extractable WebCrypto Ed25519 key kept in
 * IndexedDB). `no` only from evidence: storage the money layer could not
 * open, or an engine that failed the key check twice. One failed check is
 * not "cannot", and nothing is kept past this page load.
 */
export type KeyHold = 'yes' | 'no' | 'unknown'

/** The wait before the one repeat of a failed engine check. */
export const KEY_CHECK_RETRY_MS = 300

export async function keyHoldOf(
  deviceKind: DeviceKind | null | undefined,
  check: (crypto?: Crypto) => Promise<boolean> = supportsWebCryptoEd25519,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((done) => setTimeout(done, ms))
): Promise<KeyHold> {
  if (deviceKind === 'storage-unavailable') return 'no'
  if (deviceKind === null || deviceKind === undefined) return 'unknown'
  if (await check()) return 'yes'
  await wait(KEY_CHECK_RETRY_MS)
  // The default check keeps its answer for the page load: the repeat runs
  // a fresh one on the same engine.
  const subtle = globalThis.crypto?.subtle
  if (subtle && (await check({ subtle } as Crypto))) return 'yes'
  return 'no'
}
