'use client'

import { useRef, useState } from 'react'
import { ACCOUNT_TRYING, PRACTICE_ON_ITS_WAY } from './addMoneyWay'
import type { BalanceView } from './types'

/**
 * A reader's passkey account that did not open, with or without practice money
 * sent to it (`started`). The server says how it stands (`practice.opening`):
 * tried again by itself, `soon` or each hour (`trying`), or `ended`: only the
 * reader can ask again.
 */
export type Opening = NonNullable<BalanceView['practice']>['opening']

/** Asks the server to open the account again. False: it does not try now, for
 * too many requests or an account that cannot be tried. It opens no passkey and
 * moves no money, so a press made twice does no harm. */
export type OpenAgain = () => Promise<boolean>

export type OpenAgainPhase =
  | 'idle'
  | 'asking'
  | 'refused'
  /** Signed out, or no connection: it may have been heard. */
  | 'no-answer'

export const OPEN_AGAIN_LABEL = 'Try again'
export const OPEN_AGAIN_BUSY = 'Trying again'

const AFTER: Partial<Record<OpenAgainPhase, string>> = {
  refused: ' Try again later.',
  'no-answer': ' No answer came. Check your connection and try again.',
}

/** What the balance says of it. With no word of the server about the account,
 * practice money that was sent is on its way as usual. */
export function openingLine(
  practice:
    | Pick<NonNullable<BalanceView['practice']>, 'opening' | 'started'>
    | null
    | undefined,
  phase: OpenAgainPhase
): string {
  const sent = practice?.started === true
  switch (practice?.opening) {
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
    case 'soon':
      return sent ? PRACTICE_ON_ITS_WAY : ACCOUNT_TRYING
    default:
      return PRACTICE_ON_ITS_WAY
  }
}

/** The press and its answer. What it said holds until the server's word
 * changes: an answer that comes after that says nothing. */
export function useOpenAgain(
  opening: Opening,
  ask: OpenAgain | null
): { phase: OpenAgainPhase; press: (() => void) | null } {
  // One of these for each word of the server; an answer is for its own.
  const [word, setWord] = useState<Word>({ opening, phase: 'idle', id: {} })
  if (word.opening !== opening) setWord({ opening, phase: 'idle', id: {} })
  const phase = word.opening === opening ? word.phase : 'idle'
  // The word whose ask is out: two presses in one frame send one.
  const asked = useRef<object | null>(null)
  if (!ask || opening !== 'ended' || phase === 'refused')
    return { phase, press: null }
  const { id } = word
  const press = () => {
    if (asked.current === id) return
    asked.current = id
    const say = (next: OpenAgainPhase) =>
      setWord((now) => (now.id === id ? { ...now, phase: next } : now))
    const answered = (next: OpenAgainPhase) => {
      if (asked.current === id) asked.current = null
      say(next)
    }
    say('asking')
    ask().then(
      (tried) => answered(tried ? 'idle' : 'refused'),
      () => answered('no-answer')
    )
  }
  return { phase, press }
}
type Word = { opening: Opening; phase: OpenAgainPhase; id: object }
