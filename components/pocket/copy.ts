import type { ActivityStatus } from '@/system/components/ActivityRow'
import type { ActivityItem, BalanceView } from '@/lib/pocket/types'
import type { WaitingState } from '@/lib/pocket/waitingTip'
import { NOTHING_LEFT, ONLY_PRACTICE_LEFT } from '@/lib/pocket/withdrawAmount'

/**
 * The Pocket's words. Second person, plain, no jargon. One word for one
 * state: "On its way" means accepted and not yet arrived, "Arrived" means it
 * reached who it is paid to.
 * A tip that did not complete makes no claim about a charge or a refund
 * unless part of it was paid: a paid amount of $0.00 in a receipt can
 * stand for a part too small to show, or for one not recorded.
 */

/** A tip kept through a sign-out keeps no words of its own: this title, no
 * writer and no line. */
export const KEPT_TITLE = 'A tip from before you signed out'

/** A tip that is over, and nobody can tell whether it was sent: the same words
 * as the tip bar's (`TIP_LOST_WORDS` in system/money/tipNote.ts). */
export const LOST_TIP = 'We can’t tell whether this tip was sent.'

/** A press on "Send" that sent nothing. It names no other tip and no charge:
 * the list that it stands in has the reader's other tips. */
export const SEND_STOPPED = 'This press sent nothing.'

/** A money sheet with nobody signed in. It never says whether something was
 * sent: an earlier request of the same reader is not known to it. */
export const SIGNED_OUT_BALANCE =
  'You are signed out. Sign in to see your balance.'
export const SIGNED_OUT_EARNINGS =
  'You are signed out. Sign in to see your earnings.'
/** The sheet itself followed the request until this answer. */
export const SIGNED_OUT_CONFIRMED =
  'Stellar testnet confirmed it. Sign in to see your balance.'
/** Quilltip took the withdrawal of the earnings. */
export const SIGN_IN_FOR_WITHDRAWAL =
  'Sign in to see where this withdrawal stands.'

/** The earnings' button for the writer's own wallet withdrawal: it names
 * the money, apart from the balance's "Withdraw to your wallet". It opens
 * the Withdraw sheet, which reads the contract before any wallet step. */
export const EARNINGS_WITHDRAW_LABEL = 'Withdraw earnings'

/** The first line of that withdrawal's review in the Withdraw sheet. */
export const EARNINGS_WITHDRAW_LEAD = 'Withdraw your earnings to your wallet.'

/**
 * Why a withdrawal of earnings names XLM where "Your earnings" names
 * dollars: beside every XLM figure of that withdrawal.
 */
export const EARNINGS_PAID_IN_XLM =
  'Tips are counted in dollars when they arrive. You are paid in XLM, so the same tips can be worth more or less today.'

export type RowWords = {
  /** How the row draws (ActivityRow): sending, pending, done or failed. */
  status: ActivityStatus
  /** The short words on the row. Empty for a tip that simply arrived. */
  short: string
  /** The sentence on the receipt. */
  long: string
  /** A tip waiting for the reader's balance: its row states no amount and
   * no time, and the reader's receipt offers to add money. */
  waitingForBalance?: true
}

/** A reader's tip waiting for their balance: what happened, without the
 * call to add money, which only an account a wallet funds is given. */
export const SHORT_WHEN_PAID = 'Your balance was short when this was paid out.'

const paidInPart = (item: ActivityItem) => item.paid.cents > 0

/** Who a reader's tip is paid to, inside a sentence. */
export const paidTo = (item: Pick<ActivityItem, 'credit'>) =>
  item.credit ? 'Quilltip' : 'the writer'

/** On the receipt of a tip on a text that Quilltip put up itself. */
export const CREDIT_WORDS = {
  library:
    'This text is in the public domain. Tips go to Quilltip, not to the author.',
  sample: 'Tips go to Quilltip.',
} as const

const checks = (long: string): RowWords => ({
  status: 'sending',
  short: 'Checking your tip',
  long,
})
const waits = (long: string): RowWords => ({
  status: 'pending',
  short: 'Waiting for you',
  long,
})
const neverSent = (long: string): RowWords => ({
  status: 'failed',
  short: 'Not sent',
  long,
})

/**
 * A tip kept unsent (another sign-in, the same reader signed in again, or a
 * voucher stopped before it left), by what stands for it now
 * (`lib/pocket/waitingTip.ts`). All of its words are here. While something of
 * it is not known, they invite no press. "Not sent" stands only where no press
 * can have sent it, and says that it does not go out by itself. Nothing is
 * said about later: not that it can still be paid, and not that it was
 * cancelled.
 */
export const WAITING_TIP: Record<WaitingState, RowWords> = {
  send: waits('This tip only goes through if you press Send.'),
  again: waits('That press didn’t send your tip. Press Send to try again.'),
  asked: checks('You pressed Send. Wait for the result before trying again.'),
  reading: checks('We’re checking whether you can send this tip.'),
  closing: neverSent(
    'You’re withdrawing your testnet balance. This tip won’t be sent automatically.'
  ),
  none: neverSent(
    'You have no testnet balance for tips. This tip won’t be sent automatically.'
  ),
  low: neverSent(
    'Your testnet balance doesn’t cover this tip. It won’t be sent automatically.'
  ),
  over: neverSent(
    'You can’t send this tip now. It won’t be sent automatically.'
  ),
}

/** `waiting`: what stands for a tip kept unsent. Not given: it waits for its
 * reader's press, and no more is known here. */
export function rowWords(
  item: ActivityItem,
  waiting: WaitingState | null = null
): RowWords {
  const reader = item.role === 'reader'
  switch (item.status) {
    case 'sending':
      if (item.waiting) return WAITING_TIP[waiting ?? 'send']
      // Signed and sent, its answer lost: no promise about money either way.
      if (item.checking)
        return checks('Checking your tip. Nothing new is sent for it.')
      return {
        status: 'sending',
        short: 'Sending',
        long: 'Sending. Nothing is final until it is accepted.',
      }
    case 'sent':
      return item.lagging
        ? {
            status: 'pending',
            short: 'On its way, slower than usual',
            long: reader
              ? `It is taking longer than usual and does not show as paid out to ${paidTo(item)} yet.`
              : 'It is taking longer than usual and does not show as paid out to you yet.',
          }
        : {
            status: 'pending',
            short: 'On its way',
            long: reader
              ? `It is on its way to ${paidTo(item)}.`
              : 'It is on its way to your earnings.',
          }
    case 'on-chain':
      return {
        status: 'done',
        short: '',
        long: reader
          ? `It reached ${paidTo(item)}.`
          : 'Arrived in your earnings.',
      }
    case 'not-paid': {
      if (item.lost)
        return {
          status: 'failed',
          short: LOST_TIP,
          long: LOST_TIP,
        }
      // Only this press is known to have sent nothing.
      if (item.stopped)
        return { status: 'failed', short: 'Not sent', long: SEND_STOPPED }
      // It never left: the server closed its request, or never had it.
      if (item.notSent)
        return {
          status: 'failed',
          short: 'Not sent, not charged',
          long: 'Your earlier tip was not sent. You were not charged.',
        }
      const waiting = item.reason === 'shortfall'
      if (paidInPart(item))
        return waiting
          ? {
              status: 'pending',
              short: 'Paid in part, the rest is waiting',
              long: reader
                ? `Part of this tip reached ${paidTo(item)}. The rest waits on your balance: add money and it goes through.`
                : "Part of this tip arrived. The rest is waiting on the reader's balance.",
            }
          : {
              status: 'done',
              short: 'Paid in part',
              long: reader
                ? `Part of this tip reached ${paidTo(item)}. The rest did not go and is back in your balance.`
                : 'Part of this tip arrived. The rest did not complete.',
            }
      if (waiting)
        return {
          status: 'pending',
          // "On hold" is the internal name only; both sides read this.
          short: 'Waiting for balance',
          long: reader
            ? `${SHORT_WHEN_PAID} Add money and it goes through.`
            : "Waiting on the reader's balance.",
          waitingForBalance: true,
        }
      // No part shown as paid: none, or one too small to show. Neither
      // side is told what the reader was charged.
      return {
        status: 'failed',
        short: 'Did not complete',
        long: 'This tip did not complete.',
      }
    }
  }
}

/**
 * Why a thanks did not go, in plain words, from the server's refusal code
 * (`thanks.say`). A refusal no retry can change says what is so; anything
 * else says to try again.
 */
export function thanksNotSent(error: unknown): string {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code
  switch (code) {
    case 'THANKS_NOT_COUNTED':
      return 'This tip did not go through, so it cannot be thanked.'
    case 'THANKS_NOT_CURRENT':
      return 'This tip is from an earlier test period and cannot be thanked.'
    case 'THANKS_NOT_ALLOWED':
      return 'Only the writer who got this tip can thank it.'
    case 'NOT_SIGNED_IN':
      return 'Your thanks did not go. Sign in and try again.'
    default:
      return 'Your thanks did not go. Try again.'
  }
}

/** "3 tips", "1 tip": a count of tips says tips, never readers. */
export function tipsCount(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'tip' : 'tips'}`
}

/** "Just now", "4 min ago", "2 h ago", or a date. */
export function whenShort(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 45) return 'Just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Date(at).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
}

/** "just now", "2 minutes ago", "3 hours ago": how old figures are. */
export function ago(at: number, now: number): string {
  const m = Math.max(0, Math.round((now - at) / 60_000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`
  return `${whenLong(at)}`
}

/** "28 Nov 2026, 9:38 am", for a receipt. */
export function whenLong(at: number): string {
  return new Date(at).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
}

/** The public record of a settled tip, on the testnet explorer. */
export const recordHref = (hash: string) =>
  `https://stellar.expert/explorer/testnet/tx/${hash}`

/** The figure's label while a balance is being withdrawn: it cannot be
 * tipped, it comes back to the reader. `closingLabel` picks it. */
export const CLOSING_LABEL = 'Comes back to you'

/** The same figure when practice money is in it, which does not come back
 * (`practiceStaysBehind`): only where the money is. */
export const CLOSING_PRACTICE_LABEL = 'In your balance'

export type ClosingWords = {
  /** `day`: unlocks around a day; `soon`: that day has passed; `unlocked`;
   * `no-day`: no estimate. */
  form: 'day' | 'soon' | 'unlocked' | 'no-day'
  title: string
  body: string
}

const CANCELS = 'Adding money cancels the withdrawal.'

/** The control under an unlocked balance: it opens the balance withdraw
 * sheet. Never the writer's "Withdraw" of earnings. */
export const BALANCE_WITHDRAW_LABEL = 'Withdraw to your wallet'

/** The control under an unlocked balance with nothing of the reader's own
 * in it (only practice money, or nothing at all): the contract's withdraw
 * then sends nothing and ends the withdrawal. Same sheet. */
export const BALANCE_END_WITHDRAWAL_LABEL = 'End the withdrawal'

/** The quiet control under an open balance with money of the reader's
 * own: it opens the same sheet at its first step, the start of the
 * withdrawal (`Tab.withdraw_start`). Never the primary control. */
export const START_WITHDRAWAL_LABEL = 'Start a withdrawal'

/** In place of that control while a start this tab sent is not in the
 * balance read yet, and this page knows no answer from the network. No time
 * is named: how long the balance takes to follow is not known. */
export const START_SENT_NOTE =
  'You asked to start a withdrawal, and this page has no answer from Stellar testnet yet. If it went through, your balance will show it.'

/** The same, once Stellar testnet confirmed the start. */
export const START_CONFIRMED_NOTE =
  'Your withdrawal started on Stellar testnet. Your balance is updating.'

/** Its control: the same sheet, which follows the request already sent and
 * never asks the wallet again. */
export const START_SENT_LABEL = 'Check the withdrawal'

/** The start's own button in that sheet, after its review. */
export const START_WITHDRAWAL_CONFIRM = 'Start the withdrawal'

/**
 * What an unlocked balance has to withdraw, from its view: the reader's
 * own money (`own`); only practice money (`practice`); or nothing at all
 * (`nothing`). For the last two, withdrawing sends nothing and only ends
 * the withdrawal.
 */
export function unlockedLeft(
  balance: Pick<BalanceView, 'holds' | 'available' | 'exact' | 'practiceLeft'>
): 'own' | 'practice' | 'nothing' {
  const units = (value: string | undefined) => {
    try {
      return BigInt(value ?? '0') > BigInt(0)
    } catch {
      return false
    }
  }
  if (balance.holds === 'both') return 'own'
  if (balance.holds === 'practice')
    return (balance.practiceLeft?.cents ?? 0) > 0 ||
      (balance.available?.cents ?? 0) > 0 ||
      units(balance.exact?.available)
      ? 'practice'
      : 'nothing'
  if (balance.exact) return units(balance.exact.available) ? 'own' : 'nothing'
  return (balance.available?.cents ?? 0) > 0 ? 'own' : 'nothing'
}

/**
 * Whether practice money stays behind when the reader's own money is
 * withdrawn: the contract pays the balance less the practice money. Also
 * true when practice money started and the server does not say how much is
 * left, as on the review of Add money (`withdrawalReady`,
 * lib/addMoney/withdrawalReady.ts).
 */
export function practiceStaysBehind(
  balance: Pick<BalanceView, 'holds' | 'practice' | 'practiceLeft'>
): boolean {
  if (balance.holds !== 'own') return true
  return balance.practice?.started === true && !balance.practiceLeft
}

/** The label over a closing balance's figure, which is the whole balance. */
export const closingLabel = (
  balance: Pick<BalanceView, 'holds' | 'practice' | 'practiceLeft'>
): string =>
  practiceStaysBehind(balance) ? CLOSING_PRACTICE_LABEL : CLOSING_LABEL

/** Who this balance belongs to, for the words a closing balance gets. */
export type ClosingReader = {
  /** What an unlocked balance has to withdraw (`unlockedLeft`). */
  left?: 'own' | 'practice' | 'nothing'
  /** Practice money stays behind (`practiceStaysBehind`): the words then name the
   * money the reader added, never the whole balance. */
  practiceStays?: boolean
  /** The reader can add money now (`addMoneyWay` is `add`): only then do
   * the words say that adding money cancels the withdrawal. */
  canAdd?: boolean
  /** A passkey account: offered no wallet step, so no control is named. */
  passkey?: boolean
  /** Practice grants are on: only then is new practice money named. */
  grantsOn?: boolean
}

const ENDS_FOR_A_FEE =
  'Ending the withdrawal sends nothing to your wallet, and your wallet pays a Stellar testnet network fee.'

/**
 * A closing balance (#671): when it unlocks and what the reader can do.
 * The day is an estimate from Stellar testnet ledgers, so it says "around";
 * once that day has passed without the unlock it says "soon", never a date
 * in the past; with no estimate it says the 3 days the contract waits.
 * Nothing here names a control the balance does not offer: adding money
 * only for a reader who can add it, and no wallet step for a passkey
 * account. Once unlocked with nothing of the reader's own left, the
 * withdrawal can be ended: it sends nothing, and the wallet pays the fee.
 */
export function closingWords(
  closing: BalanceView['closing'],
  reader: ClosingReader = {}
): ClosingWords {
  const {
    left = 'own',
    practiceStays = false,
    canAdd = true,
    passkey = false,
    grantsOn = false,
  } = reader
  const cancels = canAdd ? ` ${CANCELS}` : ''
  if (closing?.ready)
    return {
      form: 'unlocked',
      title: 'Unlocked',
      body: passkey
        ? `Your balance has unlocked. Withdrawing or ending it is not offered for a passkey account here, so tipping stays paused.${cancels}`
        : left === 'practice'
          ? `${ONLY_PRACTICE_LEFT} ${ENDS_FOR_A_FEE} After that you can tip with your practice money again.${cancels}`
          : left === 'nothing'
            ? `${NOTHING_LEFT} ${ENDS_FOR_A_FEE}${
                canAdd
                  ? cancels
                  : grantsOn
                    ? ' Until it ends, no new practice money can reach your balance.'
                    : ''
              }`
            : `${practiceStays ? 'The money you added' : 'Your balance'} can now be withdrawn to your wallet. Tipping stays paused.${cancels}`,
    }
  if (closing?.overdue)
    return {
      form: 'soon',
      title: 'Unlocks soon',
      body: `Your balance is being withdrawn. The estimated day has passed. It unlocks as soon as Stellar testnet confirms the wait is over. Tipping is paused until the withdrawal ends.${cancels}`,
    }
  if (closing?.unlocksAround)
    return {
      form: 'day',
      title: `Unlocks around ${closing.unlocksAround}`,
      body: `Your balance is being withdrawn. The day is an estimate from Stellar testnet ledgers. Tipping is paused until the withdrawal ends.${cancels}`,
    }
  return {
    form: 'no-day',
    title: 'Unlocks about 3 days after the withdrawal started',
    body: `Your balance is being withdrawn. Tipping is paused until the withdrawal ends.${cancels}`,
  }
}
