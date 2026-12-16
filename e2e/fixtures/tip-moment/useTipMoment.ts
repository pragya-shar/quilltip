import { useCallback, useEffect, useRef, useState } from 'react'
import { failureOf, waitMs } from './model'
import type { Dollars, Failure, Outcome, Payer } from './model'

export type Phase = 'idle' | 'approving' | 'sending' | 'sent' | 'failed'

/** The words change when a wait is longer than a glance. */
const STILL_MS = 4000
/** Reading on this far puts the receipt away. */
const TUCK_PX = 96

export type TipMoment = ReturnType<typeof useTipMoment>

/** One phase machine for all three directions, so only the design differs. */
export function useTipMoment(options: {
  payer: Payer
  outcome: Outcome
  speed: number
}) {
  const { outcome, speed } = options
  const [payer, setPayer] = useState(options.payer)
  const [amount, setAmount] = useState<Dollars>(1)
  const [phase, setPhase] = useState<Phase>('idle')
  const [still, setStill] = useState(false)
  const [tucked, setTucked] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const busy = phase === 'approving' || phase === 'sending'
  const expected = waitMs(payer, outcome === 'slow' ? 'sent' : outcome) / speed

  const start = useCallback(
    (as: Payer) => {
      navigator.vibrate?.(8)
      setFailure(null)
      setStill(false)
      setTucked(false)
      setPhase(as === 'wallet' ? 'approving' : 'sending')
    },
    [setPhase]
  )
  const press = (dollars?: Dollars) => {
    if (busy || phase === 'sent') return
    if (dollars) setAmount(dollars)
    start(payer)
  }
  /** The one way on after a refusal. A change of payer is on its label. */
  const next = () => {
    const to = failure?.switchTo ?? payer
    setPayer(to)
    start(to)
  }
  const refuse = useCallback(
    (closed: boolean) => {
      setFailure(failureOf(payer, amount, closed))
      setPhase('failed')
    },
    [payer, amount]
  )

  useEffect(() => {
    if (phase !== 'sending') return
    const slow = setTimeout(() => setStill(true), STILL_MS / speed)
    const end = setTimeout(
      () => {
        if (outcome === 'fail') return refuse(false)
        navigator.vibrate?.([12, 40, 18])
        setPhase('sent')
      },
      (outcome === 'fail' ? 1500 : waitMs(payer, outcome)) / speed
    )
    return () => {
      clearTimeout(slow)
      clearTimeout(end)
    }
  }, [phase, payer, outcome, speed, refuse])

  // The receipt never asks to be closed: reading on puts it away.
  const from = useRef(0)
  useEffect(() => {
    if (phase !== 'sent' || tucked) return
    from.current = window.scrollY
    const onScroll = () => {
      if (Math.abs(window.scrollY - from.current) > TUCK_PX) setTucked(true)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [phase, tucked])

  return {
    payer,
    amount,
    setAmount,
    phase,
    busy,
    still,
    tucked,
    setTucked,
    failure,
    expected,
    press,
    next,
    approve: () => setPhase('sending'),
    reject: () => refuse(true),
  }
}
