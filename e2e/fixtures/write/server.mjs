/* global Bun */
// Run explicitly with Bun. Write suite fixture server (port 4300); it never
// ships as an app route. It bundles the desk and the editor inside the real
// application shell, with next/link, next/navigation and convex/react
// replaced by stand-ins, and plays the account (backend.mjs) behind
// /api/call. The run and user come from cookies (`qt_run`, `qt_user`).
//
// Controls (per run, `?run=` or the cookie):
//   /__delay?name=write:saveDraft&ms=5000      delay one function ('*': all)
//   /__hold?name=write:saveDraft&on=1          one function answers only after on=0
//   /__null?name=nftsV2:getMintProgress&on=1   one query answers null, as none should
//   /__fail?name=write:saveDraft&on=1          fail one function ('*': all mutations)
//   /__state                                  the run's drafts and calls
//   /__seed (POST JSON article)               add an article to the run
//   /__permanent?on=1                         permanent storage on
//   /__refuse?name=write:saveDraft&code=X     refuse one function by code
//   /__chain?v2=0&confirmMs=1500              tips on chain off; confirm delay
//   /__chain?outcome=failed|expired           how a sent request ends
//   /__chain?payoutOutdated=1                 tips go to an unconfirmed address
//   /__chain?lapsed=1                         a move proposal past its last ledger
//   /__chain?indexer=N                        the ledger the indexer last saw
//   /__chain?corePaused=1                     Core paused
//   /__chain?walletChangedElsewhere=1         a newer wallet the page has not read
//   /__chain?sent=ID                          a request for ID already sent
//   /__touch?id=X                             move a draft's time, not its words
//   /__reset                                  a fresh run
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { buildIconSprite } from '../../../system/iconSprite.ts'
import {
  PictureRefusedError,
  readImage,
} from '../../../convex/lib/imageUpload.ts'
import { PICTURE_REFUSED } from '../../../lib/security/pictureRefusal.ts'
import { seedProblem } from './collectible.ts'
import { call, hold, markSent, newId, reset, stateOf } from './backend.mjs'

const PORT = Number(process.env.WRITE_FIXTURE_PORT ?? 4300)
const ORIGIN = `http://127.0.0.1:${PORT}`
const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const system = path.join(root, 'e2e/fixtures/system')

const result = await Bun.build({
  entrypoints: [path.join(here, 'page.tsx')],
  target: 'browser',
  splitting: true,
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.NEXT_PUBLIC_CONVEX_URL': JSON.stringify(ORIGIN),
    'process.env.NEXT_PUBLIC_WRITE_SAVE_TIMEOUT_MS': '"3000"',
    'process.env': '{}',
  },
  plugins: [
    {
      name: 'write-collaborators',
      setup(build) {
        build.onResolve({ filter: /^\/fonts\// }, (args) => ({
          path: args.path,
          external: true,
        }))
        build.onResolve({ filter: /^next\/navigation$/ }, () => ({
          path: path.join(here, 'navigation.ts'),
        }))
        build.onResolve({ filter: /^next\/dynamic$/ }, () => ({
          path: path.join(here, 'next-dynamic.tsx'),
        }))
        build.onResolve({ filter: /^next\/link$/ }, () => ({
          path: path.join(system, 'link.tsx'),
        }))
        // The shell's declared sign-in sheet: the fixture registers its own.
        build.onResolve({ filter: /^\.\/signin$/ }, (args) =>
          args.importer.endsWith(path.join('shell', 'sheets', 'index.ts'))
            ? { path: path.join(here, 'signinSheets.ts') }
            : undefined
        )
        build.onResolve({ filter: /^@convex-dev\/auth\/react$/ }, () => ({
          path: path.join(system, 'auth-react.ts'),
        }))
        // The passkey tips stand-ins: driven by the tests (passkeyTips.ts).
        build.onResolve({ filter: /^@\/hooks\/write\/passkeyTips$/ }, () => ({
          path: path.join(here, 'passkeyTips.ts'),
        }))
        build.onResolve({ filter: /^convex\/react$/ }, () => ({
          path: path.join(here, 'convex-react.ts'),
        }))
        // The wallet and the network are fakes: nothing leaves the fixture.
        build.onResolve(
          { filter: /^@\/lib\/stellar\/v2\/wallet-kit$/ },
          () => ({
            path: path.join(here, 'fake-wallet-kit.ts'),
          })
        )
        build.onResolve(
          { filter: /^@\/lib\/stellar\/v2\/chain-runtime$/ },
          () => ({
            path: path.join(here, 'fake-chain-runtime.ts'),
          })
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
const entry = result.outputs.find((o) => o.kind === 'entry-point')
const jsName = path.basename(entry.path)
// Every stylesheet the build emits: with modules loaded on demand, the
// page's own styles are not the only CSS output. The page's own sheet goes
// first, whatever order the build lists them in: it states the cascade
// layer order, and a split sheet linked before it would declare its own
// layer first and lose to the base reset (a chip then had no padding).
const ownSheet = jsName.replace(/\.js$/, '.css')
const stylesheets = [...outputs.keys()]
  .filter((n) => n.endsWith('.css'))
  .sort((a, b) =>
    a === ownSheet ? -1 : b === ownSheet ? 1 : a.localeCompare(b)
  )
  .map((n) => `<link rel="stylesheet" href="/${n}">`)
  .join('')
if (!stylesheets.startsWith(`<link rel="stylesheet" href="/${ownSheet}">`))
  throw new Error(`The page's own stylesheet ${ownSheet} is not in the build`)

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"><title>Quilltip write fixture</title>${stylesheets}</head><body><div id="root"></div><script type="module" src="/${jsName}"></script></body></html>`

const PICTURE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 533"><rect width="800" height="533" fill="#d9cfbf"/><rect x="120" y="90" width="560" height="360" fill="#f4efe6"/></svg>`

const sprite = buildIconSprite()

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function cookies(request) {
  const out = {}
  for (const part of (request.headers.get('cookie') ?? '').split(/;\s*/)) {
    const at = part.indexOf('=')
    if (at > 0) out[part.slice(0, at)] = decodeURIComponent(part.slice(at + 1))
  }
  return out
}

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    // The icon sprite, as the app serves it (app/icons.svg/route.ts).
    if (url.pathname === '/icons.svg')
      return new Response(sprite, {
        headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
      })
    const jar = cookies(request)
    const run = url.searchParams.get('run') ?? jar.qt_run ?? 'default'
    const user = jar.qt_user || null
    const s = stateOf(run)

    if (url.pathname === '/api/call' && request.method === 'POST') {
      const { kind, name, args } = await request.json()
      const answer = await call(kind, run, user, name, args, ORIGIN)
      return json(answer.body, answer.status)
    }
    // The site's signed-out link check (app/api/handles/check/route.ts):
    // a status, or a code when there is no answer.
    if (url.pathname === '/api/handles/check' && request.method === 'POST') {
      const { handle } = await request.json()
      const answer = await call(
        'mutation',
        run,
        null,
        'handles:checkHandleSignedOut',
        { handle }
      )
      return answer.status === 200
        ? json({ status: answer.body.value.status })
        : json({ code: answer.body.data?.code ?? 'CHECK_UNAVAILABLE' })
    }
    if (url.pathname === '/__upload' && request.method === 'POST') {
      // The endpoint's own reader and answer (convex/uploadHttp.ts).
      const picture = await readImage(request).catch((error) => {
        if (error instanceof PictureRefusedError) return null
        throw error
      })
      const wait = s.delays.get('upload') ?? 0
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
      // Storage refusing, in its own words.
      if (s.fails.get('upload'))
        return new Response('Internal: storage bucket q-77 refused the write', {
          status: 500,
        })
      if (!picture) return json({ code: PICTURE_REFUSED }, 400)
      const storageId = newId('s')
      s.uploads.set(storageId, {
        bytes: await picture.arrayBuffer(),
        type: picture.type,
      })
      return json({ storageId })
    }
    if (url.pathname.startsWith('/api/storage/')) {
      const found = s.uploads.get(url.pathname.split('/').pop())
      return found
        ? new Response(found.bytes, { headers: { 'Content-Type': found.type } })
        : new Response(PICTURE, {
            headers: { 'Content-Type': 'image/svg+xml' },
          })
    }
    if (url.pathname === '/__delay') {
      s.delays.set(
        url.searchParams.get('name') ?? '*',
        Number(url.searchParams.get('ms') ?? 0)
      )
      return json({ ok: true })
    }
    if (url.pathname === '/__refuse') {
      const code = url.searchParams.get('code')
      const name = url.searchParams.get('name') ?? ''
      // The refusal's own fields, as the account sends them (`part`).
      const part = url.searchParams.get('part')
      if (code) s.refusals.set(name, part ? { code, part } : code)
      else s.refusals.delete(name)
      return json({ ok: true })
    }
    if (url.pathname === '/__hold') {
      hold(
        s,
        url.searchParams.get('name') ?? '',
        url.searchParams.get('on') === '1'
      )
      return json({ ok: true })
    }
    if (url.pathname === '/__null') {
      const name = url.searchParams.get('name') ?? ''
      if (url.searchParams.get('on') === '1') s.nulls.add(name)
      else s.nulls.delete(name)
      return json({ ok: true })
    }
    if (url.pathname === '/__fail') {
      s.fails.set(
        url.searchParams.get('name') ?? '*',
        url.searchParams.get('on') === '1'
      )
      return json({ ok: true })
    }
    if (url.pathname === '/__chain') {
      s.chainV2 = url.searchParams.get('v2') !== '0'
      if (url.searchParams.has('confirmMs'))
        s.confirmAfterMs = Number(url.searchParams.get('confirmMs'))
      if (url.searchParams.has('outcome'))
        s.chainOutcome = url.searchParams.get('outcome')
      if (url.searchParams.has('payoutOutdated'))
        s.payoutOutdated = url.searchParams.get('payoutOutdated') === '1'
      if (url.searchParams.has('lapsed'))
        s.moveLapsed = url.searchParams.get('lapsed') === '1'
      if (url.searchParams.has('indexer'))
        s.indexerLedger = Number(url.searchParams.get('indexer'))
      if (url.searchParams.has('corePaused'))
        s.corePaused = url.searchParams.get('corePaused') === '1'
      if (url.searchParams.has('walletChangedElsewhere'))
        s.walletChangedElsewhere =
          url.searchParams.get('walletChangedElsewhere') === '1'
      if (url.searchParams.has('sent'))
        markSent(s, url.searchParams.get('sent'))
      return json({ ok: true })
    }
    if (url.pathname === '/__passkey') {
      s.passkeys ??= new Map()
      if (url.searchParams.has('stage'))
        s.passkeys.set(
          url.searchParams.get('user') ?? user,
          url.searchParams.get('stage')
        )
      if (url.searchParams.has('retry'))
        s.passkeyRetry = url.searchParams.get('retry') !== '0'
      if (url.searchParams.has('registration'))
        s.passkeyRegistration = url.searchParams.get('registration') === '1'
      return json({ ok: true })
    }
    if (url.pathname === '/__permanent') {
      s.permanentStorage = url.searchParams.get('on') === '1'
      return json({ ok: true })
    }
    if (url.pathname === '/__permanent-status') {
      const article = s.articles.get(url.searchParams.get('id'))
      const status = url.searchParams.get('status')
      if (
        !article ||
        !['pending', 'uploaded', 'verified', 'failed'].includes(status)
      )
        return json({ ok: false }, 400)
      article.arweaveStatus = status
      const tx = url.searchParams.get('tx')
      if (tx) {
        article.arweaveTxId = tx
        article.arweaveContentHash = url.searchParams.get('hash')
        article.contentHash = 'ab'.repeat(32)
        article.contentHashSchema = 'quilltip-article-v1'
      }
      return json({ ok: true })
    }
    if (url.pathname === '/__state')
      return json({
        articles: [...s.articles.values()],
        calls: s.calls,
        users: [...s.users.values()],
        chain: Object.fromEntries(s.chain),
      })
    if (url.pathname === '/__seed' && request.method === 'POST') {
      const article = await request.json()
      const problem = seedProblem(article)
      if (problem) return json({ error: problem }, 400)
      const id = article._id ?? newId()
      s.articles.set(id, {
        _id: id,
        tags: [],
        published: false,
        updatedAt: Date.now(),
        ...article,
      })
      return json({ id })
    }
    // As a mint or a confirmed tip does: the account's time for the draft
    // moves, its title and words do not.
    if (url.pathname === '/__touch') {
      const a = s.articles.get(url.searchParams.get('id'))
      if (a) a.updatedAt = Math.max(Date.now(), a.updatedAt + 1)
      return json({ ok: Boolean(a), updatedAt: a?.updatedAt ?? null })
    }
    if (url.pathname === '/__reset') {
      reset(run)
      return json({ ok: true })
    }
    if (url.pathname.startsWith('/fonts/')) {
      // `qt_font_delay=<ms>`: fonts arrive late, so the page starts in the
      // fallback face.
      const late = Number(jar.qt_font_delay ?? 0)
      if (late > 0) await new Promise((r) => setTimeout(r, late))
      return new Response(
        await readFile(
          path.join(root, 'system/fonts', path.basename(url.pathname))
        ),
        { headers: { 'Content-Type': 'font/woff2' } }
      )
    }
    const output = outputs.get(url.pathname.slice(1))
    if (output)
      return new Response(output, {
        headers: {
          'Content-Type': url.pathname.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
        },
      })
    return new Response(page, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  },
})
console.log(`Write fixtures: ${ORIGIN}/write`)
