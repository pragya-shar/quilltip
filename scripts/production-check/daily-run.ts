/**
 * Reads CI's latest daily run on `main` (the `schedule` run of ci.yml). A
 * run that ended red fails the production check, so a red daily run shows
 * where the hourly check is already read. A run still going, or no daily
 * run yet, is not a failure. The line printed names the run it read.
 *
 * In the workflow, a step before the checkout asks the GitHub API with the
 * job's token and leaves the answer in the file `DAILY_RUN_FILE`, so no code
 * of the repository or its dependencies sees the token. Run locally, the
 * check asks the public API without a token.
 */

import { existsSync, readFileSync } from 'node:fs'

/** The API path of the latest daily run; the step in the workflow asks the same. */
export const DAILY_RUN_PATH =
  'repos/pragya-shar/quilltip/actions/workflows/ci.yml/runs?event=schedule&branch=main&per_page=1'

/** Ended this way, the run gave no verdict on the code: not red. */
const NOT_RED = new Set(['cancelled', 'skipped', 'neutral'])

export type DailyRunResult = { ok: string } | { problem: string }

const short = (value: unknown) =>
  (JSON.stringify(value) ?? 'nothing').slice(0, 80)

/** What the GitHub API answered for {@link DAILY_RUN_PATH}. */
export function dailyRunResult(body: unknown): DailyRunResult {
  const runs = (body as { workflow_runs?: unknown } | null)?.workflow_runs
  if (!Array.isArray(runs))
    return { problem: `daily CI run: the GitHub API answered ${short(body)}` }
  if (runs.length === 0) return { ok: 'daily CI run: none yet' }

  const run = runs[0] as Record<string, unknown> | null
  const { id, status, conclusion, head_sha: sha, html_url: url } = run ?? {}
  if (
    typeof id !== 'number' ||
    typeof status !== 'string' ||
    typeof sha !== 'string' ||
    typeof url !== 'string'
  )
    return { problem: `daily CI run: the GitHub API answered ${short(run)}` }

  const name = `daily CI run ${id} on ${sha.slice(0, 9)}`
  if (status !== 'completed') return { ok: `${name}: ${status} (${url})` }
  if (conclusion === 'success') return { ok: `${name}: passed (${url})` }
  if (typeof conclusion === 'string' && NOT_RED.has(conclusion))
    return { ok: `${name}: ${conclusion}, not counted as red (${url})` }
  return {
    problem:
      `${name} ended ${String(conclusion)}: ${url} ` +
      '(a red daily run is treated as a red main, docs/workflow/ci-pipeline.md)',
  }
}

/**
 * The answer the workflow's step left in `file`. The step writes the file
 * only when the API answered, so no file is a problem.
 */
export function dailyRunFileResult(file: string): DailyRunResult {
  if (!existsSync(file))
    return { problem: 'daily CI run: no answer from the GitHub API' }
  let body: unknown
  try {
    body = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return { problem: 'daily CI run: the saved API answer is not JSON' }
  }
  return dailyRunResult(body)
}
