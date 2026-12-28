import {
  isPointerClick,
  pressedAt,
  SELF_CLOSE_HOLD_MS,
} from '@/system/pressGuard'

/**
 * The tip buttons of the bar `from` is in take no press for a moment
 * (`data-tips-from`, read in TipBar): they come to where another control
 * was, and a second tap on that one must not tip.
 *
 * Nor does a tap follow a link of the bar in that moment (Terms, or the way
 * to an account, under a newcomer's button): it would leave the article. A
 * key on a link is meant for it, and works.
 */
export function holdTips(from: Element | null | undefined) {
  const dock = from?.closest<HTMLElement>('.qt-read__dock')
  if (!dock) return
  dock.dataset.tipsFrom = `${performance.now() + SELF_CLOSE_HOLD_MS}`
  dock.addEventListener('click', heldLink, true)
}

function heldLink(event: MouseEvent) {
  const dock = event.currentTarget as HTMLElement
  const at = pressedAt(event)
  if (at >= Number(dock.dataset.tipsFrom))
    return dock.removeEventListener('click', heldLink, true)
  if (!(event.target as Element).closest('a') || !isPointerClick(event, at))
    return
  event.preventDefault()
  event.stopPropagation()
}
