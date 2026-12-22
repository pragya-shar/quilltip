import type { Page } from '@playwright/test'

/**
 * Holds back the one lazy file that defines `component` (the fixture build
 * keeps function names), so a part is still loading at the press; or drops
 * it until `dropUntil` answers yes. Every other file passes.
 */
export async function holdLazyPart(
  page: Page,
  component: string,
  how: { ms: number } | { dropUntil: () => Promise<boolean> } = { ms: 1200 }
) {
  const defines = new RegExp(`function ${component}\\(`)
  await page.route(/\/chunk-[^/]+\.js$/, async (route) => {
    try {
      const response = await route.fetch()
      const body = await response.text()
      if (!defines.test(body)) return await route.fulfill({ response, body })
      if ('dropUntil' in how)
        return (await how.dropUntil())
          ? await route.fulfill({ response, body })
          : await route.abort()
      await new Promise((done) => setTimeout(done, how.ms))
      return await route.fulfill({ response, body })
    } catch {
      // The page closed while a file was on its way: nothing to answer.
    }
  })
}
