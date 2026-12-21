/**
 * Whether the review of Add money may say that the withdrawal it would
 * cancel can be made now, and offer that first.
 *
 * Told by the network alone: the wait's unlock ledger, as read for this
 * request, against the ledger the request was built at. The contract pays a
 * withdrawal from its unlock ledger on (contracts/tab/src/contract.rs,
 * `withdraw`). The balance read can only hold the offer back: the withdraw
 * sheet goes by it, so while it does not say unlocked, or says that nothing
 * of the reader's own is left, there is nothing to offer yet. With no
 * record of the read, or an old one, the answer is no, and the review says
 * only that a withdrawal is under way.
 */
import { needsNewRequest } from './freshness'
import type { PreparedRequest, Reading } from './services'
import { balanceWithdrawState } from '@/lib/pocket/balanceWithdraw'

export function withdrawalReady(
  request: { prepared: PreparedRequest; preparedAt: number },
  reading: Reading | undefined,
  now: number
): boolean {
  const { prepared, preparedAt } = request
  const read = prepared.funding
  if (!read || read.unlockLedger === null) return false
  if (read.simulationLedger < read.unlockLedger) return false
  if (needsNewRequest(prepared, preparedAt, now)) return false
  const offered = balanceWithdrawState(reading, now)
  return offered.kind === 'ready' && offered.amount !== '0'
}
