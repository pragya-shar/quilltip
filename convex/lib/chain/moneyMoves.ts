/**
 * A person's own money in and out of their balance (`moneyMoves`), written
 * where the index applies the event and by the operator's backfill
 * (`chain/backfill:moneyMoves`).
 *
 * The contract publishes `Deposited` for practice money too: `grant_session`
 * and `grant_gift` publish it first and `SessionGranted` or `GiftGranted`
 * after it, in one transaction. That gift is not money the person added, so
 * a deposit that a grant made has no row, whichever of the two events is
 * handled first and on whichever page. Every other `Deposited` moves money
 * from the reader's own address, with the reader's own authorisation.
 *
 * Nothing here changes a balance, and nothing here throws for the content
 * of an event: the handlers have checked it.
 */
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { holdsPracticeMoney } from './practiceMatch'
import { listedBalanceContract } from './tokens'

type ChainEvent = Doc<'chainEvents'>

/** An event's `amount` when it is above 0, or null. */
function amountOf(doc: ChainEvent): string | null {
  const amount: unknown = (doc.data as { amount?: unknown } | null)?.amount
  return typeof amount === 'string' && /^[1-9][0-9]*$/.test(amount)
    ? amount
    : null
}

const isGrant = (doc: ChainEvent) =>
  doc.type === 'session_granted' || doc.type === 'gift_granted'

/** Grants name their funder first. */
const readerOf = (doc: ChainEvent): unknown => doc.topics[isGrant(doc) ? 2 : 1]

/**
 * Pairs each grant of one transaction with the deposit it made: the nearest
 * one before it with the same contract, reader and amount, at most one.
 * `differing` holds the grants with no such deposit where the same reader
 * has one of another amount. The contract publishes no such pair.
 */
export function pairGrants(events: readonly ChainEvent[]): {
  deposits: ReadonlyMap<string, ChainEvent>
  differing: readonly ChainEvent[]
} {
  const order = [...events].sort((a, b) => (a.eventId < b.eventId ? -1 : 1))
  const deposits = new Map<string, ChainEvent>()
  const differing: ChainEvent[] = []
  for (const grant of order) {
    const amount = isGrant(grant) ? amountOf(grant) : null
    if (!amount) continue
    const before = order.filter(
      (doc) =>
        doc.type === 'deposited' &&
        doc.eventId < grant.eventId &&
        doc.contractId === grant.contractId &&
        readerOf(doc) === readerOf(grant) &&
        !deposits.has(doc.eventId)
    )
    const made = before.filter((doc) => amountOf(doc) === amount).pop()
    if (made) deposits.set(made.eventId, grant)
    else if (before.length > 0) differing.push(grant)
  }
  return { deposits, differing }
}

/** The stored events of one event's transaction, in its own epoch. */
async function transactionOf(
  ctx: MutationCtx,
  doc: ChainEvent
): Promise<ChainEvent[]> {
  const rows = await ctx.db
    .query('chainEvents')
    .withIndex('by_tx', (q) => q.eq('txHash', doc.txHash))
    .collect()
  return rows.filter((row) => row.chainEpoch === doc.chainEpoch)
}

/** Our own grant sent this transaction, for this reader and amount. */
async function grantOnRecord(
  ctx: MutationCtx,
  doc: ChainEvent
): Promise<boolean> {
  if (!holdsPracticeMoney(doc.contractId)) return false
  const grant = await ctx.db
    .query('practiceGrants')
    .withIndex('by_tx_hash', (q) => q.eq('txHash', doc.txHash))
    .first()
  return (
    !!grant && grant.reader === readerOf(doc) && grant.amount === amountOf(doc)
  )
}

async function rowOf(
  ctx: MutationCtx,
  doc: Pick<ChainEvent, 'eventId' | 'chainEpoch'>
): Promise<Doc<'moneyMoves'> | null> {
  return ctx.db
    .query('moneyMoves')
    .withIndex('by_event', (q) =>
      q.eq('eventId', doc.eventId).eq('chainEpoch', doc.chainEpoch)
    )
    .first()
}

function logDiffering(doc: ChainEvent): void {
  console.error(
    JSON.stringify({
      code: 'CHAIN_MONEY_MOVE_GRANT_AMOUNT',
      eventId: doc.eventId,
      txHash: doc.txHash,
    })
  )
}

/** The events that move a person's own money, and what the list calls them. */
const MOVES: Readonly<Record<string, Doc<'moneyMoves'>['kind']>> = {
  deposited: 'added',
  withdrawn: 'withdrawn',
}

/** What one event is for the list. `new` has no row yet. */
export type MoneyMoveResult =
  | 'new'
  | 'already'
  | 'practice'
  | 'nothing'
  | 'no_token'

/**
 * Writes the row of one `Deposited` or `Withdrawn` of `account`, once. With
 * `apply: false` it only says what it would do. A gift writes none, and
 * neither does an amount of 0 (a withdrawal of a balance that is all gift).
 */
export async function recordMoneyMove(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  doc: ChainEvent,
  apply = true
): Promise<MoneyMoveResult> {
  const kind = MOVES[doc.type]
  const amount = amountOf(doc)
  if (!kind || !amount) return 'nothing'
  // Without it the row could not say what the amount is in. The backfill
  // adds the row once the setting is there.
  const token = listedBalanceContract(doc.contractId)?.tokenContractId
  if (!token) return 'no_token'
  if (await rowOf(ctx, doc)) return 'already'
  if (kind === 'added') {
    if (await grantOnRecord(ctx, doc)) return 'practice'
    // The grant's own event was handled first: this one waited, or its
    // handler ran again.
    const { deposits, differing } = pairGrants(await transactionOf(ctx, doc))
    if (deposits.has(doc.eventId)) return 'practice'
    if (apply) differing.forEach(logDiffering)
  }
  if (apply) {
    await ctx.db.insert('moneyMoves', {
      tabAccountId: account._id,
      chainEpoch: doc.chainEpoch,
      eventId: doc.eventId,
      kind,
      amount,
      token,
      ledger: doc.ledger,
      ledgerCloseTime: doc.ledgerCloseTime,
      txHash: doc.txHash,
    })
  }
  return 'new'
}

/**
 * A grant's event: takes away the row its own deposit wrote before it, at
 * most one, with the same transaction, account and amount. A deposit of
 * another amount keeps its row, and the log says so.
 */
export async function dropGrantedMove(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  grant: ChainEvent
): Promise<void> {
  const { deposits, differing } = pairGrants(await transactionOf(ctx, grant))
  if (differing.some((doc) => doc.eventId === grant.eventId)) {
    logDiffering(grant)
    return
  }
  for (const [eventId, by] of deposits) {
    if (by.eventId !== grant.eventId) continue
    const row = await rowOf(ctx, { eventId, chainEpoch: grant.chainEpoch })
    if (row?.kind === 'added' && row.tabAccountId === account._id) {
      await ctx.db.delete(row._id)
    }
  }
}

/** The most rows, and the most keys, one account's comparison reads. */
export const COMPARED_MOVES = 1_000
export const COMPARED_KEYS = 200

const ZERO = BigInt(0)

/** `higher` and `lower` say where the balance is against its rows. */
export type OwnMoney = 'equal' | 'higher' | 'lower' | 'not_comparable'

/**
 * Whether the rows explain the person's own part of a balance:
 *
 *   confirmedBalance − gift = added − withdrawn − paid by their own keys
 *
 * A granted key spends the gift only, so practice money is on neither side.
 * A tip accepted and still waiting is on neither side too: the balance goes
 * down, and `spentOnChain` up, when it settles.
 *
 * `higher`: money came in without a row, such as a deposit the index missed
 * or one that a reconciliation found. `lower`: money went out without one,
 * a withdrawal or a tip this site never accepted (`settled_no_voucher`).
 *
 * Not comparable:
 * - The index itself does not vouch for the balance until a reconciliation
 *   (`orderFence`, `reconcileRequired`).
 * - A payment is proven and its event not applied yet (`settledUnindexed`):
 *   `spentOnChain` has it and the balance does not. It ends by itself.
 * - The contract has no token setting, so its events have no rows.
 * - There are more rows or keys than one read takes.
 *
 * `read`: this account's newest rows, where the caller has them, and the
 * limit it read them with. Fewer than the limit are all of them, and are not
 * read again.
 */
export async function compareOwnMoney(
  ctx: QueryCtx,
  account: Doc<'tabAccounts'>,
  read?: { rows: readonly Doc<'moneyMoves'>[]; limit: number }
): Promise<OwnMoney> {
  if (
    account.orderFence ||
    account.reconcileRequired ||
    BigInt(account.settledUnindexed ?? '0') !== ZERO ||
    !listedBalanceContract(account.tabContractId)?.tokenContractId
  ) {
    return 'not_comparable'
  }
  const moves =
    read && read.rows.length < read.limit
      ? read.rows
      : await ctx.db
          .query('moneyMoves')
          .withIndex('by_account', (q) => q.eq('tabAccountId', account._id))
          .take(COMPARED_MOVES + 1)
  const keys = await ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) => q.eq('tabAccountId', account._id))
    .take(COMPARED_KEYS + 1)
  if (moves.length > COMPARED_MOVES || keys.length > COMPARED_KEYS) {
    return 'not_comparable'
  }
  let unexplained =
    BigInt(account.confirmedBalance) - BigInt(account.gift ?? '0')
  for (const { kind, amount } of moves) {
    unexplained += kind === 'added' ? -BigInt(amount) : BigInt(amount)
  }
  for (const key of keys) {
    if (!key.granted) unexplained += BigInt(key.spentOnChain)
  }
  if (unexplained === ZERO) return 'equal'
  return unexplained > ZERO ? 'higher' : 'lower'
}
