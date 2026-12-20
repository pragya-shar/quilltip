import type { BrowserContext, ConsoleMessage, TestInfo } from '@playwright/test'

/** Which test a line came from: the project and the test's title path. */
export type KeygenTest = { project: string; titlePath: readonly string[] }

/**
 * `project=… test="…"` for a line, so a retry in a parallel CI log names its
 * test. Titles only: no key material is ever in them.
 */
export function keygenTestLabel(test: KeygenTest): string {
  const title = test.titlePath.join(' › ').replace(/"/g, "'")
  return `project=${test.project} test="${title}"`
}

/**
 * The test-output line for a page's `FIXTURE-KEYGEN-` console line
 * (key-support.ts), with the engine's name and, when given, the test after
 * the tag; null for any other console text.
 */
export function keygenConsoleLine(
  text: string,
  engine: string,
  test?: KeygenTest
): string | null {
  const match = /^(FIXTURE-KEYGEN-[A-Z-]+)(?: (.*))?$/.exec(text)
  if (!match) return null
  return [
    match[1],
    `engine=${engine}`,
    test ? keygenTestLabel(test) : undefined,
    match[2],
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Prints the `FIXTURE-KEYGEN-` lines of every page in the context as they
 * come, so a start that fails is counted too. Call it before the first
 * navigation (a `beforeEach` with the `context` fixture and its
 * `testInfo`), so each line names its test.
 */
export function forwardKeygenLines(
  context: BrowserContext,
  testInfo: Pick<TestInfo, 'project' | 'titlePath'>
): void {
  const engine = context.browser()?.browserType().name() ?? 'unknown'
  const test = { project: testInfo.project.name, titlePath: testInfo.titlePath }
  context.on('console', (message: ConsoleMessage) => {
    const line = keygenConsoleLine(message.text(), engine, test)
    if (line) console.log(line)
  })
}

/**
 * Run in the page before its scripts (`page.addInitScript`): the page's first
 * Ed25519 `generateKey` rejects with an `OperationError`, as CI's Linux
 * WebKit sometimes does (#658). Later calls go through.
 */
export function rejectFirstEd25519KeyGeneration(): void {
  const subtle = globalThis.crypto.subtle
  const through = subtle.generateKey.bind(subtle) as (
    ...args: unknown[]
  ) => Promise<unknown>
  let rejected = false
  subtle.generateKey = ((algorithm: unknown, ...rest: unknown[]) => {
    const name =
      typeof algorithm === 'string'
        ? algorithm
        : (algorithm as { name?: string } | null)?.name
    if (!rejected && name === 'Ed25519') {
      rejected = true
      return Promise.reject(
        new DOMException('Rejected by the test (#658).', 'OperationError')
      )
    }
    return through(algorithm, ...rest)
  }) as typeof subtle.generateKey
}
