import { openTabDb } from '@/lib/stellar/v2/tab/idb'
import { supportsWebCryptoEd25519 } from '@/lib/stellar/v2/tab/session-key'
import type { DeviceKind } from '@/lib/payments/types'

/**
 * Whether this browser can hold a protected quick-tip key: one that scripts
 * can use and never read (a non-extractable WebCrypto Ed25519 key kept in
 * IndexedDB).
 * - `checking`: the check runs.
 * - `no`: only from evidence, twice: the key store could not be opened, or
 *   the engine failed the key check, on a first try and on a fresh second
 *   try 300 ms later. One failure is not "cannot".
 * - `yes`: the store opens and the engine passes.
 * - `unknown`: not checked (the device state is not read, or it is ready).
 * Nothing is kept past this page load.
 */
export type KeyHold = 'checking' | 'yes' | 'no' | 'unknown'

/** The wait before the one repeat of a failed check. */
export const KEY_CHECK_RETRY_MS = 300

export type KeyChecks = {
  /** Opens the key store; false when it cannot. */
  store: () => Promise<boolean>
  /** The engine's key check; `fresh` skips the page load's kept answer. */
  engine: (fresh: boolean) => Promise<boolean>
  wait: (ms: number) => Promise<void>
}

const liveChecks: KeyChecks = {
  store: () =>
    openTabDb().then(
      () => true,
      () => false
    ),
  engine: (fresh) => {
    const subtle = globalThis.crypto?.subtle
    // A crypto object other than the global one is probed afresh.
    return fresh && subtle
      ? supportsWebCryptoEd25519({ subtle } as Crypto)
      : supportsWebCryptoEd25519()
  },
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
}

/** A check that must fail twice, 300 ms apart, the second time fresh. */
async function twice(
  check: (fresh: boolean) => Promise<boolean>,
  wait: KeyChecks['wait']
): Promise<boolean> {
  if (await check(false)) return true
  await wait(KEY_CHECK_RETRY_MS)
  return check(true)
}

/** Why the money layer could not use this device's key store, when it
 * says (`BalanceView.deviceCause`): no Web Locks is final, since two tabs
 * could otherwise run one tip; no storage is checked again here. */
export type DeviceCause = 'no-lock' | 'no-storage' | null | undefined

export async function keyHoldOf(
  deviceKind: DeviceKind | null | undefined,
  checks: KeyChecks = liveChecks,
  cause: DeviceCause = null
): Promise<Exclude<KeyHold, 'checking'>> {
  if (deviceKind === null || deviceKind === undefined) return 'unknown'
  if (deviceKind === 'ready' || deviceKind === 'unchecked') return 'unknown'
  if (deviceKind === 'storage-unavailable' && cause === 'no-lock') return 'no'
  // The money layer reads any error of its key store as
  // `storage-unavailable`: the store is opened again here before "no".
  if (!(await twice(() => checks.store(), checks.wait))) return 'no'
  if (!(await twice(checks.engine, checks.wait))) return 'no'
  return 'yes'
}
