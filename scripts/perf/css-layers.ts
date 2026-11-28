/**
 * The cascade layers of the application's CSS, in order: element defaults,
 * then components, then a surface's own rules. Every stylesheet that uses
 * one of them begins with ORDER_STATEMENT, so the order holds whichever
 * stylesheet a page meets first and however a bundler splits or merges
 * them (a minifier keeps the order within one file, and may rewrite or
 * drop a statement it finds redundant there).
 */
export const LAYERS = ['base', 'components', 'surfaces'] as const
export const ORDER_STATEMENT = `@layer ${LAYERS.join(', ')};`

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** The layer names of each `@layer` rule (statement or block), in order. */
export function layerRules(css: string): string[][] {
  return [...stripComments(css).matchAll(/@layer\s+([^;{]+)[;{]/g)].map((m) =>
    m[1]!.split(',').map((name) => name.trim())
  )
}

/** Whether a stylesheet uses one of the application's layers. */
export function usesAppLayers(css: string): boolean {
  return layerRules(css).some((names) =>
    names.some((name) => (LAYERS as readonly string[]).includes(name))
  )
}

/** Whether a stylesheet's first layer rule is the order statement. */
export function startsWithOrder(css: string): boolean {
  const first = stripComments(css).match(/@layer\s+([^;{]+)([;{])/)
  if (!first || first[2] !== ';') return false
  const names = first[1]!.split(',').map((name) => name.trim())
  return names.join(',') === LAYERS.join(',')
}

/**
 * The application's layers in the order a page first meets them, across
 * its stylesheets in document order: the order the cascade uses.
 */
export function layerOrder(stylesheets: readonly string[]): string[] {
  const seen: string[] = []
  for (const css of stylesheets)
    for (const names of layerRules(css))
      for (const name of names)
        if (
          (LAYERS as readonly string[]).includes(name) &&
          !seen.includes(name)
        )
          seen.push(name)
  return seen
}

/** Whether layers met in `order` keep the application's order. */
export function keepsOrder(order: readonly string[]): boolean {
  const at = order.map((name) => (LAYERS as readonly string[]).indexOf(name))
  return at.every((index, i) => i === 0 || index > at[i - 1]!)
}
