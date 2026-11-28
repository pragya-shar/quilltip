// The cascade layer order on a production build, as the minifier emitted
// it: on every route of the page-load and no-script lists, read the page's
// stylesheets in document order (linked and inline) and fail unless the
// application's layers come first in their order (scripts/perf/css-layers.ts).
// It judges the built CSS, not the source, so a bundler change that drops
// or reorders the order statement fails here.
//
//   NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3299 bun run build
//   bun scripts/app-checks/run.ts --only "cascade layer order"
import { layerOrder, keepsOrder, LAYERS } from './css-layers'
import { NO_SCRIPT_ROUTES, PAGE_LOAD_ROUTES } from './routes'

const BASE_URL = process.env.APP_BASE_URL ?? 'http://127.0.0.1:3197'

/** The page's stylesheets in document order: linked ones fetched, inline
 * ones as written. */
async function stylesheets(html: string): Promise<string[]> {
  const head = html.slice(0, html.indexOf('</head>') + 1 || undefined)
  const out: string[] = []
  for (const m of head.matchAll(
    /<link\b[^>]*rel="stylesheet"[^>]*>|<style\b[^>]*>([\s\S]*?)<\/style>/g
  )) {
    if (m[0].startsWith('<style')) {
      out.push(m[1] ?? '')
      continue
    }
    const href = m[0].match(/href="([^"]+)"/)?.[1]
    if (!href) continue
    const response = await fetch(new URL(href.replace(/&amp;/g, '&'), BASE_URL))
    if (!response.ok) throw new Error(`${href}: ${response.status}`)
    out.push(await response.text())
  }
  return out
}

async function main(): Promise<number> {
  const paths = [
    ...new Set([
      ...PAGE_LOAD_ROUTES.map((route) => route.path),
      // Next.js route names with no dynamic segment are real paths.
      ...[...NO_SCRIPT_ROUTES].filter((route) => !route.includes('[')),
    ]),
  ]
  const failures: string[] = []
  for (const path of paths) {
    const response = await fetch(BASE_URL + path)
    const html = await response.text()
    const order = layerOrder(await stylesheets(html))
    const ok = keepsOrder(order)
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} ${path} (${response.status}): ${order.join(' < ') || 'no application layers'}`
    )
    if (!ok)
      failures.push(
        `${path}: the page meets its layers as ${order.join(', ')}, not ${LAYERS.join(', ')}`
      )
  }
  if (failures.length) {
    console.error(`\nCascade layer order broken:\n${failures.join('\n')}`)
    return 1
  }
  console.log(`\nCascade layer order holds on ${paths.length} routes.`)
  return 0
}

process.exit(await main())
