/**
 * The fixed line for each retried fixture key generation among a page's
 * start-up steps, so a CI log read can count how often the engine rejected
 * an Ed25519 `generateKey` (key-store.ts, `makeReadyKeys`).
 */
export function keygenRetryLines(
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
  }
  return lines
}
