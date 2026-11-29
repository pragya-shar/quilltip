/**
 * The passkey a creating run made whose answer was lost, kept for this tab
 * across a reload (`sessionStorage`), so a new create screen first offers
 * the sign-in with that passkey and never makes a second one
 * (`lib/passkey/ceremony.ts`). Only the credential id and the expiry of
 * the lost answer's challenge are kept, never the answer: a reload cannot
 * send it again.
 *
 * Cleared when that passkey signs in, when the server refuses its answer
 * (no account was made with it), and when a sign-in bound to it says it is
 * not recognized once that answer can no longer arrive (it made no account
 * here). Unreadable or blocked storage reads as nothing kept.
 */

export type KeptPasskey = {
  credentialId: string
  /**
   * When the lost answer's challenge ends, ms since the epoch: until then
   * that answer may still reach the server, late, and make the account.
   */
  answerExpiresAt: number
}

export type LostStore = {
  read(): KeptPasskey | null
  write(kept: KeptPasskey): void
  clear(): void
}

/**
 * A late answer is taken for this long past its challenge's end, for the
 * difference between this page's clock and the server's.
 */
export const LATE_ANSWER_MARGIN_MS = 60_000

const KEY = 'quilltip:passkey:lost'
/** A kept id older than this is dropped: the tab has moved on. */
export const LOST_MAX_AGE_MS = 24 * 60 * 60_000

/** A WebAuthn credential id as base64url. */
export function isCredentialIdText(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{16,1366}$/.test(id)
}

const isTime = (t: unknown): t is number =>
  typeof t === 'number' && Number.isInteger(t) && t > 0

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function tabStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function sessionLostStore(
  storage: StorageLike | null = tabStorage(),
  now: () => number = Date.now
): LostStore {
  const clear = () => {
    try {
      storage?.removeItem(KEY)
    } catch {
      // Nothing kept is the safe reading.
    }
  }
  return {
    read() {
      try {
        const raw = storage?.getItem(KEY)
        if (!raw) return null
        const kept = JSON.parse(raw) as {
          id?: unknown
          until?: unknown
          at?: unknown
        }
        const fresh =
          typeof kept.at === 'number' &&
          kept.at <= now() &&
          now() - kept.at < LOST_MAX_AGE_MS
        if (isCredentialIdText(kept.id) && isTime(kept.until) && fresh) {
          return { credentialId: kept.id, answerExpiresAt: kept.until }
        }
      } catch {
        // Unreadable: dropped below.
      }
      clear()
      return null
    },
    write(kept) {
      if (!isCredentialIdText(kept.credentialId)) return
      if (!isTime(kept.answerExpiresAt)) return
      try {
        storage?.setItem(
          KEY,
          JSON.stringify({
            id: kept.credentialId,
            until: kept.answerExpiresAt,
            at: now(),
          })
        )
      } catch {
        // Blocked storage: kept for this page only, as before.
      }
    },
    clear,
  }
}
