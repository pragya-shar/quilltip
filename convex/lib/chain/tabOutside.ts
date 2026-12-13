/**
 * Tab events this deployment did not originate (#647;
 * docs/operations/chain-runbook.md, "Tab activity not accepted here").
 *
 * The Tab handlers call `recordOutsideEvent` when they meet:
 *
 * - `settled_no_account`: a `TabSettled` for a reader with no account in the
 *   event's epoch;
 * - `settled_no_voucher`: a `TabSettled` for an account of this site, with no
 *   voucher for the key and writer;
 * - `settled_above_accepted`: a `TabSettled` above the cumulative amount this
 *   deployment accepted for the pair;
 * - `key_undeclared`: a new `KeyRegistered` for an account of this site that
 *   the app did not declare (`pendingKeys`);
 * - `settled_not_sent`: a `TabSettled` by the settler role (`byWriter`
 *   false) of a voucher of this site, within the accepted amount, in a
 *   transaction this deployment did not send (`settledHere` is false).
 *
 * Each settlement needs an acceptor signature or the settler role, so none of
 * these occurs while one deployment uses the contract and holds its keys.
 * The record changes no figure, and the handler's result stays as it was.
 *
 * One row per (`chainEpoch`, `eventId`), kept for good: the log line is
 * written only by the mutation that inserts the row, so a replay, a
 * re-dispatch, a backfill or rebuilt `chainEvents` rows raise nothing new.
 *
 * A settlement kind with `byWriter` false came from the Tab's `settle`,
 * which only a holder of the `settler` role may call (the event names no
 * signer; `chainConfig.tabSettlers` lists the holders). This deployment's
 * settler sends only vouchers it holds, within the accepted amount, so each
 * of these is a settlement by a settler key that this deployment's ledger
 * did not send: the record also writes the operator alert
 * `CHAIN_TAB_SETTLER_UNRECORDED`, once, like the record itself. An event
 * stored without `by_writer` (`byWriter` unset) raises no alert.
 */
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { IndexedEvent } from './indexerStore'
import type { TabOutsideKind } from './schema'
import { contractOfSettlement } from './tabLedger'

export const TAB_OUTSIDE_LOG_CODE = 'CHAIN_TAB_OUTSIDE_EVENT'
export const TAB_SETTLER_UNRECORDED_LOG_CODE = 'CHAIN_TAB_SETTLER_UNRECORDED'

/** Settlement kinds this deployment's settler never sends. */
const NOT_OURS: ReadonlySet<TabOutsideKind> = new Set([
  'settled_no_account',
  'settled_no_voucher',
  'settled_above_accepted',
  'settled_not_sent',
])

/** Settlements with one transaction hash that `settledHere` reads at most. */
const SAME_HASH_SCAN = 10

/**
 * Whether a settlement of this site's voucher on chain is one this
 * deployment sent: a `tabSettlements` row of the epoch has the event's
 * transaction hash (any status: an expired attempt can still land), or the
 * voucher is in a settlement still open (`PREPARED` or `SUBMITTED`) that has
 * no hash yet, as a relayer may leave it until it confirms. The local-key
 * submitter stores the hash before it sends, so an open settlement with a
 * hash is ours only for that hash: another transaction for the same voucher
 * is not. Either way the settlement must be of the event's own balance
 * contract (`contractOfSettlement`).
 */
export async function settledHere(
  ctx: MutationCtx,
  doc: Pick<Doc<'chainEvents'>, 'chainEpoch' | 'txHash' | 'contractId'>,
  voucher: Pick<Doc<'tabVouchers'>, 'settlementId'>
): Promise<boolean> {
  const onContract = async (row: Doc<'tabSettlements'>) =>
    (await contractOfSettlement(ctx, row)) === doc.contractId
  const sent = await ctx.db
    .query('tabSettlements')
    .withIndex('by_epoch_tx', (q) =>
      q.eq('chainEpoch', doc.chainEpoch).eq('txHash', doc.txHash)
    )
    .take(SAME_HASH_SCAN)
  for (const row of sent) if (await onContract(row)) return true
  if (!voucher.settlementId) return false
  const open = await ctx.db.get(voucher.settlementId)
  if (open?.status !== 'PREPARED' && open?.status !== 'SUBMITTED') return false
  return !open.txHash && (await onContract(open))
}

export type OutsideEventFields = {
  kind: TabOutsideKind
  tabAccountId?: Id<'tabAccounts'>
  keyId: number
  gross?: bigint
  cumulative?: bigint
  acceptedCumulative?: bigint
  byWriter?: boolean
}

/** Records the event once. Returns whether this call inserted the row. */
export async function recordOutsideEvent(
  ctx: MutationCtx,
  event: IndexedEvent,
  fields: OutsideEventFields
): Promise<boolean> {
  const doc = event.doc
  const existing = await ctx.db
    .query('tabOutsideEvents')
    .withIndex('by_epoch_event', (q) =>
      q.eq('chainEpoch', doc.chainEpoch).eq('eventId', doc.eventId)
    )
    .first()
  if (existing) return false
  const row: Omit<Doc<'tabOutsideEvents'>, '_id' | '_creationTime'> = {
    network: doc.network,
    chainEpoch: doc.chainEpoch,
    eventId: doc.eventId,
    kind: fields.kind,
    tabAccountId: fields.tabAccountId,
    keyId: fields.keyId,
    gross: fields.gross?.toString(),
    cumulative: fields.cumulative?.toString(),
    acceptedCumulative: fields.acceptedCumulative?.toString(),
    byWriter: fields.byWriter,
    ledger: doc.ledger,
    txHash: doc.txHash,
    createdAt: event.now,
  }
  await ctx.db.insert('tabOutsideEvents', row)
  // No address: the account id and the transaction identify the reader.
  console.error(
    JSON.stringify({
      code: TAB_OUTSIDE_LOG_CODE,
      kind: row.kind,
      tabAccountId: row.tabAccountId ? String(row.tabAccountId) : null,
      keyId: row.keyId,
      gross: row.gross ?? null,
      ...(row.kind === 'settled_above_accepted' ||
      row.kind === 'settled_not_sent'
        ? {
            cumulative: row.cumulative,
            acceptedCumulative: row.acceptedCumulative,
          }
        : {}),
      ledger: row.ledger,
      eventId: row.eventId,
      chainEpoch: row.chainEpoch,
      byWriter: row.byWriter ?? null,
      txHash: row.txHash,
    })
  )
  if (row.byWriter === false && NOT_OURS.has(row.kind)) {
    await alertSettlerUnrecorded(ctx, row)
  }
  return true
}

/**
 * The alert for a settlement by a holder of this deployment's settler role
 * that this deployment did not send. Public ids and counts only.
 */
async function alertSettlerUnrecorded(
  ctx: MutationCtx,
  row: Omit<Doc<'tabOutsideEvents'>, '_id' | '_creationTime'>
): Promise<void> {
  const config = await ctx.db
    .query('chainConfig')
    .withIndex('by_network', (q) => q.eq('network', row.network))
    .first()
  const current = config?.chainEpoch === row.chainEpoch
  console.error(
    JSON.stringify({
      code: TAB_SETTLER_UNRECORDED_LOG_CODE,
      kind: row.kind,
      keyId: row.keyId,
      gross: row.gross ?? null,
      ledger: row.ledger,
      eventId: row.eventId,
      chainEpoch: row.chainEpoch,
      txHash: row.txHash,
      // How many accounts hold the settler role, as the last refresh of this
      // epoch read them; null when no refresh of this epoch is stored.
      settlers: current ? (config?.tabSettlers?.length ?? null) : null,
    })
  )
}
