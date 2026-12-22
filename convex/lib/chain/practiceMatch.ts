/**
 * Matches a practice grant event on chain with the server's record of it
 * (`practiceGrants`, by transaction hash). Every `SessionGranted` and
 * `GiftGranted` the indexer sees runs through it, also for a reader with no
 * tab account. A match marks the record as seen (`indexedAt`). An event with
 * no record, or with another reader, kind or amount than its record, or of
 * another balance contract than the treasury grants on, is stored in
 * `practiceUnexplained` and logged as `CHAIN_PRACTICE_GRANT_UNEXPLAINED`: it
 * stops practice money until an operator acknowledges it. Only public values
 * are stored and logged.
 */
import type { MutationCtx } from '../../_generated/server'
import { resolveConnection } from '../practiceConnection'
import { GRANT_FEE_COMMIT } from '../practiceConfig'
import {
  addDayFees,
  addGiven as addGivenFor,
  addGrantedCents,
} from '../practiceTotals'
import { readChainEnv } from './env'

export type GrantEvent = {
  event: 'session_granted' | 'gift_granted'
  eventId: string
  txHash: string
  ledger: number
  funder: string
  reader: string
  amount: bigint
  /** The granted key's id, from `SessionGranted` (a key the grant made). */
  keyId?: number
  /**
   * The balance contract that emitted the event. When it holds no practice
   * money (`holdsPracticeMoney`), no record explains the event, also not one
   * that names the same transaction.
   */
  contractId?: string
  now: number
}

/**
 * Whether a balance contract holds practice money: the treasury grants on
 * `TAB_CONTRACT_ID` only (`practiceConfig`).
 */
export function holdsPracticeMoney(contractId: string): boolean {
  return contractId === readChainEnv().tabContractId
}

export async function matchPracticeGrant(
  ctx: MutationCtx,
  e: GrantEvent
): Promise<'matched' | 'unexplained'> {
  const otherContract =
    e.contractId !== undefined && !holdsPracticeMoney(e.contractId)
  const row = otherContract
    ? null
    : await ctx.db
        .query('practiceGrants')
        .withIndex('by_tx_hash', (q) => q.eq('txHash', e.txHash))
        .first()
  // The event the reservation expected. A record from before that field: a
  // gift with no device key of its own raised a live key (`GiftGranted`);
  // everything else made a key (`SessionGranted`). `keyId` cannot tell,
  // since `finish` sets it on every grant that made a key too.
  const expected = row
    ? (row.expectedEvent ??
      (row.kind === 'gift' && row.devicePublicKey === undefined
        ? 'gift_granted'
        : 'session_granted'))
    : null
  const reason = !row
    ? 'no_record'
    : row.reader !== e.reader
      ? 'reader'
      : expected !== e.event
        ? 'kind'
        : BigInt(row.amount) !== e.amount
          ? 'amount'
          : row.status === 'failed'
            ? 'failed_landed'
            : null
  if (row && reason === null) {
    if (row.indexedAt === undefined && row.status === 'pending') {
      await resolveConnection(ctx, row, 'keep')
    }
    if (row.indexedAt === undefined || row.keyId === undefined) {
      // The key's id from the event, so a grant closed by its event (not by
      // the send's answer) can still be renewed.
      await ctx.db.patch(row._id, {
        indexedAt: row.indexedAt ?? e.now,
        ...(row.keyId === undefined && e.keyId !== undefined
          ? { keyId: e.keyId }
          : {}),
      })
    }
    return 'matched'
  }
  if (row && reason === 'failed_landed') {
    // A grant closed as failed landed after all: count it again, since it
    // gave its amount back when it failed, and raise the alert. A grant an
    // operator closed as unknown never gave it back: only its cents now.
    if (row.closedUnknownAt === undefined) {
      await addGivenFor(ctx, row.day, BigInt(row.amount))
    }
    // Closed with its fee given back (`practiceStore.fail`, `noFee`): it paid
    // one after all, so the row and its day hold it again.
    const feeAgain = row.feeStroops === undefined
    if (feeAgain) await addDayFees(ctx, row.day, GRANT_FEE_COMMIT, row.kind)
    await ctx.db.patch(row._id, {
      ...(feeAgain ? { feeStroops: GRANT_FEE_COMMIT.toString() } : {}),
      status: 'sent',
      indexedAt: e.now,
      error: undefined,
      updatedAt: e.now,
    })
    // Its cents count too: the tokens reached the reader.
    if (row.cents) await addGrantedCents(ctx, row.userId, row.cents, e.now)
  }
  const seen = await ctx.db
    .query('practiceUnexplained')
    .withIndex('by_event', (q) => q.eq('eventId', e.eventId))
    .unique()
  if (!seen) {
    await ctx.db.insert('practiceUnexplained', {
      eventId: e.eventId,
      txHash: e.txHash,
      event: e.event,
      funder: e.funder,
      reader: e.reader,
      amount: e.amount.toString(),
      ledger: e.ledger,
      reason: reason ?? 'no_record',
      seenAt: e.now,
    })
  }
  console.error(
    JSON.stringify({
      code: 'CHAIN_PRACTICE_GRANT_UNEXPLAINED',
      eventId: e.eventId,
      txHash: e.txHash,
      contractId: e.contractId,
      reason,
    })
  )
  return 'unexplained'
}
