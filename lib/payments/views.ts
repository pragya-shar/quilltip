/**
 * Pure mappers from the reactive Convex reads (`balance.session`,
 * `activity.mine`, `earnings.mine`) and this browser's outbox to the view
 * models the screens render. Reconciliation rule: an outbox entry counts
 * against the balance and shows as "Sending" only until the same snapshot of
 * `balance.session` lists its `requestId` as accepted; from then on the
 * server's figures alone hold it. So a tip is never counted twice, and never
 * missing, at any moment.
 */
import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/convex/_generated/api'
import type { MoneyMoves } from '@/lib/pocket/moves'
import type { OwnRow } from './earlierEnds'
import { withdrawUnlock } from './format'
import { baseUnitsToCents, convertedMoney, money, tipAmount } from './money'
import { NO_ANSWER_MS, OUTBOX_TTL_MS, idsOf, type OutboxEntry } from './outbox'
import { acceptsTabTipsAt } from './tab-state'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
  EarningsView,
  Money,
} from './types'

export type SessionRead = FunctionReturnType<typeof api.balance.session>
export type ActivityEntry = FunctionReturnType<
  typeof api.activity.mine
>['page'][number]
export type EarningsRead = FunctionReturnType<typeof api.earnings.mine>
/** Public tip terms for a signed-out visitor (`balance.publicTipTerms`). */
export type PublicTerms = FunctionReturnType<typeof api.balance.publicTipTerms>

/** The amounts a signed-out visitor's button offers: the cap and minimum
 * only, never a balance or a daily remainder. */
export function publicChoices(terms: PublicTerms | undefined): number[] {
  if (!terms) return []
  return tipChoices({
    minCents: terms.minTipCents ?? 1,
    perTipCents: Math.min(terms.perTipCents, terms.quickTipMaxCents),
    dailyLeftCents: Number.POSITIVE_INFINITY,
    spendableCents: Number.POSITIVE_INFINITY,
  }).amounts
}

/** Pending tips older than this read as taking longer than usual. */
export const LAG_NOTICE_MS = 5 * 60 * 1000

/**
 * The one ladder of tip amounts, in cents. The control offers the amounts
 * of this ladder that fit every bound at that moment (the minimum tip, the
 * per-tip cap, what is left of today's limit, and the spendable balance):
 * the largest `MAX_CHOICES` that fit, ascending. A raw ceiling (such as
 * 63 cents) is never an amount. The default is $1 when it fits, otherwise
 * the smallest amount offered; a reader's choice is never raised.
 */
export const TIP_LADDER = [10, 25, 50, 100, 200, 300, 500] as const
export const MAX_CHOICES = 4
export const DEFAULT_CHOICE_CENTS = 100

/** Why no amount of the ladder fits (`price`: no price to convert with). */
export type NoAmountReason = 'cap' | 'daily' | 'balance' | 'price'

export function tipChoices(bounds: {
  minCents: number
  perTipCents: number
  dailyLeftCents: number
  spendableCents: number
}): { amounts: number[]; reason: NoAmountReason | null } {
  const capped = TIP_LADDER.filter(
    (c) => c >= bounds.minCents && c <= bounds.perTipCents
  )
  if (capped.length === 0) return { amounts: [], reason: 'cap' }
  const today = capped.filter((c) => c <= bounds.dailyLeftCents)
  if (today.length === 0) return { amounts: [], reason: 'daily' }
  const fits = today.filter((c) => c <= bounds.spendableCents)
  if (fits.length === 0) return { amounts: [], reason: 'balance' }
  return { amounts: fits.slice(-MAX_CHOICES), reason: null }
}

/** $1 when offered, else the smallest offered amount, else none. */
export function defaultChoice(amounts: readonly number[]): number | null {
  if (amounts.includes(DEFAULT_CHOICE_CENTS)) return DEFAULT_CHOICE_CENTS
  return amounts[0] ?? null
}

/**
 * The amount a press made earlier may send now: exactly the cents on the
 * button when it was pressed, if the reader's ladder offers them, else
 * nothing. A press never sends another amount, lower or higher. The one
 * rule for every early press: the engine's queued taps and the tip bar's
 * own hand-off both call it.
 */
export function sendablePressedAmount(
  pressedCents: number,
  offered: readonly number[] | null | undefined
): number | null {
  if (!Number.isFinite(pressedCents) || pressedCents <= 0) return null
  return (offered ?? []).includes(pressedCents) ? pressedCents : null
}

/**
 * The amount the button states and sends: the reader's choice while it is
 * offered, else the largest offered amount not above it, else none. Never
 * above the choice.
 */
export function effectiveChoice(
  chosen: number | null,
  amounts: readonly number[]
): number | null {
  if (chosen === null) return defaultChoice(amounts)
  if (amounts.includes(chosen)) return chosen
  const below = amounts.filter((c) => c <= chosen)
  return below.length ? below[below.length - 1]! : null
}

/**
 * Why the tip control cannot send, given the amount it would send (null
 * when none fits), the amounts offered and the balance's own reason:
 * the balance's reason when it has one (`price`, `cap`, `daily`,
 * `balance`), else `choose` when amounts are offered but none is chosen.
 */
export function tipBlocked(
  cents: number | null,
  offered: readonly number[],
  reason: NoAmountReason | null
): NoAmountReason | 'choose' | null {
  if (cents !== null) return null
  return reason ?? (offered.length ? 'choose' : null)
}

/**
 * A tip intent carried through sign-in: its `amount` is a ceiling. Against
 * the reader's own ladder it is never raised: the amount if offered, else
 * the largest offered amount below it, else none. (`setAmount` applies the
 * same rule, so a surface can pass the intent's amount to it.)
 */
export function clampIntent(
  ceilingCents: number,
  amounts: readonly number[]
): number | null {
  return effectiveChoice(ceilingCents, amounts)
}

export type DeviceState = BalanceView['device']

/** Entries of the outbox that the session does not list as accepted yet. */
export function unansweredEntries(
  outbox: OutboxEntry[],
  session: SessionRead | undefined
): OutboxEntry[] {
  const accepted = new Set(session?.recentRequestIds ?? [])
  // Under any id it has had: a tip prepared again can be accepted under its
  // first one.
  return outbox.filter((e) => !idsOf(e).some((id) => accepted.has(id)))
}

/**
 * Practice money as this phone can act on it. The server does not know which
 * phone asks, so it can offer more in two ways at once. The one that raises
 * a key is an offer here only when that key is the one this browser holds
 * (id 0 is a key too): on any other phone the money could land and not be
 * tippable there. Every other phone takes the one that comes with a new key,
 * and so does this one while its own key is full. Neither while this
 * browser's keys are not read: a key it holds would be replaced for nothing.
 */
function practiceOf(
  session: NonNullable<SessionRead>,
  phone: {
    practiceKeyHere?: boolean
    practiceKeyId?: number
    practiceKeyMissing?: boolean
  }
): NonNullable<BalanceView['practice']> {
  const {
    started,
    grantsOn,
    grantWaiting,
    refillKeyId,
    refillFor,
    refillNew,
    first,
    opening: accountOpening,
  } = session.practice
  const open = session.status === 'open'
  // Sent to an account that is not open yet: the money is at its address, and
  // can be used once the account opens. Until then it is on its way.
  const opening =
    started && session.status === 'none' && session.accountAddress === null
  const keyHere = open && phone.practiceKeyHere === true
  const keyId = keyHere ? phone.practiceKeyId : undefined
  const offer =
    keyId !== undefined && keyId === refillKeyId && refillFor !== undefined
      ? { refillFor }
      : refillNew &&
          (keyId !== undefined ||
            (open && !keyHere && phone.practiceKeyMissing === true))
        ? { refillNew }
        : null
  return {
    started,
    keyHere,
    grantsOn,
    grantWaiting: grantWaiting || opening,
    ...(accountOpening ? { opening: accountOpening } : {}),
    ...offer,
    ...(first
      ? {
          first,
          ...(session.accountAddress === null
            ? { unopened: true as const }
            : {}),
        }
      : {}),
  }
}

/**
 * Per article, the reader's tips with no outcome yet, one entry per tip: an
 * outbox entry the server does not list as accepted, with no end reported
 * for any of its ids, and not waiting for its reader's press. Each entry
 * holds that tip's ids (its first, the ids between, its current one), so a
 * surface can drop its own control's tip by any id and count the rest.
 */
export function pendingByArticle(
  entries: OutboxEntry[],
  acceptedIds: readonly string[],
  ended: (requestId: string) => boolean,
  recovered: readonly {
    articleId: string
    requestId: string
    state: string
  }[] = []
): Record<string, string[][]> {
  const accepted = new Set(acceptedIds)
  const out: Record<string, string[][]> = {}
  for (const entry of entries) {
    if (entry.waiting) continue
    const ids = idsOf(entry)
    if (ids.some((id) => accepted.has(id) || ended(id))) continue
    ;(out[entry.articleId] ??= []).push(ids)
  }
  for (const { articleId, requestId, state } of recovered) {
    if (state !== 'pending' && state !== 'uncertain') continue
    const list = (out[articleId] ??= [])
    if (!list.some((ids) => ids.includes(requestId))) list.push([requestId])
  }
  return out
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

export function balanceViewOf(input: {
  authLoading: boolean
  signedIn: boolean
  session: SessionRead | undefined
  outbox: OutboxEntry[]
  device: DeviceState
  /** The device state in detail, for the tip button's words. */
  deviceKind?: BalanceView['deviceKind']
  /** Whether this browser has a lock across tabs (`crossTabLocksSupported`). */
  locks?: boolean
  online: boolean
  now: number
  /** When the figures were last known current (`useAsOf`). */
  asOf?: number | null
  /**
   * While tips are paused because the session's price is too far from the
   * one this device remembers (lib/payments/signBounds.ts): that remembered
   * price. The figures are converted at it, never at a price this device
   * refuses to sign at.
   */
  pausedPriceUsd?: number | null
  pricePausedUntil?: number | null
  practiceKeyHere?: boolean
  /** The practice key this browser holds, while `practiceKeyHere`. */
  practiceKeyId?: number
  /** This browser's keys were read against the ledger, none of them is a
   * working practice key, and it says it can make one. */
  practiceKeyMissing?: boolean
  /** The other devices' live keys; none given while not known. */
  otherKeys?: BalanceView['otherKeys']
}): BalanceView {
  const { session } = input
  const base: BalanceView = {
    status: 'loading',
    available: null,
    pending: null,
    deviceReady: false,
    device: input.device,
    deviceKind: input.deviceKind ?? null,
    deviceCause:
      input.deviceKind === 'storage-unavailable'
        ? input.locks === false
          ? 'no-lock'
          : 'no-storage'
        : null,
    limits: null,
    amounts: [],
    noAmountReason: null,
    // `accepting`: tab tips are accepted now, by this clock
    // (`acceptsTabTipsAt`); `enabled` alone says whether settlement runs.
    settlement: session?.settlement
      ? {
          ...session.settlement,
          accepting: acceptsTabTipsAt(session.settlement, input.now),
        }
      : {
          enabled: false,
          expectedWithinMs: LAG_NOTICE_MS,
        },
    online: input.online,
    network: 'testnet',
    exact: null,
    asOf: null,
    price: null,
  }
  if (input.authLoading) return base
  if (!input.signedIn || session === null)
    return { ...base, status: 'signed-out' }
  if (session === undefined) return base
  base.practice = session.practice ? practiceOf(session, input) : null
  // Only when it is there: an open balance keeps the view it had.
  if (session.backupClosed) base.backupClosed = session.backupClosed
  // The price the conversion uses, the same one the server's figure used.
  // Floored to four decimals of a dollar, as every conversion is.
  const server =
    session.prices[0] &&
    session.prices[0].usd > 0 &&
    Number.isFinite(session.prices[0].usd)
      ? session.prices[0]
      : null
  // Paused: the last price this device accepts, not the session's; with
  // none remembered, no dollar figure at all, never one at a price this
  // device refuses to sign at.
  const paused = session.status === 'open' && !!input.pricePausedUntil
  const read =
    server && input.pausedPriceUsd
      ? { ...server, usd: input.pausedPriceUsd }
      : paused
        ? null
        : server
  const priceView = read
    ? {
        perToken: money(Math.floor(read.usd * 10_000 + 1e-6) / 100),
        asOf: read.at,
      }
    : null
  // The server answered: no balance yet is a real zero.
  if (session.status === 'none')
    return {
      ...base,
      status: 'none',
      // No balance is held: an exact zero, not a conversion.
      available: money(0),
      pending: money(0),
      exact: null,
      asOf: input.asOf ?? null,
      price: null,
      // Practice money started (a grant was sent) but no balance yet: still
      // a reader of practice money, never of a wallet's.
      holds: session.practice?.started === true ? 'practice' : null,
      practiceLeft: null,
    }

  const price = read?.usd ?? 0
  // A tip waiting for its reader was never sent: it is not taken off.
  const sending = unansweredEntries(input.outbox, session).filter(
    (e) => !e.waiting
  )
  const reserved = sending.reduce(
    (sum, e) => sum + BigInt(e.estimate),
    BigInt(0)
  )
  const sendingCents = sending.reduce((sum, e) => sum + e.amountCents, 0)
  const serverAvailable = BigInt(session.tokens[0]?.available ?? '0')
  // The two pots the server keeps apart: practice money from Quilltip,
  // counted in cents once a grant is, and the reader's own money. A
  // session without pots is own money only.
  const pots = session.tokens[0]?.pots
  const practiceCents =
    pots && pots.gift.converted === false ? pots.gift.availableCents : null
  const practiceReader =
    practiceCents !== null || session.practice?.started === true
  const units = (n: string | undefined) => {
    const v = BigInt(n ?? '0')
    return v > BigInt(0) ? v : BigInt(0)
  }
  const ownUnits =
    practiceReader && pots ? units(pots.own.available) : serverAvailable
  const giftHeld =
    practiceCents !== null
      ? practiceCents > 0
      : !!pots && units(pots.gift.available) > BigInt(0)
  // Own money worth less than a cent at the session's price (a few base
  // units) does not make a practice reader hold money of their own.
  const ownCounts = server
    ? baseUnitsToCents(ownUnits, server.usd) >= 1
    : ownUnits > BigInt(0)
  const holds: BalanceView['holds'] = !practiceReader
    ? 'own'
    : ownCounts
      ? giftHeld
        ? 'both'
        : 'own'
      : 'practice'
  // Practice money counted in cents is the figure itself, exact.
  const exactPractice = holds === 'practice' && practiceCents !== null
  // The tokens behind a converted figure: the reader's own money, and a gift
  // not counted in cents. A gift counted in cents never shows its tokens,
  // whatever the price did to them.
  const tokenUnits =
    practiceReader && pots
      ? ownUnits +
        (practiceCents === null ? units(pots.gift.available) : BigInt(0))
      : serverAvailable
  const left = tokenUnits - (exactPractice ? BigInt(0) : reserved)
  const tokenCents = baseUnitsToCents(
    left > BigInt(0) ? left : BigInt(0),
    price
  )
  // Tips still sending here come out of the practice money when the reader
  // holds nothing else.
  const practiceLeftCents =
    practiceCents === null
      ? null
      : exactPractice
        ? Math.max(0, practiceCents - sendingCents)
        : practiceCents
  // This device's own accepted tips can be listed twice.
  const [tipId, another] = new Set(session.recentRequestIds)
  const giftCents = session.practice?.giftCents
  const onlyTip =
    exactPractice &&
    giftCents &&
    tipId &&
    !another &&
    unansweredEntries(input.outbox, session).length === 0
      ? { requestId: tipId, gift: money(giftCents) }
      : null
  const availableCents = exactPractice
    ? practiceLeftCents!
    : tokenCents + (holds === 'both' ? (practiceLeftCents ?? 0) : 0)

  const l = session.limits
  let limits: BalanceView['limits'] = null
  let amounts: Money[] = []
  let noAmountReason: NoAmountReason | null = null
  if (l) {
    const usedToday =
      (l.acceptedDay === utcDay(input.now) ? l.acceptedTodayCents : 0) +
      sendingCents
    const dailyLeft = Math.max(0, l.dailyCents - usedToday)
    limits = {
      perTip: money(l.perTipCents),
      dailyLeft: money(dailyLeft),
      minTip: money(l.minTipCents ?? 1),
      defaultTip: money(l.defaultTipCents),
    }
    const choices = tipChoices({
      minCents: l.minTipCents ?? 1,
      perTipCents: l.perTipCents,
      dailyLeftCents: dailyLeft,
      spendableCents: availableCents,
    })
    amounts = choices.amounts.map(tipAmount)
    noAmountReason = choices.reason
  }
  // No price: no dollar figure, so no amount is known to fit. The server
  // sends no limits then either, so this is decided outside them. It sends
  // none for a price too old for a tip, too: the balance still reads as
  // about so much, and the tip button would say nothing about why.
  if (!read || !l) {
    amounts = []
    noAmountReason = 'price'
  }
  return {
    ...base,
    status: session.status === 'closing' ? 'closing' : 'ready',
    ...(session.status === 'open' && {
      pricePausedUntil: input.pricePausedUntil ?? null,
      ...(input.otherKeys && { otherKeys: input.otherKeys }),
    }),
    // When a closing balance unlocks, by the one rule the legacy tab page
    // used; only on a closing view, so every other view is unchanged. An
    // answer without the unlock ledger (an older deployment) gives no
    // estimate rather than a wrong one.
    ...(session.status === 'closing' && {
      closing: closingOf(
        session.withdrawUnlockLedger ?? null,
        session.ledger,
        input.now
      ),
    }),
    // Converted from the token at today's price: an estimate. With no price
    // there is no dollar figure, never "≈ $0.00": `exact` holds the amount.
    // An empty balance is an exact zero, never "≈ $0.00". Practice money
    // counted in cents is exact at any price, with no token amount.
    available: exactPractice
      ? money(availableCents)
      : read
        ? left > BigInt(0) || availableCents > 0
          ? convertedMoney(availableCents)
          : money(0)
        : null,
    // One token amount for one kind of money: none for practice money in
    // cents, and none for a figure that is part cents, part tokens.
    exact:
      exactPractice || holds === 'both'
        ? null
        : {
            token: 'XLM',
            available: (left > BigInt(0) ? left : BigInt(0)).toString(),
          },
    holds,
    practiceLeft: practiceLeftCents === null ? null : money(practiceLeftCents),
    ...(onlyTip && { onlyTip }),
    asOf: input.asOf ?? null,
    price: priceView,
    pending: money(session.pendingCents + sendingCents),
    deviceReady: input.device === 'ready',
    limits,
    amounts,
    noAmountReason,
  }
}

function closingOf(
  unlockLedger: number | null,
  clock: { sequence: number; closedAt: number } | null,
  now: number
): NonNullable<BalanceView['closing']> {
  const u = withdrawUnlock({ unlockLedger, clock, now })
  return {
    ready: u.ready,
    overdue: u.overdue,
    unlocksAt: u.unlocksAt?.getTime() ?? null,
    unlocksAround: u.unlocksAround,
  }
}

function articleHref(entry: ActivityEntry): string | null {
  return entry.article.authorUsername && entry.article.slug
    ? `/${entry.article.authorUsername}/${entry.article.slug}`
    : null
}

export function activityItemOf(
  entry: ActivityEntry,
  now: number,
  lagMs: number = LAG_NOTICE_MS
): ActivityItem {
  const status =
    entry.state === 'accepted'
      ? 'sent'
      : entry.state === 'on-chain'
        ? 'on-chain'
        : 'not-paid'
  return {
    id: entry.id,
    // Keep reader references out of writer views during a rolling upgrade.
    requestId: entry.role === 'reader' ? entry.requestId : null,
    role: entry.role,
    counterparty: entry.counterparty,
    ...(entry.credit ? { credit: entry.credit } : {}),
    article: {
      id: entry.article.id,
      title: entry.article.title,
      href: articleHref(entry),
    },
    passage: entry.passage,
    ...(entry.passageWhole ? { passageWhole: entry.passageWhole } : {}),
    amount: money(entry.amountCents),
    net: money(entry.netCents),
    paid: money(entry.paidCents),
    paidNet: money(entry.paidNetCents),
    fee: money(entry.feeCents),
    unpaid: money(entry.unpaidCents),
    unpaidNet: money(entry.unpaidNetCents),
    status,
    reason: entry.notPaidReason,
    at: entry.at,
    lagging: status === 'sent' && now - entry.at > lagMs,
    txHash: entry.role === 'reader' ? entry.txHash : null,
    exact: entry.baseUnits,
  }
}

/** When a waiting tip is late. The queue sends none older than
 * `OUTBOX_TTL_MS`, and `now` here can be 30 s old (`CLOCK_MS`,
 * PaymentsEngine.tsx): the last press offered must still be in time. */
export const WAITING_LATE_MS = OUTBOX_TTL_MS - 30_000

/** A tip of this browser the server has not answered yet. */
export function sendingItemOf(entry: OutboxEntry, now = 0): ActivityItem {
  const { credit } = entry.meta
  const kept = !entry.meta.articleTitle && !entry.meta.writerName
  return {
    id: `sending:${entry.requestId}`,
    requestId: entry.requestId,
    role: 'reader',
    // A tip kept through a sign-out keeps no words of its own: a plain
    // title, and no writer.
    counterparty: {
      name: credit ? 'Quilltip' : entry.meta.writerName,
      username: null,
    },
    ...(credit ? { credit } : {}),
    article: {
      id: entry.articleId,
      title: entry.meta.articleTitle,
      href: entry.meta.href,
    },
    passage: entry.passage?.text ?? null,
    amount: money(entry.amountCents),
    // Net and fee are unknown until the server accepts and prices the tip.
    net: null,
    paid: money(0),
    paidNet: money(0),
    fee: null,
    unpaid: money(entry.amountCents),
    unpaidNet: null,
    status: 'sending',
    reason: null,
    at: entry.createdAt,
    lagging: false,
    ...(entry.waiting ? { waiting: true as const } : {}),
    ...(entry.waiting && now - entry.createdAt > WAITING_LATE_MS
      ? { late: true as const }
      : {}),
    ...(kept ? { kept: true as const } : {}),
    // Being checked: a signed tip with no answer after NO_ANSWER_MS, and any
    // tip of another page load, which nobody sends any more.
    ...(entry.leftover ||
    (!entry.waiting && entry.submit && now - entry.createdAt > NO_ANSWER_MS)
      ? { checking: true as const }
      : {}),
    txHash: null,
    exact: null,
  }
}

/** A tip that is over and that no server lists, by how it ended (`OwnRow`,
 * ./earlierEnds.ts). */
export function notSentItemOf(
  entry: OutboxEntry,
  outcome: OwnRow = 'not-sent'
): ActivityItem {
  const {
    checking: _checking,
    waiting: _waiting,
    ...item
  } = sendingItemOf(entry)
  return {
    ...item,
    id: `not-sent:${entry.requestId}`,
    status: 'not-paid',
    ...(outcome === 'lost' ? { lost: true } : { notSent: true }),
    ...(outcome === 'stopped' ? { stopped: true } : {}),
  }
}

/**
 * The reader's list: unanswered outbox entries first (newest first), then
 * the server's entries. An entry the server lists is never shown twice.
 */
export function readerItemsOf(input: {
  entries: ActivityEntry[]
  outbox: OutboxEntry[]
  session: SessionRead | undefined
  /** Only for Balance: tips of earlier page loads that were not sent, to
   * tell once there (lib/payments/earlierEnds.ts). */
  notSent?: OutboxEntry[]
  /** The same for those whose press on "Send" was stopped. */
  stopped?: OutboxEntry[]
  /** The same for those of which nobody can tell whether they were sent. */
  lost?: OutboxEntry[]
  now: number
}): ActivityItem[] {
  const listed = new Set(input.entries.map((e) => e.requestId).filter(Boolean))
  const sending = [
    ...unansweredEntries(input.outbox, input.session)
      .filter((e) => !listed.has(e.requestId))
      .map((entry) => sendingItemOf(entry, input.now)),
    ...(input.notSent ?? []).map((entry) => notSentItemOf(entry)),
    ...(input.stopped ?? []).map((entry) => notSentItemOf(entry, 'stopped')),
    ...(input.lost ?? []).map((entry) => notSentItemOf(entry, 'lost')),
  ].sort((a, b) => b.at - a.at)
  return [...sending, ...input.entries.map((e) => activityItemOf(e, input.now))]
}

/** Money in and out besides tips; null from a server that does not say. */
const movesOf = (e: NonNullable<EarningsRead>): MoneyMoves | null =>
  'moves' in e ? e.moves : null

export function earningsViewOf(input: {
  signedIn: boolean
  earnings: EarningsRead | undefined
  now: number
  asOf?: number | null
}): EarningsView {
  const e = input.earnings
  const empty: EarningsView = {
    status: 'loading',
    pending: null,
    available: null,
    collected: null,
    total: null,
    onHold: null,
    notPaid: null,
    counts: null,
    lagging: false,
    oldestPendingAt: null,
    exact: null,
    asOf: null,
    isWriter: null,
  }
  if (!input.signedIn || e === null) return { ...empty, status: 'signed-out' }
  if (e === undefined) return empty
  if (!e.isWriter)
    return {
      ...empty,
      status: 'none',
      isWriter: false,
      asOf: input.asOf ?? null,
      moves: movesOf(e),
    }
  return {
    status: 'ready',
    isWriter: true,
    asOf: input.asOf ?? null,
    pending: money(e.pendingCents),
    available: money(e.availableCents),
    collected: money(e.collectedCents),
    total: money(e.totalCents),
    onHold: money(e.onHoldCents),
    notPaid: money(e.notPaidCents),
    counts: {
      pending: e.pendingCount,
      onHold: e.onHoldCount,
      notPaid: e.notPaidCount,
      settled: e.settledCount,
    },
    // The oldest pending tip, from the server: no page of rows needed.
    lagging:
      e.oldestPendingAt !== null &&
      input.now - e.oldestPendingAt > LAG_NOTICE_MS,
    oldestPendingAt: e.oldestPendingAt,
    exact: {
      token: 'XLM',
      available: e.baseUnits.available,
      collected: e.baseUnits.collected,
    },
    // The own token's part comes first; a server with one token sends none.
    availableMixed:
      e.byToken !== undefined &&
      e.byToken[0]?.availableCents !== e.availableCents,
    // An older server's answer has no `wallets`: nothing is said about them.
    wallets: 'wallets' in e ? e.wallets : null,
    moves: movesOf(e),
  }
}

/** A paged list's state from `usePaginatedQuery`'s status. */
export function pageState(
  status: 'LoadingFirstPage' | 'CanLoadMore' | 'LoadingMore' | 'Exhausted'
): Pick<ActivityView, 'canLoadMore' | 'loadingMore'> & {
  firstLoad: boolean
} {
  return {
    firstLoad: status === 'LoadingFirstPage',
    canLoadMore: status === 'CanLoadMore',
    loadingMore: status === 'LoadingMore',
  }
}
