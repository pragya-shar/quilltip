// A local stand-in for the public Convex queries, serving synthetic data from
// convex-fixture.ts. Browser checks build the app with
// NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:<port> and run against it, so they
// need no backend and no secrets.

import { createHash } from 'crypto'
import { createServer, type Server } from 'http'
import { answerFixtureQuery } from './convex-fixture'
import { PAUSED_BODY } from './paused-deployment-fixture'

/**
 * How the backend answers queries, for checks of a slow or failing backend:
 * - normal: at once;
 * - slow: after `delayMs`;
 * - silent: never (the request stays open until its client gives up);
 * - error: at once, with a server error (500);
 * - wrong: at once, as a function that threw (Convex's 560), which the app
 *   must not read as an outage (#609);
 * - slow-once: the next query after `delayMs`, then all at once;
 * - paused: as a paused deployment answers (HTTP 200 with an error body,
 *   scripts/perf/paused-deployment-fixture.ts).
 *
 * `reads` counts the queries received and `open` the requests not yet
 * answered or closed, so a check can prove that a late read was aborted.
 */
export const fixtureBackendBehaviour: {
  mode:
    | 'normal'
    | 'slow'
    | 'silent'
    | 'error'
    | 'wrong'
    | 'slow-once'
    | 'paused'
  delayMs: number
  /** When set, only these query paths are slow; the rest answer at once. */
  slowPaths?: string[]
  /** When set, only these query paths answer wrongly; the rest answer. */
  wrongPaths?: string[]
  reads: number
  open: number
} = { mode: 'normal', delayMs: 0, reads: 0, open: 0 }

/**
 * Queries answered, by function path (#630). Every query is counted once its
 * body has been read, so a check can state the backend reads a page view
 * makes. `resetFixtureBackendReads` starts a new count.
 */
export const fixtureBackendReads = new Map<string, number>()

/**
 * When set, only queries that carry this run id (the app's server sends it
 * when started with PERF_RUN_TOKEN, lib/seo/publicQuery.ts) are counted in
 * `fixtureBackendReads`; the others, from another process using the same
 * port, are counted in `foreignBackendReads` (#630).
 */
export const fixtureRun: { token?: string } = {}
export const foreignBackendReads = new Map<string, number>()

export function resetFixtureBackendReads() {
  fixtureBackendReads.clear()
  foreignBackendReads.clear()
}

export function startFixtureBackend(port: number): Server {
  const server = createServer(async (request, response) => {
    if (request.method === 'POST' && request.url === '/api/query') {
      const { mode, delayMs, slowPaths } = fixtureBackendBehaviour
      fixtureBackendBehaviour.reads += 1
      fixtureBackendBehaviour.open += 1
      let counted = true
      const settle = () => {
        if (counted) fixtureBackendBehaviour.open -= 1
        counted = false
      }
      response.on('finish', settle)
      response.on('close', settle)
      if (mode === 'silent') return
      if (mode === 'paused') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(PAUSED_BODY))
        return
      }
      if (mode === 'wrong' && !fixtureBackendBehaviour.wrongPaths) {
        response.writeHead(560, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            status: 'error',
            errorMessage: 'Fixture function failed',
          })
        )
        return
      }
      if (mode === 'slow-once') {
        fixtureBackendBehaviour.mode = 'normal'
        await new Promise((r) => setTimeout(r, delayMs))
      }
      if (mode === 'error') {
        response.writeHead(500, { 'content-type': 'text/plain' })
        response.end('Fixture backend error')
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        path: string
        args: Record<string, unknown> | Record<string, unknown>[]
      }
      const runOf = request.headers['x-quilltip-perf-run']
      const counter =
        fixtureRun.token && runOf !== fixtureRun.token
          ? foreignBackendReads
          : fixtureBackendReads
      counter.set(body.path, (counter.get(body.path) ?? 0) + 1)
      if (mode === 'slow' && (!slowPaths || slowPaths.includes(body.path)))
        await new Promise((r) => setTimeout(r, delayMs))
      if (
        mode === 'wrong' &&
        fixtureBackendBehaviour.wrongPaths?.includes(body.path)
      ) {
        response.writeHead(560, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            status: 'error',
            errorMessage: 'Fixture function failed',
          })
        )
        return
      }
      const args = Array.isArray(body.args) ? (body.args[0] ?? {}) : body.args
      const answer = answerFixtureQuery(body.path, args)
      response.writeHead(answer ? 200 : 560, {
        'content-type': 'application/json',
      })
      response.end(
        JSON.stringify(
          answer
            ? { status: 'success', value: answer.value }
            : { status: 'error', errorMessage: `No fixture for ${body.path}` }
        )
      )
      return
    }
    response.writeHead(404).end()
  })
  // The browser client opens a sync socket. Accept it and stay quiet, so pages
  // keep the server-rendered data, as they do until live data arrives.
  server.on('upgrade', (request, socket) => {
    const key = request.headers['sec-websocket-key']
    if (!key) return socket.destroy()
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
        `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    socket.on('data', () => {})
    socket.on('error', () => {})
  })
  // A busy port means another server would answer the app's queries; stop
  // rather than measure against it.
  server.on('error', (error) => {
    console.error(`Fixture backend could not listen on ${port}:`, error)
    process.exit(1)
  })
  server.on('listening', () =>
    console.log(`Fixture backend listening on 127.0.0.1:${port}`)
  )
  server.listen(port, '127.0.0.1')
  return server
}
