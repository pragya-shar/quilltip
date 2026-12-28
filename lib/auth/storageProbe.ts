/**
 * Fixed probe key that never starts with `__convexAuth` so cross-tab storage
 * listeners treat it as unrelated to Convex Auth tokens and create intents.
 */
export const STORAGE_PROBE_KEY = 'quilltip:storage-probe'

/**
 * Probe payload size (~4 KB): a nearly full store may accept a tiny write and
 * still reject the session token and refresh token.
 */
export const STORAGE_PROBE_BYTES = 4096

const STORAGE_PROBE_VALUE = '0'.repeat(STORAGE_PROBE_BYTES)

export const SIGN_IN_STORAGE_UNAVAILABLE =
  'This browser cannot save your sign-in. Allowing site data for Quilltip, or another browser, may fix this.'

type ProbeStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/**
 * Synchronous press-time storage probe: checks that site storage can read,
 * accept a ~4 KB write, read back without throwing, and remove a fixed probe
 * key. Never awaits (so user activation for WebAuthn prompts stays intact),
 * never caches the answer across presses, and judges solely by thrown errors
 * so concurrent removal from another tab never causes a false refusal.
 */
export function canSaveSignInStorage(storage?: ProbeStorage | null): boolean {
  let target: ProbeStorage | null = null
  let removed = false
  try {
    target =
      storage === undefined
        ? typeof window === 'undefined'
          ? null
          : window.localStorage
        : storage
    if (!target) return false
    target.getItem(STORAGE_PROBE_KEY)
    target.setItem(STORAGE_PROBE_KEY, STORAGE_PROBE_VALUE)
    target.getItem(STORAGE_PROBE_KEY)
    target.removeItem(STORAGE_PROBE_KEY)
    removed = true
    return true
  } catch {
    return false
  } finally {
    if (!removed) {
      try {
        target?.removeItem(STORAGE_PROBE_KEY)
      } catch {
        // Ignore cleanup failures when site storage is blocked.
      }
    }
  }
}
