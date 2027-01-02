import type { TipRefusal } from '@/system/money/tip'
import {
  CHARGE_NOT_CLAIMED,
  NOT_COMPLETED,
  TIP_LOST_WORDS,
  TIP_NOT_THROUGH_WORDS as NOT_THROUGH,
} from '@/system/money/tipNote'

/** What the bar does when the reader leaves a refusal: nothing more (the
 * usual bar returns), the add-money sheet, this page loaded again, or this
 * device's approval: set up, renewed after it ended, or renewed since the tip
 * is more than it has left (`limit`). */
export type RefusalWay = 'add-money' | 'set-up' | 'renew' | 'limit' | 'reload'

export type ReadRefusal = TipRefusal & { way?: RefusalWay }

type Facts = {
  /** "$1": the amount that was refused. */
  amount: string
  /** The writer's first name, as the bar says it. */
  writer: string
  /** Whether this reader can add money. */
  canAdd: boolean
  /** Whether this device's set-up is a sheet (a wallet account). */
  canSetUp: boolean
}

const KEEP_READING = 'Keep reading'
/** Said in the bar while an earlier tip for the same choice has no outcome
 * yet: after a press the server refused for it, and before any press. */
export const EARLIER_CHECKING = 'Checking your earlier tip for this.'
/** The same, while the request that holds the choice is one this page sent
 * itself: it is not an earlier tip. */
export const OWN_CHECKING = 'Checking your tip for this.'
/** A press that sent nothing, and nothing more is known: the same tip may have
 * gone out by another press meanwhile. So nothing is said about a charge, and
 * the reader is sent to the list of their tips, not to a second press. */
export const PRESS_SENT_NOTHING =
  'This press sent nothing. Check Balance for earlier tips.'
/** An earlier tip for the same choice was accepted or settled. */
export const EARLIER_SENT = 'Your earlier tip was sent.'
/** A tip pressed on an earlier load of the page never went: the server
 * closed it, and can take it no more (lib/payments/leftovers.ts). */
export const EARLIER_NOT_SENT =
  'Your earlier tip was not sent. You were not charged.'
/** A tip pressed on an earlier load of the page is over, and nobody can tell
 * whether it was sent. A "Tip" button stands beside it, so it never reads
 * "this tip" (`TIP_LOST_WORDS`): that is the one the reader would send now. */
export const EARLIER_LOST = 'We can’t tell whether your earlier tip was sent.'
/** An earlier tip for the same choice was closed and not accepted. Nothing
 * is said about a charge: the read gives no code that proves none, and part
 * of it may have been paid before it closed. */
export const EARLIER_FAILED = NOT_COMPLETED.earlier
/** The same for a request this page sent itself, ended after the bar's own
 * words for it had gone. No claim about a charge either. */
export const OWN_FAILED = NOT_COMPLETED.own
const ANOTHER = 'Choose another amount'
const SET_UP = 'Set it up'

/**
 * Why a tip was refused, by its code, and the one thing that helps. Only
 * for a confirmed refusal (`tipOutcome` says 'refused'), so most reasons
 * end "You were not charged.". A reason that the same press would meet
 * again gives the button other words (`leave`); every other one keeps Try
 * again. A code with no row here says the tip did not go through.
 *
 * An earlier tip can still have been paid when this press sent nothing.
 * Never promise otherwise or offer a retry in its place.
 */
export function refusalWords(code: string, facts: Facts): ReadRefusal {
  const { words, ...rest } = reasonFor(code, facts)
  if (EARLIER_OR_STOPPED.has(code) || CHARGE_NOT_CLAIMED.has(code))
    return { words, ...rest }
  return { words: `${words} You were not charged.`, ...rest }
}

/** An earlier tip, or a stop that tells us nothing about earlier tips. */
const EARLIER_OR_STOPPED = new Set([
  'NOT_SENT',
  'UNREACHABLE',
  'TAB_FIRST_TIP_HELD',
  'HOLD_LIVE',
  'TAB_TIP_PENDING',
  'EARLIER_TIP_SENT',
])

function reasonFor(
  code: string,
  { amount, writer, canAdd, canSetUp }: Facts
): ReadRefusal {
  switch (code) {
    case 'TAB_OVER_BALANCE':
    case 'TAB_OVER_GIFT':
      return {
        words: `Your balance does not cover ${amount}.`,
        ...(canAdd
          ? { leave: 'Add money', way: 'add-money' as const }
          : { leave: ANOTHER }),
      }
    case 'TAB_GIFT_TOPPING_UP':
      // The practice cents cover the tip, and its tokens, this key's
      // allowance or the balance do not. Nothing here knows that a grant,
      // another device or another day changes that, so none is promised.
      return {
        words: 'This tip can’t be sent with practice money right now.',
        leave: KEEP_READING,
      }
    case 'TAB_DAILY_LIMIT':
      return {
        words: 'You have reached today’s tipping limit.',
        leave: KEEP_READING,
      }
    case 'TAB_ABOVE_TIP_MAX':
      return { words: `${amount} is above your limit.`, leave: ANOTHER }
    // Above what is left of this device's approval, and not above what a tip
    // may be: a new approval sends this same amount.
    case 'TAB_OVER_KEY_LIMIT':
      return {
        words: `${amount} is above your limit.`,
        ...(canSetUp
          ? { leave: SET_UP, way: 'limit' as const }
          : { leave: ANOTHER }),
      }
    case 'TAB_BELOW_MINIMUM':
      return { words: `${amount} is too small to send.`, leave: ANOTHER }
    case 'TAB_RECEIPT_CAP':
    case 'TAB_KEY_EXPIRED':
    case 'TAB_KEY_UNKNOWN':
    case 'TAB_KEY_REVOKED':
    case 'TAB_KEY_UNPROTECTED':
    case 'TAB_PAIR_CLOSED':
    case 'STOPPED_key_missing':
    case 'STOPPED_key_unusable':
    case 'STOPPED_ledger_mismatch':
      return {
        words: 'This device needs to be set up to tip again.',
        ...(canSetUp
          ? {
              leave: SET_UP,
              way:
                code === 'TAB_KEY_EXPIRED'
                  ? ('renew' as const)
                  : ('set-up' as const),
            }
          : { leave: KEEP_READING }),
      }
    // The same selection on this page would name the wrong words again.
    case 'WORDS_CHANGED':
    // The server takes no tip from a page of this release any more.
    case 'TAB_PAGE_OLD':
      return {
        words: 'This page is out of date. Load it again to tip.',
        ...{ leave: 'Reload', way: 'reload' },
      }
    case 'TAB_NO_ACCOUNT':
    case 'TAB_CLOSED':
    case 'TAB_CLOSING':
      return { words: 'Your balance is closing.', leave: KEEP_READING }
    case 'TAB_READER_UNVERIFIED':
      return {
        words: 'Your account is not ready to tip yet.',
        leave: KEEP_READING,
      }
    case 'TAB_WRITER_UNVERIFIED':
    case 'TAB_ARTICLE_HAS_SPLITS':
    case 'TAB_ARTICLE_NOT_REGISTERED':
    case 'TAB_ARTICLE_UNKNOWN':
      return {
        words: `${writer} cannot take tips here right now.`,
        leave: KEEP_READING,
      }
    case 'TAB_SELF_TIP':
      return { words: 'This is your own article.', leave: KEEP_READING }
    case 'TAB_PRICE_UNAVAILABLE':
      return { words: 'There is no dollar price right now.' }
    case 'STOPPED_above_limit':
    case 'STOPPED_below_limit':
      return { words: 'The price moved before your tip was sent.' }
    // The account or wallet changed before the server could compare this
    // choice with a tip sent on another page. Never invite a repeat.
    case 'TAB_READER_CHANGED':
    case 'NOT_SENT':
    case 'UNREACHABLE':
      return { words: PRESS_SENT_NOTHING, leave: KEEP_READING }
    // A tip that was being checked, proved not sent by the server.
    case 'EXPIRED_CONFIRMED':
      return { words: 'Not sent.', again: 'Tip' }
    // One that nobody can tell the end of: a new press is a choice of its own.
    case 'OUTCOME_LOST':
      return { words: TIP_LOST_WORDS, again: 'Tip' }
    case 'TAB_PREPARE_EXPIRED':
    case 'TAB_PREPARE_NOT_FOUND':
    case 'TAB_STALE_PREPARE':
    case 'TAB_RETRY_EXHAUSTED':
      return { words: 'Your tip took too long to send.' }
    // A first tip Quilltip holds for this reader is still being accepted:
    // no other tip goes until it ends. The hold's own refusals (`HOLD_*`)
    // never reach the bar: each is answered by the press's usual send.
    case 'TAB_FIRST_TIP_HELD':
    case 'HOLD_LIVE':
      return {
        words: 'Your first tip is still on its way.',
        leave: KEEP_READING,
      }
    // The same choice and amount, sent before (here or on another device),
    // has no outcome yet: this press sent nothing, and the earlier tip is
    // the one being checked.
    case 'TAB_TIP_PENDING':
      return { words: EARLIER_CHECKING, leave: KEEP_READING }
    // The same, and this page has already told how that one ended.
    case 'EARLIER_TIP_SENT':
      return { words: EARLIER_SENT, leave: KEEP_READING }
    // A replay refused for a receipt accepted earlier that closed unpaid,
    // rejected or reset: final for the replay, and no charge claim.
    case 'TAB_NOT_ACCEPTED':
      return { words: NOT_COMPLETED.press }
    case 'TAB_RECONCILE_PENDING':
    case 'TAB_ACCEPTOR_UNAVAILABLE':
    case 'TAB_CHAIN_STATE_UNKNOWN':
    case 'TAB_NOT_READY':
      return { words: 'Tipping is busy right now.' }
    default:
      return { words: NOT_THROUGH }
  }
}
