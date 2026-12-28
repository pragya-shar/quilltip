'use client'

import { useRef, useState } from 'react'
import {
  ACCOUNT_TRYING,
  ACCOUNT_WAITS,
  PRACTICE_ON_ITS_WAY,
} from './addMoneyWay'
import type { BalanceView } from './types'

/**
 * A reader's passkey account that did not open, with or without practice money
 * sent to it (`started`). The server says how it stands (`practice.opening`):
 * tried again by itself, `soon` or each hour (`trying`), or `ended`: only the
 * reader can ask again. Or it `waits` for their saved first tip.
 */
export type Opening = NonNullable<BalanceView['practice']>['opening']

/** Asks the server to open the account again. False: it does not try now, for
 * too many requests or an account that cannot be tried. It opens no passkey and
 * moves no money, so a press made twice does no harm. */
export type OpenAgain = () => Promise<boolean>

export type OpenAgainPhase =
  | 'idle'
  | 'asking'
  /** An attempt started: said until the account is open, or this one ended. */
  | 'started'
  | 'refused'
  /** Signed out, or no connection: it may have been heard. */
  | 'no-answer'

export const OPEN_AGAIN_LABEL = 'Try again'
export const OPEN_AGAIN_BUSY = 'Trying again'

const AFTER: Partial<Record<OpenAgainPhase, string>> = {
  // For good or for now: the server does not say which.
  refused: ' Quilltip cannot try again now.',
  'no-answer': ' No answer came. Check your connection and try again.',
}

/** What the balance says of it. With no word of the server about the account,
 * practice money that was sent is on its way as usual. After a press of the
 * reader's the account is tried at that moment, not in an hour. */
export function openingLine(
  practice:
    | Pick<NonNullable<BalanceView['practice']>, 'opening' | 'started'>
    | null
    | undefined,
  phase: OpenAgainPhase
): string {
  const sent = practice?.started === true
  const opening = practice?.opening
  if (
    (opening === 'soon' || opening === 'trying') &&
    (phase === 'asking' || phase === 'started')
  )
    return ACCOUNT_TRYING
  switch (opening) {
    case 'ended':
      return `${
        sent
          ? 'Your account did not open, so you cannot use your practice money yet.'
          : 'Your account did not open.'
      }${AFTER[phase] ?? ''}`
    case 'trying':
      return sent
        ? 'Your practice money was sent, but your account is not open yet. Quilltip tries again about once an hour.'
        : ACCOUNT_TRYING
    case 'waits':
      return ACCOUNT_WAITS
    case 'soon':
      return sent ? PRACTICE_ON_ITS_WAY : ACCOUNT_TRYING
    default:
      return PRACTICE_ON_ITS_WAY
  }
}

/** The press and its answer. What it said holds while the attempt it started
 * goes on (`soon`, `trying`), and ends with it: an answer that comes after
 * that says nothing. */
export function useOpenAgain(
  opening: Opening,
  ask: OpenAgain | null
): { phase: OpenAgainPhase; press: (() => void) | null } {
  // One round from each `ended` to the next; an answer is for its own.
  const [round, setRound] = useState<Round>({ opening, phase: 'idle', id: {} })
  if (round.opening !== opening)
    setRound(
      round.opening && (opening === 'soon' || opening === 'trying')
        ? { ...round, opening }
        : { opening, phase: 'idle', id: {} }
    )
  // The round whose ask is out: two presses in one frame send one.
  const asked = useRef<object | null>(null)
  const { phase, id } = round
  if (!ask || opening !== 'ended' || phase === 'refused')
    return { phase, press: null }
  const press = () => {
    if (asked.current === id) return
    asked.current = id
    const say = (next: OpenAgainPhase) =>
      setRound((now) => (now.id === id ? { ...now, phase: next } : now))
    const answered = (next: OpenAgainPhase) => {
      if (asked.current === id) asked.current = null
      say(next)
    }
    say('asking')
    ask().then(
      (tried) => answered(tried ? 'started' : 'refused'),
      () => answered('no-answer')
    )
  }
  return { phase, press }
}
type Round = { opening: Opening; phase: OpenAgainPhase; id: object }
