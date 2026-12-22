/**
 * An open modal (a sheet, a dialog) is one history entry, so the browser's
 * Back closes what is on top (system/modalHistorySteps.ts has the rules).
 * The page's first load holds only this: the entries' fields, and the
 * listener that hands Back, Forward and the back-forward cache to the
 * steps once their code is here. useModal imports the steps, so they are
 * here whenever a modal opens. With no modal open, they are needed only on
 * a modal's entry: the page loads them then, and gives them what they
 * missed, in order.
 */

export const MODAL_DEPTH = 'qtModal'
export const MODAL_CLOSED = 'qtModalClosed'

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
  popped: (state: unknown, href?: string) => void
  restored: () => void
  renamed: (from: string, to: string) => void
}
type Step = (steps: ModalHistorySteps) => void

let steps: ModalHistorySteps | null = null
// What the steps missed while their code is on its way; null when it is not.
let missed: Step[] | null = null

/** A change of entry for the steps: now if they are here; after their
 * code, in order, if it is on its way or `needed`; else nothing, which is
 * what the steps would do with no modal ever opened. */
function hand(step: Step, needed: boolean) {
  if (steps) return step(steps)
  if (missed) return void missed.push(step)
  if (!needed) return
  missed = [step]
  import('./modalHistorySteps').then(
    (module) => module.modalHistory(),
    // Not loaded (offline): Back stays the browser's own; the next modal
    // entry asks again.
    () => {
      missed = null
    }
  )
}

/** An entry only the steps know what to do with: a modal's. */
const modalEntry = (state: unknown) =>
  modalDepth(state) > 0 || modalClosed(state)

let listening = false
function listen() {
  if (listening) return
  listening = true
  window.addEventListener('popstate', (event) => {
    const { state } = event
    const href = window.location.href
    hand((steps) => steps.popped(state, href), modalEntry(state))
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) hand((steps) => steps.restored(), false)
  })
}

/** From the shell, once: the page loaded on this entry. Loaded on a modal's
 * entry, a Back before the steps are here stops on the page under it: no
 * step on to the page before, as there was with the steps in the first load. */
export function watchModalHistory() {
  listen()
  hand((steps) => steps.settle(), modalEntry(window.history.state))
}

/** The steps, once their code is here; null before. */
export function loadedModalHistory(): ModalHistorySteps | null {
  return steps
}

/** For the steps, once: their code is here. They hear what they missed,
 * then every change of entry. */
export function attachModalHistory(here: ModalHistorySteps) {
  listen()
  steps = here
  const before = missed ?? []
  missed = null
  for (const step of before) step(here)
}
