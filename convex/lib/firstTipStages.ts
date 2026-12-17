/**
 * Where a first tip's time goes on the server: one log line per step, a fixed
 * code and the time, so an operator (and the local timing run) can read how
 * long each step took. A line never carries an id, an address, an amount or a
 * hash.
 */
import type { SendStage } from './sponsor/run'

export const STAGE_LOG_CODE = 'FIRST_TIP_STAGE'

export type FirstTipStage =
  | 'deploy_start'
  | 'deploy_claim_lost'
  | `deploy_${SendStage}`
  | 'deploy_recorded'
  | 'passkey_query'
  | 'session_query'
  | 'grant_asked'
  | 'grant_reserved'
  | 'grant_send_start'
  | 'grant_read'
  | 'grant_checked'
  | `grant_${SendStage}`
  | 'grant_recorded'
  | 'grant_indexed'

export function noteStage(stage: FirstTipStage): void {
  console.log(JSON.stringify({ code: STAGE_LOG_CODE, stage, at: Date.now() }))
}

/** A query writes its stage line only for an account this new. */
export const NEW_ACCOUNT_STAGE_MS = 2 * 60_000

/**
 * A query's stage line (`passkey_query`, `session_query`), only for an
 * account made in the last `NEW_ACCOUNT_STAGE_MS` (`createdAt`, ms): the
 * first tip's reads, never an ordinary page view. A query's clock stops at
 * its start, so the line says when the query began: the page's request had
 * reached the backend and its token was accepted.
 */
export function noteQueryStage(stage: FirstTipStage, createdAt: number): void {
  if (Date.now() - createdAt < NEW_ACCOUNT_STAGE_MS) noteStage(stage)
}
