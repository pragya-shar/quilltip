/**
 * Browser storage that the retired v1 and v2 tip dialogs wrote and nothing
 * reads or writes any more: the v1 sign-in tip intent, signed v1 transactions
 * kept for re-registration, the cached price hint, and the v2 tip basket and
 * pending tip records. None of these can create a payment any more; all are
 * removed for every account in this browser at each account change (sign-out,
 * sign-in, or an ended session).
 *
 * The v2 prefixes are kept here as literal strings so `lib/tip/v2` can be
 * removed independently.
 */
export type LegacyTipStorage = Pick<Storage, 'length' | 'key' | 'removeItem'>

const LEGACY_KEYS = [
  'quilltip:pendingTipIntent',
  'quilltip:pendingArticleTipReceipts',
  'quilltip:xlm_usd_tip_rate_v1',
] as const

const LEGACY_PREFIXES = [
  'quilltip:pendingArticleTipReceipt:v2:',
  'quilltip:pendingHighlightTipReceipt:v2:',
  'quilltip:tip-basket:v2:',
  'quilltip:tip-pending:v2:',
] as const

function isLegacyKey(key: string): boolean {
  return (
    (LEGACY_KEYS as readonly string[]).includes(key) ||
    LEGACY_PREFIXES.some((prefix) => key.startsWith(prefix))
  )
}

function clearFrom(target: LegacyTipStorage): void {
  const stale = new Set<string>(LEGACY_KEYS)
  try {
    for (let i = 0; i < target.length; i += 1) {
      const key = target.key(i)
      if (key && isLegacyKey(key)) stale.add(key)
    }
  } catch {
    // Private mode or blocked enumeration: still attempt the fixed keys below.
  }
  for (const key of stale) {
    try {
      target.removeItem(key)
    } catch {
      // Blocked or read-only storage: never stop or delay an account change.
    }
  }
}

/** `sessionStorage`, or null where it is missing or blocked. */
export function browserSessionStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

/**
 * Removes every retired v1 and v2 tip entry from `storage` (and optional
 * `session`), or from both local and session storage when called with no
 * arguments: the v1 sign-in tip intent was written to session storage first.
 * Present keys (outbox, saved first tip, passkey notes, drafts, wallets) are
 * never touched, and blocked or throwing storage never throws.
 */
export function clearLegacyTipStorage(
  storage?: LegacyTipStorage | null,
  session?: LegacyTipStorage | null
): void {
  if (storage !== undefined) {
    if (storage) clearFrom(storage)
    if (session) clearFrom(session)
    return
  }
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      clearFrom(window[name])
    } catch {
      // No window, or the storage cannot be opened.
    }
  }
}
