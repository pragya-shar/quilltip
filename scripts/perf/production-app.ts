// Starts `next start` for the perf and browser checks, unless PERF_BASE_URL
// points at a server that is already running, and for the sign-in suite
// (scripts/auth-e2e/run.ts), which always starts its own.
//
// Several checks can run on one machine at once. The helper makes sure a
// check measures the server it started and the fixture backend it started:
// - the app binds a port the OS picks (`next start -p 0`) and the helper reads
//   it from the app's "- Local:" line, so no other process can take the
//   port first; a port variable (PERF_APP_PORT and the others) names an exact
//   port instead, which is used as it is, with no retry;
// - it stops when that named port already answers or is taken, when
//   `next start` exits before it answers, or when the answering server
//   serves another build;
// - given the fixture backend, it stops unless that backend receives the
//   app's queries. The backend's port is fixed when the app is built, by
//   NEXT_PUBLIC_CONVEX_URL, so the build and the check must agree on it.

import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { promises as dns } from 'dns'
import { readFileSync } from 'fs'
import type { Server } from 'http'
import { createServer } from 'net'
import { join } from 'path'
import { httpGet } from './port-state'

const START_TIMEOUT_MS = 60_000
/** Longest the app may take to print the port it bound. */
const PORT_LINE_TIMEOUT_MS = 30_000
/** Longest one request to the starting app may take. */
const REQUEST_TIMEOUT_MS = 2000

/**
 * The port in the variable `envName`, or undefined when it is unset. A port
 * named this way is used exactly: a start on it does not retry another one.
 */
export function portFromEnv(envName: string): number | undefined {
  const fromEnv = process.env[envName]
  if (!fromEnv) return undefined
  const port = Number(fromEnv)
  if (!Number.isInteger(port) || port <= 0 || port > 65_535)
    throw new Error(`${envName}=${fromEnv} is not a port`)
  return port
}

/**
 * The ports `guessPort` picks from, for a server that must be told its port
 * before it starts. The OS never hands these out for `listen(0)` (macOS uses
 * 49152-65535, Linux and CI's runners 32768-60999), so only a server on a
 * fixed port in this range, or another guesser, can take one in the gap
 * before the bind. `withGuessedPort` then guesses again.
 */
export const GUESS_PORT_RANGE = { first: 20_000, last: 29_999 } as const

/** Ports this process guessed, so two guesses never give the same one. */
const guessed = new Set<number>()

/**
 * A port in `GUESS_PORT_RANGE` that nothing listens on now (`random` is for
 * tests). It is a guess: another server can still bind it before its user.
 */
export async function guessPort(
  random: () => number = Math.random
): Promise<number> {
  const { first, last } = GUESS_PORT_RANGE
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const port = first + Math.floor(random() * (last - first + 1))
    if (guessed.has(port) || !(await portIsFree(port))) continue
    guessed.add(port)
    return port
  }
  throw new Error(`No free port in ${first}-${last} after 100 tries`)
}

/** The error a start throws when its port was taken by another server. */
export class PortTakenError extends Error {
  constructor(
    readonly port: number,
    detail = ''
  ) {
    super(`Port ${port} is taken: another server holds it.${detail}`)
  }
}

/**
 * Runs `start` on a guessed port, and on another guess when `start` throws
 * `PortTakenError`, at most `tries` times. After the last try it fails with
 * the ports it tried.
 */
export async function withGuessedPort<T>(
  start: (port: number) => Promise<T>,
  { tries = 3, guess = () => guessPort() } = {}
): Promise<T> {
  const tried: number[] = []
  for (;;) {
    const port = await guess()
    tried.push(port)
    try {
      return await start(port)
    } catch (error) {
      if (!(error instanceof PortTakenError) || tried.length >= tries)
        throw error instanceof PortTakenError
          ? new Error(
              `Port ${port} is taken: another server holds it. Tried ${tried.join(', ')}.`
            )
          : error
    }
  }
}

/**
 * True when the port can be bound on 127.0.0.1, ::1 and every interface,
 * where `next start` binds it. A host this machine lacks (no IPv6) counts as
 * free.
 */
export async function portIsFree(port: number): Promise<boolean> {
  for (const host of ['127.0.0.1', '::1', undefined]) {
    const free = await new Promise<boolean>((resolve) => {
      const server = createServer()
      server.once('error', (error: NodeJS.ErrnoException) =>
        resolve(error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT')
      )
      server.listen(port, host, () => server.close(() => resolve(true)))
    })
    if (!free) return false
  }
  return true
}

/** The fixture backend's port: PERF_CONVEX_PORT, or the one CI builds with. */
export function fixtureBackendPort(): number {
  return Number(process.env.PERF_CONVEX_PORT ?? 3299)
}

/**
 * Whether the server at `url` answers, with any status. The app's requests
 * go through httpGet (port-state.ts), not fetch: an app that dies or resets
 * the connection mid-request made fetch throw an uncaught error on macOS
 * (#742); httpGet resolves every failure as "no answer".
 */
async function answers(url: string) {
  return (await httpGet(url, REQUEST_TIMEOUT_MS)).answered
}

/** The build `next start` serves from this directory. */
function localBuildId(buildDir: string) {
  const file = join(buildDir, 'BUILD_ID')
  try {
    return readFileSync(file, 'utf8').trim()
  } catch {
    throw new Error(`No production build here (${file}); run the build`)
  }
}

/**
 * Makes `app.kill()` stop the whole process group of `app`, which must be
 * spawned with `detached: true`, and stops it when this process exits or gets
 * SIGINT or SIGTERM, so a stopped or interrupted check leaves no server.
 */
export function stopWithThisProcess(app: ChildProcess) {
  const stopGroup = (signal: NodeJS.Signals = 'SIGTERM') => {
    if (app.pid === undefined) return
    try {
      process.kill(-app.pid, signal)
    } catch {
      // The group is gone already.
    }
  }
  const onSignal = (signal: NodeJS.Signals) => {
    stopGroup()
    process.exit(signal === 'SIGINT' ? 130 : 143)
  }
  const onExit = () => stopGroup()
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  process.once('exit', onExit)
  app.kill = (signal?: NodeJS.Signals | number) => {
    stopGroup(typeof signal === 'string' ? signal : 'SIGTERM')
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    process.off('exit', onExit)
    return true
  }
}

export interface StartOptions {
  /**
   * The variable that may name the app's port (PERF_APP_PORT, CSP_APP_PORT,
   * ...). Unset, the app binds a port the OS picks.
   */
  portVar?: string
  /** For tests: this port exactly, as if the variable named it. */
  port?: number
  /** For tests: how long to wait for the "- Local:" line. */
  portLineTimeoutMs?: number
  /** The fixture backend the app should query. */
  backend?: Server
  /** Extra environment for `next start`. */
  env?: Record<string, string>
  /**
   * For tests: the server to launch, and its build folder. It gets PORT
   * (0 for a port it picks) and prints `- Local: http://localhost:<port>`, as
   * `next start` does.
   */
  command?: [string, ...string[]]
  buildDir?: string
  /** For tests: each start-up step, for a report when a start waits too long. */
  trace?: (step: string) => void
}

/** The started app, with the port it serves on. */
export type ProductionApp = ChildProcess & { port: number; baseUrl: string }

/**
 * The port in `next start`'s "- Local:" line (`- Local:         http://localhost:54321`),
 * which Next.js 16 prints from `server.address()` once it listens
 * (next/dist/server/lib/start-server.js and app-info-log.js; the unit test
 * reads both). Undefined when the line has no port.
 */
export function portFromLocalLine(line: string): number | undefined {
  const port = Number(/^- Local:\s+https?:\/\/\S+?:(\d+)\s*$/.exec(line)?.[1])
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined
}

export async function startProductionApp(
  options: StartOptions = {}
): Promise<ProductionApp | undefined> {
  if (process.env.PERF_BASE_URL) return undefined
  return launchProductionApp(options)
}

/** Starts the app, whatever PERF_BASE_URL says. */
export async function launchProductionApp(
  options: StartOptions = {}
): Promise<ProductionApp> {
  const named =
    options.port ?? (options.portVar ? portFromEnv(options.portVar) : undefined)
  const where = options.portVar ? ` (${options.portVar})` : ''
  if (named !== undefined && (await answers(`http://127.0.0.1:${named}/login`)))
    throw new Error(
      `Another server already answers on http://127.0.0.1:${named}${where}. Stop that server, or leave the port variable unset for a port the app picks itself.`
    )
  const buildId = localBuildId(options.buildDir ?? join(process.cwd(), '.next'))

  let backendRequests = 0
  options.backend?.on('request', () => (backendRequests += 1))
  const trace = options.trace ?? (() => {})
  const once = () =>
    startOnce(options, named, buildId, () => backendRequests, trace)
  if (named !== undefined) return once()

  // On macOS a port-0 bind on "::" can get a number another local process
  // listens on at 127.0.0.1; the checks and browsers would then reach that
  // process. startOnce notices and stops the app; start again on a fresh
  // port, at most three times. (Linux refuses such a bind.)
  const held: string[] = []
  for (let attempt = 1; ; attempt++) {
    try {
      return await once()
    } catch (error) {
      if (!(error instanceof LoopbackTakenError)) throw error
      held.push(`${error.port} (${error.holder})`)
      if (attempt === 3)
        throw new Error(
          `Each port the app got was held on 127.0.0.1 by another local process: ${held.join(', ')}. The app answered on [::1] but not on 127.0.0.1, where the checks and the browsers reach it. Stop that process, or set the port variable to a free port.`
        )
      trace(`starting again on a fresh port (${attempt} of 3 taken)`)
    }
  }
}

/** 127.0.0.1 on the app's port reaches another local process, not the app. */
class LoopbackTakenError extends Error {
  constructor(
    readonly port: number,
    readonly holder: string
  ) {
    super(`127.0.0.1:${port} is held by another local process: ${holder}`)
  }
}

/** Who listens on 127.0.0.1:`port`, from lsof, best effort. */
function loopbackHolder(port: number) {
  try {
    const lines = execFileSync(
      'lsof',
      ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'],
      { encoding: 'utf8', timeout: 3000 }
    )
      .split('\n')
      .filter((line) => line.includes(`127.0.0.1:${port}`))
      .map((line) => line.split(/\s+/))
    return lines.length
      ? lines.map(([command, pid]) => `${command} pid ${pid}`).join(', ')
      : 'no listener found'
  } catch {
    return 'unknown (lsof failed)'
  }
}

/** One start of the app; see launchProductionApp. */
async function startOnce(
  options: StartOptions,
  named: number | undefined,
  buildId: string,
  backendRequests: () => number,
  trace: (step: string) => void
): Promise<ProductionApp> {
  const [file, ...args] = options.command ?? nextStartCommand(named ?? 0)
  // Its own process group: `bunx` starts next-server as a grandchild, which a
  // signal to `bunx` alone would leave serving.
  const app = spawn(file, args, {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...options.env,
      NODE_ENV: 'production',
      PORT: String(named ?? 0),
    },
  })
  stopWithThisProcess(app)
  trace(`spawned pid ${app.pid}, PORT=${named ?? 0}`)
  let exit: string | undefined
  let spawnError: Error | undefined
  let reported: number | undefined
  let unreadable: string | undefined
  // One buffer per stream, so a stderr line cannot land inside a stdout one.
  const output = { stdout: '', stderr: '' }
  const stderr: string[] = []
  app.on('error', (error) => (spawnError = error))
  app.on('exit', (code, signal) => {
    exit = signal ? `signal ${signal}` : `code ${code}`
    trace(`child exited: ${exit}`)
  })
  const read = (stream: keyof typeof output, chunk: Buffer) => {
    output[stream] = (output[stream] + chunk.toString()).slice(-4000)
    if (reported !== undefined) return
    // Complete lines only; a line can arrive in two chunks.
    for (const line of output[stream]
      .split('\n')
      .slice(0, -1)
      .map((l) => l.trim()))
      if (line.startsWith('- Local:')) {
        trace(`port line on ${stream}: "${line}"`)
        reported = portFromLocalLine(line)
        if (reported === undefined) unreadable = line
        break
      }
  }
  app.stdout?.on('data', (chunk: Buffer) => {
    process.stdout.write(chunk)
    read('stdout', chunk)
  })
  app.stderr?.on('data', (chunk: Buffer) => {
    process.stderr.write(chunk)
    read('stderr', chunk)
    stderr.push(chunk.toString())
    if (stderr.length > 20) stderr.shift()
  })

  const stop = (reason: string): never => {
    trace(`stop: ${reason.split('\n')[0]}`)
    app.kill()
    // The stopped child goes with the error, for a caller that reports it.
    throw Object.assign(new Error(reason), { app })
  }
  let lastLogin = ''
  const deadline = Date.now() + START_TIMEOUT_MS
  const portLineMs = options.portLineTimeoutMs ?? PORT_LINE_TIMEOUT_MS
  const portDeadline = Date.now() + portLineMs
  while (Date.now() < deadline) {
    if (spawnError) stop(`next start could not start: ${spawnError.message}`)
    if (named === undefined && reported === undefined) {
      if (unreadable !== undefined)
        stop(
          `next start printed "${unreadable}", which has no port this helper can read`
        )
      if (Date.now() > portDeadline)
        stop(
          `next start did not print its "- Local:" line with the port it bound within ${portLineMs / 1000} s`
        )
    }
    const port = named ?? reported
    const baseUrl = `http://127.0.0.1:${port ?? 0}`
    if (exit !== undefined) {
      const log = stderr.join('').trim()
      if (named !== undefined && log.includes('EADDRINUSE')) {
        app.kill()
        throw new PortTakenError(
          named,
          options.portVar
            ? ` Free it, or unset ${options.portVar} for a port the app picks itself.`
            : ''
        )
      }
      stop(
        `next start exited (${exit}) before it answered${port ? ` on ${baseUrl}` : ''}:\n${log}`
      )
    }
    let html: string | undefined
    if (port !== undefined) {
      const answer = await httpGet(`${baseUrl}/login`, REQUEST_TIMEOUT_MS)
      const seen = answer.answered ? `status ${answer.status}` : answer.reason
      if (seen !== lastLogin) trace(`/login on ${port}: ${seen}`)
      lastLogin = seen
      // No answer: not listening yet, or reset while it starts.
      if (answer.answered && answer.status >= 200 && answer.status < 300)
        html = answer.body
      // A port the app picked, where 127.0.0.1 does not show this build and
      // the connection was not refused: is 127.0.0.1 another process's? The
      // app listens on "::", so [::1] reaches it; ask 127.0.0.1 once more
      // first, as a cold first request can be slow.
      const ours = (got: typeof answer) =>
        got.answered &&
        got.status >= 200 &&
        got.status < 300 &&
        got.body.includes(buildId)
      if (
        named === undefined &&
        !ours(answer) &&
        !(!answer.answered && answer.reason === 'ECONNREFUSED')
      ) {
        const own = await httpGet(
          `http://[::1]:${port}/login`,
          REQUEST_TIMEOUT_MS
        )
        if (ours(own)) {
          const again = await httpGet(`${baseUrl}/login`, REQUEST_TIMEOUT_MS)
          if (!ours(again)) {
            const holder = loopbackHolder(port)
            trace(`127.0.0.1:${port} is not this app: ${holder}`)
            app.kill()
            throw new LoopbackTakenError(port, holder)
          }
          html = (again as { body: string }).body
        }
      }
    }
    if (port !== undefined && html !== undefined) {
      if (!html.includes(buildId))
        stop(
          `The server on ${baseUrl} serves another build than .next/BUILD_ID (${buildId}).`
        )
      trace('build id matches; checking localhost')
      await expectLocalhost(port, baseUrl, stop)
      if (options.backend) {
        trace('checking the fixture backend')
        await expectBackend(baseUrl, backendRequests, stop)
      }
      trace('started')
      return Object.assign(app, { port, baseUrl })
    }
    await new Promise((resolve) => setTimeout(resolve, port ? 500 : 100))
  }
  return stop(
    (named ?? reported)
      ? `The app did not start on http://127.0.0.1:${named ?? reported}`
      : 'The app did not report its port ("- Local:") in time'
  )
}

/**
 * `next start` on all interfaces. Next.js serves a rewrite (the proxy's 404
 * for a missing writer or article) by requesting it from itself at
 * localhost, which resolves to ::1 first on Linux runners; bound to
 * 127.0.0.1 alone, those answers fail with 500.
 */
export function nextStartCommand(port: number): [string, ...string[]] {
  return ['bunx', 'next', 'start', '-p', String(port)]
}

/** The app must also answer at the address localhost resolves to first. */
async function expectLocalhost(
  port: number,
  baseUrl: string,
  stop: (reason: string) => never
) {
  const { address, family } = await dns.lookup('localhost')
  const host = family === 6 ? `[${address}]` : address
  if (!(await answers(`http://${host}:${port}/login`)))
    stop(
      `The app answers on ${baseUrl} but not at localhost (${address}), where Next.js requests its own rewrites. Start it on all interfaces.`
    )
}

/**
 * A missing writer page always asks the backend: the proxy's route check and
 * the page's own read, neither of which keeps a missing answer.
 */
async function expectBackend(
  baseUrl: string,
  requests: () => number,
  stop: (reason: string) => never
) {
  const before = requests()
  await httpGet(`${baseUrl}/perf-backend-probe`, REQUEST_TIMEOUT_MS)
  if (requests() === before)
    stop(
      `The app on ${baseUrl} did not query the fixture backend on port ${fixtureBackendPort()}. Build with NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:${fixtureBackendPort()}, or set PERF_CONVEX_PORT to the port of the build.`
    )
}
