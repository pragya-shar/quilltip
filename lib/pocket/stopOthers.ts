import type { OtherKeys } from '@/lib/payments/types'

/**
 * Quick tips off on the reader's other devices, for a reader who signs in
 * with a passkey: a lost phone can tip from this balance, and renews its key
 * with no passkey until a week after the key's end. One press asks Quilltip
 * to refuse every such key that is not this browser's
 * (`tabs.prepareRevokeKey`). That needs no approval, costs nothing
 * and holds at once; tips already accepted from those devices still go
 * through, and the devices stay signed in.
 *
 * No list and no count: the keys carry no names, and for a day around a
 * renewal one phone has two.
 */

/** Why keys the press named may still be live. */
export type StopWhy =
  /** The server answered no: that key is as it was. */
  | 'refused'
  /** No answer: it may or may not be off. */
  | 'no-answer'

/** One press's answer: the keys Quilltip refuses now, and what is true of
 * the others (null: there are none). */
export type StopAnswer = { stopped: readonly number[]; why: StopWhy | null }

/** Asks once for each key. Never rejects. Another sign-in is another
 * function: an answer is only ever its own reader's. */
export type StopKeys = (keys: OtherKeys) => Promise<StopAnswer>

export type StopState = {
  /** Another device was seen: from then on there is always something said. */
  seen: boolean
  busy: boolean
  /** Refused by Quilltip from here, before the balance shows it. */
  stopped: readonly number[]
  why: StopWhy | null
}

export type StopEvent =
  /** The live keys as the balance reads now. */
  | { type: 'read'; live: readonly number[] }
  | { type: 'press' }
  | { type: 'answer'; answer: StopAnswer }

export const STOP_START: StopState = {
  seen: false,
  busy: false,
  stopped: [],
  why: null,
}

/** The keys a press would stop now. */
export const stillLive = (state: StopState, live: readonly number[]) =>
  live.filter((id) => !state.stopped.includes(id))

export function stopNext(state: StopState, event: StopEvent): StopState {
  switch (event.type) {
    case 'read': {
      const left = stillLive(state, event.live).length
      if (left > 0) return state.seen ? state : { ...state, seen: true }
      // None is left, so an earlier "may still be on" is not true any more.
      return state.why && !state.busy ? { ...state, why: null } : state
    }
    case 'press':
      return state.busy ? state : { ...state, busy: true, why: null }
    case 'answer':
      return state.busy
        ? {
            ...state,
            busy: false,
            stopped: [...new Set([...state.stopped, ...event.answer.stopped])],
            why: event.answer.why,
          }
        : state
  }
}

/** What the page draws. `on`: another device can still tip, so the press is
 * there. Off: only the line. */
export type StopView = { on: boolean; busy: boolean; line: string | null }

/** Null: no other device was seen here, and nothing is said of one. */
export function stopView(
  state: StopState,
  live: readonly number[]
): StopView | null {
  if (!state.seen) return null
  if (state.busy) return { on: true, busy: true, line: null }
  return stillLive(state, live).length > 0
    ? { on: true, busy: false, line: state.why && STOP_SAID[state.why] }
    : { on: false, busy: false, line: STOP_DONE }
}

/** "May": the key can be one that has to renew first, or this browser's own
 * from before its storage was cleared. */
export const STOP_LINE =
  'Another device may still be able to tip from this balance.'
export const STOP_WHY =
  'Lost a phone? This stops it from tipping. To tip there again, sign in on it with your passkey.'
export const STOP_LABEL = 'Stop tips from other devices'
export const STOP_BUSY = 'Stopping tips from other devices'
export const STOP_DONE =
  'Other devices can no longer tip from this balance. They stay signed in, and tips already sent still go through.'
export const STOP_SAID: Record<StopWhy, string> = {
  refused: 'Other devices can still tip. Try again.',
  'no-answer':
    'No answer came, so other devices may still be able to tip. Try again.',
}
