/**
 * Money views for the reader's balance and the writer's earnings
 * (`convex/balance.ts`, `convex/activity.ts`, `convex/earnings.ts`): the
 * rules they share and the reads they share. Nothing here writes. Totals are
 * running figures kept by the ledger (`lib/chain/balanceFigures.ts`, plus
 * `tabAccounts.outstanding` and `authorEarnings`); lists are paged.
 *
 * Money invariants (proved in `scripts/chain/money-views.test.ts`):
 *
 * - **M1, one tip, one row.** Every accepted tip has exactly one
 *   `tabReceipts` row: acceptance is idempotent on the tip's `clientRef`
 *   (one per prepared row, and a prepared row is idempotent on `requestId`).
 *   Lists read receipts, and each running figure moves a receipt's money
 *   once per state change (`moneyAppliedStatus`), so each tip is listed and
 *   counted once on each side, in every settlement state.
 * - **M2, spendable.** `spendable = readerSpendable(account) =
 *   confirmedBalance - reservedOf(account)`, unclamped, where
 *   `reservedOf = outstanding + settledUnindexed`: the unpaid value of the
 *   reader's `ACCEPTED` and `SHORTFALL` receipts plus what a settlement
 *   paid that the indexed `TabSettled` has not yet debited. So spendable
 *   never exceeds the on-chain balance minus what is accepted or already
 *   paid out, including between a settler's own confirmed result and its
 *   indexed event. A negative value (an over-committed tab) accepts no tip;
 *   screens show it as zero. An accepted tip leaves spendable in the
 *   accepting mutation and returns only when the server closes its pair as
 *   `UNPAID`, `REJECTED` or `VOID_RESET`.
 * - **M3, pending, available, collected.** Per receipt, `ACCEPTED` is
 *   pending, `SETTLED` is settled, `SHORTFALL` is on hold, and `UNPAID`,
 *   `REJECTED`, `VOID_RESET` are not paid. Available is settled minus
 *   collected. Pending, available and collected are disjoint and sum to the
 *   lifetime total of tips that did not fail; adding on hold and not paid
 *   gives every accepted tip. Net follows the contract's cumulative fee rule
 *   (`receiptNet`); a share's dollars are 97.5% of the tip's tip-time cents
 *   (`tabShareCents`, the rule `authorEarnings.totalEarnedCents` and the
 *   lifetime totals use), never more than the pair's net pays.
 * - **M4, a failure never pays.** A receipt reaches `SETTLED` only through a
 *   `TabSettled` payment that covers it. A skip, `UNPAID` or `REJECTED`
 *   moves money out of pending into on hold or not paid; it never adds to
 *   available.
 * - **M5, collects.** An indexed `Claimed` moves cents from available to
 *   collected by average cost, once per event, in any order relative to the
 *   settlement that funded it; `available + collected = settled` exactly.
 */
import { StrKey } from '@stellar/stellar-sdk'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { liveIdentity } from './liveSession'
import { readChainEnv } from './chain/env'
import { compareOwnMoney, type OwnMoney } from './chain/moneyMoves'
import type { TabReceiptStatus } from './chain/schema'
import { tokenCodeOf, type TipTokenCode } from './chain/tokens'
import {
  SETTLE_CRON_MINUTES,
  settleAfterAcceptMs,
} from './chain/settleSchedule'
import { dueRuleFromEnv } from './chain/settler'
import { tabShareCents } from './authorEarnings'
import {
  centsFromBaseUnits,
  centsToStroops,
  receiptIsIndexed,
  tabReceiptEvidence,
} from './chain/tabLedger'
import { CREDITED_PAYEE, creditsOnce } from './creditedPayee'
import { verifiedStellarAddress } from './walletVerification'

type EnvLike = Record<string, string | undefined>

export { centsFromBaseUnits }

const STROOPS_PER_XLM = 10_000_000
const ZERO = BigInt(0)

/** The settlement states of one balance tip (`SettlementState`). */
export type MoneyState = 'accepted' | 'on-chain' | 'not-paid'

/**
 * Why a tip is not paid. `shortfall`: the reader's on-chain balance did not
 * cover it when it was paid out; it is paid if the reader adds funds.
 * `expired`: the window to pay it ended. `rejected`: it failed the checks at
 * payout. `reset`: the test network was reset.
 */
export type NotPaidReason = 'shortfall' | 'expired' | 'rejected' | 'reset'

export function moneyStateOf(status: TabReceiptStatus): {
  state: MoneyState
  reason: NotPaidReason | null
} {
  switch (status) {
    case 'ACCEPTED':
      return { state: 'accepted', reason: null }
    case 'SETTLED':
      return { state: 'on-chain', reason: null }
    case 'SHORTFALL':
      return { state: 'not-paid', reason: 'shortfall' }
    case 'UNPAID':
      return { state: 'not-paid', reason: 'expired' }
    case 'REJECTED':
      return { state: 'not-paid', reason: 'rejected' }
    case 'VOID_RESET':
      return { state: 'not-paid', reason: 'reset' }
  }
}

/** The writer's share of a receipt in cents (1/10,000-cent grid). */
export function receiptShareCents(
  receipt: Pick<Doc<'tabReceipts'>, 'amount' | 'cumulativeAfter'>,
  amountCents: number
): number {
  const gross = BigInt(receipt.amount)
  return tabShareCents(amountCents, gross, gross)
}

/** The smallest whole-cent tip whose base units reach `minTip`. */
export function minimumTipCents(minTip: bigint, priceUsd: number): number {
  if (!(priceUsd > 0) || !Number.isFinite(priceUsd)) return 0
  let cents = Math.max(
    1,
    Math.ceil((Number(minTip) * priceUsd * 100) / STROOPS_PER_XLM)
  )
  while (centsToStroops(cents, priceUsd) < minTip) cents++
  return cents
}

/**
 * How long settlement normally takes on this deployment, so the screens can
 * say plainly when it lags: the delay of the run after acceptance plus a
 * minute for the transaction and the indexer. While settlement is held, the
 * fallback's due age plus its interval, so a held tip reads as late. Depends
 * on configuration only, never on the clock, so a subscribed query stays
 * valid as time passes.
 */
export function settlementExpectation(env: EnvLike = process.env): {
  enabled: boolean
  expectedWithinMs: number
} {
  const enabled = env.SETTLEMENT_ENABLED?.trim() === 'true'
  const after = settleAfterAcceptMs(env)
  const expectedWithinMs =
    after !== null
      ? after + 60_000
      : dueRuleFromEnv(env).ageMs + SETTLE_CRON_MINUTES * 60_000
  return { enabled, expectedWithinMs }
}

// ---------------------------------------------------------------------------
// Shared reads

export type Caller = {
  sessionId: Id<'authSessions'>
  userId: Id<'users'>
  user: Doc<'users'>
  /** The verified Stellar address on this network, or null. */
  address: string | null
  chain: ReturnType<typeof readChainEnv>
}

export async function caller(ctx: QueryCtx): Promise<Caller | null> {
  const identity = await liveIdentity(ctx)
  if (!identity) return null
  const { userId, sessionId } = identity
  const user = await ctx.db.get(userId)
  if (!user) return null
  const chain = readChainEnv()
  return {
    userId,
    sessionId,
    user,
    address: verifiedStellarAddress(user, chain.passphrase),
    chain,
  }
}

/** The tip row a receipt was accepted for (`tips` or `highlightTips`). */
export async function tipRowOf(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>
): Promise<Doc<'tips'> | Doc<'highlightTips'> | null> {
  return (await ctx.db.get(receipt.tipRowId)) as
    | Doc<'tips'>
    | Doc<'highlightTips'>
    | null
}

/** The cents stored at tip time: on the receipt, else on its tip row. */
export async function receiptCents(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>
): Promise<number> {
  if (typeof receipt.amountCents === 'number') return receipt.amountCents
  return (await tipRowOf(ctx, receipt))?.amountCents ?? 0
}

/** The cached XLM price, or null. */
export async function cachedPrice(
  ctx: QueryCtx
): Promise<{ usd: number; at: number } | null> {
  const price = await ctx.db.query('xlmPriceCache').first()
  if (!price || !(price.priceUsd > 0) || !Number.isFinite(price.priceUsd))
    return null
  return { usd: price.priceUsd, at: price.fetchedAt }
}

type Tip = Doc<'tips'> | Doc<'highlightTips'>

// Use the very same identity, asset and interval checks as the recovery
// view. A confirmation can update the ledger before this evidence arrives.
export async function indexedPair(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>,
  tip: Tip | null
) {
  if (!tip || receipt.status !== 'SETTLED') return null
  const evidence = await tabReceiptEvidence(ctx, tip, receipt)
  return evidence?.state === 'accepted' &&
    receiptIsIndexed(evidence.pair, receipt)
    ? evidence.pair
    : null
}

// Wait briefly for the index after a confirmed payment. Older payments
// can predate indexed ranges or have lost their event. This clock affects
// display only. Time passing does not rerun a query, so the reader may
// need the next data change or a reload to see the update after an hour.
export function waitingForIndex(tip: Tip | null) {
  const at = tip?.earningsAppliedAt
  if (at === undefined || at <= 0) return false
  const age = Date.now() - at
  return age >= 0 && age < 60 * 60 * 1000
}

export function receiptDisplayStatus(
  receipt: Doc<'tabReceipts'>,
  indexed: Doc<'tabVouchers'> | null,
  tip: Tip | null
): TabReceiptStatus {
  return receipt.status === 'SETTLED' && !indexed && waitingForIndex(tip)
    ? 'ACCEPTED'
    : receipt.status
}

/**
 * Project a wallet history page only. Never change the rows used for totals.
 * A sent tip on a text that Quilltip put up itself names Quilltip, who is
 * paid, and not the account's name that the row keeps.
 */
export async function historyTips<T extends Tip>(
  ctx: QueryCtx,
  rows: T[],
  side: 'sent' | 'received'
): Promise<T[]> {
  const credits = creditsOnce(ctx)
  const visible = await Promise.all(
    rows.map(async (tip) => {
      if (side === 'sent' && (await credits(tip.articleId)))
        tip = { ...tip, authorName: CREDITED_PAYEE }
      if (tip.channel !== 'tab') return tip
      // This field belongs to direct tips. A tab links through the receipt
      // in reader activity only, never through a cached row or to a writer.
      if (tip.stellarTxId !== undefined) {
        tip = { ...tip }
        delete tip.stellarTxId
      }
      if (tip.status !== 'SETTLED' || !waitingForIndex(tip)) return tip
      const id =
        tip.tabReceiptId && ctx.db.normalizeId('tabReceipts', tip.tabReceiptId)
      const receipt = id ? await ctx.db.get(id) : null
      if (receipt && (await indexedPair(ctx, receipt, tip))) return tip
      // Received lists contain only paid tips. The sender keeps a row even
      // while indexing so a missing result never suggests another send.
      if (side === 'received') return null
      const pending = { ...tip, status: 'ACCEPTED' as const }
      delete pending.earningsAppliedAt
      return pending
    })
  )
  return visible.filter((tip) => tip !== null)
}

// A payment can cover several receipts, or only the last part of one.
// The event for this receipt must have paid its last unit.
function paidReceipt(
  event: Doc<'chainEvents'>,
  receipt: Doc<'tabReceipts'>,
  pair: Doc<'tabVouchers'>
) {
  if (
    event.handled !== 'done' ||
    event.type !== 'tab_settled' ||
    event.network !== receipt.network ||
    event.chainEpoch !== receipt.chainEpoch ||
    event.contractId !== pair.tabContractId ||
    event.topics[1] !== pair.readerAddress ||
    event.topics[2] !== receipt.writerAddress ||
    event.data?.key_id !== receipt.keyId ||
    !/^[0-9a-f]{64}$/.test(event.txHash)
  )
    return false
  const { paid_after: to, gross } = event.data
  if (
    typeof to !== 'string' ||
    typeof gross !== 'string' ||
    !/^[0-9]{1,39}$/.test(to) ||
    !/^[0-9]{1,39}$/.test(gross)
  )
    return false
  const end = BigInt(receipt.cumulativeAfter)
  return (
    BigInt(gross) <= BigInt(to) &&
    BigInt(to) - BigInt(gross) < end &&
    end <= BigInt(to)
  )
}

/** The pair's latest payment can belong to a different receipt. */
export async function settledTxHash(
  ctx: QueryCtx,
  receipt: Doc<'tabReceipts'>,
  indexed: Doc<'tabVouchers'> | null
): Promise<string | null> {
  const id = receipt.settledEventId
  if (!indexed || !id) return null
  const event = await ctx.db
    .query('chainEvents')
    .withIndex('by_event_id', (q) => q.eq('eventId', id))
    .first()
  return event && paidReceipt(event, receipt, indexed) ? event.txHash : null
}

export const PASSAGE_PREVIEW_CHARS = 160

type TipRow = Doc<'tips'> | Doc<'highlightTips'> | null

/** The whole passage of a highlight tip, on one line. */
function passageOf(row: TipRow): string | null {
  if (!row || !('highlightText' in row) || !row.highlightText) return null
  return row.highlightText.replace(/\s+/g, ' ').trim()
}

/** The passage of a highlight tip, shortened for a list row. */
export function passagePreview(row: TipRow): string | null {
  const text = passageOf(row)
  return text && text.length > PASSAGE_PREVIEW_CHARS
    ? `${text.slice(0, PASSAGE_PREVIEW_CHARS - 1).trimEnd()}…`
    : text
}

/**
 * A tip's passage as its list row and its receipt show it. The whole text
 * goes along only where the row's is shortened, so a common tip sends its
 * words once.
 */
export function passageParts(row: TipRow): {
  passage: string | null
  passageWhole?: string
} {
  const passage = passagePreview(row)
  const whole = passageOf(row)
  return whole && whole !== passage
    ? { passage, passageWhole: whole }
    : { passage }
}

// ---------------------------------------------------------------------------
// Money in and out, besides tips

/** At most this many moves are listed, the newest. */
export const MONEY_MOVES_LIMIT = 20

/** A balance with more of its own moves than this is not compared with them:
 * the query runs again on each tip while Balance is open, and reads them all
 * each time (about 40 KB for this many). The list then says that older ones
 * are left out. */
export const COMPARED_ON_PAGE = 100

/**
 * One move of a person's own money that is not a tip, from a record of a
 * transaction the indexer applied. Nothing is listed without one: an event
 * from before its record existed stays out.
 */
export type MoneyMove = {
  id: string
  /** `practice`: practice money given to their balance. `earnings`: their
   * earnings, paid out to their wallet. `added` and `withdrawn`: their own
   * money, from their wallet into their balance and back out. */
  kind: 'practice' | 'earnings' | Doc<'moneyMoves'>['kind']
  /** Exact, in `token`: null for a token contract nobody here knows. */
  baseUnits: string
  token: TipTokenCode | null
  /** The dollars practice money was given as; null for a move that was
   * never stated in dollars. */
  cents: number | null
  /** When its ledger closed; null where the event is not kept any more. */
  at: number | null
  txHash: string
  /** Earnings: the kind of account this payment went to, by the address in
   * its own record, whatever account the writer has now. The address itself
   * is not sent. Absent where the record's address is neither. */
  to?: PaidTo
}

/** A wallet (`G…`) or a passkey account (`C…`). */
type PaidTo = 'wallet' | 'passkey'

const paidToOf = (address: string): PaidTo | null =>
  StrKey.isValidEd25519PublicKey(address)
    ? 'wallet'
    : StrKey.isValidContract(address)
      ? 'passkey'
      : null

/** The moves one table gave, and whether it holds rows older than those read.
 * `own`: for a balance, whether its rows explain it. */
type MovesRead = {
  moves: MoneyMove[]
  cut: boolean
  own?: OwnMoney
  /** For earnings: where every withdrawal in the token went, older ones than
   * those listed too. */
  to?: (PaidTo | null)[]
}

const GRANT_EVENTS: ReadonlySet<string> = new Set([
  'session_granted',
  'gift_granted',
])

/** The practice money this person was given in the current chain epoch: a
 * grant whose own event was applied, whatever its row says of the send. */
async function practiceMoves(ctx: QueryCtx, me: Caller): Promise<MovesRead> {
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', me.userId))
    .order('desc')
    .take(MONEY_MOVES_LIMIT + 1)
  const moves: MoneyMove[] = []
  for (const grant of grants) {
    const { txHash } = grant
    if (!txHash || BigInt(grant.amount) <= ZERO) continue
    const events = await ctx.db
      .query('chainEvents')
      .withIndex('by_tx', (q) => q.eq('txHash', txHash))
      .collect()
    const event = events.find(
      (each) =>
        GRANT_EVENTS.has(each.type) &&
        each.handled === 'done' &&
        each.chainEpoch === me.chain.chainEpoch
    )
    if (!event) continue
    moves.push({
      id: grant._id,
      kind: 'practice',
      baseUnits: grant.amount,
      // Practice money is the deployment's own token.
      token: 'XLM',
      cents: grant.cents ?? null,
      at: event.ledgerCloseTime * 1_000,
      txHash,
    })
  }
  return { moves, cut: grants.length > MONEY_MOVES_LIMIT }
}

/** The person's withdrawals of earnings in `token` (a token contract), in
 * the current chain epoch. */
async function earningsMoves(
  ctx: QueryCtx,
  me: Caller,
  token: string
): Promise<MovesRead> {
  const claims = await ctx.db
    .query('tabClaims')
    .withIndex('by_user_token', (q) =>
      q.eq('userId', me.userId).eq('token', token)
    )
    .order('desc')
    .take(MONEY_MOVES_LIMIT + 1)
  const moves: MoneyMove[] = []
  for (const claim of claims) {
    if (claim.chainEpoch !== me.chain.chainEpoch) continue
    // An event id is unique within its chain epoch only.
    const events = await ctx.db
      .query('chainEvents')
      .withIndex('by_event_id', (q) => q.eq('eventId', claim.eventId))
      .collect()
    const event = events.find((each) => each.chainEpoch === claim.chainEpoch)
    const to = paidToOf(claim.recipient)
    moves.push({
      id: claim._id,
      kind: 'earnings',
      ...(to ? { to } : {}),
      baseUnits: claim.amount,
      token: tokenCodeOf(claim.network, token, me.chain.tokenContractId),
      cents: null,
      at: event ? event.ledgerCloseTime * 1_000 : null,
      txHash: claim.txHash,
    })
  }
  const cut = claims.length > MONEY_MOVES_LIMIT
  // A passkey account is never changed for a wallet, only the other way
  // round. So of the older ones the first says whether any went to a wallet.
  // Those of an earlier chain epoch count too: the collected sum has them.
  const first = cut
    ? await ctx.db
        .query('tabClaims')
        .withIndex('by_user_token', (q) =>
          q.eq('userId', me.userId).eq('token', token)
        )
        .first()
    : null
  return {
    moves,
    cut,
    to: [...claims, ...(first ? [first] : [])].map((claim) =>
      paidToOf(claim.recipient)
    ),
  }
}

/** The person's own money into and out of their balances in the current
 * chain epoch: also a balance they opened with an earlier wallet. Each
 * balance is compared with its rows, so that the list can say when money
 * came in that it does not hold. */
async function ownMoves(ctx: QueryCtx, me: Caller): Promise<MovesRead[]> {
  const accounts = await ctx.db
    .query('tabAccounts')
    .withIndex('by_user', (q) => q.eq('userId', me.userId))
    .collect()
  return Promise.all(
    accounts
      .filter(
        ({ network, chainEpoch }) =>
          network === me.chain.network && chainEpoch === me.chain.chainEpoch
      )
      .map(async (account) => {
        const limit = COMPARED_ON_PAGE + 1
        const rows = await ctx.db
          .query('moneyMoves')
          .withIndex('by_account', (q) => q.eq('tabAccountId', account._id))
          .order('desc')
          .take(limit)
        return {
          moves: rows.slice(0, MONEY_MOVES_LIMIT).map((row) => ({
            id: row._id,
            kind: row.kind,
            baseUnits: row.amount,
            token: tokenCodeOf(
              account.network,
              row.token,
              me.chain.tokenContractId
            ),
            cents: null,
            at: row.ledgerCloseTime * 1_000,
            txHash: row.txHash,
          })),
          cut: rows.length > MONEY_MOVES_LIMIT,
          own:
            rows.length > COMPARED_ON_PAGE
              ? 'not_comparable'
              : await compareOwnMoney(ctx, account, { rows, limit }),
        }
      })
  )
}

/**
 * The person's newest money moves besides tips, whether older ones are left
 * out, and whether money came into their balance that no row explains
 * (`unlisted`; null while that cannot be told, as for a moment after each
 * settled tip). `collected` are the token contracts the writer withdrew earnings
 * in (the keys of `authorEarnings.collectedBaseUnits`, which every record of
 * a withdrawal adds to). `straight`: tips were also paid straight to the
 * address the writer had, which no record here names.
 *
 * `earningsTo` is the one kind of account that everything paid out to the
 * writer went to; null where it went to both, or where that is not known.
 */
export async function moneyMovesOf(
  ctx: QueryCtx,
  me: Caller,
  collected: string[],
  straight = false
): Promise<{
  newest: MoneyMove[]
  more: boolean
  unlisted: boolean | null
  earningsTo: PaidTo | null
}> {
  const reads = [await practiceMoves(ctx, me), ...(await ownMoves(ctx, me))]
  for (const token of collected) reads.push(await earningsMoves(ctx, me, token))
  const said = (answer: OwnMoney) => reads.some(({ own }) => own === answer)
  const went = new Set(reads.flatMap(({ to }) => to ?? []))
  // Straight to the address of that time: a wallet, as long as the writer has
  // no passkey account now.
  if (straight)
    went.add(me.address && paidToOf(me.address) === 'passkey' ? null : 'wallet')
  const [earningsTo = null] = went.size === 1 ? went : []
  const all = reads
    .flatMap(({ moves }) => moves)
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  return {
    newest: all.slice(0, MONEY_MOVES_LIMIT),
    more: all.length > MONEY_MOVES_LIMIT || reads.some(({ cut }) => cut),
    unlisted: said('higher') || (said('not_comparable') ? null : false),
    earningsTo,
  }
}
