import { PRACTICE_ON_ITS_WAY } from './addMoneyWay'
import type { BalanceView } from './types'

/**
 * Practice money again for a passkey account, which no wallet can fund:
 * one press asks Quilltip's practice treasury (`practice.grantDaily`). The
 * grant adds one whole gift to the practice money left (100 cents left and
 * a 500 cent gift read 600 cents). It is Stellar testnet practice money
 * with no cash value, it can only be tipped, and it is never the reader's
 * own money: "Adding your own money comes later." stays true beside it.
 *
 * The server alone decides whether there is one to ask for (`refillOffer`).
 * With none the page draws nothing of it: no button, and no word about a
 * refill, a day or a later gift. An answer to a press stays, since the
 * reader asked, and once nothing is offered it names no later one either.
 *
 * One rule and one set of words for the balance page and the tip bar, so
 * the two never say different things. Nothing here sends a tip.
 */

/** Why a press brought no practice money, by what is true for the reader. */
export type RefillWhy =
  /** This reader's amount for today is used. */
  | 'today'
  /** This reader's amount in all is used: no more is promised. */
  | 'all'
  /** This phone's key can hold no more of it. */
  | 'key'
  /** A shared budget has no room for this grant: the share of the day's
   * budget that later grants may take, the amount in all, or the fee
   * budget. Never this reader's own limit, and not "none left": a smaller
   * grant may still fit, so the words name this refill only. */
  | 'budget'
  /** The press was for an earlier offer, and nothing was given. */
  | 'changed'
  | 'rate'
  | 'paused'
  | 'price'
  | 'sign-in'
  /** No answer: it may or may not have been asked. */
  | 'no-answer'

/** One offer of the server, as this phone can take it. */
export type RefillOffer = {
  /** What the press sends back: another offer is another value. */
  refillFor: string
  /** The press brings a new key of this phone, which the reader's passkey
   * agrees to by a sign-in of the last ten minutes. This session's holds
   * until `signedInUntil` (ms); null: the press opens the passkey first. */
  newKey?: { signedInUntil: number | null }
}

/** The server's answer to one ask. `code` null: no answer came, to the ask
 * or to what it needs first (the passkey's sign-in, a read).
 * `asked: false`: nothing was asked for (the passkey's prompt was closed, or
 * did not open yet), so there is nothing to say either. */
export type RefillAnswer =
  | { ok: true; ready: boolean }
  | { ok: false; code: string | null }
  | { ok: false; asked: false }

/** Asks once, with the offer the reader pressed. Never rejects. Another
 * account is another function: an answer is only ever its own account's. */
export type RefillAsk = {
  (offer: RefillOffer): Promise<RefillAnswer>
  /** While the offer is drawn: gets what a press needs to open the passkey's
   * prompt inside the tap. It asks for nothing. The result ends it. */
  warm?(offer: RefillOffer): () => void
}

export type RefillState =
  | { phase: 'offer' }
  /** Asked, no answer yet: a second press sends nothing. */
  | { phase: 'asking'; refillFor: string }
  /** Granted, or a grant of this reader is being sent: it will show in the
   * balance. A state, not an error. */
  | { phase: 'on-its-way' }
  /** The last grant waits for Stellar testnet's index. A state. */
  | { phase: 'confirming' }
  /** `refillFor`: the offer the press was for. `gone`: the server was read
   * offering none since. */
  | { phase: 'said'; why: RefillWhy; refillFor: string; gone?: true }

export type RefillEvent =
  | { type: 'press'; refillFor: string }
  | { type: 'answer'; answer: RefillAnswer }
  /** The balance as it reads now: its offer (null: none), and whether a
   * grant of this reader waits for the index. */
  | { type: 'read'; offer: string | null; waiting: boolean }
  /** The balance shows the grant, or the server no longer waits for one. */
  | { type: 'landed' }
  /** A surface with room for one control showed a line in the button's
   * place for long enough: the press comes back. */
  | { type: 'again' }

export const REFILL_START: RefillState = { phase: 'offer' }

/** The server's codes that are a state the reader waits in. */
const WAITS: Record<string, 'on-its-way' | 'confirming'> = {
  PRACTICE_PENDING: 'on-its-way',
  PRACTICE_INDEX_WAITING: 'confirming',
}

const REFUSED: Record<string, RefillWhy> = {
  PRACTICE_TODAY_USED: 'today',
  PRACTICE_CAP_REACHED: 'all',
  PRACTICE_KEY_NEEDED: 'key',
  // This browser cannot make a key that stays in it.
  TAB_KEY_UNPROTECTED: 'key',
  PRACTICE_BUSY: 'budget',
  PRACTICE_REFILL_CHANGED: 'changed',
  // Another account is signed in than the one that pressed.
  WRONG_ACCOUNT: 'changed',
  PRACTICE_RATE_LIMITED: 'rate',
  PRACTICE_PRICE_UNAVAILABLE: 'price',
  SIGN_IN_AGAIN: 'sign-in',
  NOT_SIGNED_IN: 'sign-in',
}

/**
 * The answers after which a press may ask again, while the server still
 * offers one.
 *
 * "Sign in again" is one. The server has no session for this browser, but
 * the browser may believe it is signed in until its token is next renewed;
 * a line with no control would leave that reader nowhere to go. A press
 * there asks again and gets the same true answer, and once the browser
 * learns it is signed out the surface shows its own sign-in.
 */
const CAN_PASS: ReadonlySet<RefillWhy> = new Set<RefillWhy>([
  'changed',
  'rate',
  'paused',
  'price',
  'sign-in',
  'no-answer',
])

/** What an answer means. Any code not named is "not available right now":
 * never a promise, never a cause the server did not give. The server's own
 * sentences are never read. */
export function refillAfter(
  answer: RefillAnswer,
  refillFor: string
): RefillState {
  if (answer.ok) return { phase: 'on-its-way' }
  if ('asked' in answer) return REFILL_START
  if (answer.code === null)
    return { phase: 'said', why: 'no-answer', refillFor }
  const waits = WAITS[answer.code]
  if (waits) return { phase: waits }
  return { phase: 'said', why: REFUSED[answer.code] ?? 'paused', refillFor }
}

/**
 * Whether a press asks now: only with an offer, never while an ask is open
 * or a grant is on its way, and never after a "no" the same offer cannot
 * change. After `changed` the balance may still show the offer that was
 * refused: the press stays closed until it shows another.
 */
export function refillPressable(
  state: RefillState,
  offer: string | null
): boolean {
  if (offer === null) return false
  if (state.phase === 'offer') return true
  return (
    state.phase === 'said' &&
    CAN_PASS.has(state.why) &&
    (state.why !== 'changed' || offer !== state.refillFor)
  )
}

export function refillNext(
  state: RefillState,
  event: RefillEvent
): RefillState {
  switch (event.type) {
    case 'press':
      return refillPressable(state, event.refillFor)
        ? { phase: 'asking', refillFor: event.refillFor }
        : state
    case 'answer':
      return state.phase === 'asking'
        ? refillAfter(event.answer, state.refillFor)
        : state
    case 'read':
      // Only an answer is changed by a later reading: a grant that waits is
      // on its way whatever the press was told, and an offer that comes
      // after there was none is newer than the "no". So is another offer
      // after a "no" for good, also when the page never read the time
      // between them (a phone that slept, a key made anew).
      if (state.phase !== 'said') return state
      if (event.waiting) return { phase: 'on-its-way' }
      if (event.offer === null)
        return state.gone ? state : { ...state, gone: true }
      return state.gone ||
        (!CAN_PASS.has(state.why) && event.offer !== state.refillFor)
        ? REFILL_START
        : state
    case 'landed':
      // The money came, so "no answer" and "none was added" are not true.
      return state.phase === 'on-its-way' ||
        state.phase === 'confirming' ||
        (state.phase === 'said' && CAN_PASS.has(state.why))
        ? REFILL_START
        : state
    case 'again':
      return state.phase === 'said' && CAN_PASS.has(state.why)
        ? REFILL_START
        : state
  }
}

export const REFILL_LABEL = 'Get practice money'
export const REFILL_ASKING = 'Getting practice money'
/** Beside every refill press: what the money is, and what it is not. */
export const REFILL_FINE =
  'Testnet practice money from Quilltip. It has no cash value.'
export const REFILL_ON_ITS_WAY = PRACTICE_ON_ITS_WAY
export const REFILL_CONFIRMING =
  'Waiting for Stellar testnet to confirm your last practice money.'

export const REFILL_SAID: Record<RefillWhy, string> = {
  today: 'You have had today’s practice money.',
  all: 'You have had all the practice money for this account.',
  key: 'This device can’t get more practice money.',
  budget: 'There isn’t enough in the shared practice budget for this refill.',
  changed: 'Something changed first, so this press added nothing.',
  rate: 'Too many requests for practice money right now.',
  paused: 'Practice money is not available right now.',
  price: 'No dollar price right now, so practice money is paused.',
  'sign-in': 'Sign in again to get practice money.',
  'no-answer': 'No answer came. Check your connection and try again.',
}

const NONE_ADDED = 'No practice money was added.'
/** The answers that read otherwise once the server offers none: a line
 * that asks for another press or a wait would then lead nowhere. */
export const REFILL_SAID_GONE: Partial<Record<RefillWhy, string>> = {
  rate: NONE_ADDED,
  paused: NONE_ADDED,
  price: NONE_ADDED,
  'sign-in': NONE_ADDED,
  'no-answer': 'No answer came.',
}

/** What a surface draws: a button (idle or busy) or none, and one line or
 * none. A waiting state has a line and no button. */
export type RefillView = {
  button: 'idle' | 'busy' | null
  line: string | null
}

/** Null: nothing of a refill is drawn. */
export function refillView(
  state: RefillState,
  offer: string | null
): RefillView | null {
  switch (state.phase) {
    case 'offer':
      return offer === null ? null : { button: 'idle', line: null }
    case 'asking':
      return { button: 'busy', line: null }
    case 'on-its-way':
      return { button: null, line: REFILL_ON_ITS_WAY }
    case 'confirming':
      return { button: null, line: REFILL_CONFIRMING }
    case 'said':
      return {
        button: refillPressable(state, offer) ? 'idle' : null,
        line:
          (state.gone && REFILL_SAID_GONE[state.why]) || REFILL_SAID[state.why],
      }
  }
}

/**
 * The offer of practice money again on this phone, or null. The server
 * makes it only when a press would be given now: less than one gift left,
 * and the budgets, this reader's limits and the contract's own holding one
 * more. It raises this phone's key, or comes with a new one
 * (`balanceViewOf`). The page works out none of that itself. Never for a
 * wallet account, and never while the account's kind is not known.
 */
export function refillOffer(
  balance: Pick<BalanceView, 'practice'>,
  passkey: boolean | null
): RefillOffer | null {
  if (passkey !== true) return null
  const { refillFor, refillNew } = balance.practice ?? {}
  if (refillFor !== undefined) return { refillFor }
  if (!refillNew) return null
  const { signedInUntil } = refillNew
  return { refillFor: refillNew.refillFor, newKey: { signedInUntil } }
}

/** How long a granted refill that the index already applied may take to
 * show in the balance before its line goes, ms. */
export const REFILL_SHOWN_WAIT_MS = 10_000
/** The same for a grant the index had not applied when the answer came. */
export const REFILL_INDEX_WAIT_MS = 120_000
/** How long the tip bar shows a line in the press's place before a press
 * that may ask again comes back, ms. */
export const REFILL_AGAIN_MS = 8_000

/**
 * The tip bar's slot holds one control: the press, or one line in its
 * place. `offer` and `asking` are the same button (busy while asking);
 * `on-its-way` is a grant the reader waits for; `said` is any other line.
 */
export type DockRefillState = 'offer' | 'asking' | 'on-its-way' | 'said'

export function dockRefillOf(view: RefillView): {
  state: DockRefillState
  line?: string
} {
  if (view.line === null)
    return { state: view.button === 'busy' ? 'asking' : 'offer' }
  return {
    state:
      view.line === REFILL_ON_ITS_WAY || view.line === REFILL_CONFIRMING
        ? 'on-its-way'
        : 'said',
    line: view.line,
  }
}
