import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'

/**
 * The tip buttons of the bar `from` is in take no press for a moment
 * (`data-tips-from`, read in TipBar): they come to where another control
 * was, and a second tap on that one must not tip.
 */
export function holdTips(from: Element | null | undefined) {
  const dock = from?.closest<HTMLElement>('.qt-read__dock')
  if (dock) dock.dataset.tipsFrom = `${performance.now() + SELF_CLOSE_HOLD_MS}`
}
