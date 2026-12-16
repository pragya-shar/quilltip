/* global Bun */
// Run explicitly with Bun: the tip moment's prototype, three directions
// behind a live picker (port 4441). It never ships as an app route. No
// backend, no wallet, no secrets: every answer is a timer in the page.
//
//   bun e2e/fixtures/tip-moment/server.mjs
//   http://127.0.0.1:4441/?v=1&payer=guest|wallet|balance&outcome=sent|slow|fail
//
// Also: theme=dark, speed=0.5, line=short, writer=long, bare=1 (no harness).
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { buildIconSprite } from '../../../system/iconSprite.ts'

const PORT = Number(process.env.TIP_MOMENT_PORT ?? 4441)
const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const system = path.join(root, 'e2e/fixtures/system')

async function bundle() {
  const result = await Bun.build({
    entrypoints: [path.join(here, 'page.tsx')],
    target: 'browser',
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env': '{}',
    },
    plugins: [
      {
        name: 'tip-moment-collaborators',
        setup(build) {
          build.onResolve({ filter: /^\/fonts\// }, (args) => ({
            path: args.path,
            external: true,
          }))
          build.onResolve({ filter: /^next\/navigation$/ }, () => ({
            path: path.join(system, 'navigation.ts'),
          }))
          build.onResolve({ filter: /^next\/link$/ }, () => ({
            path: path.join(system, 'link.tsx'),
          }))
        },
      },
    ],
  })
  if (!result.success) throw new AggregateError(result.logs)
  const of = (kind) =>
    result.outputs.find((output) => output.path.endsWith(kind)).text()
  return { js: await of('.js'), css: await of('.css') }
}

const page =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>Quilltip tip moment prototype</title><meta name="robots" content="noindex"><link rel="preload" href="/fonts/literata-latin-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/page.css"></head><body><div id="root"></div><script type="module" src="/page.js"></script></body></html>'
const sprite = buildIconSprite()
let built = await bundle()
// The page is never cached; icons and fonts are, or each new icon would blink.
const send = (body, type, cache = 'no-store') =>
  new Response(body, {
    headers: { 'Content-Type': type, 'Cache-Control': cache },
  })

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/') {
      // Built again for each visit, so an edit shows on reload.
      built = await bundle()
      return send(page, 'text/html; charset=utf-8')
    }
    if (pathname === '/page.js') return send(built.js, 'text/javascript')
    if (pathname === '/page.css') return send(built.css, 'text/css')
    if (pathname === '/icons.svg')
      return send(sprite, 'image/svg+xml', 'max-age=3600')
    if (pathname.startsWith('/fonts/'))
      return send(
        await readFile(
          path.join(root, 'system/fonts', path.basename(pathname))
        ),
        'font/woff2',
        'max-age=3600'
      )
    return new Response('Not found', { status: 404 })
  },
})
console.log(`Tip moment: http://127.0.0.1:${PORT}/`)
