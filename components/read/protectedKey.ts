import { openTabDb } from '@/lib/stellar/v2/tab/idb'
import { supportsWebCryptoEd25519 } from '@/lib/stellar/v2/tab/session-key'
import type { DeviceKind } from '@/lib/payments/types'

/**
 * Whether this browser can hold a protected quick-tip key: one that scripts
 * can use and never read (a non-extractable WebCrypto Ed25519 key kept in
 * IndexedDB).
 * - `checking`: the check runs.
 * - `no`: only from evidence, twice: the engine answered that it cannot
 *   make the key, or the key store could not be opened, on a first try and
 *   on a fresh second try 300 ms later. One failure is not "cannot".
 * - `yes`: the store opens and the engine passes.
 * - `unknown`: not checked (the device state is not read, or it is ready),
 *   or a check threw on both tries, which proves nothing.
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

/** The browser's own checks (exported for tests). */
export const liveKeyChecks: KeyChecks = {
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

/** One try of a check: true, false (a definite answer), or a throw, which
 * proves nothing either way. A check that throws before its promise counts
 * the same. */
type Try = 'pass' | 'fail' | 'threw'
function tryOnce(check: () => Promise<boolean>): Promise<Try> {
  return Promise.resolve()
    .then(check)
    .then(
      (ok) => (ok ? 'pass' : 'fail'),
      () => 'threw' as const
    )
}

/**
 * A check tried twice, 300 ms apart, the second time fresh: it passes when
 * either try passes; it fails only when both tries answer "no"; anything
 * else (a throw on either try) is not known.
 */
async function twice(
  check: (fresh: boolean) => Promise<boolean>,
  wait: KeyChecks['wait']
): Promise<Try> {
  const first = await tryOnce(() => check(false))
  if (first === 'pass') return 'pass'
  await wait(KEY_CHECK_RETRY_MS)
  const second = await tryOnce(() => check(true))
  if (second === 'pass') return 'pass'
  return first === 'fail' && second === 'fail' ? 'fail' : 'threw'
}

/** Why the money layer could not use this device's key store, when it
 * says (`BalanceView.deviceCause`): no Web Locks is final, since two tabs
 * could otherwise run one tip; no storage is checked again here. */
export type DeviceCause = 'no-lock' | 'no-storage' | null | undefined

/**
 * Why this browser cannot hold the key, when the evidence says: no Web
 * Locks (the layer's cause), or a key store that does not open although
 * the engine can make the key (site data blocked, a full disk, a private
 * window). Null when the engine itself cannot (an older browser), or with
 * no "no" answer.
 */
export type KeyCause = 'no-lock' | 'no-storage' | null

export type KeyCheck = { hold: Exclude<KeyHold, 'checking'>; cause: KeyCause }

const UNKNOWN: KeyCheck = { hold: 'unknown', cause: null }

/**
 * The answer, never a rejection: a check that throws is a failed try, and
 * a check that throws on both tries is not known ("unknown": the set-up
 * stays). The engine is checked first, so an engine that cannot make the
 * key is told so in the general words, whatever its store does.
 */
export async function keyCheckOf(
  deviceKind: DeviceKind | null | undefined,
  checks: KeyChecks = liveKeyChecks,
  cause: DeviceCause = null
): Promise<KeyCheck> {
  if (deviceKind === null || deviceKind === undefined) return UNKNOWN
  if (deviceKind === 'ready' || deviceKind === 'unchecked') return UNKNOWN
  if (deviceKind === 'storage-unavailable' && cause === 'no-lock')
    return { hold: 'no', cause: 'no-lock' }
  try {
    const engine = await twice(checks.engine, checks.wait)
    if (engine === 'threw') return UNKNOWN
    if (engine === 'fail') return { hold: 'no', cause: null }
    // The money layer reads any error of its key store as
    // `storage-unavailable`: the store is opened again here before "no".
    // A store that throws (no IndexedDB at all) is a store that cannot open.
    const store = await twice(() => checks.store(), checks.wait)
    if (store === 'pass') return { hold: 'yes', cause: null }
    return { hold: 'no', cause: 'no-storage' }
  } catch {
    return UNKNOWN
  }
}

export async function keyHoldOf(
  deviceKind: DeviceKind | null | undefined,
  checks: KeyChecks = liveKeyChecks,
  cause: DeviceCause = null
): Promise<Exclude<KeyHold, 'checking'>> {
  return (await keyCheckOf(deviceKind, checks, cause)).hold
}
