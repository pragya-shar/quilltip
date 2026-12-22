/**
 * Whether this browser may hold a draft of its own (one written signed out),
 * known without opening the device store. The store answers only after the
 * page's code has run; the desk's page asks this before its first paint
 * (components/write/DeskFirstPaint.tsx). It says "may": the store sets it
 * with each draft it keeps, an account's too, and the desk, once it has read
 * the store, sets it to what is there. It holds no word of a draft.
 */
export const DRAFTS_HERE_KEY = 'quilltip:drafts-here'

/** On <html> from before the first paint until the desk knows its drafts:
 * nothing is kept here and nobody is signed in, so the desk is empty. */
export const DESK_EMPTY_ATTR = 'data-desk-empty'

/** Never throws: with storage blocked the desk says it is loading first, as
 * for a browser that holds drafts. */
export function markDraftsHere(storage: Storage | null, here: boolean) {
  try {
    if (here) storage?.setItem(DRAFTS_HERE_KEY, '1')
    else storage?.removeItem(DRAFTS_HERE_KEY)
  } catch {
    // Storage blocked or full.
  }
}
