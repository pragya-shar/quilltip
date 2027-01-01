/* global Bun */
// Run explicitly with Bun. Read suite fixture server (port 4220); it never
// ships as an app route. It renders the fixture article's body with the
// server renderer (lib/tiptap/renderReadingHtml), bundles the article view
// inside the real application shell with next/link, next/navigation and
// convex/react replaced by stand-ins, and plays the payments backend: it
// accepts a tip's request id once. State is kept per `?run=`, so tests in
// parallel do not see each other. No backend, no secrets.
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { createElement as h } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import sharp from 'sharp'
import { CoverPage } from './cover.tsx'
import { buildIconSprite } from '../../../system/iconSprite.ts'
import { READING_INPUT_SCRIPT } from '../../../components/read/readingInput.ts'
import { EARLY_TIP_SCRIPT } from '../../../shell/earlyTipScript.ts'

const PORT = Number(process.env.READ_FIXTURE_PORT ?? 4220)
const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const system = path.join(root, 'e2e/fixtures/system')

const { renderReadingHtml } = await import(
  path.join(root, 'lib/tiptap/renderReadingHtml.ts')
)
const { CONTENT, LONG_CONTENT, WORDS_CONTENT, ARTICLE_PATH, WRITER } =
  await import(path.join(here, 'article.ts'))
const body = renderReadingHtml(CONTENT).html
const wordsBody = renderReadingHtml(WORDS_CONTENT).html
const longBody = renderReadingHtml(LONG_CONTENT).html
if (!body || !wordsBody || !longBody)
  throw new Error('The fixture article did not render')

const result = await Bun.build({
  entrypoints: [path.join(here, 'page.tsx')],
  target: 'browser',
  define: {
    'process.env.NODE_ENV': '"production"',
    // READ_FIXTURE_FIRST_TIP=1: the article built with the first-tip path
    // on (the newcomer-article, read-renew and wallet tip suites); off for
    // every other suite.
    'process.env.NEXT_PUBLIC_FIRST_TIP':
      process.env.READ_FIXTURE_FIRST_TIP === '1' ? '"passkey"' : '""',
    // READ_FIXTURE_WALLET_TIP=1: the article built with Tip from wallet on
    // (the wallet tip and newcomer-article suites); off for every other
    // suite.
    'process.env.NEXT_PUBLIC_WALLET_TIP':
      process.env.READ_FIXTURE_WALLET_TIP === '1' ? '"on"' : '""',
    // The held-tip reload test answers state reads on this origin.
    'process.env.NEXT_PUBLIC_CONVEX_URL':
      process.env.READ_FIXTURE_FIRST_TIP === '1' ? '"/fixture"' : '""',
    'process.env': '{}',
  },
  plugins: [
    {
      name: 'read-collaborators',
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
        // The sign-in package's sheet declarations (the real sheet and its
        // auth client), replaced by the system fixture's stand-in, as there.
        build.onResolve({ filter: /^\.\/signin$/ }, (args) =>
          args.importer.endsWith(path.join('shell', 'sheets', 'index.ts'))
            ? { path: path.join(system, 'demoSignIn.ts') }
            : undefined
        )
        // The Pocket's sheets, with a stand-in for quick tips.
        build.onResolve({ filter: /^\.\/pocket$/ }, (args) =>
          args.importer.endsWith(path.join('shell', 'sheets', 'index.ts'))
            ? { path: path.join(here, 'pocketSheets.ts') }
            : undefined
        )
        build.onResolve({ filter: /^@convex-dev\/auth\/react$/ }, () => ({
          path: path.join(system, 'auth-react.ts'),
        }))
        build.onResolve({ filter: /^convex\/react$/ }, () => ({
          path: path.join(here, 'convex-react.ts'),
        }))
        build.onResolve({ filter: /^\.\/LineEngine$/ }, (args) =>
          args.importer.endsWith('/ReaderIsland.tsx')
            ? { path: path.join(here, 'lineEngine.ts') }
            : undefined
        )
        // The page's clock: the suite's presses stand for a reader who has
        // been on the page a while, unless `?arrive=real` (./pageShown.ts).
        build.onResolve({ filter: /^\.\/pageShown$/ }, (args) =>
          args.importer.includes('/e2e/fixtures/')
            ? undefined
            : { path: path.join(here, 'pageShown.ts') }
        )
        // The tip bar's money layer, delayed or failed by `?tipbar=`.
        build.onResolve({ filter: /\/liveTipLoader$/ }, (args) =>
          args.importer.includes('/e2e/fixtures/')
            ? undefined
            : { path: path.join(here, 'liveTipLoader.ts') }
        )
        // The writer page's tip bar, later than its page by `?dock=late`.
        build.onResolve({ filter: /\/firstTipKit$/ }, (args) =>
          args.importer.endsWith('/WriterDock.tsx')
            ? { path: path.join(here, 'dockKit.ts') }
            : undefined
        )
        // The arrival after a first publish: a stand-in for Write's.
        build.onResolve({ filter: /\/liveArrivalLoader$/ }, (args) =>
          args.importer.includes('/e2e/fixtures/')
            ? undefined
            : { path: path.join(here, 'liveArrivalLoader.ts') }
        )
        // Tip from wallet's wallet and server: an emulated pair.
        build.onResolve({ filter: /\/walletTipLoader$/ }, (args) =>
          args.importer.includes('/e2e/fixtures/')
            ? undefined
            : { path: path.join(here, 'walletTipLoader.ts') }
        )
        build.onResolve({ filter: /\/receiptLoader$/ }, () => ({
          path: path.join(here, 'receiptLoader.ts'),
        }))
        // A chosen line's Keep and Share, held or failed by `?line-acts=`.
        build.onResolve({ filter: /\/lineActsLoader$/ }, (args) =>
          args.importer.includes('/e2e/fixtures/')
            ? undefined
            : { path: path.join(here, 'lineActsLoader.ts') }
        )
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

const pageOf = (body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>Quilltip read fixture</title><script>${READING_INPUT_SCRIPT}</script><link rel="stylesheet" href="/${cssName}"></head><body><div id="root"></div><script>window.__READ_BODY__=${JSON.stringify(body)}</script><script type="module" src="/${jsName}"></script></body></html>`
const page = pageOf(body)
/** `?body=words`: the article with the lines of `WORDS`. */
const wordsPage = pageOf(wordsBody)
/** `?body=long`: the article with a sentence of 1,489 characters. */
const longPage = pageOf(longBody)

// `?early=1`: the page as the server sends it before the scripts run. The
// dock's tip button is in the HTML with the amount the first paint states,
// and the shell's early-tip script holds a press on it (shell/earlyTip.ts)
// until the bar mounts and takes it.
const earlyPage = page
  .replace('</head>', `<script>${EARLY_TIP_SCRIPT}</script></head>`)
  .replace(
    '<div id="root"></div>',
    '<div id="root"><div class="qt-read__dock"><div class="qt-read__control"><div class="qt-tip"><button type="button" class="qt-tip__button" data-early-tip="100">Tip Tomás $1</button></div></div></div></div>'
  )

// The writer's page (`/{username}`): only its heading, for the link out of
// the receipt.
const WRITER_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tomás Reyes</title></head><body><main><h1>Tomás Reyes</h1></main></body></html>`

// The sentence vectors page (`/vectors`): each case, and the rendered HTML
// of the cases with one block, for the view's path in the browser.
const { canonicalText } = await import(
  path.join(root, 'lib/passages/sentences.ts')
)
const { identityVectors: vectorFile } = await import(
  path.join(root, 'lib/passages/vectors/index.ts')
)
const vectorCases = vectorFile.cases.map(({ name, content }) => ({
  name,
  content,
  html:
    canonicalText(content).blocks.length === 1
      ? (renderReadingHtml(content).html ?? null)
      : null,
}))
const vectorBuild = await Bun.build({
  entrypoints: [path.join(here, 'vectors.ts')],
  target: 'browser',
})
if (!vectorBuild.success) throw new AggregateError(vectorBuild.logs)
const vectorJs = await vectorBuild.outputs[0].text()
const vectorPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sentence vectors</title></head><body><script>window.__VECTORS__=${JSON.stringify(vectorCases).replace(/</g, '\\u003c')}</script><script type="module" src="/vectors.js"></script></body></html>`

const LEDGER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 533"><rect width="800" height="533" fill="#d9cfbf"/><rect x="120" y="90" width="560" height="360" fill="#f4efe6"/><path d="M400 90v360" stroke="#b9ad99" stroke-width="4"/></svg>`

// A cover and its smaller copy, each in one colour, so a picture of the page
// says which one is drawn. `/cover`: the article's cover as the server sends
// it, with what React puts in the head, and no script of ours; with
// `?react=yes`, React takes the page over (coverTakeover.tsx).
const COVERS = {
  'full.png': { width: 1600, height: 900, background: '#1d4ed8' },
  'small.png': { width: 1100, height: 619, background: '#b91c1c' },
}
const coverFiles = new Map(
  await Promise.all(
    Object.entries(COVERS).map(async ([name, create]) => [
      name,
      await sharp({ create: { ...create, channels: 3 } })
        .png()
        .toBuffer(),
    ])
  )
)
const takeover = await Bun.build({
  entrypoints: [path.join(here, 'coverTakeover.tsx')],
  target: 'browser',
  define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
})
if (!takeover.success) throw new AggregateError(takeover.logs)
const takeoverJs = await takeover.outputs[0].text()
const coverPage = async (key, small, react) => {
  const file = (name) => `/images/cover/${key}/${name}`
  const props = {
    stylesheet: `/${cssName}`,
    src: file('full.png'),
    small: small ? file('small.png') : null,
  }
  const page = await renderToReadableStream(
    h(CoverPage, props),
    react
      ? {
          bootstrapScriptContent: `window.__COVER__=${JSON.stringify(props)}`,
          bootstrapModules: ['/coverTakeover.js'],
        }
      : {}
  )
  await page.allReady
  return page
}

/** Per run: tip requests seen, accepted request ids, saved mutations. */
const runs = new Map()
const stateOf = (url) => {
  const run = url.searchParams.get('run') ?? 'default'
  if (!runs.has(run))
    runs.set(run, {
      requests: 0,
      accepted: new Map(),
      mutations: [],
      covers: [],
      hold: null,
    })
  return runs.get(run)
}
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const sprite = buildIconSprite()

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    // A press the page's real clock would have refused (./pageShown.ts):
    // one line, to name the cases that press with the page.
    if (url.pathname === '/api/with-page') {
      console.log(
        `WITH-PAGE|${PORT}|${url.searchParams.get('run')}|${url.searchParams.get('ms')}`
      )
      return new Response(null, { status: 204 })
    }
    // The icon sprite, as the app serves it (app/icons.svg/route.ts).
    if (url.pathname === '/icons.svg')
      return new Response(sprite, {
        headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
      })
    const state = stateOf(url)
    if (url.pathname === '/api/tips' && request.method === 'POST') {
      const entry = await request.json()
      state.requests++
      // Held: the answer waits until the spec releases it (a reload then
      // drops this answer, and the outbox resends).
      if (state.hold) await state.hold.promise
      if (!state.accepted.has(entry.requestId))
        state.accepted.set(entry.requestId, entry)
      return json({ ok: true, requestId: entry.requestId })
    }
    if (url.pathname === '/api/tips')
      return json({
        requests: state.requests,
        accepted: [...state.accepted.values()],
      })
    // A refusal waits as an answer does: through a hold, never counted.
    if (url.pathname === '/api/wait') {
      if (state.hold) await state.hold.promise
      return json({ ok: true })
    }
    if (url.pathname === '/api/hold') {
      let release
      const promise = new Promise((resolve) => (release = resolve))
      state.hold = { promise, release }
      return json({ ok: true })
    }
    if (url.pathname === '/api/release') {
      state.hold?.release()
      state.hold = null
      return json({ ok: true })
    }
    if (url.pathname === '/api/mutations' && request.method === 'POST') {
      const mutation = await request.json()
      state.mutations.push(mutation)
      // A shared line's code, in the share code alphabet.
      if (mutation.name === 'shares:create') return json({ code: 'k7m2p9qa' })
      return json({ id: `h${state.mutations.length}` })
    }
    if (url.pathname === '/api/mutations') return json(state.mutations)
    // Which cover was asked for, and what its host was told. A run ending in
    // `-late` waits for the full one.
    const [, coverRun, coverName] =
      /^\/images\/cover\/([\w-]+)\/([\w.]+)$/.exec(url.pathname) ?? []
    if (coverFiles.has(coverName)) {
      stateOf(new URL(`/?run=${coverRun}`, url)).covers.push({
        name: coverName,
        referer: request.headers.get('referer'),
      })
      if (coverName === 'full.png' && coverRun.endsWith('-late'))
        await new Promise((resolve) => setTimeout(resolve, 1500))
      return new Response(coverFiles.get(coverName), {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'private, max-age=2592000',
        },
      })
    }
    if (url.pathname === '/api/covers') return json(state.covers)
    if (url.pathname === '/cover')
      return new Response(
        await coverPage(
          url.searchParams.get('run'),
          url.searchParams.get('small') !== 'no',
          url.searchParams.get('react') === 'yes'
        ),
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      )
    if (url.pathname === '/images/ledger.svg')
      return new Response(LEDGER_SVG, {
        headers: { 'Content-Type': 'image/svg+xml' },
      })
    if (url.pathname.startsWith('/fonts/'))
      return new Response(
        await readFile(
          path.join(root, 'system/fonts', path.basename(url.pathname))
        ),
        { headers: { 'Content-Type': 'font/woff2' } }
      )
    if (url.pathname === '/vectors')
      return new Response(vectorPage, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    if (url.pathname === '/vectors.js')
      return new Response(vectorJs, {
        headers: { 'Content-Type': 'text/javascript' },
      })
    if (url.pathname === '/coverTakeover.js')
      return new Response(takeoverJs, {
        headers: { 'Content-Type': 'text/javascript' },
      })
    const output = outputs.get(url.pathname.slice(1))
    if (output)
      return new Response(output, {
        headers: {
          'Content-Type': url.pathname.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
        },
      })
    if (url.pathname === '/' || url.pathname === ARTICLE_PATH)
      return new Response(
        url.searchParams.get('early') === '1'
          ? earlyPage
          : url.searchParams.get('body') === 'words'
            ? wordsPage
            : url.searchParams.get('body') === 'long'
              ? longPage
              : page,
        {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }
      )
    // The writer's page: a stand-in the receipt's link lands on.
    if (url.pathname === `/${WRITER}`)
      return new Response(WRITER_PAGE, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    return new Response('Not found', { status: 404 })
  },
})
console.log(`Read fixtures: http://127.0.0.1:${PORT}${ARTICLE_PATH}`)
