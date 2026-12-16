import { expect, test } from '@playwright/test'

// A production build served off Vercel (scripts/app-checks/run.ts) logs no
// console error and asks for nothing under /_vercel on the first pages a
// newcomer opens: Today, an article and the Shelf.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/app-checks/run.ts)'
)

// Messages a browser logs about the page's own deliberate settings, not
// faults. Exact text only.
const KNOWN = new Set([
  // The viewport's interactive-widget=resizes-content keeps fixed controls
  // above Android Chrome's keyboard (app/(app)/layout.tsx); WebKit does not
  // know the key and ignores it, saying so as an error.
  'Viewport argument key "interactive-widget" not recognized and ignored.',
])

for (const [name, path] of [
  ['Today', '/'],
  ['an article', '/system/reading'],
  ['the Shelf', '/shelf'],
] as const) {
  test(`${name} logs no console error`, async ({ page }) => {
    const errors: string[] = []
    const vercel: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error' && !KNOWN.has(message.text()))
        errors.push(message.text())
    })
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/_vercel/'))
        vercel.push(request.url())
    })
    await page.goto(path, { waitUntil: 'load' })
    // Scripts that run after load (analytics, idle work) have had their turn.
    await page.waitForLoadState('networkidle')
    expect(vercel).toEqual([])
    expect(errors).toEqual([])
  })
}
