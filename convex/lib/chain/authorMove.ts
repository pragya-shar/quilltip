/**
 * Moving an article to a new author on Core (`propose_author`, then
 * `accept_author`), as the account judges it. Core refuses an acceptance
 * when its ledger is strictly past the proposal's last one
 * (contracts/core/src/contract.rs, `accept_author`), and takes a new
 * proposal over any earlier one, live or lapsed.
 */

/** A move proposal whose last ledger (`pendingAuthorLiveUntil`) is behind
 * `ledger`. Without a recorded last ledger, or a ledger to compare it
 * with, it is taken as still open. */
export function proposalLapsed(
  liveUntil: number | undefined,
  ledger: number | undefined
): boolean {
  return liveUntil !== undefined && ledger !== undefined && ledger > liveUntil
}
