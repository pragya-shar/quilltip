import { focusDestination } from '../inputModality'
import { keyboardRoom } from '../keyboardInset'

/**
 * A modal <dialog> fitted to the visible area, above the on-screen
 * keyboard. iOS Safari leaves the layout as it is when the keyboard opens
 * and covers its bottom (it ignores interactive-widget); the visual
 * viewport says what is still visible. The dialog fills exactly that, so a
 * sheet's bottom edge sits on the keyboard, its body scrolls inside, and
 * the focused field is brought into view in the body, never by moving the
 * page. Loaded by `useModal` when a modal opens.
 */

/**
 * Brings the focused field into view inside the modal's scrolling body,
 * with a little room, and nothing else: the page behind never moves. When
 * the field is inside a `[data-sheet-keep]` block (a field with the buttons
 * that act on it, in a sheet whose buttons live in its body), the whole
 * block is brought into view if it fits, with what room is left around it.
 * A block taller than the body is shown from the field down, so as much of
 * what acts on the field shows under it as fits. "The field" is the whole
 * field (`fieldOf`: its label, the control, its hint and error), so a label
 * is never cut off above its input. A place that holds the
 * focus and is no control (a step's message, `tabindex="-1"`) and is
 * taller than the body shows from its first line, so it reads from its
 * start. Known limit: a field taller than the body itself (a long
 * textarea) is scrolled to its bottom, so its top leaves the view; no
 * sheet has one today.
 */
type Span = { top: number; bottom: number; height: number }

/**
 * How far the body scrolls (positive: down) to bring the field, or its keep
 * block, into view as described above; `place` when the focus is on a
 * place, not a control. Pure, on client rectangles.
 */
export function keepInViewDelta(
  box: Span,
  own: Span,
  block: Span | null,
  room = 16,
  place = false
): number {
  if (place && own.height > box.height) {
    // From its first line: already there at the top, else to it.
    const top = own.top - room
    return top > box.top || own.top < box.top ? top - box.top : 0
  }
  let top: number
  let bottom: number
  if (block && block.height <= box.height) {
    const around = Math.min(room, (box.height - block.height) / 2)
    top = block.top - around
    bottom = block.bottom + around
  } else {
    top = own.top - room
    bottom = Math.min(
      block ? block.bottom : own.bottom + room,
      top + box.height
    )
    bottom = Math.max(bottom, own.bottom)
  }
  if (bottom > box.bottom) return bottom - box.bottom
  if (top < box.top) return top - box.top
  return 0
}

/** The whole field a focused control belongs to (TextField's `.qt-field`:
 * label, control, hint, error), else the control itself. */
export function fieldOf(control: HTMLElement): HTMLElement {
  return control.closest<HTMLElement>('.qt-field') ?? control
}

/**
 * Whether the sheet's body, `room` px tall between the head and the
 * actions, is too short to show the focused field (`field` px) with a
 * little room around it. Then the sheet takes the whole visible area and
 * scrolls as one (`data-whole` on the dialog, overlay.css), head included,
 * so the field and what acts on it come first.
 */
export function needsWholeArea(room: number, field: number, margin = 16) {
  return room < field + 2 * margin
}

/**
 * Whether the sheet cannot hold its parts: zoomed in (Safari's Page Zoom at
 * 200%), the head and the actions are taller than the panel, so the
 * actions spill below its surface, or they leave the body less than a few
 * lines (`lines` px) of what it holds. Then too the sheet scrolls as one.
 * Heights in px: what the panel and the body hold, and their room. Pure.
 */
export function crowded(
  panel: { content: number; room: number },
  body: { content: number; room: number },
  lines = 64
) {
  return (
    panel.content > panel.room + 1 ||
    body.room < Math.min(body.content, lines) - 1
  )
}

function focusedIn(dialog: HTMLDialogElement): HTMLElement | null {
  const field = document.activeElement
  return field instanceof HTMLElement &&
    dialog.contains(field) &&
    field.closest('.qt-modal__body')
    ? field
    : null
}

/** Where the body's content starts, in px below the top of the panel:
 * negative once the reader scrolled past the body's top. It moves with the
 * body's own scroll or, in `data-whole`, with the panel's. */
function bodyAt(panel: HTMLElement, body: HTMLElement): number {
  return (
    body.getBoundingClientRect().top -
    body.scrollTop -
    panel.getBoundingClientRect().top
  )
}

/** Sets or clears `data-whole` for the current fit: with the keyboard up,
 * too little room for the focused field; with it down, a crowded sheet.
 * With the keyboard up the body is short by design (the panel's foot
 * reaches under the keyboard), so only the field decides. The attribute
 * comes off first, so the room is measured in the usual layout. Where the
 * reader scrolled stays: the line of the body at a height in the panel
 * stays there, also when the part that scrolls changes (the body, or the
 * panel in `data-whole`), so a field already in view does not move. */
export function fitWhole(dialog: HTMLDialogElement, keyboard: boolean) {
  const panel = dialog.querySelector<HTMLElement>('.qt-modal__panel')
  const body = dialog.querySelector<HTMLElement>('.qt-modal__body')
  const was = dialog.hasAttribute('data-whole')
  const at = panel && body ? bodyAt(panel, body) : 0
  dialog.removeAttribute('data-whole')
  if (!panel || !body) return
  const field = keyboard ? focusedIn(dialog) : null
  const whole = keyboard
    ? field !== null &&
      needsWholeArea(body.clientHeight, fieldOf(field).offsetHeight)
    : crowded(
        { content: panel.scrollHeight, room: panel.clientHeight },
        { content: body.scrollHeight, room: body.clientHeight }
      )
  if (whole) dialog.setAttribute('data-whole', '')
  if (was || whole) (whole ? panel : body).scrollTop += bodyAt(panel, body) - at
}

/** Whether a control takes text, so the on-screen keyboard comes up for it:
 * a text field, a text area, a list to choose from, or editable text. */
export function takesText(control: HTMLElement): boolean {
  if (control.isContentEditable) return true
  if (control instanceof HTMLTextAreaElement) return true
  if (control instanceof HTMLSelectElement) return true
  return (
    control instanceof HTMLInputElement &&
    !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/.test(
      control.type
    )
  )
}

/** Whether all of `own` shows inside `box`, with half a pixel for rounding.
 * Pure, on client rectangles. */
export function wholeIn(box: Span, own: Span): boolean {
  return own.top >= box.top - 0.5 && own.bottom <= box.bottom + 0.5
}

/** Dialogs closed by their own controls whose exit is still drawn: opened
 * again in that time, a modal goes on as it was. */
const exiting = new WeakSet<HTMLDialogElement>()

/**
 * Focus the sheet gave a control in its body as it opened: the sheet stays
 * at its top, so the reader meets what it says (an amount) before what
 * acts on it. If that control does not show whole there, focus goes to
 * the title. A control that takes text is left to `revealFocused`, with
 * the keyboard. Says whether it placed the focus.
 */
function placeOwnFocus(dialog: HTMLDialogElement): boolean {
  const own = focusedIn(dialog)
  if (!own || takesText(own)) return false
  const box = own.closest<HTMLElement>(
    dialog.hasAttribute('data-whole') ? '.qt-modal__panel' : '.qt-modal__body'
  )
  if (
    box &&
    !wholeIn(box.getBoundingClientRect(), fieldOf(own).getBoundingClientRect())
  )
    focusDestination(dialog.querySelector<HTMLElement>('[data-modal-title]'))
  return true
}

/** A place that holds the focus and is no control: a step's message,
 * focusable only by script (`tabindex="-1"`). */
function isPlace(el: HTMLElement): boolean {
  return (
    el.getAttribute('tabindex') === '-1' &&
    !el.matches('a[href], button, input, select, textarea, summary') &&
    !el.isContentEditable
  )
}

function revealFocused(dialog: HTMLDialogElement) {
  const field = focusedIn(dialog)
  if (!field) return
  const body = field.closest<HTMLElement>(
    dialog.hasAttribute('data-whole') ? '.qt-modal__panel' : '.qt-modal__body'
  )
  if (!body) return
  const keep = field.closest<HTMLElement>('[data-sheet-keep]')
  body.scrollTop += keepInViewDelta(
    body.getBoundingClientRect(),
    fieldOf(field).getBoundingClientRect(),
    keep?.getBoundingClientRect() ?? null,
    16,
    isPlace(field)
  )
}

/** Where the reader is in a sheet: the part that scrolls and its scroll,
 * whether it is at its end, and the innermost block of the body at the top
 * of what shows, with how far into it that top is (`into`, negative while
 * the block starts lower down). */
type Mark = {
  scroller: HTMLElement
  top: number
  end: boolean
  block: HTMLElement | null
  into: number
  height: number
}

function scrollerOf(dialog: HTMLDialogElement): HTMLElement | null {
  return dialog.querySelector<HTMLElement>(
    dialog.hasAttribute('data-whole') ? '.qt-modal__panel' : '.qt-modal__body'
  )
}

function readMark(dialog: HTMLDialogElement): Mark | null {
  const scroller = scrollerOf(dialog)
  const body = dialog.querySelector<HTMLElement>('.qt-modal__body')
  if (!scroller || !body) return null
  const line = scroller.getBoundingClientRect().top
  let block: HTMLElement | null = null
  for (let parent: Element = body; ; ) {
    const next = [...parent.children].find(
      (child) => child.getBoundingClientRect().bottom > line
    )
    if (
      !(next instanceof HTMLElement) ||
      getComputedStyle(next).display.startsWith('inline')
    )
      break
    block = next
    parent = next
  }
  const box = block?.getBoundingClientRect()
  return {
    scroller,
    top: scroller.scrollTop,
    end:
      scroller.scrollTop > 0 &&
      scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1,
    block,
    into: box ? line - box.top : 0,
    height: box?.height ?? 0,
  }
}

/** After a turn the text wraps anew, so the same scroll shows another part
 * of it. The sheet goes back to the reader's place: to its end if it was
 * there, else with the marked block at the top as far into it as before,
 * in proportion to its new height. Only when the sheet is where the mark
 * left it (the browser may have cut the scroll to the new end) or the part
 * that scrolls changed: a scroll the reader made since then stays. */
function goBack(dialog: HTMLDialogElement, mark: Mark) {
  const scroller = scrollerOf(dialog)
  if (!scroller) return
  const end = scroller.scrollHeight - scroller.clientHeight
  if (
    scroller === mark.scroller &&
    Math.abs(scroller.scrollTop - mark.top) > 1 &&
    Math.abs(scroller.scrollTop - end) > 1
  )
    return
  if (mark.end) {
    scroller.scrollTop = end
    return
  }
  if (!mark.block?.isConnected) return
  const box = mark.block.getBoundingClientRect()
  const into =
    mark.into > 0 && mark.height > 0
      ? (mark.into * box.height) / mark.height
      : mark.into
  scroller.scrollTop += box.top + into - scroller.getBoundingClientRect().top
}

/**
 * Fits `dialog` to the visual viewport until the returned stop runs. With
 * the keyboard up, the dialog still reaches the foot of the layout
 * viewport: the part under the visible area becomes its bottom padding
 * (`--qt-modal-below`), where a sheet's surface continues
 * (overlay.css), so the bars iOS floats over the keyboard show the sheet
 * through them, not the page. The panel itself ends at the visible bottom.
 */
export function fitToViewport(
  dialog: HTMLDialogElement,
  pageAt: { x: number; y: number } = { x: window.scrollX, y: window.scrollY }
): () => void {
  const viewport = window.visualViewport
  // The focus the modal has as the fit starts is the one it placed as it
  // opened (placeOwnFocus). It stays its own until the reader presses or
  // uses a key in it, or focus moves to anything but the title: a screen
  // reader moves focus with no key and no press. A modal opened again
  // during its exit goes on as it was.
  let readerActed = exiting.has(dialog)
  exiting.delete(dialog)
  const acted = () => {
    readerActed = true
  }
  // Focus that moves brings its target into view.
  const place = () => {
    if (readerActed || !placeOwnFocus(dialog)) revealFocused(dialog)
  }
  // A later change of the view (a pinch, a pan, the keyboard) does not, so
  // the reader's scroll stays. Placed again: the sheet's own focus while it
  // opens (placeOwnFocus); a control that takes text, which the keyboard
  // covers; and another control when the phone turned (the layout's width
  // changed, which no pinch, pan or keyboard does). A place (a step's
  // message) never: the reader's place stays, also after a turn (goBack).
  let layoutWidth = document.documentElement.clientWidth
  // The reader's place, kept as it changes (a scroll, each fit), so a turn
  // can go back to it.
  let mark: Mark | null = null
  const keepMark = () => {
    mark = readMark(dialog)
  }
  const placeAgain = (turned: boolean) => {
    if (!readerActed && placeOwnFocus(dialog)) return
    const field = focusedIn(dialog)
    if (!field) return
    if (takesText(field) || (turned && !isPlace(field))) revealFocused(dialog)
  }
  const fit = (opening: boolean) => {
    if (!viewport) return
    // The page is locked while a modal is open, yet iOS scrolls it to
    // reveal a field that takes focus with the keyboard already up. The
    // visual viewport then sits at the foot of the layout and reports no
    // keyboard, and the sheet stops short of it. The page goes back.
    if (window.scrollX !== pageAt.x || window.scrollY !== pageAt.y)
      window.scrollTo(pageAt.x, pageAt.y)
    const top = Math.round(viewport.offsetTop)
    const height = Math.round(viewport.height)
    // A pinch-zoomed page leaves part of the layout below what is visible
    // too: that is no keyboard, so the sheet just fits what is visible.
    const below = keyboardRoom(
      viewport.scale,
      document.documentElement.clientHeight,
      top,
      height
    )
    dialog.style.top = `${top}px`
    dialog.style.height = `${height + below}px`
    if (below) {
      dialog.style.setProperty('--qt-modal-below', `${below}px`)
      dialog.setAttribute('data-keyboard', '')
    } else {
      dialog.style.removeProperty('--qt-modal-below')
      dialog.removeAttribute('data-keyboard')
    }
    fitWhole(dialog, below > 0)
    const width = document.documentElement.clientWidth
    const turned = width !== layoutWidth
    layoutWidth = width
    if (opening) place()
    else {
      if (turned && mark) goBack(dialog, mark)
      placeAgain(turned)
    }
    keepMark()
  }
  const onViewChange = () => fit(false)
  const onFocusIn = (event: FocusEvent) => {
    // The title takes focus from placeOwnFocus; that is not the reader.
    if (!(event.target as Element).matches('[data-modal-title]'))
      readerActed = true
    fitWhole(dialog, dialog.hasAttribute('data-keyboard'))
    place()
    keepMark()
  }
  const onClose = () => exiting.delete(dialog)
  fit(true)
  viewport?.addEventListener('resize', onViewChange)
  viewport?.addEventListener('scroll', onViewChange)
  dialog.addEventListener('focusin', onFocusIn)
  // In the capture phase: the scroll of the body or the panel does not
  // bubble.
  dialog.addEventListener('scroll', keepMark, true)
  // In the capture phase, so a Tab counts before the modal moves focus.
  dialog.addEventListener('keydown', acted, true)
  dialog.addEventListener('pointerdown', acted, true)
  return () => {
    viewport?.removeEventListener('resize', onViewChange)
    viewport?.removeEventListener('scroll', onViewChange)
    dialog.removeEventListener('focusin', onFocusIn)
    dialog.removeEventListener('scroll', keepMark, true)
    dialog.removeEventListener('keydown', acted, true)
    dialog.removeEventListener('pointerdown', acted, true)
    if (dialog.open) {
      exiting.add(dialog)
      dialog.addEventListener('close', onClose, { once: true })
    }
  }
}
