/* global Bun */
// Run explicitly with Bun. The newcomer fixture server (port 4290; set
// NEWCOMER_FIXTURE_PORT to move it); it never ships as an app route. It
// bundles the first-tip sheet inside the real application shell, with an
// article and tip bar that stand in for the article view, fixture services
// (./services.ts) and stand-ins for the sign-in and Add money bodies. No
// backend, no secrets.
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { buildIconSprite } from '../../../system/iconSprite.ts'

const PORT = Number(process.env.NEWCOMER_FIXTURE_PORT ?? 4290)
const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const system = path.join(root, 'e2e/fixtures/system')
const result = await Bun.build({
  entrypoints: [path.join(here, 'page.tsx')],
  target: 'browser',
  splitting: true,
  format: 'esm',
  // A deployment URL, so the payments store reads the session token under
  // its key (lib/payments/store.ts); session.ts writes that token, as
  // Convex Auth does at a sign-in.
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env': JSON.stringify({
      NEXT_PUBLIC_CONVEX_URL: 'https://newcomer-fixture.invalid',
      // Testnet, for the live key request of `?key=live` (stand-in ids).
      NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
      NEXT_PUBLIC_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
      NEXT_PUBLIC_TAB_CONTRACT_ID:
        'CADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP5KR',
    }),
  },
  plugins: [
    {
      name: 'newcomer-collaborators',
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
        build.onResolve(
          { filter: /components\/signin\/sheets\/SignIn$/ },
          () => ({ path: path.join(here, 'SignInStandIn.tsx') })
        )
        build.onResolve(
          { filter: /components\/pocket\/sheets\/AddMoney$/ },
          () => ({ path: path.join(here, 'AddMoneyStandIn.tsx') })
        )
      },
    },
  ],
})
if (!result.success) throw new AggregateError(result.logs)
const outputs = new Map(
  await Promise.all(
    result.outputs.map(async (o) => [
      path.relative(result.outputs[0].path.replace(/[^/]+$/, ''), o.path),
      await o.text(),
    ])
  )
)
const entry = path.basename(
  result.outputs.find((o) => o.kind === 'entry-point').path
)
// The entry's stylesheet first: it declares the cascade layers' order,
// which a lazily loaded sheet's stylesheet must not set by coming first.
const entryCss = entry.replace(/\.js$/, '.css')
const css = [...outputs.keys()]
  .filter((n) => n.endsWith('.css'))
  .sort((a, b) =>
    a === entryCss ? -1 : b === entryCss ? 1 : a.localeCompare(b)
  )

// A stamp per start, so a browser never keeps an older build's files.
const stamp = Date.now().toString(36)
const html = (title) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>${title}</title><link rel="preload" href="/fonts/literata-latin-normal.woff2" as="font" type="font/woff2" crossorigin>${css.map((n) => `<link rel="stylesheet" href="/${n}?v=${stamp}">`).join('')}</head><body><div id="root"></div><script type="module" src="/${entry}?v=${stamp}"></script></body></html>`

// The icon sprite, as the app serves it (app/icons.svg/route.ts).
const sprite = buildIconSprite()

async function fetch(request) {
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
  if (['/', '/tomas/ledger'].includes(url.pathname))
    return new Response(html('Quilltip newcomer fixture'), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  return new Response('Not found', { status: 404 })
}

// Passkeys need a host name, so the address is localhost; iOS Simulator
// Safari resolves it to ::1, so both loopbacks listen (IPv6 when present).
Bun.serve({ hostname: '127.0.0.1', port: PORT, idleTimeout: 0, fetch })
try {
  Bun.serve({ hostname: '::1', port: PORT, idleTimeout: 0, fetch })
} catch {
  // No IPv6 loopback here: 127.0.0.1 is enough for Playwright.
}
console.log(`Newcomer fixtures: http://127.0.0.1:${PORT}`)
