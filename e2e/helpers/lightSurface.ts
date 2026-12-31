import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

/**
 * Checks for a surface that stays light in dark appearance, such as the
 * dashboard (`.ui-light`, #539). The site's dark theme sets dark tokens on
 * `html.dark`; a component on a light surface that read them would put light
 * text on light paper.
 */

const PROPS = [
  'color',
  'background-color',
  'background-image',
  'border-top-color',
  'border-bottom-color',
  'outline-color',
  'fill',
  'stroke',
  'color-scheme',
]

/**
 * The colours of every element under `selector`, with its ::before and
 * ::after. A light surface gives the same list in light and dark appearance.
 */
export function surfaceColours(page: Page, selector: string) {
  return page.evaluate(
    ({ selector, props }) =>
      [...document.querySelectorAll(selector)].flatMap((root) =>
        [root, ...root.querySelectorAll('*')].flatMap((el, index) =>
          ['', '::before', '::after'].map((pseudo) => {
            const style = getComputedStyle(el, pseudo || null)
            const values = props.map((p) => style.getPropertyValue(p))
            return `${index} ${el.tagName}${pseudo} ${values.join(' | ')}`
          })
        )
      ),
    { selector, props: PROPS }
  )
}

type Found = Awaited<ReturnType<AxeBuilder['analyze']>>['violations'][number]

/** One line for each element whose contrast is too weak or not decided: the
 * scan's own reason, the colours and the measured ratio where it has them, and
 * the elements it names as in the way. */
const contrastLines = (kind: 'too weak' | 'not decided', { nodes }: Found) =>
  nodes.map(({ target, any }) => {
    const { data, relatedNodes = [] } =
      any.find(({ id }) => id === 'color-contrast') ?? {}
    const why = [
      data?.messageKey,
      (data?.fgColor || data?.bgColor) &&
        `${data.fgColor ?? 'unknown'} on ${data.bgColor ?? 'unknown'}`,
      data?.contrastRatio &&
        `${data.contrastRatio} of ${data.expectedContrastRatio}`,
      relatedNodes.length &&
        `with ${relatedNodes.map((n) => n.target.join(' ')).join(' and ')}`,
    ].filter(Boolean)
    return `color-contrast, ${kind} (${why.join('; ')}): ${target.join(' ')}`
  })

/**
 * WCAG A and AA violations under `selector`, plus every contrast axe could
 * not decide: an undecided contrast fails too. Each contrast says which of
 * the two it is, and why.
 */
export async function contrastScan(page: Page, selector: string) {
  const { violations, incomplete } = await new AxeBuilder({ page })
    .include(selector)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  return [
    ...violations.flatMap((v) =>
      v.id === 'color-contrast'
        ? contrastLines('too weak', v)
        : `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`
    ),
    ...incomplete
      .filter((r) => r.id === 'color-contrast')
      .flatMap((r) => contrastLines('not decided', r)),
  ]
}
