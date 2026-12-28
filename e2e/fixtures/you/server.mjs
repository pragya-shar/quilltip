/* global Bun */
// Run explicitly with Bun. You fixture server (port 4280); it never ships
// as an app route. It bundles You in the real application shell with the
// backend, Convex hooks, auth actions, photo upload, next/link and
// next/navigation replaced by stand-ins (see page.tsx). No network.
import path from 'node:path'
import { buildIconSprite } from '../../../system/iconSprite.ts'

const PORT = Number(process.env.YOU_FIXTURE_PORT ?? 4280)
const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const system = path.join(root, 'e2e/fixtures/system')

const result = await Bun.build({
  entrypoints: [path.join(here, 'page.tsx')],
  target: 'browser',
  define: {
    'process.env.NODE_ENV': '"production"',
    // As next.config.ts sets it once app/(app) has a sign-in page.
    'process.env.NEXT_PUBLIC_SIGN_IN_PATH': '"/signin"',
    // Nothing answers here: a test answers a call on this origin itself.
    'process.env.NEXT_PUBLIC_CONVEX_URL': '"/fixture"',
    'process.env': '{}',
  },
  plugins: [
    {
      name: 'you-collaborators',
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
        build.onResolve({ filter: /^convex\/react$/ }, () => ({
          path: path.join(here, 'convex-react.ts'),
        }))
        build.onResolve({ filter: /^@convex-dev\/auth\/react$/ }, () => ({
          path: path.join(here, 'auth-react.ts'),
        }))
        build.onResolve({ filter: /^@\/lib\/upload$/ }, () => ({
          path: path.join(here, 'upload.ts'),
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
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>Quilltip You fixture</title><link rel="stylesheet" href="/${cssName}"></head><body><div id="root"></div><script type="module" src="/${jsName}"></script></body></html>`

const sprite = buildIconSprite()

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
    if (url.pathname.startsWith('/images/'))
      return new Response(
        Bun.file(path.join(root, 'public/images', path.basename(url.pathname)))
      )
    if (url.pathname.startsWith('/fonts/'))
      return new Response(
        Bun.file(path.join(root, 'system/fonts', path.basename(url.pathname)))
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
    if (url.pathname.includes('.'))
      return new Response('Not found', { status: 404 })
    return new Response(page, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  },
})
console.log(`You fixtures: http://127.0.0.1:${PORT}/you`)
