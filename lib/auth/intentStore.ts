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
  try {
    intentStorage()?.removeItem(INTENT_KEY)
  } catch {
    // Storage blocked: nothing was kept.
  }
}

type Flags = { signedIn?: true; handedOver?: true; created?: true }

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
  const record = freshRecord(now)
  // Only a mark on a kept intent counts as this page's create: with none,
  // there is nothing for it to belong to.
  createdInThisPage = created && record !== null
  if (!record) return
  const { created: _earlier, ...rest } = record
  write({ ...rest, signedIn: true, ...(created ? { created: true } : {}) })
}

/**
 * Whether this page itself completed the create that marked the intent,
 * held in memory only. The stored flag can be written by anyone who can run
 * script in the tab (a shared computer), so `created` counts only together
 * with this: a tab signed in by another tab, or already signed in, or
 * reloaded since, never counts as created.
 */
let createdInThisPage = false
export function takeCreatedInThisPage(): boolean {
  const created = createdInThisPage
  createdInThisPage = false
  return created
}

/**
 * The sheet hands its intent to the sign-in pages: set when the person
 * leaves the sheet by its link to reset a password. Only a handed intent
 * survives a sign-in page (`keepHandedIntent`).
 */
export function handOverIntent(now = Date.now()) {
  const record = freshRecord(now)
  if (record) write({ ...record, handedOver: true })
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
