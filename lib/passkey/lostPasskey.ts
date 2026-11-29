/**
 * The passkey a creating run made whose answer was lost, kept for this tab
 * across a reload (`sessionStorage`), so a new create screen first offers
 * the sign-in with that passkey and never makes a second one
 * (`lib/passkey/ceremony.ts`). Only the credential id is kept, never the
 * answer: a reload cannot send it again.
 *
 * Cleared when that passkey signs in, when the server refuses its answer
 * (no account was made with it), and when a sign-in bound to it says it is
 * not recognized (it made no account here). Unreadable or blocked storage
 * reads as nothing kept.
 */

export type LostStore = {
  read(): string | null
  write(credentialId: string): void
  clear(): void
}

const KEY = 'quilltip:passkey:lost'
/** A kept id older than this is dropped: the tab has moved on. */
export const LOST_MAX_AGE_MS = 24 * 60 * 60_000

/** A WebAuthn credential id as base64url. */
export function isCredentialIdText(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{16,1366}$/.test(id)
}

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
        const kept = JSON.parse(raw) as { id?: unknown; at?: unknown }
        const fresh =
          typeof kept.at === 'number' &&
          kept.at <= now() &&
          now() - kept.at < LOST_MAX_AGE_MS
        if (isCredentialIdText(kept.id) && fresh) return kept.id
      } catch {
        // Unreadable: dropped below.
      }
      clear()
      return null
    },
    write(credentialId) {
      if (!isCredentialIdText(credentialId)) return
      try {
        storage?.setItem(KEY, JSON.stringify({ id: credentialId, at: now() }))
      } catch {
        // Blocked storage: kept for this page only, as before.
      }
    },
    clear,
  }
}
