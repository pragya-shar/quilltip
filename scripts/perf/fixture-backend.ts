// A local stand-in for the public Convex queries, serving synthetic data from
// convex-fixture.ts. Browser checks build the app with
// NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:<port> and run against it, so they
// need no backend and no secrets.
//
// Two controls for the checks of a public page's time limit (they exist only
// in this stand-in, never in the app), each answering 204:
// - `POST /__delay?ms=N`: hold every later query answer for N ms (0 stops);
// - `POST /__fail?on=1|0`: fail every later query, or stop failing.
// A check that sets one sets it back when it ends.
//
// One control for the writer not-found paths (#685), also 204:
// - `POST /__route?username=H&answer=found|fail|off`: the route check
//   (`publicRoutes:resolvePublicRoute`) for handle H, and only for H, says
//   found or fails as a function that threw (560), while every other read
//   for H answers as before; `off` removes it. Scoped to one handle, so
//   tests running at the same time are not affected.
// - `GET /__route?username=H`: `{ "reads": n }`, the route checks asked for
//   handle H so far, whoever asked (the proxy or the page's moved lookup).

import { spawnSync } from 'child_process'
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
  let delayMs = 0
  let failing = false
  const routeAnswers = new Map<string, 'found' | 'fail'>()
  const routeReads = new Map<string, number>()
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/__route') {
      const reads = routeReads.get(url.searchParams.get('username') ?? '') ?? 0
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ reads }))
      return
    }
    if (request.method === 'POST' && url.pathname === '/__route') {
      const username = url.searchParams.get('username')
      const answer = url.searchParams.get('answer')
      if (!username || !['found', 'fail', 'off'].includes(answer ?? '')) {
        response.writeHead(400).end()
        return
      }
      if (answer === 'off') routeAnswers.delete(username)
      else routeAnswers.set(username, answer as 'found' | 'fail')
      response.writeHead(204).end()
      return
    }
    if (request.method === 'POST' && url.pathname === '/__delay') {
      delayMs = Math.max(0, Number(url.searchParams.get('ms')) || 0)
      response.writeHead(204).end()
      return
    }
    if (request.method === 'POST' && url.pathname === '/__fail') {
      failing = url.searchParams.get('on') === '1'
      response.writeHead(204).end()
      return
    }
    if (request.method === 'POST' && request.url === '/api/query') {
      // The in-process switch first, then the HTTP controls above (their
      // `delayMs` is a different setting, so it is not shadowed here).
      const { mode, slowPaths } = fixtureBackendBehaviour
      const behaviourDelayMs = fixtureBackendBehaviour.delayMs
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
        await new Promise((r) => setTimeout(r, behaviourDelayMs))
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
        await new Promise((r) => setTimeout(r, behaviourDelayMs))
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
      const routeHandle =
        body.path === 'publicRoutes:resolvePublicRoute' &&
        typeof args.username === 'string'
          ? args.username
          : undefined
      if (routeHandle !== undefined)
        routeReads.set(routeHandle, (routeReads.get(routeHandle) ?? 0) + 1)
      const routeAnswer =
        routeHandle !== undefined ? routeAnswers.get(routeHandle) : undefined
      const answer =
        failing || routeAnswer === 'fail'
          ? undefined
          : routeAnswer === 'found'
            ? { value: { kind: 'found' } }
            : answerFixtureQuery(body.path, args)
      if (delayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      if (response.destroyed) return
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
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE')
      console.error(busyPortMessage(port, portHolders(port)))
    else console.error(`Fixture backend could not listen on ${port}:`, error)
    process.exit(1)
  })
  server.on('listening', () =>
    console.log(`Fixture backend listening on 127.0.0.1:${port}`)
  )
  server.listen(port, '127.0.0.1')
  return server
}

/** The processes listening on `port`, as `lsof` names them; none when
 * `lsof` is missing or refuses. */
export function portHolders(port: number): string[] {
  try {
    const run = spawnSync(
      'lsof',
      ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'],
      { encoding: 'utf8', timeout: 2000 }
    )
    if (run.status !== 0 || !run.stdout) return []
    return holdersFromLsof(run.stdout)
  } catch {
    return []
  }
}

/** `lsof -Fpc` output as "name (pid n)", one per process. */
export function holdersFromLsof(output: string): string[] {
  const holders: string[] = []
  let pid = ''
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1)
    else if (line.startsWith('c') && pid) {
      holders.push(`${line.slice(1)} (pid ${pid})`)
      pid = ''
    }
  }
  return holders
}

/** Why the check stopped when its backend port is taken, and what to do. */
export function busyPortMessage(port: number, holders: readonly string[]) {
  return [
    `The fixture backend's port ${port} is in use` +
      (holders.length ? ` by ${holders.join(', ')}.` : '.'),
    'Another server would answer the app, so the check stops before it measures.',
    'Use a free port of your own for both the build and the check:',
    `  NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:<port> bun run build`,
    `  PERF_CONVEX_PORT=<port> <the check>`,
  ].join('\n')
}
