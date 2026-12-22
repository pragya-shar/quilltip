/**
 * Real-browser header proof (Chromium and WebKit) for the analytics relay POST.
 *
 * Serves an article-like path on loopback (`127.0.0.1:0`) with an HttpOnly
 * session cookie, executes the exact `ANALYTICS_FETCH_INIT` options from
 * `lib/analytics/track.ts` in both Chromium and WebKit, records the real wire
 * headers received by the loopback server, and proves:
 *   1. `Origin` equals the page's own origin (never `"null"`, never missing).
 *   2. Neither `Referer` nor `Cookie` is sent.
 *   3. The real `POST` handler in `app/api/analytics/route.ts` accepts those
 *      exact headers (`204`) and forwards one page-kind-only event to a local
 *      loopback sink, while still refusing `Origin: null` with `403`.
 *
 * Usage (heavy lane, no backend required):
 *   bun scripts/beta/analytics-browser-headers.ts
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { chromium, webkit } from '@playwright/test'
import { ANALYTICS_FETCH_INIT } from '../../lib/analytics/track'
import { POST } from '../../app/api/analytics/route'

const TEST_ID = '0b7e3a52-8c1f-4d2e-9a6b-3f4c5d6e7f80'

type CapturedRequest = {
  headers: http.IncomingHttpHeaders
  body: string
}

async function startServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${address.port}` }
}

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

function toWebHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

async function main(): Promise<number> {
  const sinkReceived: { headers: http.IncomingHttpHeaders; body: string }[] = []
  const sink = await startServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      sinkReceived.push({
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })
      res.writeHead(200)
      res.end()
    })
  })

  let captured: CapturedRequest | null = null
  const app = await startServer((req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/ada_lovelace/')) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': 'session=secret_account_cookie; Path=/; HttpOnly',
      })
      res.end(
        '<!doctype html><html><head><title>Notes on the Analytical Engine</title></head><body><main>Article</main></body></html>'
      )
      return
    }
    if (req.method === 'POST' && req.url === '/api/analytics') {
      const chunks: Buffer[] = []
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      req.on('end', () => {
        captured = {
          headers: { ...req.headers },
          body: Buffer.concat(chunks).toString('utf8'),
        }
        res.writeHead(204)
        res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  const prevEnv = {
    NEXT_PUBLIC_ANALYTICS_ENABLED: process.env.NEXT_PUBLIC_ANALYTICS_ENABLED,
    ANALYTICS_POSTHOG_KEY: process.env.ANALYTICS_POSTHOG_KEY,
    ANALYTICS_REGION: process.env.ANALYTICS_REGION,
    ANALYTICS_POSTHOG_HOST: process.env.ANALYTICS_POSTHOG_HOST,
    ANALYTICS_ALLOW_LOOPBACK_HOST: process.env.ANALYTICS_ALLOW_LOOPBACK_HOST,
    VERCEL: process.env.VERCEL,
  }

  process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = 'true'
  process.env.ANALYTICS_POSTHOG_KEY = 'phc_browser_header_check'
  process.env.ANALYTICS_REGION = 'eu'
  process.env.ANALYTICS_POSTHOG_HOST = sink.baseUrl
  process.env.ANALYTICS_ALLOW_LOOPBACK_HOST = 'true'
  delete process.env.VERCEL

  const failures: string[] = []
  try {
    const engines = [
      ['chromium', chromium],
      ['webkit', webkit],
    ] as const

    for (const [name, browserType] of engines) {
      captured = null
      const sinkCountBefore = sinkReceived.length
      const browser = await browserType.launch()
      try {
        const context = await browser.newContext()
        const page = await context.newPage()
        await page.goto(
          `${app.baseUrl}/ada_lovelace/notes-on-the-analytical-engine?ref=secret`
        )
        const payload = JSON.stringify({
          event: '$pageview',
          distinctId: TEST_ID,
          path: '/[writer]/[article]',
          properties: {},
        })
        await page.evaluate(
          async ({ init, body }) => {
            await fetch('/api/analytics', { ...init, body })
          },
          { init: ANALYTICS_FETCH_INIT, body: payload }
        )
      } finally {
        await browser.close()
      }

      if (!captured) {
        failures.push(`${name}: no POST /api/analytics request captured`)
        continue
      }
      const reqCapture: CapturedRequest = captured

      const origin = reqCapture.headers.origin
      const referer = reqCapture.headers.referer
      const cookie = reqCapture.headers.cookie
      const secFetchSite = reqCapture.headers['sec-fetch-site']

      const relayResponse = await POST(
        new Request(`${app.baseUrl}/api/analytics`, {
          method: 'POST',
          headers: toWebHeaders(reqCapture.headers),
          body: reqCapture.body,
        })
      )

      const nullOriginResponse = await POST(
        new Request(`${app.baseUrl}/api/analytics`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'null',
            ...(typeof secFetchSite === 'string'
              ? { 'sec-fetch-site': secFetchSite }
              : {}),
          },
          body: reqCapture.body,
        })
      )

      console.log(
        `${name}: origin=${String(origin)} sec-fetch-site=${String(secFetchSite)} referer=${referer === undefined ? 'absent' : String(referer)} cookie=${cookie === undefined ? 'absent' : 'PRESENT'} relay=${relayResponse.status} null-origin-control=${nullOriginResponse.status}`
      )

      if (origin !== app.baseUrl) {
        failures.push(
          `${name}: expected Origin=${app.baseUrl}, got ${String(origin)}`
        )
      }
      if (referer !== undefined) {
        failures.push(`${name}: unexpected Referer header: ${String(referer)}`)
      }
      if (cookie !== undefined) {
        failures.push(`${name}: unexpected Cookie header sent`)
      }
      if (relayResponse.status !== 204) {
        failures.push(
          `${name}: relay rejected captured browser headers with ${relayResponse.status}`
        )
      }
      if (nullOriginResponse.status !== 403) {
        failures.push(
          `${name}: relay failed to reject Origin: null control (got ${nullOriginResponse.status})`
        )
      }
      if (sinkReceived.length !== sinkCountBefore + 1) {
        failures.push(
          `${name}: expected 1 sink event, got ${sinkReceived.length - sinkCountBefore}`
        )
      }
    }
  } finally {
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await closeServer(app.server)
    await closeServer(sink.server)
  }

  if (failures.length > 0) {
    console.error('\nAnalytics browser header proof FAILED:')
    for (const failure of failures) console.error(`- ${failure}`)
    return 1
  }
  console.log('\nAnalytics browser header proof PASSED (Chromium + WebKit).')
  return 0
}

process.exit(await main())
