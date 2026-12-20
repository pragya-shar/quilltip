/**
 * The fixtures' own Ed25519 support check, run in the page during fixture
 * set-up (#658). CI's Linux WebKit sometimes rejects the check's
 * `generateKey` at once with an `OperationError`; the library's
 * `supportsWebCryptoEd25519` then rejects with `CRYPTO_UNAVAILABLE`. A
 * fixture must not fail to start for that, so that rejection, and only that
 * one, is tried again, up to `SUPPORT_CHECK_ATTEMPTS` times. Any other error
 * fails at once. This is fixture set-up only: the product's own key step,
 * and every check a test measures, keep their own behaviour.
 *
 * Every retried rejection, and the last failure when the check gives up, is
 * a console line in the page that starts with `FIXTURE-KEYGEN-`;
 * `forwardKeygenLines` (keygen-console.ts) prints it in the test output with
 * the engine's name, so one search of a CI log counts them, also when the
 * page never started.
 */
import {
  isTabClientError,
  supportsWebCryptoEd25519,
} from '../../lib/stellar/v2/tab'

export const SUPPORT_CHECK_ATTEMPTS = 3
const SUPPORT_CHECK_PAUSE_MS = 50

/** The error's own name, or that of the error it wraps (`TabClientError`). */
export function failureName(error: unknown): string {
  if (typeof error !== 'object' || error === null) return String(error)
  const cause = (error as { cause?: unknown }).cause
  const name = (value: unknown) =>
    typeof value === 'object' && value !== null && 'name' in value
      ? String((value as { name: unknown }).name)
      : undefined
  return name(cause) ?? name(error) ?? String(error)
}

/**
 * True only for the engine's rejected check: the library's
 * `CRYPTO_UNAVAILABLE` whose `generateKey` failed with an `OperationError`.
 * A key that comes back extractable, a signature that does not verify, or
 * any other error is not retried.
 */
export function isEngineRejection(error: unknown): boolean {
  return (
    isTabClientError(error) &&
    error.code === 'CRYPTO_UNAVAILABLE' &&
    failureName(error) === 'OperationError' &&
    error.detail.includes('check.generateKey: OperationError')
  )
}

export type SupportCheckOptions = {
  /** The check to run; the library's by default. */
  check?: () => Promise<boolean>
  /** A start-up step for the page's own report (tab-ui `noteBoot`). */
  note?: (step: string) => void
  /** Where the countable line goes; the page's console by default. */
  print?: (line: string) => void
  pauseMs?: number
}

/**
 * Answers whether this browser has WebCrypto Ed25519, as the library does,
 * and tries the engine's rejected check again. Throws at once for any other
 * error, and after the last attempt, naming every failure.
 */
export async function supportsEd25519WithRetry(
  options: SupportCheckOptions = {}
): Promise<boolean> {
  const check = options.check ?? (() => supportsWebCryptoEd25519())
  const note = options.note ?? (() => {})
  const print = options.print ?? ((line: string) => console.warn(line))
  const pauseMs = options.pauseMs ?? SUPPORT_CHECK_PAUSE_MS
  const failures: string[] = []
  for (let attempt = 1; ; attempt++) {
    try {
      return await check()
    } catch (error) {
      const name = failureName(error)
      failures.push(name)
      if (!isEngineRejection(error) || attempt >= SUPPORT_CHECK_ATTEMPTS) {
        note(
          `key support check failed ${failures.length} times (${failures.join(', ')})`
        )
        print(`FIXTURE-KEYGEN-CHECK-FAILED errors=${failures.join(',')}`)
        throw error
      }
      note(`key support check attempt ${attempt} failed (${name}), retried`)
      print(`FIXTURE-KEYGEN-CHECK-RETRIED attempt=${attempt} error=${name}`)
      await new Promise((r) => setTimeout(r, pauseMs))
    }
  }
}
