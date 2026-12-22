/* global Bun */
// Run explicitly with Bun. The Pocket fixture server (port 4210); it never
// ships as an app route. It bundles the Pocket inside the real application
// shell, with next/link and next/navigation replaced by the system
// fixture's plain stand-ins, and the money from ./scenarios.ts. No backend,
// no secrets.
import path from 'node:path'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { buildIconSprite } from '../../../system/iconSprite.ts'

const PORT = Number(process.env.POCKET_FIXTURE_PORT ?? 4210)
const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const system = path.join(root, 'e2e/fixtures/system')
const result = await Bun.build({
  entrypoints: [path.join(here, 'page.tsx')],
  target: 'browser',
  define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  plugins: [
    {
      name: 'pocket-collaborators',
      setup(build) {
        // Only the hooks this page runs for real read the stand-in.
        build.onResolve({ filter: /^convex\/react$/ }, (args) =>
          /hooks\/payments\/use(Thanks|SupporterNumber)\.ts$/.test(
            args.importer
          )
            ? { path: path.join(here, 'convex-react.ts') }
            : undefined
        )
        // The balance's own code, failed by `?page=fails`.
        build.onResolve({ filter: /^\.\/PocketPage$/ }, (args) =>
          args.importer.endsWith('/PocketPageLoader.tsx')
            ? { path: path.join(here, 'pageChunk.ts') }
            : undefined
        )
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
const outputs = new Map(
  await Promise.all(
    result.outputs.map(async (o) => [path.basename(o.path), await o.text()])
  )
)
const jsName = [...outputs.keys()].find((n) => n.endsWith('.js'))
const cssName = [...outputs.keys()].find((n) => n.endsWith('.css'))

// /pocket-no-script: the page as the server renders it before any script
// (React's server renderer over the same components), served with no
// script at all, for the no-script projects. The folder is this process's
// own: two suites start this server, and a build writes its file in place,
// so in a shared folder one of them could load a half-written page.
const ssrOut = await mkdtemp(path.join(tmpdir(), 'pocket-fixture-'))
const ssr = await Bun.build({
  entrypoints: [path.join(here, 'static.tsx')],
  target: 'bun',
  outdir: ssrOut,
  define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  plugins: [
    {
      name: 'pocket-ssr',
      setup(build) {
        build.onResolve({ filter: /\.css$/ }, (args) => ({
          path: args.path,
          namespace: 'no-css',
        }))
        build.onLoad({ filter: /.*/, namespace: 'no-css' }, () => ({
          contents: '',
          loader: 'js',
        }))
        build.onResolve({ filter: /^next\/navigation$/ }, () => ({
          path: path.join(here, 'ssr-navigation.ts'),
        }))
        build.onResolve({ filter: /^next\/link$/ }, () => ({
          path: path.join(system, 'link.tsx'),
        }))
      },
    },
  ],
})
if (!ssr.success) throw new AggregateError(ssr.logs)
const { renderPocket } = await import(ssr.outputs[0].path)
const noScriptBody = renderPocket()
const sprite = buildIconSprite()

const html = (title, body = '<div id="root"></div>', script = true) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>${title}</title><link rel="stylesheet" href="/${cssName}"></head><body>${body}${script ? `<script type="module" src="/${jsName}"></script>` : ''}</body></html>`

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/icons.svg')
      return new Response(sprite, {
        headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
      })
    if (url.pathname.startsWith('/fonts/'))
      return new Response(
        await readFile(
          path.join(root, 'system/fonts', path.basename(url.pathname))
        ),
        { headers: { 'Content-Type': 'font/woff2' } }
      )
    const output = outputs.get(url.pathname.slice(1))
    if (output)
      return new Response(output, {
        headers: {
          'Content-Type': url.pathname.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
        },
      })
    if (url.pathname === '/pocket-no-script')
      return new Response(html('Balance', noScriptBody, false), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    if (['/', '/article', '/pocket', '/elsewhere'].includes(url.pathname))
      return new Response(html('Quilltip Pocket fixture'), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    return new Response('Not found', { status: 404 })
  },
})
console.log(`Pocket fixtures: http://127.0.0.1:${PORT}`)
