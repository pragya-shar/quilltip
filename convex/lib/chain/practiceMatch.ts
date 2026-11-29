/**
 * Matches a practice grant event on chain with the server's record of it
 * (`practiceGrants`, by transaction hash). Every `SessionGranted` and
 * `GiftGranted` the indexer sees runs through it, also for a reader with no
 * tab account. A match marks the record as seen (`indexedAt`). An event with
 * no record, or with another reader, kind or amount than its record, is
 * stored in `practiceUnexplained` and logged as
 * `CHAIN_PRACTICE_GRANT_UNEXPLAINED`: it stops practice money until an
 * operator acknowledges it. Only public values are stored and logged.
 */
import type { MutationCtx } from '../../_generated/server'

export type GrantEvent = {
  event: 'session_granted' | 'gift_granted'
  eventId: string
  txHash: string
  ledger: number
  funder: string
  reader: string
  amount: bigint
  now: number
}

export async function matchPracticeGrant(
  ctx: MutationCtx,
  e: GrantEvent
): Promise<'matched' | 'unexplained'> {
  const row = await ctx.db
    .query('practiceGrants')
    .withIndex('by_tx_hash', (q) => q.eq('txHash', e.txHash))
    .first()
  const kindOk = row
    ? e.event === 'session_granted'
      ? row.kind === 'session'
      : row.kind !== 'session'
    : false
  const reason = !row
    ? 'no_record'
    : row.reader !== e.reader
      ? 'reader'
      : !kindOk
        ? 'kind'
        : BigInt(row.amount) !== e.amount
          ? 'amount'
          : null
  if (row && reason === null) {
    if (row.indexedAt === undefined) {
      await ctx.db.patch(row._id, { indexedAt: e.now })
    }
    return 'matched'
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
      reason,
    })
  )
  return 'unexplained'
}
