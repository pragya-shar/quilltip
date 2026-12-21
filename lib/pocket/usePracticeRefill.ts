'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'
import type { BalanceView } from './types'
import {
  REFILL_AGAIN_MS,
  REFILL_INDEX_WAIT_MS,
  REFILL_SHOWN_WAIT_MS,
  REFILL_START,
  refillNext,
  refillPressable,
  refillShown,
  type RefillAsk,
  type RefillView,
} from './practiceRefill'

/**
 * One surface's refill press (`practiceRefill.ts`): what to draw and the
 * press. One press asks once: a second press while the first has no answer
 * sends nothing. A granted refill reads "on its way" until the balance
 * shows more practice money, the server stops waiting for a grant it was
 * waiting for, or the wait for either runs out; then the press is offered
 * again. Nothing here sends a tip or opens anything.
 */
export function usePracticeRefill(
  balance: Pick<BalanceView, 'practice' | 'practiceLeft'>,
  ask: RefillAsk | null,
  /** A surface with room for one control (the tip bar): a line stands in
   * the press's place, so where a press may ask again it comes back after
   * `REFILL_AGAIN_MS`. */
  oneControl = false
): { view: RefillView; press: () => void } {
  const [state, dispatch] = useReducer(refillNext, REFILL_START)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  // The ask under way, so two presses in one frame ask once.
  const open = useRef(false)
  // The practice money left when the press was made, and whether the server
  // was seen waiting for a grant since, and how long the answer lets the
  // balance take.
  const pressed = useRef<{ left: number; waited: boolean; waitMs: number }>({
    left: 0,
    waited: false,
    waitMs: REFILL_INDEX_WAIT_MS,
  })
  const left = balance.practiceLeft?.cents ?? 0
  const grantWaiting = balance.practice?.grantWaiting === true

  const press = useCallback(() => {
    if (!ask || open.current || !refillPressable(state)) return
    open.current = true
    pressed.current = { left, waited: false, waitMs: REFILL_INDEX_WAIT_MS }
    dispatch({ type: 'press' })
    void ask()
      .catch(() => ({ ok: false as const, code: null }))
      .then((answer) => {
        open.current = false
        if (!live.current) return
        if (answer.ok && answer.ready)
          pressed.current.waitMs = REFILL_SHOWN_WAIT_MS
        dispatch({ type: 'answer', answer })
      })
  }, [ask, state, left])

  const waiting = state.phase === 'on-its-way' || state.phase === 'confirming'
  useEffect(() => {
    if (!waiting) return
    if (grantWaiting) pressed.current.waited = true
    if (
      left > pressed.current.left ||
      (pressed.current.waited && !grantWaiting)
    )
      dispatch({ type: 'landed' })
  }, [waiting, left, grantWaiting])
  useEffect(() => {
    if (!waiting) return
    const late = setTimeout(
      () => dispatch({ type: 'landed' }),
      pressed.current.waitMs
    )
    return () => clearTimeout(late)
  }, [waiting])

  const comesBack =
    oneControl && state.phase !== 'offer' && refillPressable(state)
  useEffect(() => {
    if (!comesBack) return
    const again = setTimeout(() => dispatch({ type: 'again' }), REFILL_AGAIN_MS)
    return () => clearTimeout(again)
  }, [comesBack])

  return { view: refillShown(state, grantWaiting), press }
}
