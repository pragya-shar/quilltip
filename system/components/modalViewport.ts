import { keyboardInset } from '../keyboardInset'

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
 * is never cut off above its input. Known limit: a field
 * taller than the body itself (a long textarea) is scrolled to its bottom,
 * so its top leaves the view; no sheet has one today.
 */
type Span = { top: number; bottom: number; height: number }

/**
 * How far the body scrolls (positive: down) to bring the field, or its keep
 * block, into view as described above. Pure, on client rectangles.
 */
export function keepInViewDelta(
  box: Span,
  own: Span,
  block: Span | null,
  room = 16
): number {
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

function revealFocused(dialog: HTMLDialogElement) {
  const field = document.activeElement
  if (!(field instanceof HTMLElement) || !dialog.contains(field)) return
  const body = field.closest<HTMLElement>('.qt-modal__body')
  if (!body) return
  const keep = field.closest<HTMLElement>('[data-sheet-keep]')
  body.scrollTop += keepInViewDelta(
    body.getBoundingClientRect(),
    fieldOf(field).getBoundingClientRect(),
    keep?.getBoundingClientRect() ?? null
  )
}

/**
 * Fits `dialog` to the visual viewport until the returned stop runs. With
 * the keyboard up, the dialog still reaches the foot of the layout
 * viewport: the part under the visible area becomes its bottom padding
 * (`--qt-modal-below`), where a sheet's surface continues
 * (overlay.css), so the bars iOS floats over the keyboard show the sheet
 * through them, not the page. The panel itself ends at the visible bottom.
 */
export function fitToViewport(dialog: HTMLDialogElement): () => void {
  const viewport = window.visualViewport
  const fit = () => {
    if (!viewport) return
    const top = Math.round(viewport.offsetTop)
    const height = Math.round(viewport.height)
    const below = keyboardInset(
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
    revealFocused(dialog)
  }
  const onFocusIn = () => revealFocused(dialog)
  fit()
  viewport?.addEventListener('resize', fit)
  viewport?.addEventListener('scroll', fit)
  dialog.addEventListener('focusin', onFocusIn)
  return () => {
    viewport?.removeEventListener('resize', fit)
    viewport?.removeEventListener('scroll', fit)
    dialog.removeEventListener('focusin', onFocusIn)
  }
}
