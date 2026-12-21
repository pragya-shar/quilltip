import { PRACTICE_ON_ITS_WAY } from './addMoneyWay'
import type { BalanceView } from './types'

/**
 * Practice money again for a passkey account, which no wallet can fund:
 * one press asks Quilltip's practice treasury (`practice.grantDaily`). The
 * grant adds one whole gift to the practice money left (100 cents left and
 * a 500 cent gift read 600 cents) and raises the account's newest live
 * practice key, which may be a key on another phone. So nothing here says
 * that this phone tips on: the balance says what there is to tip, and the
 * signer says whether this phone's key sends it. It is Stellar testnet
 * practice money with no cash value, it can only be tipped, and it is never
 * the reader's own money: "Adding your own money comes later." stays true
 * beside it.
 *
 * One rule and one set of words for the balance page and the tip bar, so
 * the two never say different things. Nothing here sends a tip.
 */

/** A definite "no" from the server, by what is true for the reader. */
export type RefillRefusal =
  /** This reader's amount for today is used. */
  | 'today'
  /** This reader's amount in all is used: no more is promised. */
  | 'all'
  /** A shared budget has no room for this grant: the share of the day's
   * budget that later grants may take, the amount in all, or the fee
   * budget. Never this reader's own limit, and not "none left": a smaller
   * grant may still fit, so the words name this refill only. */
  | 'budget'
  | 'rate'
  | 'paused'
  | 'price'
  | 'sign-in'

/** The server's answer to one ask. `code` null: no answer came. */
export type RefillAnswer =
  | { ok: true; ready: boolean }
  | { ok: false; code: string | null }

/** Asks once. Never rejects. */
export type RefillAsk = () => Promise<RefillAnswer>

export type RefillState =
  | { phase: 'offer' }
  /** Asked, no answer yet: a second press sends nothing. */
  | { phase: 'asking' }
  /** Granted, or a grant of this reader is being sent: it will show in the
   * balance. A state, not an error. */
  | { phase: 'on-its-way' }
  /** The last grant waits for Stellar testnet's index. A state. */
  | { phase: 'confirming' }
  | { phase: 'said'; why: RefillRefusal }
  /** No answer: it may or may not have been asked. A press asks again; the
   * server never sends a second grant while one is open. */
  | { phase: 'no-answer' }

export type RefillEvent =
  | { type: 'press' }
  | { type: 'answer'; answer: RefillAnswer }
  /** The balance shows the grant, or the server no longer waits for one. */
  | { type: 'landed' }
  /** A surface with room for one control showed a line in the button's
   * place for long enough: the press comes back, where a press may ask. */
  | { type: 'again' }

export const REFILL_START: RefillState = { phase: 'offer' }

/** The server's codes that are a state the reader waits in. */
const WAITS: Record<string, RefillState['phase']> = {
  PRACTICE_PENDING: 'on-its-way',
  PRACTICE_INDEX_WAITING: 'confirming',
}

const REFUSED: Record<string, RefillRefusal> = {
  PRACTICE_TODAY_USED: 'today',
  PRACTICE_CAP_REACHED: 'all',
  PRACTICE_BUSY: 'budget',
  PRACTICE_RATE_LIMITED: 'rate',
  PRACTICE_PRICE_UNAVAILABLE: 'price',
  SIGN_IN_AGAIN: 'sign-in',
  NOT_SIGNED_IN: 'sign-in',
}

/** What an answer means. Any code not named is "not available right now":
 * never a promise, never a cause the server did not give. */
export function refillAfter(answer: RefillAnswer): RefillState {
  if (answer.ok) return { phase: 'on-its-way' }
  if (answer.code === null) return { phase: 'no-answer' }
  const waits = WAITS[answer.code]
  if (waits === 'on-its-way' || waits === 'confirming') return { phase: waits }
  return { phase: 'said', why: REFUSED[answer.code] ?? 'paused' }
}

/**
 * Whether a press asks now: never while an ask is open or a grant is on
 * its way, and never after a "no" that the same day cannot change.
 *
 * "Sign in again" keeps the press. The server has no session for this
 * browser, but the browser may believe it is signed in until its token is
 * next renewed; a line with no control would leave that reader nowhere to
 * go. A press there asks again and gets the same true answer, and once the
 * browser learns it is signed out the surface shows its own sign-in.
 */
export function refillPressable(state: RefillState): boolean {
  if (state.phase === 'offer' || state.phase === 'no-answer') return true
  return (
    state.phase === 'said' &&
    (state.why === 'rate' ||
      state.why === 'paused' ||
      state.why === 'price' ||
      state.why === 'sign-in')
  )
}

export function refillNext(
  state: RefillState,
  event: RefillEvent
): RefillState {
  if (event.type === 'press')
    return refillPressable(state) ? { phase: 'asking' } : state
  if (event.type === 'answer')
    return state.phase === 'asking' ? refillAfter(event.answer) : state
  if (event.type === 'again')
    return state.phase !== 'offer' && refillPressable(state)
      ? REFILL_START
      : state
  return state.phase === 'on-its-way' || state.phase === 'confirming'
    ? REFILL_START
    : state
}

export const REFILL_LABEL = 'Get practice money'
export const REFILL_ASKING = 'Getting practice money'
/** Beside every refill press: what the money is, and what it is not. */
export const REFILL_FINE =
  'Testnet practice money from Quilltip. It has no cash value.'
export const REFILL_ON_ITS_WAY = PRACTICE_ON_ITS_WAY
export const REFILL_CONFIRMING =
  'Waiting for Stellar testnet to confirm your last practice money.'
export const REFILL_NO_ANSWER =
  'No answer came. Check your connection and try again.'

export const REFILL_REFUSED: Record<RefillRefusal, string> = {
  today: "You have had today's practice money.",
  all: 'You have had all the practice money for this account.',
  budget: 'There isn’t enough in the shared practice budget for this refill.',
  rate: 'Too many requests for practice money. Try again in a few minutes.',
  paused: 'Practice money is not available right now.',
  price: 'No dollar price right now, so practice money is paused.',
  'sign-in': 'Sign in again to get practice money.',
}

/** What a surface draws: a button (idle or busy) or none, and one line or
 * none. A waiting state has a line and no button. */
export type RefillView = {
  button: 'idle' | 'busy' | null
  line: string | null
}

export function refillView(state: RefillState): RefillView {
  switch (state.phase) {
    case 'offer':
      return { button: 'idle', line: null }
    case 'asking':
      return { button: 'busy', line: null }
    case 'on-its-way':
      return { button: null, line: REFILL_ON_ITS_WAY }
    case 'confirming':
      return { button: null, line: REFILL_CONFIRMING }
    case 'no-answer':
      return { button: 'idle', line: REFILL_NO_ANSWER }
    case 'said':
      return {
        button: refillPressable(state) ? 'idle' : null,
        line: REFILL_REFUSED[state.why],
      }
  }
}

type RefillBalance = Pick<BalanceView, 'status' | 'practice'>

/**
 * Whether practice money again can be asked for from this phone: a passkey
 * account whose practice money started, with grants on and a live practice
 * key here, and a balance that is not being withdrawn. The press makes no
 * key and asks for no approval. The server raises the account's newest live
 * granted key, which is not always this phone's, so a key here is where the
 * press is offered and not a promise that this phone signs the next tip.
 * Never for a wallet account, and never while the account's kind is not
 * known.
 */
export function refillApplies(
  balance: RefillBalance,
  passkey: boolean | null
): boolean {
  return (
    passkey === true &&
    balance.status !== 'closing' &&
    balance.practice?.started === true &&
    balance.practice.grantsOn &&
    balance.practice.keyHere
  )
}

/**
 * Whether the balance page offers it: the practice money left is below one
 * gift. This is when to offer, not what the grant gives: a grant adds a
 * whole gift to what is left, and a reader with a whole gift or more has no
 * need of one. With the gift's size not known here, only once the practice
 * money left cannot pay the usual tip.
 */
export function refillLow(
  balance: Pick<BalanceView, 'practiceLeft' | 'limits' | 'practice'>
): boolean {
  const left = balance.practiceLeft?.cents
  if (left === undefined) return false
  const giftCents = balance.practice?.giftCents
  if (giftCents !== undefined) return left < giftCents
  return left < (balance.limits?.defaultTip.cents ?? 1)
}

/**
 * What is drawn, with the server's own reading over the press's: a grant of
 * this reader that the server is sending or waits to see indexed
 * (`practice.grantWaiting`) is "on its way" here too, after a reload and on
 * another surface, so no press is offered that the server would only hold.
 */
export function refillShown(
  state: RefillState,
  grantWaiting: boolean
): RefillView {
  return grantWaiting && refillPressable(state)
    ? { button: null, line: REFILL_ON_ITS_WAY }
    : refillView(state)
}

/** How long a granted refill that the index already applied may take to
 * show in the balance before the press is offered again, ms. */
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
