import { canTakeFocus } from '@/system/focusRescue'

/**
 * The tip bar draws a first tip's button twice, for a reader signed out and
 * one signed in, and the session marker on <html> shows one of the two. The
 * tip makes the account on its way: the copy with the focus is hidden, and the
 * browser gives the focus to none.
 *
 * While it runs, the focus of the button in `copy` then goes to its twin: the
 * slot's other button with the same words, if it is shown and can take the
 * focus. Never under a press, and never back from where the reader moved it.
 * Returns the stop.
 */
export function followTwin(copy: Element): () => void {
  const slot = copy.closest('[data-focus-slot]')
  let pointerIsDown = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onPointerDown = () => {
    pointerIsDown = true
    clearTimeout(timer)
  }
  const onPointerEnd = () => {
    pointerIsDown = false
  }
  const onFocusOut = ({ target }: Event) => {
    if (!(target instanceof HTMLElement)) return
    clearTimeout(timer)
    // Once the browser is done with it, and both copies are drawn.
    timer = setTimeout(() => {
      const words = target.textContent
      if (pointerIsDown || !target.isConnected || canTakeFocus(target)) return
      const active = document.activeElement
      if (active && active !== document.body) return
      const mains = slot?.querySelectorAll<HTMLElement>('[data-focus-main]')
      Array.from(mains ?? [])
        .find((el) => el.textContent === words && canTakeFocus(el))
        ?.focus({ preventScroll: true })
    }, 0)
  }
  copy.addEventListener('focusout', onFocusOut)
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('pointerup', onPointerEnd, true)
  document.addEventListener('pointercancel', onPointerEnd, true)
  return () => {
    clearTimeout(timer)
    copy.removeEventListener('focusout', onFocusOut)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('pointerup', onPointerEnd, true)
    document.removeEventListener('pointercancel', onPointerEnd, true)
  }
}
