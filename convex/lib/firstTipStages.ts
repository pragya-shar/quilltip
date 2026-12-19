/**
 * Where a first tip's time goes on the server: one log line per step, a fixed
 * code and the time, so an operator (and the local timing run) can read how
 * long each step took. A line never carries an id, an address, an amount or a
 * hash. `fresh` (on `grant_entered` and a scheduled run's `deploy_start`):
 * whether the call is its server process's first (`lib/nodeProcess`).
 * `ok` and `ms` (on `warm_first_work`): whether a new process's first work
 * was done in time, and how long it took.
 */
import type { SendStage } from './sponsor/run'

export const STAGE_LOG_CODE = 'FIRST_TIP_STAGE'

export type FirstTipStage =
  | 'warm_first_work'
  | 'deploy_start'
  | 'deploy_claim_lost'
  | 'deploy_given_back'
  | `deploy_${SendStage}`
  | 'deploy_recorded'
  | 'grant_entered'
  | 'grant_user_known'
  | 'grant_key_checked'
  | 'grant_asked'
  | 'grant_marked'
  | 'grant_not_marked'
  | 'grant_early_read'
  | 'grant_early_given_up'
  | 'grant_reserved'
  | 'grant_send_start'
  | 'grant_read'
  | 'grant_checked'
  | 'grant_claimed'
  | `grant_${SendStage}`
  | 'grant_recorded'
  | 'grant_indexed'
  | 'grant_tip_prepared'
  | 'hold_signed'
  | 'hold_ready'
  | 'tip_accepted'

export function noteStage(
  stage: FirstTipStage,
  fresh?: boolean,
  work?: { ok: boolean; ms: number }
): void {
  console.log(
    JSON.stringify({
      code: STAGE_LOG_CODE,
      stage,
      at: Date.now(),
      ...(fresh === undefined ? {} : { fresh }),
      ...(work ? { ok: work.ok, ms: work.ms } : {}),
    })
  )
}
