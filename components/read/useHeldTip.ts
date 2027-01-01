'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { TipPhase } from '@/hooks/read/payments'
import type { TipTarget } from '@/lib/payments/types'
import { paymentsStore } from '@/lib/payments/store'
import type { LiveTipValue } from './LiveTip'

/** A tip on its way, with what it was for and whose it was. */
type OnTheWay = {
  state: TipPhase
  /** The target it was sent for (`heldKeyOf`), when the control named one. */
  target: string | null
  /** The reader's session (`<userId>|<sessionId>`) when it was held. */
  pair: string | null
}

const sessionOf = () => paymentsStore.get().session
const noSession = () => null

/**
 * The last tip on its way (sending, or a failure of no known outcome). If
 * the money layer's code throws then, the bar keeps saying it is checking
 * that tip, through the reload, until the layer reports a phase for it
 * again: a throw is never read as "no tip was sent". It is held only for
 * the same target and the same reader: a control for another line, or a
 * change of account or session, lets it go, so the bar never stays stuck
 * on a tip that is not this control's, nor shows one reader another's.
 */
/** The target a tip was sent for, as the bar tells targets apart (as
 * `targetsShown` does): the article, and the line by its words and offsets. Built
 * here, so no payments code beyond the store and its types loads with the
 * page. */
function heldKeyOf(target: TipTarget): string {
  return target.kind === 'passage'
    ? `${target.articleId}:${target.passage.startOffset}-${target.passage.endOffset}:${target.passage.text}`
    : `${target.articleId}:article`
}

export function useHeldTip(report: (value: LiveTipValue | null) => void) {
  const onTheWay = useRef<OnTheWay | null>(null)
  const [phase, setPhase] = useState<TipPhase | null>(null)
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    sessionOf,
    noSession
  )
  const letGo = useCallback(() => {
    onTheWay.current = null
    setPhase(null)
  }, [])
  // Another reader or session: whatever was held is theirs, not this one's.
  useEffect(() => {
    if (onTheWay.current && onTheWay.current.pair !== session) letGo()
  }, [session, letGo])
  const onLive = useCallback(
    (value: LiveTipValue | null) => {
      report(value)
      if (!value) return
      const state = value.tip.state
      const target = value.tip.target ? heldKeyOf(value.tip.target) : null
      const pair = sessionOf()
      if (state.phase !== 'idle') setPhase(null)
      else if (onTheWay.current) {
        const held = onTheWay.current
        // A control drawn afresh after the throw starts idle: the tip it
        // held is still being checked, if it is this control's and this
        // reader's.
        if (held.target === target && held.pair === pair) return
        letGo()
        return
      }
      // The amount is kept in the label form the live code gives now
      // ("$1", "$0.50"), since the held line is drawn once that code is gone.
      onTheWay.current =
        state.phase === 'sending' ||
        (state.phase === 'failed' && value.outcome !== 'refused')
          ? {
              state: { ...state, amount: value.short(state.amount) },
              target,
              pair,
            }
          : null
    },
    [report, letGo]
  )
  const threw = useCallback(() => setPhase(onTheWay.current?.state ?? null), [])
  return useMemo(() => ({ phase, onLive, threw }), [phase, onLive, threw])
}
