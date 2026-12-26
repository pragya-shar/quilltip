import type { Locator } from '@playwright/test'

/**
 * Every text that `root` shows from now on, also one that is gone again
 * before a test could look: read it with the function this answers.
 */
export async function everySentence(
  root: Locator
): Promise<() => Promise<string[]>> {
  const seen = await root.evaluateHandle((el) => {
    const texts: string[] = []
    new MutationObserver(() => texts.push(el.textContent!)).observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    return texts
  })
  return () => seen.jsonValue()
}
