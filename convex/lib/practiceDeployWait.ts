/**
 * How `practice.sendWhenDeployed` waits for a passkey account's recorded
 * deploy before it sends a grant reserved before the deploy. One place for
 * the scheduler and for `practiceStore.limits`, which reports them. No
 * imports.
 */

/**
 * The wait before each of the first checks: short while a deploy normally
 * still runs (about 7 s on testnet), so the grant starts within one short
 * step of the deploy.
 */
export const DEPLOY_WAIT_SHORT_STEP_MS = 2_000
/** Checks at the short step: 6, about 12 s. */
export const DEPLOY_WAIT_SHORT_CHECKS = 6
/** The wait before each later check. */
export const DEPLOY_WAIT_STEP_MS = 15_000
/**
 * Checks before a grant reserved for an account that is not deployed is
 * closed as failed: 41 checks, 6 short and 35 at 15 s, 537 s in all, inside
 * the reconciler's 10-minute limit for a grant that was never signed.
 */
export const DEPLOY_WAIT_CHECKS = 41

/** The wait before check `attempt` (1 is the first). */
export function deployWaitStep(attempt: number): number {
  return attempt <= DEPLOY_WAIT_SHORT_CHECKS
    ? DEPLOY_WAIT_SHORT_STEP_MS
    : DEPLOY_WAIT_STEP_MS
}
