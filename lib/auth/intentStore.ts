/**
 * Where a sign-in intent is kept (this tab's sessionStorage), and what the
 * sign-in forms and pages do with it without the intent rules
 * (lib/auth/intent): drop it, hand it from the sheet to the sign-in pages,
 * and mark it as the one the sign-in that just succeeded followed. Reading
 * an intent back always validates it in full (`takeIntent`), so a flag on a
 * damaged record gives nothing back.
 */
import { tokenAccount } from './tokenSubject'

export const INTENT_KEY = 'quilltip:sign-in-intent'
export const INTENT_TTL_MS = 30 * 60_000

const AUTH_TOKEN_PREFIX = '__convexAuthJWT_'

/** This deployment's Convex Auth token key, or null with no URL configured.
 * Used only by the secondary `storage` listener, never to establish ownership. */
export function intentTokenKey(
  url: string | undefined = process.env.NEXT_PUBLIC_CONVEX_URL
): string | null {
  return url ? `${AUTH_TOKEN_PREFIX}${url.replace(/[^a-zA-Z0-9]/g, '')}` : null
}

export function intentStorage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function clearIntent() {
  forgetCreateAttempt()
  try {
    intentStorage()?.removeItem(INTENT_KEY)
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/**
 * This page's create, as a random token held in memory and written into the
 * kept record when the create succeeds. A record counts as created only
 * when its token is the one in memory: storage alone (a record planted on a
 * shared computer, or left from an earlier attempt) never proves it. The
 * token goes at the take, when an intent is cleared or saved, and when
 * another tab changes the session (a sign-in or sign-out there reaches this
 * tab with no form of its own). Nothing stays true by itself.
 */
let createAttempt: string | null = null

export function forgetCreateAttempt() {
  createAttempt = null
}

/** The token of this page's create, or null; it is used up. */
export function takeCreateAttempt(): string | null {
  const token = createAttempt
  createAttempt = null
  return token
}

function newToken(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Convex Auth keeps its token and refresh token under keys like these. */
const AUTH_KEY_PREFIX = '__convexAuth'

/**
 * A `storage` event (fired only for another tab's change) on Convex Auth's
 * keys: the session here changed with no form here, so this page's create
 * no longer belongs to whoever is signed in. Clearing storage (`key === null`)
 * or any change of this deployment's token account (`old !== new`, including
 * signed-out <-> signed-in) also drops the kept intent as an extra guard;
 * ownership itself comes from the `auth:signIn` answer and server `forAccount`.
 */
export function onStorageChange(
  event: Pick<StorageEvent, 'key'> &
    Partial<Pick<StorageEvent, 'oldValue' | 'newValue'>>
) {
  if (event.key !== null && !event.key.startsWith(AUTH_KEY_PREFIX)) return
  forgetCreateAttempt()
  if (event.key === null) {
    clearIntent()
    return
  }
  const key = intentTokenKey()
  if (key && event.key === key) {
    if (tokenAccount(event.oldValue) !== tokenAccount(event.newValue)) {
      clearIntent()
      return
    }
    const record = storedRecord()
    if (record?.signedIn) {
      let current: string | null = null
      try {
        current = tokenAccount(window.localStorage.getItem(key))
      } catch {
        current = null
      }
      if (!current || record.account !== current) clearIntent()
    }
  }
}
if (typeof window !== 'undefined')
  window.addEventListener('storage', onStorageChange)

type Flags = {
  signedIn?: true
  account?: string
  handedOver?: true
  createdBy?: string
}

/** The kept record as stored, without checking expiry against `Date.now()`. */
function storedRecord(): (Record<string, unknown> & Flags) | null {
  const store = intentStorage()
  try {
    const text = store?.getItem(INTENT_KEY)
    if (!text) return null
    const stored = JSON.parse(text) as unknown
    if (typeof stored === 'object' && stored !== null)
      return stored as Record<string, unknown> & Flags
  } catch {
    // Unreadable: dropped below.
  }
  clearIntent()
  return null
}

/** The kept record, when it is fresh; anything else is dropped. */
function freshRecord(now: number): (Record<string, unknown> & Flags) | null {
  const store = intentStorage()
  try {
    const text = store?.getItem(INTENT_KEY)
    if (!text) return null
    const stored = JSON.parse(text) as unknown
    const record =
      typeof stored === 'object' && stored !== null
        ? (stored as Record<string, unknown> & Flags)
        : null
    const savedAt = record?.savedAt
    if (
      record &&
      record.v === 1 &&
      typeof savedAt === 'number' &&
      now - savedAt >= 0 &&
      now - savedAt <= INTENT_TTL_MS
    )
      return record
  } catch {
    // Unreadable: dropped below.
  }
  clearIntent()
  return null
}

function write(record: Record<string, unknown>) {
  try {
    intentStorage()?.setItem(INTENT_KEY, JSON.stringify(record))
  } catch {
    clearIntent()
  }
}

/**
 * Marks the kept intent as followed by a sign-in that has just succeeded in
 * this tab, bound to the authoritative `account` user id returned by that
 * `auth:signIn` server answer (never read from `localStorage`). An expired or
 * unreadable record, or a missing/empty `account` (no answer or overlapping
 * sign-ins), drops the intent instead of leaving an unbound mark behind.
 *
 * `created` says this call made the account (the create form's own
 * success, nothing else): only then may a surface apply what a newcomer
 * typed before having one. Any other mark removes it, so an earlier
 * create's mark never passes to a later sign-in.
 */
export function markIntentSignedIn(
  account: string | null,
  now = Date.now(),
  { created = false }: { created?: boolean } = {}
) {
  forgetCreateAttempt()
  const record = freshRecord(now)
  // Only a mark on a kept intent is an attempt: with none, there is nothing
  // for it to belong to.
  if (!record) return
  if (typeof account !== 'string' || account.length === 0) {
    clearIntent()
    return
  }
  const { createdBy: _earlier, account: _prev, ...rest } = record
  if (created) {
    createAttempt = newToken()
    write({ ...rest, signedIn: true, account, createdBy: createAttempt })
  } else write({ ...rest, signedIn: true, account })
}

/**
 * The sheet hands its intent to the sign-in pages: set when the person
 * leaves the sheet by its link to reset a password. Only a handed intent
 * survives a sign-in page (`keepHandedIntent`).
 *
 * A newcomer's publish loses the name and link typed before signing up:
 * a sign-in page cannot say that creating an account there publishes
 * under them, so a create there brings Publish back empty, waiting for a
 * press.
 */
export function handOverIntent(now = Date.now()) {
  const record = freshRecord(now)
  if (!record) return
  const intent = record.intent
  if (
    typeof intent === 'object' &&
    intent !== null &&
    (intent as { kind?: unknown }).kind === 'publish'
  ) {
    const {
      name: _name,
      handle: _handle,
      ...plain
    } = intent as Record<string, unknown>
    write({ ...record, intent: plain, handedOver: true })
    return
  }
  write({ ...record, handedOver: true })
}

/**
 * On a sign-in page: an intent the sheet did not hand over is not this
 * page's, and is dropped. The /signin page also uses the hand-over up
 * (`consume`), so a later visit to it keeps nothing.
 */
export function keepHandedIntent({ consume }: { consume: boolean }) {
  const record = freshRecord(Date.now())
  if (!record) return
  if (!record.handedOver) {
    clearIntent()
    return
  }
  if (consume) {
    const { handedOver: _used, ...rest } = record
    write(rest)
  }
}

/** Returns the kind of the fresh kept intent without pulling full intent parsers. */
export function readIntentKind(now = Date.now()): string | null {
  const record = freshRecord(now)
  const intent = record?.intent
  if (typeof intent === 'object' && intent !== null) {
    const kind = (intent as { kind?: unknown }).kind
    if (typeof kind === 'string') return kind
  }
  return null
}

/**
 * Snapshots a fresh, not-yet-signed-in intent in JS memory for a single
 * `enter()` call so a same-account sign-in in another tab (whose `storage`
 * event clears `sessionStorage` immediately in case this tab reloads) can
 * restore it once this tab's own sign-in settles on that same account.
 */
export function snapshotUnsignedIntent(now = Date.now()): string | null {
  const record = freshRecord(now)
  if (!record || record.signedIn === true) return null
  try {
    return intentStorage()?.getItem(INTENT_KEY) ?? null
  } catch {
    return null
  }
}

/** Restores an unsigned intent snapshot if `sessionStorage` holds none now. */
export function restoreUnsignedIntent(snapshot: string | null): void {
  if (!snapshot) return
  const store = intentStorage()
  if (!store) return
  try {
    if (store.getItem(INTENT_KEY) === null) store.setItem(INTENT_KEY, snapshot)
  } catch {
    // Storage blocked: nothing restored.
  }
}
