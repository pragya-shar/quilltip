/**
 * The balance fixture's money: the money layer's own fake scenarios
 * (`lib/payments/fake.ts`, `fakePayments`) and its own money writers
 * (`lib/payments/money.ts`), so the fixture says exactly what the layer
 * says and cannot drift from it. Extras the fake does not have:
 * - `none`: signed in, the server confirmed no balance (an exact $0.00);
 * - `awkward`: a large converted balance and a share with five decimals;
 * - `dust`: held tokens worth less than a cent;
 * - `no-price`: the balance is read but no price is known;
 * - `practice`, `practice-spent`, `practice-and-own`: practice money from
 *   Quilltip, as the server sends it, through the money layer's own view
 *   (./practiceSessions);
 * - `writer-zero`: a writer with earnings and no balance to tip with;
 * - `first-tip`: a writer whose first tip is on its way, with nothing
 *   arrived, who sent tips too and has no balance left to tip with;
 * - `closing`, `closing-overdue`, `closing-ready`, `closing-no-day`: a
 *   balance being withdrawn, as the server sends it, through the money
 *   layer's own view (./closingSessions): a day, "soon", unlocked, and an
 *   older deployment's answer with no unlock ledger;
 *   `closing-ready-both`: unlocked, with practice money in it too;
 *   `closing-ready-practice` and `closing-ready-empty`: unlocked, with
 *   only practice money left, and with nothing left;
 *   `closing-ready-practice-spent`: nothing left for a practice reader.
 *
 * `role` shows one side only, as the fake's own option does.
 */
import {
  FAKE_SCENARIOS,
  fakePayments,
  type FakeRole,
} from '../../../lib/payments/fake'
import {
  convertedMoney,
  formatMoney,
  formatTokenAmount,
  money,
} from '../../../lib/payments/money'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
  EarningsView,
} from '../../../lib/payments/types'
import { notSentItemOf } from '../../../lib/payments/views'
import {
  practiceAndOwnSession,
  practiceSession,
  practiceSpentSession,
  practiceView,
} from './practiceSessions'
import { closingView } from './closingSessions'

const EXTRAS = [
  'none',
  'awkward',
  'dust',
  'no-price',
  'practice',
  'practice-spent',
  'practice-and-own',
  'writer-zero',
  'first-tip',
  'closing',
  'closing-overdue',
  'closing-ready',
  'closing-no-day',
  'closing-ready-both',
  'closing-ready-practice',
  'closing-ready-empty',
  'closing-ready-practice-spent',
] as const
/** The fake's scenarios that render a signed-in balance, then the extras. */
export const SCENARIOS = [
  ...FAKE_SCENARIOS.filter((name) => !name.startsWith('signed-out')),
  ...EXTRAS,
] as const
export type Scenario = (typeof SCENARIOS)[number]
export type Role = FakeRole

export type FixtureViews = {
  balance: BalanceView
  earnings: EarningsView
  reader: ActivityView
  writer: ActivityView
}

/** The money layer's exact text and token formatter, for `format`. */
export const exactCents = (cents: number) => formatMoney(cents)
export const tokenAmount = formatTokenAmount

const PRICE_CENTS_PER_XLM = 12.7328
const baseUnits = (cents: number) =>
  String(Math.floor((cents * 10_000_000) / PRICE_CENTS_PER_XLM))

function fromFake(
  name: (typeof FAKE_SCENARIOS)[number],
  now: number,
  role: Role
): FixtureViews {
  const v = fakePayments(name, { now, role })
  return {
    balance: v.balance,
    earnings: v.earnings,
    reader: v.readerActivity,
    writer: v.writerActivity,
  }
}

export function scenario(
  name: Scenario,
  now: number,
  role: Role = 'both'
): FixtureViews {
  switch (name) {
    case 'none':
    case 'writer-zero':
    case 'first-tip': {
      const v = fromFake(
        name === 'none' ? 'empty' : name === 'first-tip' ? 'sent' : 'ready',
        now,
        role
      )
      return {
        ...v,
        balance: {
          ...v.balance,
          status: 'none',
          // No balance is held: an exact zero, not a conversion.
          available: money(0),
          pending: money(0),
          exact: null,
          price: null,
          deviceReady: false,
          device: 'needs-setup',
          limits: null,
          amounts: [],
          noAmountReason: null,
        },
      }
    }
    case 'awkward': {
      // A large converted balance, and a writer's share with five decimals
      // (a 5¢ tip, a 4.875¢ share).
      const v = fromFake('ready', now, role)
      const tip = (i: ActivityItem): ActivityItem => ({
        ...i,
        amount: money(5),
        net: money(4.875),
        paid: money(5),
        paidNet: money(4.875),
        fee: money(0.125),
        unpaid: money(0),
        unpaidNet: money(0),
      })
      return {
        ...v,
        balance: {
          ...v.balance,
          available: convertedMoney(123_456),
          exact: { token: 'XLM', available: baseUnits(123_456) },
        },
        reader: { ...v.reader, items: v.reader.items.slice(0, 1).map(tip) },
        writer: { ...v.writer, items: v.writer.items.slice(0, 1).map(tip) },
      }
    }
    case 'dust': {
      // Held tokens worth less than a cent: the converted figure reads
      // "$0.00"; the exact token amount is one tap away.
      const v = fromFake('empty', now, role)
      return {
        ...v,
        balance: {
          ...v.balance,
          available: convertedMoney(0.0004),
          exact: { token: 'XLM', available: '3' },
          amounts: [],
          noAmountReason: 'balance',
        },
      }
    }
    case 'no-price': {
      // The balance is read, no price is known: no dollar value, the exact
      // token amount, no amount to tip with (as `balanceViewOf` writes it).
      const v = fromFake('ready', now, role)
      return {
        ...v,
        balance: {
          ...v.balance,
          available: null,
          price: null,
          limits: null,
          amounts: [],
          noAmountReason: 'price',
        },
      }
    }
    case 'practice':
    case 'practice-spent':
    case 'practice-and-own': {
      // A reader's own tips and nothing earned: a newcomer.
      const v = fromFake('ready', now, 'reader')
      const s =
        name === 'practice'
          ? practiceSession(now)
          : name === 'practice-spent'
            ? practiceSpentSession(now)
            : practiceAndOwnSession(now)
      return { ...v, balance: practiceView(s, now) }
    }
    case 'closing':
    case 'closing-overdue':
    case 'closing-ready':
    case 'closing-no-day':
    case 'closing-ready-both':
    case 'closing-ready-practice':
    case 'closing-ready-empty':
    case 'closing-ready-practice-spent': {
      // A reader's own money being withdrawn, nothing earned.
      const v = fromFake('ready', now, 'reader')
      return { ...v, balance: closingView(name, now) }
    }
    default:
      return fromFake(name, now, role)
  }
}

/**
 * One tip of this many cents that arrived, on each side: sent by the reader,
 * and to the writer, whose earnings are its share and nothing else.
 */
export function oneTip(v: FixtureViews, cents: number): FixtureViews {
  const share = Math.round(cents * 975) / 1000
  const tip = (i: ActivityItem): ActivityItem => ({
    ...i,
    amount: money(cents),
    net: money(share),
    paid: money(cents),
    paidNet: money(share),
    fee: money(Math.round(cents * 25) / 1000),
    exact: { token: 'XLM', gross: baseUnits(cents), net: baseUnits(share) },
  })
  return {
    ...v,
    earnings: {
      ...v.earnings,
      available: money(share),
      total: money(share),
      exact: { token: 'XLM', available: baseUnits(share), collected: '0' },
    },
    reader: { ...v.reader, items: v.reader.items.slice(0, 1).map(tip) },
    writer: { ...v.writer, items: v.writer.items.slice(0, 1).map(tip) },
  }
}

/**
 * One 10¢ tip of the reader's as the server lists it, arrived (with its
 * public record) or sent. For up to an hour after it settles, a confirmed
 * payment shows as sent until its index evidence is there, so the same tip
 * can move both ways.
 */
export function liveTip(
  now: number,
  status: 'on-chain' | 'sent'
): ActivityItem {
  const views = fakePayments(status === 'on-chain' ? 'ready' : 'sent', { now })
  const tip = views.readerActivity.items[0]!
  return { ...tip, id: 'reader-live', requestId: 'request-live', at: now }
}

/**
 * A $1 tip that was under way when its page was left, and that the server
 * has said was never accepted: the row the money layer itself makes of it.
 */
export function notSentTip(now: number): ActivityItem {
  return notSentItemOf({
    requestId: 'request-not-sent',
    userId: 'person1',
    articleId: 'article-not-sent',
    passage: {
      text: 'She wrote the price of flour beside the price of rain.',
      startOffset: 0,
      endOffset: 54,
    },
    amountCents: 100,
    estimate: baseUnits(100),
    createdAt: now - 60_000,
    load: 'an-earlier-load',
    meta: {
      articleTitle: 'The ledger my grandmother kept',
      writerName: 'Wen Hsu',
      href: '/wen/the-ledger',
    },
  })
}

/** A 25¢ tip sent from another page or device, as the server lists it. */
export function elsewhereTip(now: number): ActivityItem {
  const sent = fakePayments('sent', { now }).readerActivity.items[0]!
  return {
    ...sent,
    id: 'reader-elsewhere',
    requestId: 'request-elsewhere',
    amount: money(25),
    net: money(24.375),
    fee: money(0.625),
    unpaid: money(25),
    unpaidNet: money(24.375),
    exact: { token: 'XLM', gross: baseUnits(25), net: baseUnits(24.375) },
    at: now,
  }
}
