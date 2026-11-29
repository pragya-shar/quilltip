/**
 * The fixed lines for the fixture's key generations among a page's start-up
 * steps (key-store.ts, `makeReadyKeys`), printed whether the page started or
 * not, so one search of a CI log counts every rejected Ed25519 `generateKey`:
 *
 * - `FIXTURE-KEYGEN-RETRIED engine=<name> attempt=<n> error=<name>` for each
 *   attempt that failed and was tried again;
 * - `FIXTURE-KEYGEN-FAILED engine=<name> errors=<names>` when the start gave
 *   up after the last attempt.
 */
export function keygenLines(
  steps: readonly string[],
  engine: string
): string[] {
  const lines: string[] = []
  for (const step of steps) {
    const retried =
      /^fixture keygen attempt (\d+) failed \(([^)]*)\), retried$/.exec(step)
    if (retried)
      lines.push(
        `FIXTURE-KEYGEN-RETRIED engine=${engine} attempt=${retried[1]} error=${retried[2]}`
      )
    const failed = /^fixture keygen failed \d+ times \(([^)]*)\)$/.exec(step)
    if (failed)
      lines.push(
        `FIXTURE-KEYGEN-FAILED engine=${engine} errors=${failed[1]!.replace(/, /g, ',')}`
      )
  }
  return lines
}
