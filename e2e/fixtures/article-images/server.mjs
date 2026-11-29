/* global Bun */
// Run explicitly with Bun. Article image fixture (#615); it never ships as an
// app route. Serves the reading page HTML of one article (renderReadingHtml,
// in the reading view's body element, in its column and gutter: pictures
// reach the gutter's edge as on the reading page) under the app's own page policy, then
// Write's Read it and Write's editor once scripts load. A second port stands
// in for this deployment's Convex storage.
//
// Two switches prove the two layers apart:
// - `?csp=0` sends no policy header, as a response that did not pass the
//   proxy: the renderers alone must keep an outside image out.
// - `?renderer=off` serves the reading page HTML, Read it and the profile
//   photos built with the reader's checks switched off (renderer-off.ts):
//   the policy header alone must block the load.
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'

const { OWN_ORIGIN, PAGE_PORT, STORAGE_PORT, article } =
  await import('./article.ts')
// The renderers and the page policy read this, as in the app.
process.env.NEXT_PUBLIC_CONVEX_URL = OWN_ORIGIN
const { renderReadingHtml } =
  await import('../../../lib/tiptap/renderReadingHtml.ts')
const { buildContentSecurityPolicy, createNonce } =
  await import('../../../lib/security/contentSecurityPolicy.ts')

const root = path.resolve(import.meta.dirname, '../../..')
const runtime = path.join(import.meta.dirname, 'runtime.ts')
const checkOff = path.join(import.meta.dirname, 'renderer-off.ts')

/** Swaps the reader's checks for the switched-off ones. */
const rendererOff = {
  name: 'renderer-check-off',
  setup(build) {
    build.onResolve(
      { filter: /^@\/lib\/(tiptap\/renderReadingHtml|profile\/shownAvatar)$/ },
      () => ({ path: checkOff })
    )
  },
}

const collaborators = {
  name: 'isolated-article-image-collaborators',
  setup(build) {
    build.onResolve(
      { filter: /^\/(landing|account|prototype\/writing)\/fonts\// },
      (args) => ({ path: args.path, external: true })
    )
    build.onResolve({ filter: /^next\/navigation$/ }, () => ({
      path: path.join(import.meta.dirname, '../wallet/navigation.ts'),
    }))
    build.onResolve({ filter: /^next\/link$/ }, () => ({
      path: path.join(import.meta.dirname, '../nft/link.tsx'),
    }))
    build.onResolve(
      { filter: /^(convex\/react|@\/convex\/_generated\/api)$/ },
      () => ({ path: runtime })
    )
  },
}

async function buildPage(prefix, plugins) {
  const result = await Bun.build({
    entrypoints: [path.join(import.meta.dirname, 'page.tsx')],
    target: 'browser',
    naming: `${prefix}[name].[ext]`,
    define: {
      'process.env.NODE_ENV': '"development"',
      'process.env.NEXT_PUBLIC_CONVEX_URL': JSON.stringify(OWN_ORIGIN),
      'process.env': '{}',
    },
    plugins: [...plugins, collaborators],
  })
  if (!result.success) throw new AggregateError(result.logs)
  return Promise.all(
    result.outputs.map(async (output) => [
      path.basename(output.path),
      await output.text(),
    ])
  )
}

const outputs = new Map([
  ...(await buildPage('', [])),
  ...(await buildPage('off-', [rendererOff])),
])
const jsName = 'page.js'
const offJsName = 'off-page.js'
const cssName = [...outputs.keys()].find(
  (name) => name.endsWith('.css') && !name.startsWith('off-')
)

// The reading renderer with the checks switched off.
const { renderReadingHtml: renderUnchecked } = await import(checkOff)

const css = await postcss([tailwind({ base: root })]).process(
  "@import './app/globals.css';",
  { from: path.join(root, 'article-images-fixture.css') }
)
const image = await readFile(
  path.join(root, 'public/images/quilltip-cover.jpg')
)
const reading = renderReadingHtml(article)
if (!reading.html) throw new Error('The fixture article does not render')
const bodyHtml = reading.html
const uncheckedBodyHtml = renderUnchecked(article).html

// This deployment's storage: any /api/storage/ address answers with an image.
Bun.serve({
  hostname: '127.0.0.1',
  port: STORAGE_PORT,
  fetch(request) {
    return new URL(request.url).pathname.startsWith('/api/storage/')
      ? new Response(image, { headers: { 'Content-Type': 'image/jpeg' } })
      : new Response('Not found', { status: 404 })
  },
})

Bun.serve({
  hostname: '127.0.0.1',
  port: PAGE_PORT,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/landing/fonts/'))
      return new Response(
        await readFile(path.join(root, 'public', url.pathname)),
        { headers: { 'Content-Type': 'font/woff2' } }
      )
    if (url.pathname === '/base.css')
      return new Response(css.css, { headers: { 'Content-Type': 'text/css' } })
    const output = outputs.get(url.pathname.slice(1))
    if (output)
      return new Response(output, {
        headers: {
          'Content-Type': url.pathname.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
        },
      })
    const nonce = createNonce()
    const off = url.searchParams.get('renderer') === 'off'
    const withPolicy = url.searchParams.get('csp') !== '0'
    // ?js=0 serves the server HTML alone, as a reader without scripts sees it.
    const script =
      url.searchParams.get('js') === '0'
        ? ''
        : `<script type="module" nonce="${nonce}" src="/${off ? offJsName : jsName}"></script>`
    return new Response(
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/${cssName}"></head><body><main style="box-sizing:border-box;max-width:calc(var(--qt-measure) + 2 * var(--qt-gutter-read));margin:auto;padding:24px var(--qt-gutter-read)"><section data-reader="server"><h2>Reading page</h2><div id="read-body" class="qt-prose qt-read__prose">${off ? uncheckedBodyHtml : bodyHtml}</div></section><div id="root"></div></main>${script}</body></html>`,
      {
        headers: {
          'Content-Type': 'text/html',
          ...(withPolicy
            ? {
                'Content-Security-Policy': buildContentSecurityPolicy(nonce, {
                  NEXT_PUBLIC_CONVEX_URL: OWN_ORIGIN,
                }),
              }
            : {}),
        },
      }
    )
  },
})
console.log(`Article image fixtures: http://127.0.0.1:${PAGE_PORT}`)
