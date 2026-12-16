'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { MoneyValue } from '../money/figure'
import type { TipControlPhase } from '../money/tip'
import { amounts } from './sampleAmounts'

/**
 * A stand-in for `useTip` from hooks/payments, for the gallery only: the
 * tip sends at once, then sent (or failed when `refuse` is on), then idle.
 * No money moves; nothing leaves the page.
 */
export function useDemoTip(refuse: boolean) {
  const [state, setState] = useState<TipControlPhase>({ phase: 'idle' })
  const [amount, setAmount] = useState<MoneyValue>(amounts[0]!)
  const timers = useRef<number[]>([])
  useEffect(() => () => timers.current.forEach((id) => clearTimeout(id)), [])
  const tip = useCallback(() => {
    const later = (ms: number, next: TipControlPhase) => {
      timers.current.push(window.setTimeout(() => setState(next), ms))
    }
    setState({ phase: 'sending', amount })
    later(900, { phase: refuse ? 'failed' : 'sent', amount })
    if (!refuse) later(2500, { phase: 'idle' })
  }, [amount, refuse])
  const setCents = useCallback((cents: number) => {
    setAmount(amounts.find((a) => a.cents === cents) ?? amounts[0]!)
    setState({ phase: 'idle' })
  }, [])
  return { state, amount, tip, setCents }
}
