/**
 * Presses that land while a sheet or dialog goes away. A tap on a modal
 * (its Close, an action, a Cancel, the scrim, a drag down) is often
 * followed at once by a second tap, or by the rest of the same gesture, and
 * it lands on whatever was under the modal: under a sheet sits the tip
 * button. A lost press is safe; a doubled press can send money.
 *
 * The rule, with no conditions on why the modal closed:
 * 1. When any modal closes or unmounts, for any reason, at time T, a hold
 *    runs until T + PRESS_HOLD_MS.
 * 2. During a hold, a pointer click does nothing, anywhere on the page,
 *    unless its target is inside a modal that opened after T. A click
 *    belongs to the time the press was made (`pressedAt`): a busy page can
 *    handle it after the hold, and it does nothing then either.
 * 3. Keyboard and assistive-technology clicks always work. A click is a
 *    pointer click when it has a pointer type, a click count (`detail`),
 *    or a pointer went down on its target just before (an engine that
 *    gives a tap no count), unless Enter or Space went down on that
 *    target after the pointer did (a tap, then the keyboard on the same
 *    control); with none of these it is the keyboard's or an assistive
 *    technology's.
 * 4. Holds extend: a second close at T2 moves the end to T2 +
 *    PRESS_HOLD_MS, and the exception then needs a modal opened after T2.
 * 5. The hold starts with the close itself (`useModal`'s layout-effect
 *    cleanup), so there is no moment between the modal leaving the page and
 *    the hold.
 * 6. A sheet that closes by itself (its request confirmed) holds keyboard
 *    and assistive clicks too, for its own time: the reader did not choose
 *    that moment, and focus lands on the tip button under it, so an Enter
 *    meant for the sheet must not tip.
 */

/** How long pointer clicks are held after a modal closes. */
export const PRESS_HOLD_MS = 400

/**
 * How long pointer clicks are held when a sheet closes by itself (its
 * request confirmed): a tap the reader aimed at the sheet can land after
 * it is gone, on the control that was under it.
 */
export const SELF_CLOSE_HOLD_MS = 1000

// Holds and opens in the order they happened (a counter, not a time: a
// modal opened in the same commit as a close is after it).
let order = 0
let heldAt = 0
let until = 0
/** The end of a hold on keyboard and assistive clicks (rule 6). */
let keysUntil = 0
const openedAt = new WeakMap<Element, number>()
// The last pointer down and the last Enter or Space down, in the order they
// happened (`step`, a counter: two events can share a time).
let step = 0
let pointerDown: {
  target: EventTarget | null
  at: number
  step: number
} | null = null
let keyDown: { target: EventTarget | null; step: number } | null = null
/** Where and when the last pointer went down; `before`: the press before it,
 * in the order modals open, and whether both were at one place and time. */
let lastDown: {
  x: number
  y: number
  at: number
  order: number
  before: { order: number; near: boolean } | null
} | null = null
/** When the last pointer went up. */
let pointerUpAt: number | null = null
/** When the page last took a pointer going down or up: on a busy page, later
 * than the press itself. */
let pointerTakenAt = -Infinity

const related = (a: EventTarget | null, b: EventTarget | null) =>
  a instanceof Node &&
  b instanceof Node &&
  (a === b || a.contains(b) || b.contains(a))

/** Two presses at one place within this time are one double press: the usual
 * time of a double click. */
export const DOUBLE_PRESS_MS = 500
/** How far from the first the second tap of a double one may land: a finger is
 * less exact than a mouse. */
const DOUBLE_PRESS_PX = 24

/** How recent a pointer down on a click's target makes it a pointer click. */
const POINTER_DOWN_MS = 1000

function now() {
  return performance.now()
}

/**
 * The longest a press counts as one that waited for a busy page. The figure is
 * a choice, not a measured one. A time further back is not taken for the
 * press's own, and the press counts from now, as one with no time does: with
 * an event clock that ran behind the page's, every press after a modal closed
 * would do nothing for as long as the two were apart. A shorter wait would
 * only judge more real presses from now, too late for the hold they were made
 * in.
 */
const LONGEST_WAIT_MS = 5000

/**
 * When a press was made, on the page's clock (`performance.now()`): the
 * event's own time, or now where that is no time a press can have. Safari on
 * an iPhone gives a click the time the page handled it, so a pointer's click
 * is no later than the last pointer up, wherever that was: a finger beside a
 * button presses it too.
 */
export function pressedAt(
  event: { timeStamp: number } & Partial<
    Pick<PointerEvent, 'type' | 'target' | 'detail' | 'pointerType'>
  >
): number {
  const at = now()
  const possible = (made: number) =>
    made > 0 && made < at && at - made <= LONGEST_WAIT_MS ? made : at
  const made = possible(event.timeStamp)
  const { type, target = null, detail = 0, pointerType } = event
  return type === 'click' &&
    pointerUpAt !== null &&
    isPointerClick({ target, detail, pointerType }, at)
    ? Math.min(made, possible(pointerUpAt))
    : made
}

/** Whether a click was made with a pointer (mouse, touch, pen). */
export function isPointerClick(
  event: {
    target: EventTarget | null
    detail: number
    pointerType?: string
  },
  at: number
): boolean {
  if (event.pointerType) return true
  if (event.detail > 0) return true
  if (
    pointerDown === null ||
    at - pointerDown.at > POINTER_DOWN_MS ||
    !related(pointerDown.target, event.target)
  )
    return false
  // The keyboard on the same control after the pointer: its click.
  return !(
    keyDown !== null &&
    keyDown.step > pointerDown.step &&
    related(keyDown.target, event.target)
  )
}

/** Whether a click on `target` at `at` passes: not a pointer click, no
 * hold, or a target inside a modal opened after the hold began. */
export function clickPasses(
  target: EventTarget | null,
  at: number,
  pointer: boolean
): boolean {
  if (at >= (pointer ? until : keysUntil)) return true
  const modal = target instanceof Element ? target.closest('dialog') : null
  const opened = modal ? openedAt.get(modal) : undefined
  return opened !== undefined && opened > heldAt
}

function swallow(event: MouseEvent) {
  const at = pressedAt(event)
  const pointer = isPointerClick(
    {
      target: event.target,
      detail: event.detail,
      pointerType: (event as Partial<PointerEvent>).pointerType,
    },
    at
  )
  if (clickPasses(event.target, at, pointer)) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

// From the start: the press before the first hold counts too.
if (typeof window !== 'undefined') {
  window.addEventListener('click', swallow, true)
  window.addEventListener(
    'pointerdown',
    (event) => {
      pointerDown = { target: event.target, at: now(), step: ++step }
      pointerTakenAt = pointerDown.at
      const down = { x: event.clientX, y: event.clientY, at: pressedAt(event) }
      lastDown = {
        ...down,
        order: ++order,
        before: lastDown && {
          order: lastDown.order,
          near:
            down.at - lastDown.at <= DOUBLE_PRESS_MS &&
            Math.hypot(down.x - lastDown.x, down.y - lastDown.y) <=
              DOUBLE_PRESS_PX,
        },
      }
    },
    true
  )
  window.addEventListener(
    'pointerup',
    (event) => {
      pointerUpAt = pressedAt(event)
      pointerTakenAt = now()
    },
    true
  )
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Enter' || event.key === ' ')
        keyDown = { target: event.target, step: ++step }
    },
    true
  )
}

/**
 * When the page last took a pointer going down or up, anywhere on it, on the
 * page's clock; before the first, a time long past. Not the press's own time
 * (`pressedAt`): a busy page takes a press late, what the press opens comes
 * after that, and a hold for it counts from there. Noted from the first page
 * on, so a sheet knows the press that opened it, also the first sheet of a
 * page load, whose own code was not there to note it (`useSettlingPresses`).
 */
export function lastPointerAt(): number {
  return pointerTakenAt
}

/**
 * Whether the last press on `modal` is the second of the double press that
 * opened it. Whoever clicks twice on the button that opens a sheet meets its
 * scrim with the second press, and never chose to close it. Only that one: the
 * press before it was made while the modal was not open yet, at the same place
 * and time. A click's own count (`detail`) is 1 for a second tap in some
 * engines, so `count` only adds a slower double click, where the system is set
 * to take one.
 */
export function secondOfDoublePress(modal: Element, count: number): boolean {
  const before = lastDown?.before
  const opened = openedAt.get(modal)
  if (!before || opened === undefined || before.order > opened) return false
  return before.near || count === 2
}

/** A modal closed or unmounted: hold pointer clicks for `ms` from now.
 * `keyboard`: hold keyboard and assistive clicks too (rule 6). */
export function holdPresses(
  ms = PRESS_HOLD_MS,
  options: { keyboard?: boolean } = {}
) {
  heldAt = ++order
  until = Math.max(until, now() + ms)
  if (options.keyboard) keysUntil = Math.max(keysUntil, now() + ms)
}

/** A modal opened: its own clicks pass during a hold that began before. */
export function noteModalOpened(modal: Element) {
  openedAt.set(modal, ++order)
}

/** Whether a pointer click on the page now would be swallowed. */
export function pressesHeld(): boolean {
  return typeof performance !== 'undefined' && now() < until
}

/** For tests: no hold. */
export function resetPresses() {
  heldAt = ++order
  until = 0
  keysUntil = 0
  pointerDown = null
  lastDown = null
  pointerUpAt = null
  pointerTakenAt = -Infinity
  keyDown = null
}
