/**
 * Where a sign-in intent is kept (this tab's sessionStorage), and what the
 * sign-in forms and pages do with it without the intent rules
 * (lib/auth/intent): drop it, hand it from the sheet to the sign-in pages,
 * and mark it as the one the sign-in that just succeeded followed. Reading
 * an intent back always validates it in full (`takeIntent`), so a flag on a
 * damaged record gives nothing back.
 */
export const INTENT_KEY = 'quilltip:sign-in-intent'
export const INTENT_TTL_MS = 30 * 60_000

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
 * no longer belongs to whoever is signed in.
 */
export function onStorageChange(event: Pick<StorageEvent, 'key'>) {
  if (event.key === null || event.key.startsWith(AUTH_KEY_PREFIX))
    forgetCreateAttempt()
}
if (typeof window !== 'undefined')
  window.addEventListener('storage', onStorageChange)

type Flags = { signedIn?: true; handedOver?: true; createdBy?: string }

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
 * this tab: the only intent `takeIntent` gives back. An expired or
 * unreadable record is dropped instead.
 *
 * `created` says this call made the account (the create form's own
 * success, nothing else): only then may a surface apply what a newcomer
 * typed before having one. Any other mark removes it, so an earlier
 * create's mark never passes to a later sign-in.
 */
export function markIntentSignedIn(
  now = Date.now(),
  { created = false }: { created?: boolean } = {}
) {
  forgetCreateAttempt()
  const record = freshRecord(now)
  // Only a mark on a kept intent is an attempt: with none, there is nothing
  // for it to belong to.
  if (!record) return
  const { createdBy: _earlier, ...rest } = record
  if (created) {
    createAttempt = newToken()
    write({ ...rest, signedIn: true, createdBy: createAttempt })
  } else write({ ...rest, signedIn: true })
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
