/**
 * This browser's note of a saved first tip (convex `savedTips`), one for each
 * tip: its random id, when it ends, and whether this browser has signed out
 * since. Nothing else: no name, account, amount or article.
 *
 * Signing out drops a saved tip, but the server only knows of a sign-out that
 * reached it. So the note stays after a sign-out, and Quilltip asks for the
 * drop until the server answers (./savedTipDrop), also when somebody else has
 * signed in here meanwhile. Only a sign-out marks a note, and only a marked
 * note is asked for: a tip whose reader is still here is never dropped by it.
 *
 * The id ends the tip for whoever knows it. It is sent to the server and
 * nowhere else: no address, no message, no log, no analytics.
 */
import { hasAuthToken } from '../prePaint'
import { safely, type MarkerStorage } from './state'

/** Followed by the tip's id. */
export const SAVED_TIP_NOTE = 'quilltip:saved-tip:'

const DAY_MS = 24 * 3600_000
/** A saved tip's life (`SAVED_LIFE_MS`, convex/lib/chain/savedTip.ts). */
const LIFE_MS = 7 * DAY_MS
/** This browser's clock can be ahead of the server's: a note is kept this
 * much longer than the tip lives. The server's answer removes it before. */
const GRACE_MS = DAY_MS
/** A tip is signed within ten minutes of its note (`UNSIGNED_LIFE_MS`), or
 * never. */
const SIGNING_MS = 10 * 60_000

export type SavedTipNote = { id: string; ends: number; out: boolean }

function browserStorage(): MarkerStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

const put = (storage: MarkerStorage, { id, ends, out }: SavedTipNote) =>
  safely(() =>
    storage.setItem(
      SAVED_TIP_NOTE + id,
      JSON.stringify(out ? { ends, out } : { ends })
    )
  )

/** Every note here. One that cannot be read, or whose tip is long over, is
 * removed. */
function notes(
  storage: MarkerStorage | null,
  now = Date.now()
): SavedTipNote[] {
  if (!storage) return []
  const found: SavedTipNote[] = []
  const over: string[] = []
  safely(() => {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key?.startsWith(SAVED_TIP_NOTE)) continue
      let ends: unknown
      let out: unknown
      safely(
        () =>
          ({ ends, out } = JSON.parse(
            storage.getItem(key) ?? ''
          ) as SavedTipNote)
      )
      if (typeof ends === 'number' && now < ends + GRACE_MS)
        found.push({
          id: key.slice(SAVED_TIP_NOTE.length),
          ends,
          out: out === true,
        })
      else over.push(key)
    }
  })
  for (const key of over) safely(() => storage.removeItem(key))
  return found
}

/** Written just before the tip is asked to be saved, so that a lost answer
 * leaves no tip without its note. A mark that is there stays. False when this
 * tip was noted before: an earlier ask of it may have reached the server. */
export function noteSavedTip(
  id: string,
  storage: MarkerStorage | null = browserStorage(),
  now = Date.now()
): boolean {
  if (!storage) return false
  const noted = notes(storage, now).find((note) => note.id === id)
  put(storage, { id, ends: now + LIFE_MS, out: noted?.out ?? false })
  return !noted
}

/** The tip is over, or was never saved. */
export function forgetSavedTip(
  id: string,
  storage: MarkerStorage | null = browserStorage()
) {
  if (storage) safely(() => storage.removeItem(SAVED_TIP_NOTE + id))
}

/** The tips of whoever is signed in here now: those no sign-out marked. */
export const savedTipsHere = (
  storage: MarkerStorage | null = browserStorage()
): SavedTipNote[] => notes(storage).filter((note) => !note.out)

/** The tips a sign-out here is still to drop. */
export const savedTipsToDrop = (
  storage: MarkerStorage | null = browserStorage()
): string[] =>
  notes(storage)
    .filter((note) => note.out)
    .map((note) => note.id)

/**
 * This browser has signed out: `tips`, the ones noted when that began, are to
 * be dropped, and every other one too unless a newer sign-in is stored by now.
 * Called only once the sign-in is known to be gone from this browser.
 */
export function signedOutOfSavedTips(
  storage: MarkerStorage | null,
  tips: readonly SavedTipNote[] = []
) {
  if (!storage) return
  const left = hasAuthToken(storage)
    ? tips
    : [...tips, ...savedTipsHere(storage)]
  for (const note of left) put(storage, { ...note, out: true })
}

/** Asks the server for the drops a sign-out here left open, if any: on every
 * page, whoever is signed in by then. Nothing waits for it. */
export function dropSavedTips(
  storage: MarkerStorage | null = browserStorage()
) {
  if (savedTipsToDrop(storage).length > 0)
    void import('./savedTipDrop').then(
      (m) => m.askForSavedTips(),
      // Did not load: asked on the next page.
      () => {}
    )
}

/**
 * The server's word to the reader who is signed in: the tip that waits for
 * them, or none. Any other note without a mark is of a tip that is over (told
 * on another device, say), and goes. Not in its first minutes: it can be a
 * tip that another tab is saving now.
 */
export function onlySavedTip(
  waiting: string | null,
  storage: MarkerStorage | null = browserStorage(),
  now = Date.now()
) {
  for (const { id, ends, out } of notes(storage, now))
    if (!out && id !== waiting && now >= ends - LIFE_MS + SIGNING_MS)
      forgetSavedTip(id, storage)
}
