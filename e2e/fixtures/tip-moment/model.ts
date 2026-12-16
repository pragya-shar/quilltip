import { writerShareCents } from '../../../convex/lib/authorEarnings'
import { formatMoney } from '../../../lib/payments/money'
import { STORY } from './content'

/** Who pays: Quilltip (a cold guest's testnet gift), a wallet, a balance. */
export type Payer = 'guest' | 'wallet' | 'balance'
export type Outcome = 'sent' | 'slow' | 'fail'
export const AMOUNTS = [1, 2, 5] as const
export type Dollars = (typeof AMOUNTS)[number]

/** The balance in the fixture, in cents. */
const AVAILABLE = 1840

/** The whole difference between the three payers, in words. */
export function payerWords(payer: Payer, dollars: Dollars) {
  if (payer === 'guest')
    return {
      label: `Send $${dollars} from Quilltip`,
      short: 'from Quilltip',
      note: 'Quilltip pays. No account.',
      from: 'Paid by Quilltip.',
    }
  if (payer === 'wallet')
    return {
      label: `Tip $${dollars} from wallet`,
      short: 'from wallet',
      note: 'One approval. No account.',
      from: 'Paid from your wallet.',
    }
  const left = formatMoney(AVAILABLE - dollars * 100, { converted: true })
  return {
    label: `Tip $${dollars}`,
    short: 'from your balance',
    note: `${formatMoney(AVAILABLE, { converted: true })} ready to tip.`,
    from: `Paid from your balance. ${left} left.`,
  }
}

export const TESTNET = 'Stellar testnet. No cash value.'

/** What the writer gets, by the server's own rule. */
export const writerGets = (dollars: Dollars) =>
  formatMoney(writerShareCents(dollars * 100))

export type Failure = { reason: string; next: string; switchTo?: Payer }

/** A confirmed refusal: what happened, what it cost, and one way on. */
export function failureOf(payer: Payer, dollars: Dollars, closed: boolean) {
  const failure: Failure =
    payer === 'guest'
      ? {
          reason: 'Today’s gifts are used up. Nothing was sent.',
          next: `Tip $${dollars} from wallet`,
          switchTo: 'wallet',
        }
      : payer === 'wallet'
        ? {
            reason: closed
              ? 'You closed your wallet. Nothing was sent.'
              : 'Stellar refused the tip. Your wallet was not charged.',
            next: closed ? 'Open wallet again' : `Try $${dollars} again`,
          }
        : {
            reason: `${STORY.firstName}’s tips are paused. You were not charged.`,
            next: `Try $${dollars} again`,
          }
  return failure
}

/** How long each answer takes here. Stand-ins: a balance tip is accepted at
 * once, a guest or wallet tip waits for one Stellar ledger (about 5 s). */
export const waitMs = (payer: Payer, outcome: Outcome) =>
  outcome === 'slow' ? 9000 : payer === 'balance' ? 650 : 4200
