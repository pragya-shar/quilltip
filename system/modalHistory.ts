/**
 * An open modal (a sheet, a dialog) is one history entry, so the browser's
 * Back closes what is on top (system/modalHistorySteps.ts has the rules).
 * The page's first load holds only this: the entries' fields, and the
 * listener that hands Back, Forward and the back-forward cache to the
 * steps once their code is here. useModal imports the steps, so they are
 * here whenever a modal opens. With no modal open, they are needed only on
 * a modal's entry: the page loads them then, and they start from the
 * entry the browser is on when they arrive.
 */

export const MODAL_DEPTH = 'qtModal'
export const MODAL_CLOSED = 'qtModalClosed'

/** On an article's entry: which visit to it this is (hooks/read/visit.ts). */
export const VISIT_FIELD = 'qtVisit'

/** A history entry's state as fields (none for a state that is not an
 * object). */
export const historyFields = (state: unknown): Record<string, unknown> =>
  state && typeof state === 'object' ? (state as Record<string, unknown>) : {}

/** How many modal entries deep a history entry is (0: a page). */
export function modalDepth(state: unknown): number {
  const depth = historyFields(state)[MODAL_DEPTH]
  return typeof depth === 'number' ? depth : 0
}

/**
 * Only this module's own fields of a history entry (an open or closed
 * modal's), without any field another layer keeps there: what an entry
 * carries when the address changes in place (shell/address.ts).
 */
export function modalFields(state: unknown): Record<string, unknown> {
  const all = historyFields(state)
  const own: Record<string, unknown> = {}
  if (MODAL_DEPTH in all) own[MODAL_DEPTH] = all[MODAL_DEPTH]
  if (MODAL_CLOSED in all) own[MODAL_CLOSED] = all[MODAL_CLOSED]
  return own
}

/** Whether a history entry is a modal's that was closed. */
export function modalClosed(state: unknown): boolean {
  return historyFields(state)[MODAL_CLOSED] === true
}

/** Fired on window after an open modal adds its history entry. */
export const MODAL_ENTRY_EVENT = 'qt:modal-entry'

/** What the steps do at a change of entry (system/modalHistorySteps.ts). */
export type ModalHistorySteps = {
  settle: () => void
  popped: (state: unknown) => void
  restored: () => void
  renamed: (from: string, to: string) => void
}

let steps: ModalHistorySteps | null = null
// Their code is on its way.
let waiting = false
// A Back or Forward happened since it was asked for.
let landed = false

/** An entry only the steps know what to do with: a modal's. */
const modalEntry = (state: unknown) =>
  modalDepth(state) > 0 || modalClosed(state)

/** Asks for the steps' code. When it is here, the steps settle the entry
 * the browser is on now (attachModalHistory), and step from it once if a
 * Back or Forward landed while it was on its way: never from an entry the
 * browser has left since. A modal that brought them first takes the entry
 * over itself. */
function load() {
  waiting = true
  import('./modalHistorySteps').then(
    (module) => {
      const before = steps
      const here = module.modalHistory()
      if (!before && here && landed) here.popped(window.history.state)
      landed = false
    },
    // Not loaded (offline): Back stays the browser's own; the next modal
    // entry asks again.
    () => {
      waiting = false
      landed = false
    }
  )
}

let listening = false
function listen() {
  if (listening) return
  listening = true
  window.addEventListener('popstate', (event) => {
    if (steps) return steps.popped(event.state)
    if (waiting) {
      landed = true
      return
    }
    if (!modalEntry(event.state)) return
    landed = true
    load()
  })
  window.addEventListener('pageshow', (event) => {
    // No modal is open before the steps are here: nothing to close.
    if (event.persisted) steps?.restored()
  })
}

/** From the shell, once: the page loaded on this entry. Loaded on a modal's
 * entry, a Back before the steps are here stops on the page under it: no
 * step on to the page before, as there was with the steps in the first load. */
export function watchModalHistory() {
  listen()
  if (steps) steps.settle()
  else if (!waiting && modalEntry(window.history.state)) load()
}

/** The steps, once their code is here; null before. */
export function loadedModalHistory(): ModalHistorySteps | null {
  return steps
}

/** For the steps, once: their code is here. If the page asked for it, they
 * settle the entry the browser is on now; then they hear every change of
 * entry. */
export function attachModalHistory(here: ModalHistorySteps) {
  listen()
  steps = here
  if (!waiting) return
  waiting = false
  here.settle()
}
