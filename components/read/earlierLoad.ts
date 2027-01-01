import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { TipController } from '@/hooks/read/payments'
import { earlierEnds, type EarlierEnd } from '@/lib/payments/earlierEnds'
import {
  EARLIER_FAILED,
  EARLIER_LOST,
  EARLIER_NOT_SENT,
  EARLIER_SENT,
  PRESS_SENT_NOTHING,
} from './refusalWords'

/** What the bar says when a tip of an earlier page load ended: no amount and
 * no name, since the reader pressed nothing now. */
const END_WORDS: Record<EarlierEnd['outcome'], string> = {
  sent: EARLIER_SENT,
  'not-sent': EARLIER_NOT_SENT,
  stopped: PRESS_SENT_NOTHING,
  'not-completed': EARLIER_FAILED,
  lost: EARLIER_LOST,
}

export type EarlierLoad = {
  /** The controller as the bar draws it: the usual button, not a tip of this
   * page's, while one of an earlier load is being checked. */
  tip: TipController
  /** Its request, while the server is asked about it. */
  checking: string | null
  /** How one ended, said once in the bar; null when none did, or Balance
   * tells it (lib/payments/earlierEnds.ts). */
  end: string | null
  /** The reader moved on from it. */
  onRead: () => void
}

/**
 * A tip that was pressed on an earlier load of the page, in the bar of its
 * article. It is no press of this page: while the server is asked about it
 * the button for the same line (or for the article) reads as that tip and
 * takes no press; every other line can be tipped. Its end stands in the row
 * for such notes until the reader presses, reads on, or changes the line or
 * the amount.
 */
export function useEarlierLoad(
  tip: TipController,
  /** The signed-in pair the money layer shows. */
  session: string | null,
  articleId: string,
  /** The control's target (`targetKey`). */
  target: string
): EarlierLoad {
  const { state } = tip
  const requestId =
    state.phase === 'checking' && state.earlier ? state.requestId : null
  const idle = state.phase === 'idle' || requestId !== null
  // This bar, for as long as it is mounted: another one, or this article
  // opened again, does not say the same end once more.
  const [bar] = useState(() => ({}))
  const end = useSyncExternalStore(
    earlierEnds.subscribe,
    () => earlierEnds.forBar(session, articleId, bar),
    () => null
  )
  const id = end?.ids[0]
  const cents = tip.amount?.cents
  /** What the bar stood on when the end came into it. */
  const stoodOn = useRef<{ id: string; target: string; cents?: number }>(null)
  useEffect(() => {
    if (!id) return
    const was = stoodOn.current
    if (was?.id !== id) {
      // One that comes while the bar shows a tip of its own waits for it.
      if (!idle) return
      stoodOn.current = { id, target, cents }
      earlierEnds.inBar(id, bar)
      return
    }
    // The reader pressed, or chose another line or another amount.
    if (
      !idle ||
      was.target !== target ||
      (was.cents ?? cents) !== (cents ?? was.cents)
    )
      earlierEnds.told(id)
    else was.cents ??= cents
  }, [id, idle, target, cents, bar])
  const onRead = useCallback(() => {
    if (id) earlierEnds.told(id)
  }, [id])
  const shown = useMemo<TipController>(
    () =>
      requestId === null ? tip : { ...tip, state: { phase: 'idle' as const } },
    [tip, requestId]
  )
  return {
    tip: shown,
    checking: requestId,
    end: end && idle ? END_WORDS[end.outcome] : null,
    onRead,
  }
}
