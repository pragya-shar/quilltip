/**
 * The fixtures' own Ed25519 support check, run in the page. Since #777 the
 * library's `supportsWebCryptoEd25519` rejects when its check does not finish
 * (CI's Linux WebKit sometimes rejects the check's `generateKey` at once
 * with an `OperationError`, run 46214385636). A fixture must not fail to
 * start for that, so a rejected check is tried again, up to
 * `SUPPORT_CHECK_ATTEMPTS` times. This is fixture setup only: the product's
 * own key step keeps its own attempts and is not changed here.
 *
 * Every retried failure, and the last one when the check gives up, is a
 * console line in the page that starts with `FIXTURE-KEYGEN-`;
 * `forwardKeygenLines` (keygen-console.ts) prints it in the test output with
 * the engine's name, so one search of a CI log counts them, also when the
 * page never started.
 */
import { supportsWebCryptoEd25519 } from '../../lib/stellar/v2/tab'

export const SUPPORT_CHECK_ATTEMPTS = 3
const SUPPORT_CHECK_PAUSE_MS = 50

/** The error's own name, or that of the error it wraps (`TabClientError`). */
export function failureName(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = (error as { cause?: unknown }).cause
  return cause instanceof Error ? cause.name : error.name
}

export type SupportCheckOptions = {
  /** The check to run; the library's by default. */
  check?: () => Promise<boolean>
  /** A start-up step for the page's own report (tab-ui `noteBoot`). */
  note?: (step: string) => void
  /** Where the countable line goes; the page's console by default. */
  print?: (line: string) => void
  pauseMs?: number
  /** Called for each rejected check that is tried again (#905). */
  onRetry?: (attempt: number, name: string) => void
}

/**
 * Answers whether this browser has WebCrypto Ed25519, as the library does,
 * and tries a rejected check again. Throws after the last attempt, naming
 * every failure.
 */
export async function supportsEd25519WithRetry(
  options: SupportCheckOptions = {}
): Promise<boolean> {
  const check = options.check ?? (() => supportsWebCryptoEd25519())
  const note = options.note ?? (() => {})
  const print = options.print ?? ((line: string) => console.warn(line))
  const pauseMs = options.pauseMs ?? SUPPORT_CHECK_PAUSE_MS
  const failures: string[] = []
  for (let attempt = 1; attempt <= SUPPORT_CHECK_ATTEMPTS; attempt++) {
    try {
      return await check()
    } catch (error) {
      const name = failureName(error)
      failures.push(name)
      if (attempt < SUPPORT_CHECK_ATTEMPTS) {
        note(`key support check attempt ${attempt} failed (${name}), retried`)
        print(`FIXTURE-KEYGEN-CHECK-RETRIED attempt=${attempt} error=${name}`)
        options.onRetry?.(attempt, name)
        await new Promise((r) => setTimeout(r, pauseMs))
      }
    }
  }
  note(
    `key support check failed ${failures.length} times (${failures.join(', ')})`
  )
  print(`FIXTURE-KEYGEN-CHECK-FAILED errors=${failures.join(',')}`)
  throw new Error(
    `The fixture's Ed25519 support check failed ${failures.length} times (${failures.join(', ')}).`
  )
}
