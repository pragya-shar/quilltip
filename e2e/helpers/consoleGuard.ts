import { test as base, expect } from '@playwright/test'

/**
 * Playwright `test` that fails when the page logs a console error or throws
 * an uncaught error, for the wallet fixture specs (#512) and the recovery
 * fixture spec. A test that expects an error removes it from `consoleErrors`
 * before it ends, or allows it with `expectConsoleErrors()`.
 */
/**
 * Logs the app writes on purpose for a failure it has handled and shown to
 * the reader. `TipButton` (components/tipping) logs every wallet refusal,
 * timeout or wrong network with `console.error`; the copy the reader sees is
 * asserted by each test.
 */
const HANDLED_FAILURE_LOGS = [/^Stellar tip error: WalletError: /]

export const test = base.extend<{
  consoleErrors: string[]
  /**
   * Console errors a test causes on purpose. Set it with
   * `test.use(expectConsoleErrors(...))`. Each pattern allows the errors it
   * matches and must match at least one, so an allowance for an error that
   * no longer happens fails the test.
   */
  expectedConsoleErrors: RegExp[]
}>({
  expectedConsoleErrors: [[], { option: true }],
  consoleErrors: [
    async ({ page, expectedConsoleErrors }, use) => {
      if (!Array.isArray(expectedConsoleErrors))
        throw new Error(
          'expectedConsoleErrors is not a list: set it with expectConsoleErrors()'
        )
      const errors: string[] = []
      const seen = new Set<RegExp>()
      page.on('console', (message) => {
        if (message.type() !== 'error') return
        const text = message.text()
        if (HANDLED_FAILURE_LOGS.some((pattern) => pattern.test(text))) return
        const expected = expectedConsoleErrors.find((pattern) =>
          pattern.test(text)
        )
        if (expected) seen.add(expected)
        else errors.push(text)
      })
      page.on('pageerror', (error) => errors.push(`Uncaught: ${error.message}`))
      await use(errors)
      expect(errors, 'console errors on the page').toEqual([])
      expect(
        expectedConsoleErrors
          .filter((pattern) => !seen.has(pattern))
          .map(String),
        'expected console errors that were not logged'
      ).toEqual([])
    },
    { auto: true },
  ],
})

/**
 * The `test.use()` value that allows these console errors. Playwright reads
 * a bare array there as `[value, options]`, so `[a, b]` would set the option
 * to `a` alone; the list goes in a tuple of its own.
 */
export function expectConsoleErrors(...patterns: RegExp[]) {
  const options = { scope: 'test' } as const
  return {
    expectedConsoleErrors: [patterns, options] as [RegExp[], typeof options],
  }
}

export { expect }
export type { Page, BrowserContext } from '@playwright/test'
