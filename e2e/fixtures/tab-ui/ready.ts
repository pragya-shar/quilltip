import { expect, type Page } from '@playwright/test'

import { keygenLines } from './keygen-report'

type BootStep = { step: string; ms: number }

/**
 * Waits for the fixture page to show `fixture-state`, with the default
 * expect timeout as before. When the page is late, the error names the
 * start-up steps it reached and when (`noteBoot` in session.ts), with the
 * navigation and script timings, so a retry in CI says which step waited
 * (#658).
 */
export async function expectFixtureReady(page: Page): Promise<void> {
  try {
    await expect(page.getByTestId('fixture-state')).toBeVisible()
    // A key generation the fixture had to retry is said, not silent.
    const steps = await page
      .evaluate(() =>
        (
          (window as unknown as { __tabFixtureBoot?: BootStep[] })
            .__tabFixtureBoot ?? []
        ).map((b) => b.step)
      )
      .catch(() => [] as string[])
    for (const line of keygenLines(steps, engineOf(page))) console.log(line)
  } catch (error) {
    const read = page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] as
        | PerformanceNavigationTiming
        | undefined
      const scripts = performance
        .getEntriesByType('resource')
        .map((entry) => entry as PerformanceResourceTiming)
        .filter((entry) => entry.name.endsWith('.js'))
        .map(
          (entry) =>
            `${new URL(entry.name).pathname} ${Math.round(entry.startTime)}-${Math.round(entry.responseEnd)} ms`
        )
      const boot = (window as unknown as { __tabFixtureBoot?: BootStep[] })
        .__tabFixtureBoot
      const text = [
        `document: ${document.readyState}`,
        nav
          ? `navigation: response ${Math.round(nav.responseEnd)} ms, DOMContentLoaded ${Math.round(nav.domContentLoadedEventEnd)} ms, load ${Math.round(nav.loadEventEnd)} ms`
          : 'navigation: no entry',
        `scripts: ${scripts.join(', ') || 'none'}`,
        `steps: ${boot ? boot.map((b) => `${b.step} @${b.ms} ms`).join(', ') : 'none (the page script did not start)'}`,
      ].join('\n')
      return { text, steps: (boot ?? []).map((b) => b.step) }
    })
    const { text: report, steps } = await Promise.race([
      read,
      new Promise<{ text: string; steps: string[] }>((resolve) =>
        setTimeout(
          () =>
            resolve({ text: 'the page did not answer within 1 s', steps: [] }),
          1000
        )
      ),
    ]).catch((reason: unknown) => ({
      text: `the page could not be read: ${reason}`,
      steps: [] as string[],
    }))
    // Counted on the failed start too: these runs are the ones that matter.
    for (const line of keygenLines(steps, engineOf(page))) console.log(line)
    throw new Error(
      `The fixture page did not show fixture-state.\n${report}\n\n${(error as Error).message}`,
      { cause: error }
    )
  }
}

function engineOf(page: Page): string {
  return page.context().browser()?.browserType().name() ?? 'unknown'
}
