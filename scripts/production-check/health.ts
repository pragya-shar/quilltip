/** Checks the answer of the site's public `GET /api/health`. */

import { SITE_CONVEX_DEPLOYMENT } from '../../convex/lib/networkGuard'

/** Time a production build may take after a commit lands on `main`. */
export const DEPLOY_GRACE_MS = 30 * 60 * 1000

export type MainHead = { commit: string; committedAt: Date }

/**
 * Only a bare true from the current build proves the caller gate works.
 * Do not print the body of a failed or unexpectedly shaped response.
 */
export function gateAgrees(status: number, body: unknown): boolean {
  return status === 200 && body === true
}

/** Problems with the health answer; empty when production is as expected. */
export function healthProblems(
  httpStatus: number,
  body: unknown,
  head: MainHead,
  now: Date
): string[] {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return [`health answered HTTP ${httpStatus} without a JSON object`]
  const report = body as Record<string, unknown>
  const problems: string[] = []
  if (httpStatus !== 200) problems.push(`health answered HTTP ${httpStatus}`)
  for (const [field, expected] of [
    ['status', 'ok'],
    ['environment', 'production'],
    ['network', 'TESTNET'],
    ['backendDeployment', SITE_CONVEX_DEPLOYMENT],
  ] as const) {
    if (report[field] !== expected)
      problems.push(
        `${field} is ${show(report[field])}, expected "${expected}"`
      )
  }
  // False: the backend answered that tab tips cannot be offered now. Null or
  // missing is unknown (a slow read), and stays quiet.
  if (report.tabReady === false)
    problems.push('tabReady is false: tab tips cannot be offered')
  if (report.needsAttention === true)
    problems.push(
      'needsAttention is true: an accepted tip can be lost or was set aside, ' +
        'added money waits for a review, or a backup passkey alert is open ' +
        '(docs/DEPLOYMENT.md, Hourly production check)'
    )
  if (report.jobsLook === false)
    problems.push(
      'jobsLook is false: for more than 20 minutes the look that starts the ' +
        'timed jobs has not run, or cannot ask one of them for work. Their ' +
        'work is late, not lost (docs/DEPLOYMENT.md, Hourly production check)'
    )
  if (report.commit !== head.commit) {
    const ageMs = now.getTime() - head.committedAt.getTime()
    // An unreadable date gives NaN, which must fail too.
    if (!(ageMs <= DEPLOY_GRACE_MS))
      problems.push(
        `the site serves commit ${show(report.commit)}, but main is at ${head.commit} ` +
          `(committed ${Math.round(ageMs / 60_000)} minutes ago)`
      )
  }
  return problems
}

/** One short line, so an unexpected answer cannot flood or forge the log. */
function show(value: unknown): string {
  return (JSON.stringify(value) ?? 'missing').slice(0, 80)
}

/** Parses `git log -1 --format='%H %cI'`. */
export function parseMainHead(line: string): MainHead {
  const [commit = '', date = ''] = line.trim().split(' ')
  const committedAt = new Date(date)
  if (!/^[0-9a-f]{40}$/.test(commit) || Number.isNaN(committedAt.getTime()))
    throw new Error('Could not read the head commit of main.')
  return { commit, committedAt }
}

export type HealthAnswer = { status: number; body: unknown }

/** A little more than the minute between two looks. */
export const LOOK_AGAIN_MS = 90_000

/**
 * Asks once more when the answer says that the look stopped: right after a
 * release the first look can still be to come. The second answer counts.
 */
export async function confirmLook(
  ask: () => Promise<HealthAnswer>,
  wait: () => Promise<void>
): Promise<HealthAnswer> {
  const first = await ask()
  const body = first.body as { jobsLook?: unknown } | null
  if (body?.jobsLook !== false) return first
  await wait()
  return ask()
}

/**
 * Reads the health answer, and reads it again after a 5xx or a failed
 * request: one short backend failure must not raise the alarm. Returns the
 * last 5xx answer when every try gets one.
 */
export async function readHealth(
  read: () => Promise<HealthAnswer>,
  wait: (attempt: number) => Promise<void>,
  attempts = 3
): Promise<HealthAnswer> {
  for (let attempt = 1; ; attempt++) {
    const last = attempt === attempts
    try {
      const answer = await read()
      if (answer.status < 500 || last) return answer
    } catch (error) {
      if (last) throw error
    }
    await wait(attempt)
  }
}
