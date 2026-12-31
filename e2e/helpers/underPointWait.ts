/**
 * Waits until a target button label sits under a viewport point `(x, y)` after
 * at least `minGapMs`, bounded by `limitMs` from the first press. Used by
 * `e2e/you-passkeys.spec.ts` so a slow sheet slide-in does not fail before the
 * second press while a sheet taking longer than `limitMs` fails with a clear
 * message of its own.
 */
export const SHEET_UNDER_POINT_LIMIT_MS = 1_000
const DEFAULT_POLL_MS = 15

export type UnderPointWaitOptions = {
  x: number
  y: number
  label: string
  minGapMs: number
  limitMs?: number
  pollMs?: number
  startedAt?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  read: () => Promise<string | undefined>
}

export async function waitUntilUnderPoint(
  options: UnderPointWaitOptions
): Promise<number> {
  const {
    x,
    y,
    label,
    minGapMs,
    limitMs = SHEET_UNDER_POINT_LIMIT_MS,
    pollMs = DEFAULT_POLL_MS,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    read,
  } = options
  const startedAt = options.startedAt ?? now()
  const remainingMin = minGapMs - (now() - startedAt)
  if (remainingMin > 0) await sleep(remainingMin)

  let last: string | undefined
  while (true) {
    last = await read()
    const elapsed = now() - startedAt
    if (last === label) return elapsed
    if (elapsed >= limitMs) {
      throw new Error(
        `The passkeys sheet did not place "${label}" under (${Math.round(x)}, ${Math.round(y)}) within ${limitMs} ms of the first press (elapsed ${elapsed} ms; under point: ${last ?? 'none'}).`
      )
    }
    const left = limitMs - elapsed
    await sleep(Math.min(pollMs, Math.max(1, left)))
  }
}
