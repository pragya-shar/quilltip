'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'
import type { BalanceView } from './types'
import {
  REFILL_AGAIN_MS,
  REFILL_INDEX_WAIT_MS,
  REFILL_SHOWN_WAIT_MS,
  REFILL_START,
  refillNext,
  refillOffer,
  refillPressable,
  refillView,
  type RefillAsk,
  type RefillEvent,
  type RefillState,
  type RefillView,
} from './practiceRefill'

/** A press's state, with the ask it was made with: another account is
 * another ask, and never sees this one's answer. */
type Kept = { ask: RefillAsk | null; state: RefillState }

function keep(kept: Kept, event: RefillEvent & { ask: RefillAsk }): Kept {
  if (event.ask !== kept.ask)
    return event.type === 'press'
      ? { ask: event.ask, state: refillNext(REFILL_START, event) }
      : kept
  const state = refillNext(kept.state, event)
  return state === kept.state ? kept : { ask: kept.ask, state }
}

/**
 * One surface's refill press (`practiceRefill.ts`): what to draw (null:
 * nothing) and the press. One press asks once, for the offer it was drawn
 * with: a second press while the first has no answer sends nothing, and
 * nothing here asks again by itself. A granted refill reads "on its way"
 * until the balance shows more practice money, the server stops waiting for
 * a grant it was waiting for, or the wait for either runs out. Nothing here
 * sends a tip or opens anything.
 */
export function usePracticeRefill(
  balance: Pick<BalanceView, 'practice' | 'practiceLeft'>,
  passkey: boolean | null,
  ask: RefillAsk | null,
  /** A surface with room for one control (the tip bar): a line stands in
   * the press's place, so where a press may ask again it comes back after
   * `REFILL_AGAIN_MS`. */
  oneControl = false
): { view: RefillView | null; press: () => void } {
  const [kept, dispatch] = useReducer(keep, { ask, state: REFILL_START })
  const offer = ask ? refillOffer(balance, passkey) : null
  const left = balance.practiceLeft?.cents ?? 0
  const grantWaiting = balance.practice?.grantWaiting === true
  // The state as this reading of the balance leaves it, drawn at once and
  // kept by the effect below.
  const state = refillNext(kept.ask === ask ? kept.state : REFILL_START, {
    type: 'read',
    offer,
    waiting: grantWaiting,
  })
  useEffect(() => {
    if (ask) dispatch({ ask, type: 'read', offer, waiting: grantWaiting })
  }, [ask, offer, grantWaiting, kept])
  // The ask under way, so two presses in one frame ask once.
  const open = useRef<RefillAsk | null>(null)
  // The practice money left when the press was made, and whether the server
  // was seen waiting for a grant since, and how long the answer lets the
  // balance take.
  const pressed = useRef<{ left: number; waited: boolean; waitMs: number }>({
    left: 0,
    waited: false,
    waitMs: REFILL_INDEX_WAIT_MS,
  })

  const pressable = refillPressable(state, offer)
  const press = useCallback(() => {
    if (!ask || offer === null || !pressable || open.current === ask) return
    open.current = ask
    const own = { left, waited: false, waitMs: REFILL_INDEX_WAIT_MS }
    pressed.current = own
    dispatch({ ask, type: 'press', refillFor: offer })
    void ask(offer)
      .catch(() => ({ ok: false as const, code: null }))
      .then((answer) => {
        if (open.current === ask) open.current = null
        if (answer.ok && answer.ready) own.waitMs = REFILL_SHOWN_WAIT_MS
        dispatch({ ask, type: 'answer', answer })
      })
  }, [ask, offer, pressable, left])

  const waiting = state.phase === 'on-its-way' || state.phase === 'confirming'
  const said = state.phase === 'said'
  useEffect(() => {
    if (!ask || (!waiting && !said)) return
    if (grantWaiting) pressed.current.waited = true
    if (
      left > pressed.current.left ||
      (pressed.current.waited && !grantWaiting)
    )
      dispatch({ ask, type: 'landed' })
  }, [ask, waiting, said, left, grantWaiting])
  useEffect(() => {
    if (!ask || !waiting) return
    const late = setTimeout(
      () => dispatch({ ask, type: 'landed' }),
      pressed.current.waitMs
    )
    return () => clearTimeout(late)
  }, [ask, waiting])

  const comesBack = oneControl && said && pressable
  useEffect(() => {
    if (!ask || !comesBack) return
    const again = setTimeout(
      () => dispatch({ ask, type: 'again' }),
      REFILL_AGAIN_MS
    )
    return () => clearTimeout(again)
  }, [ask, comesBack])

  return { view: refillView(state, offer), press }
}
