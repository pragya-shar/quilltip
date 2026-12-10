import { writeFileSync } from 'fs'
import { test as base } from '@playwright/test'

/** The boundary's console line (shell/sheets/SheetLoadBoundary.tsx): the
 * part in brackets names the kind, the error and the sheet. */
const SHEET_LINE = /^A sheet did not load \(([\w:, -]{1,120})\)/

/**
 * The sign-in suite's `test`: on a failure, the sheet failures the page saw
 * (the console's "A sheet did not load (kind:error)" lines and each notice's
 * `data-error`) go beside the test's error-context.md as
 * sheet-failures.md. scripts/auth-e2e/scrub-failure-notes.ts adds them to the
 * uploaded note, so a CI failure on "This did not load" names its cause.
 *
 * Every such line also goes to the run's output as it happens, pass or
 * fail: a load that failed once and then arrived (the boundary's one
 * automatic second try) leaves no failure, only this line. Only the part in
 * brackets is printed (the kind, the error's name and the sheet), never the
 * error's message.
 */
export const test = base.extend<{ sheetFailures: void }>({
  sheetFailures: [
    async ({ page }, use, testInfo) => {
      const said: string[] = []
      page.on('console', (message) => {
        const text = message.text()
        const type = message.type()
        if (type !== 'error' && type !== 'warning') return
        const named = SHEET_LINE.exec(text)
        if (!named) return
        said.push(text.split('\n')[0]!.slice(0, 300))
        process.stdout.write(
          `Sheet did not load (${named[1]}) in "${testInfo.title}"\n`
        )
      })
      await use()
      if (testInfo.status === testInfo.expectedStatus) return
      const shown = await page
        .locator('[data-error]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute('data-error') ?? '')
        )
        .catch(() => [] as string[])
      if (said.length === 0 && shown.length === 0) return
      const lines = [
        '# Sheet failures',
        '',
        ...shown.map((name) => `- On screen: data-error="${name}"`),
        ...said.slice(-10).map((text) => `- Console: ${text}`),
        '',
      ]
      writeFileSync(testInfo.outputPath('sheet-failures.md'), lines.join('\n'))
    },
    { auto: true },
  ],
})
