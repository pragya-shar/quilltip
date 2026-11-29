'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import type { TipPhase } from '@/hooks/read/payments'
import type { LiveTipValue } from './LiveTip'
import { tipOutcome } from './tipOutcome'

/**
 * The last tip on its way (sending, or a failure of no known outcome). If
 * the money layer's code throws then, the bar keeps saying it is checking
 * that tip, through the reload, until the layer reports a phase for it
 * again: a throw is never read as "no tip was sent".
 */
export function useHeldTip(report: (value: LiveTipValue | null) => void) {
  const onTheWay = useRef<TipPhase | null>(null)
  const [phase, setPhase] = useState<TipPhase | null>(null)
  const onLive = useCallback(
    (value: LiveTipValue | null) => {
      report(value)
      if (!value) return
      const state = value.tip.state
      if (state.phase !== 'idle') setPhase(null)
      // A control drawn afresh after the throw starts idle: the tip it
      // held is still being checked.
      else if (onTheWay.current) return
      onTheWay.current =
        state.phase === 'sending' ||
        (state.phase === 'failed' && tipOutcome(state.code) !== 'refused')
          ? state
          : null
    },
    [report]
  )
  const threw = useCallback(() => setPhase(onTheWay.current), [])
  return useMemo(() => ({ phase, onLive, threw }), [phase, onLive, threw])
}
