/**
 * How `practice.sendWhenDeployed` waits for a passkey account's deploy before
 * it sends a grant reserved before the deploy. One place for the scheduler
 * and for `practiceStore.limits`, which reports them. No imports.
 */

/**
 * How long the first check, made at once, waits for the deploy to be signed
 * and on its way: about 1 s on testnet. It prepares the grant meanwhile, so
 * one ledger close can confirm both.
 */
export const DEPLOY_SEND_WAIT_MS = 6_000
/** The wait before each of the next checks, while a deploy may still start. */
export const DEPLOY_WAIT_SHORT_STEP_MS = 2_000
/** The last check at the short step: 5 of them, about 10 s. */
export const DEPLOY_WAIT_SHORT_CHECKS = 6
/** The wait before each later check. */
export const DEPLOY_WAIT_STEP_MS = 15_000
/**
 * Checks before a grant reserved for an account that is not deployed is
 * closed as failed: 41 checks, one at once, 5 short and 35 at 15 s, 541 s in
 * all with the first check's own wait, inside the reconciler's 10-minute
 * limit for a grant that was never signed.
 */
export const DEPLOY_WAIT_CHECKS = 41

/** The wait before check `attempt` (1 is the first). */
export function deployWaitStep(attempt: number): number {
  if (attempt <= 1) return 0
  return attempt <= DEPLOY_WAIT_SHORT_CHECKS
    ? DEPLOY_WAIT_SHORT_STEP_MS
    : DEPLOY_WAIT_STEP_MS
}

/** The first check's own wait (`PRACTICE_DEPLOY_SEND_WAIT_MS`, 0 to 15 s). */
export function deploySendWaitMs(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = env.PRACTICE_DEPLOY_SEND_WAIT_MS?.trim()
  const n = raw ? Number(raw) : DEPLOY_SEND_WAIT_MS
  return Number.isSafeInteger(n) && n >= 0 && n <= 15_000
    ? n
    : DEPLOY_SEND_WAIT_MS
}
