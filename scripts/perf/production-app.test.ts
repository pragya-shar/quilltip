import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import { createServer as createTcpServer } from 'net'
import { loadavg, tmpdir } from 'os'
import { join } from 'path'
import { listenOnFreePort } from './listen-on-free-port'
import { waitUntilGone } from './port-state'
import {
  GUESS_PORT_RANGE,
  guessPort,
  launchProductionApp,
  nextStartCommand,
  portFromEnv,
  portFromLocalLine,
  portIsFree,
  startProductionApp,
  withGuessedPort,
  type StartOptions,
} from './production-app'

/**
 * startProductionApp (production-app.ts) stops a check that would otherwise
 * measure another server or another backend, and leaves no server behind. A
 * small stand-in server plays `next start`: it binds PORT (0 for a port it
 * picks) and prints the "- Local:" line, as `next start` does. It runs under
 * a shell, so it is a grandchild, as next-server is under `bunx`.
 */

// Most tests here start a server process; on a loaded machine the first
// start alone took more than vitest's default 5 s.
vi.setConfig({ testTimeout: 15_000 })

const dir = mkdtempSync(join(tmpdir(), 'perf-app-'))
const BUILD_ID = 'test-build-id-0001'
writeFileSync(join(dir, 'BUILD_ID'), BUILD_ID)
const STAND_IN = join(dir, 'stand-in.mjs')
writeFileSync(
  STAND_IN,
  `import { createServer } from 'http'
import { readFileSync, writeFileSync } from 'fs'
const { PORT, MODE, BUILD, BACKEND, COLLIDE_FILE } = process.env
// COLLIDE_FILE: ports to bind in turn, one per start, as if the OS had
// handed out a number another process holds on 127.0.0.1.
let port = Number(PORT)
if (COLLIDE_FILE) {
  const left = readFileSync(COLLIDE_FILE, 'utf8').split('\\n').filter(Boolean)
  if (left.length) {
    port = Number(left.shift())
    writeFileSync(COLLIDE_FILE, left.join('\\n'))
  }
}
if (MODE === 'exit') process.exit(3)
let connections = 0
let firstLogin = true
const server = createServer(async (req, res) => {
  // 'slow-first': the first /login answer takes 2.5 s, as a cold app can.
  if (req.url === '/login' && MODE === 'slow-first' && firstLogin) {
    firstLogin = false
    await new Promise((resolve) => setTimeout(resolve, 2500))
  }
  if (req.url === '/perf-backend-probe' && MODE === 'probe-hangs') return
  if (req.url === '/perf-backend-probe' && BACKEND)
    await fetch(BACKEND).catch(() => {})
  res.end(MODE === 'other' ? '<html>another app</html>' : '<html>' + BUILD + '</html>')
})
// 'reset-first': the first four connections are reset at once, as an app
// that is still starting or dying can do; then it serves.
server.on('connection', (socket) => {
  connections += 1
  if (MODE === 'reset-first' && connections <= 4) socket.resetAndDestroy()
})
server.listen(port, MODE === 'ipv4-only' ? '127.0.0.1' : undefined, () => {
  if (MODE === 'no-port-line') return
  if (MODE === 'split-port-line' || MODE === 'split-with-stderr') {
    // The line in two writes, cut inside the port number.
    const port = String(server.address().port)
    process.stdout.write('- Local:         http://localhost:' + port.slice(0, 1))
    setTimeout(() => {
      if (MODE === 'split-with-stderr') process.stderr.write('warn: a line on stderr\\n')
      setTimeout(() => process.stdout.write(port.slice(1) + '\\n'), 300)
    }, 300)
    return
  }
  console.log('- Local:         http://localhost' + (MODE === 'odd-port-line' ? '' : ':' + server.address().port))
})
`
)
/** The stand-in as `next start` runs it: under another process. */
const COMMAND: [string, ...string[]] = [
  'sh',
  '-c',
  `"${process.execPath}" "${STAND_IN}"; exit $?`,
]

const cleanups: (() => void)[] = []
afterEach(({ task }) => {
  // Before the cleanups stop anything: a failed test, a timeout included,
  // prints where its start was while the child and its port are as it left
  // them (#742: two tests here each timed out once in a multi-file run, with
  // no cause shown and none found since).
  if (task.result?.state === 'fail') console.error(launcherReport())
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function listen(server: Server): Promise<number> {
  const port = await listenOnFreePort(server, '127.0.0.1')
  cleanups.push(() => server.close())
  return port
}

/** The last port start() served or failed on, to check that it is gone. */
let lastPort = 0
/** The child a failed start() stopped, for a report. */
let lastChild: ChildProcess | undefined

/** The launcher's start-up steps in the running test, each with its time. */
let launcherSteps: string[] = []
let testStartedAt = 0
const trace = (step: string) =>
  launcherSteps.push(
    `${Math.round(performance.now() - testStartedAt)} ms: ${step}`
  )

/** The last started or stopped child, and who listens on each port. */
function childAndPorts(ports: number[]) {
  const child = lastChild
  const group = (() => {
    if (!child?.pid) return 'no pid'
    try {
      process.kill(-child.pid, 0)
      return 'process group still alive'
    } catch {
      return 'process group gone'
    }
  })()
  const listeners = ports.map((port) => {
    try {
      const out = execFileSync(
        'lsof',
        ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'],
        {
          encoding: 'utf8',
          timeout: 5000,
        }
      )
      return `port ${port}:\n${out.trim()}`
    } catch {
      return `port ${port}: no listener (lsof)`
    }
  })
  return [
    `child: pid ${child?.pid ?? '?'}, exit code ${child?.exitCode ?? 'none'}, signal ${child?.signalCode ?? 'none'}, ${group}`,
    ...listeners,
    machineLoad(),
  ]
}

/** How busy the machine is: load, processes, node processes, TCP listeners. */
function machineLoad() {
  const count = (command: string, args: string[], match?: RegExp) => {
    try {
      const lines = execFileSync(command, args, {
        encoding: 'utf8',
        timeout: 5000,
      })
        .split('\n')
        .slice(1)
        .filter(Boolean)
      return match
        ? lines.filter((line) => match.test(line)).length
        : lines.length
    } catch {
      return '?'
    }
  }
  return [
    `machine: load ${loadavg()
      .map((n) => n.toFixed(2))
      .join(' ')}`,
    `${count('ps', ['-axo', 'pid,comm'])} processes`,
    `${count('ps', ['-axo', 'pid,comm'], /node|bun/)} node or bun`,
    `${count('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'])} TCP listeners`,
  ].join(', ')
}

beforeEach(() => {
  launcherSteps = []
  testStartedAt = performance.now()
  lastPort = 0
  lastChild = undefined
})

/** The running test's launcher steps, child and port, for afterEach. */
function launcherReport() {
  return [
    'launcher report:',
    ...launcherSteps,
    ...childAndPorts(lastPort > 0 ? [lastPort] : []),
  ].join('\n')
}

async function start(
  mode: string,
  options: Pick<
    StartOptions,
    'backend' | 'port' | 'portVar' | 'buildDir' | 'portLineTimeoutMs'
  > & {
    backendUrl?: string
    build?: string
    /** Ports the stand-in binds in turn (see COLLIDE_FILE). */
    collideFile?: string
  } = {}
) {
  try {
    const app = await startProductionApp({
      command: COMMAND,
      buildDir: dir,
      trace,
      ...options,
      env: {
        MODE: mode,
        BUILD: options.build ?? BUILD_ID,
        BACKEND: options.backendUrl ?? '',
        COLLIDE_FILE: options.collideFile ?? '',
      },
    })
    cleanups.push(() => app?.kill())
    lastPort = app!.port
    lastChild = app
    return app!
  } catch (error) {
    lastPort = Number(/127\.0\.0\.1:(\d+)/.exec(String(error))?.[1] ?? 0)
    lastChild = (error as { app?: ChildProcess }).app
    throw error
  }
}

/** A stopped check leaves no server holding its port (port-state.ts). */
async function expectGone(port: number) {
  expect(port).toBeGreaterThan(0)
  await waitUntilGone(port)
}

/** A port that a server holds on `host`; connections to it are closed. */
async function heldPort(host?: string) {
  const holder = createTcpServer((socket) => socket.destroy())
  const port = await listenOnFreePort(holder, host)
  cleanups.push(() => holder.close())
  return port
}

test('a port variable names an exact port', () => {
  process.env.TEST_PERF_PORT = '4123'
  expect(portFromEnv('TEST_PERF_PORT')).toBe(4123)
  process.env.TEST_PERF_PORT = 'eighty'
  expect(() => portFromEnv('TEST_PERF_PORT')).toThrow('is not a port')
  delete process.env.TEST_PERF_PORT
  expect(portFromEnv('TEST_PERF_PORT')).toBeUndefined()
})

test('without a port variable, the app serves on the port it picked', async () => {
  const app = await start('ours')
  expect(app.port).toBeGreaterThan(0)
  expect(app.baseUrl).toBe(`http://127.0.0.1:${app.port}`)
  expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(BUILD_ID)
})

test("the installed Next.js prints the '- Local:' line the launcher reads", () => {
  const next = (file: string) =>
    readFileSync(
      join(__dirname, '../../node_modules/next/dist/server/lib', file),
      'utf8'
    )
  // Next.js takes the port from server.address() once it listens...
  expect(next('start-server.js')).toContain(
    "port = typeof addr === 'object' ? (addr == null ? void 0 : addr.port) || port : port;"
  )
  expect(next('start-server.js')).toContain(
    'const appUrl = `${protocol}://${formattedHostname}:${port}`;'
  )
  // ...and prints it in the "- Local:" line.
  expect(next('app-info-log.js')).toContain('`- Local:         ${appUrl}`')
  expect(portFromLocalLine('- Local:         http://localhost:64397')).toBe(
    64397
  )
  expect(portFromLocalLine('- Local:         http://[::1]:64397')).toBe(64397)
  expect(portFromLocalLine('- Local:         http://127.0.0.1:64397')).toBe(
    64397
  )
  expect(portFromLocalLine('- Local:         http://localhost')).toBeUndefined()
})

test('a "- Local:" line that arrives in two writes gives the whole port', async () => {
  const app = await start('split-port-line')
  expect(app.port).toBeGreaterThan(9)
  expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(BUILD_ID)
})

test('a stderr line between the two writes does not cut the "- Local:" line', async () => {
  const app = await start('split-with-stderr')
  expect(app.port).toBeGreaterThan(9)
  expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(BUILD_ID)
})

test('it stops when the app never prints the port it bound', async () => {
  await expect(
    start('no-port-line', { portLineTimeoutMs: 1000 })
  ).rejects.toThrow('did not print its "- Local:" line')
})

test('it stops when the "- Local:" line has no port', async () => {
  await expect(start('odd-port-line')).rejects.toThrow(
    'which has no port this helper can read'
  )
})

test('the start goes on through connections the app resets, with no error outside it', async () => {
  // fetch turned such a reset into an uncaught error on macOS (#742).
  const app = await start('reset-first')
  expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(BUILD_ID)
})

/** A server on 127.0.0.1 that answers nothing, or another app's page. */
async function loopbackHolder(kind: 'silent' | 'foreign') {
  const holder =
    kind === 'silent'
      ? createTcpServer((socket) => socket.on('error', () => {}))
      : createServer((_req, res) => res.end('<html>another app</html>'))
  const port = await listenOnFreePort(holder, '127.0.0.1')
  cleanups.push(() => holder.close())
  return port
}

/** A file of ports the stand-in binds in turn, one per start. */
function collideFile(ports: number[]) {
  const file = join(mkdtempSync(join(tmpdir(), 'collide-')), 'ports')
  writeFileSync(file, ports.join('\n'))
  return file
}

// Linux refuses a "::" bind on a number a 127.0.0.1 listener holds, so this
// collision cannot be made there (and does not happen); CI runs Linux.
const collisionPossible = process.platform !== 'linux'

for (const kind of ['silent', 'foreign'] as const)
  test.skipIf(!collisionPossible)(
    `a port the app got that another process holds on 127.0.0.1 (${kind}) is given up for another`,
    async () => {
      const held = await loopbackHolder(kind)
      const app = await start('ours', { collideFile: collideFile([held]) })
      expect(app.port).not.toBe(held)
      expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(
        BUILD_ID
      )
      expect(launcherSteps.join('\n')).toContain(
        `127.0.0.1:${held} is not this app`
      )
    }
  )

test('a slow first answer on 127.0.0.1 is not taken for another process', async () => {
  // The first /login takes longer than the probe's limit, so 127.0.0.1 gives
  // no answer while [::1] then answers: 127.0.0.1 is asked again, gets this
  // build, and the app starts on its first port.
  const app = await start('slow-first')
  expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(BUILD_ID)
  const steps = launcherSteps.join('\n')
  expect(steps).not.toContain('is not this app')
  expect(steps.match(/spawned/g)).toHaveLength(1)
})

test.skipIf(!collisionPossible)(
  'three such ports in a row end in a plain failure that names them',
  async () => {
    const held = [
      await loopbackHolder('foreign'),
      await loopbackHolder('foreign'),
      await loopbackHolder('foreign'),
    ]
    const error = await start('ours', { collideFile: collideFile(held) }).catch(
      (e: Error) => e
    )
    expect(String(error)).toContain(
      'Each port the app got was held on 127.0.0.1 by another local process'
    )
    for (const port of held) expect(String(error)).toContain(`${port} (`)
  }
)

test('a named port another server answers on fails at once, with no start', async () => {
  const held = await loopbackHolder('foreign')
  process.env.TEST_APP_PORT = String(held)
  try {
    await expect(start('ours', { portVar: 'TEST_APP_PORT' })).rejects.toThrow(
      'Another server already answers'
    )
    expect(launcherSteps.join('\n')).not.toContain('spawned')
  } finally {
    delete process.env.TEST_APP_PORT
  }
})

test('two launches at once end on different ports, each on its own build', async () => {
  const other = mkdtempSync(join(tmpdir(), 'perf-app-other-'))
  writeFileSync(join(other, 'BUILD_ID'), 'test-build-id-0002')
  const [first, second] = await Promise.all([
    start('ours'),
    start('ours', { buildDir: other, build: 'test-build-id-0002' }),
  ])
  expect(first.port).not.toBe(second.port)
  expect(await (await fetch(`${first.baseUrl}/login`)).text()).toContain(
    BUILD_ID
  )
  expect(await (await fetch(`${second.baseUrl}/login`)).text()).toContain(
    'test-build-id-0002'
  )
})

test('a port variable that names a taken port fails plainly, with no retry', async () => {
  const held = await heldPort()
  process.env.TEST_APP_PORT = String(held)
  try {
    await expect(start('ours', { portVar: 'TEST_APP_PORT' })).rejects.toThrow(
      `Port ${held} is taken: another server holds it. Free it, or unset TEST_APP_PORT`
    )
  } finally {
    delete process.env.TEST_APP_PORT
  }
}, 15_000)

test('a guessed port comes from outside the ports the OS hands out', async () => {
  // listen(0) uses 49152-65535 on macOS and 32768-60999 on Linux.
  expect(GUESS_PORT_RANGE).toEqual({ first: 20_000, last: 29_999 })
  const ports = await Promise.all(Array.from({ length: 20 }, () => guessPort()))
  for (const port of ports) {
    expect(port).toBeGreaterThanOrEqual(20_000)
    expect(port).toBeLessThanOrEqual(29_999)
  }
  // One process never guesses the same port twice.
  expect(new Set(ports).size).toBe(ports.length)
})

/** A port in the guess range that a server now holds on `host`. */
async function heldInRange(host?: string) {
  for (let port = 20_000; port <= 29_999; port += 97) {
    if (!(await portIsFree(port))) continue
    const holder = createTcpServer((socket) => socket.destroy())
    const bound = await new Promise<boolean>((resolve) => {
      holder.once('error', () => resolve(false))
      holder.listen(port, host, () => resolve(true))
    })
    if (!bound) continue
    cleanups.push(() => holder.close())
    return port
  }
  throw new Error('No port to hold in the range')
}

for (const [where, host] of [
  ['127.0.0.1', '127.0.0.1'],
  ['every interface', undefined],
] as const)
  test(`a guess skips a port a server holds on ${where}`, async () => {
    const held = await heldInRange(host)
    expect(await portIsFree(held)).toBe(false)
    // The first pick is the held port; later picks are random.
    const picks = [(held - GUESS_PORT_RANGE.first + 0.5) / 10_000]
    const port = await guessPort(() => picks.shift() ?? Math.random())
    expect(picks).toEqual([])
    expect(port).not.toBe(held)
    expect(await portIsFree(port)).toBe(true)
  })

test('a guessed port taken at the bind is guessed again, and the start succeeds', async () => {
  // Taken after the guess: the bind is where the collision shows.
  const held = await heldPort()
  const guesses = [held, await guessPort()]
  const app = await withGuessedPort((port) => start('ours', { port }), {
    guess: async () => guesses.shift()!,
  })
  expect(guesses).toEqual([])
  expect(app.port).not.toBe(held)
  expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(BUILD_ID)
}, 20_000)

test('when every guess is taken, it fails plainly after the last try', async () => {
  const held = await heldPort()
  let tries = 0
  await expect(
    withGuessedPort((port) => start('ours', { port }), {
      guess: async () => (tries += 1) && held,
    })
  ).rejects.toThrow(
    `Port ${held} is taken: another server holds it. Tried ${held}, ${held}, ${held}.`
  )
  expect(tries).toBe(3)
}, 20_000)

test('it stops when another server already answers on the port', async () => {
  const other = createServer((_req, res) => res.end('another app'))
  const port = await listen(other)
  await expect(
    launchProductionApp({ port, buildDir: dir, command: COMMAND })
  ).rejects.toThrow('Another server already answers')
})

test('next start is bound to 127.0.0.1, where the checks ask (#542)', () => {
  expect(nextStartCommand(4000)).toEqual([
    'bunx',
    'next',
    'start',
    '-p',
    '4000',
    '-H',
    '127.0.0.1',
  ])
})

test('an app that listens on 127.0.0.1 alone starts, wherever localhost leads', async () => {
  const app = await start('ipv4-only')
  expect(app.baseUrl).toBe(`http://127.0.0.1:${app.port}`)
  expect(await (await fetch(`${app.baseUrl}/login`)).text()).toContain(BUILD_ID)
})

test('it stops when the server exits before it answers', async () => {
  await expect(start('exit')).rejects.toThrow('exited (code 3)')
})

test('it stops when the port accepts connections but never answers', async () => {
  // The stand-in cannot bind this port and exits; requests to it hang.
  const silent = createTcpServer(() => {})
  // On every interface, as a server holding the port would be.
  const port = await listenOnFreePort(silent)
  cleanups.push(() => silent.close())
  await expect(start('ours', { port })).rejects.toThrow(
    `Port ${port} is taken: another server holds it.`
  )
}, 15_000)

test('it stops when the answering server serves another build', async () => {
  await expect(start('other')).rejects.toThrow('serves another build')
  await expectGone(lastPort)
})

test('it stops when the app does not query the fixture backend', async () => {
  const backend = createServer((_req, res) => res.end('{}'))
  await listen(backend)
  // The stand-in never calls the backend.
  await expect(start('ours', { backend })).rejects.toThrow(
    'did not query the fixture backend'
  )
  await expectGone(lastPort)
})

test('it starts when the app queries the fixture backend it was given', async () => {
  const backend = createServer((_req, res) => res.end('{}'))
  const port = await listen(backend)
  const app = await start('ours', {
    backend,
    backendUrl: `http://127.0.0.1:${port}/api/query`,
  })
  expect(app.exitCode).toBeNull()
})

/**
 * Runs `steps`; when they still wait after `ms`, fails with what they were
 * waiting on: the steps so far, the stopped child, the last probe, and who
 * listens on each port. For a test that timed out once with no cause shown
 * (#742, 1 run in 20); `ms` is set below the test's own timeout.
 */
async function reportingWait(
  ms: number,
  steps: (note: (line: string) => void) => Promise<void>,
  ports: () => number[]
) {
  const startedAt = performance.now()
  const notes: string[] = []
  const note = (line: string) =>
    notes.push(`${Math.round(performance.now() - startedAt)} ms: ${line}`)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(report())), ms)
  })
  const report = () =>
    [
      `still waiting after ${ms} ms:`,
      ...notes,
      ...launcherSteps.map((step) => `launcher: ${step}`),
      ...childAndPorts(ports()),
    ].join('\n')
  try {
    await Promise.race([steps(note), late])
  } finally {
    clearTimeout(timer)
  }
}

test('it stops when the backend probe never answers', async () => {
  const backend = createServer((_req, res) => res.end('{}'))
  const backendPort = await listen(backend)
  await reportingWait(
    14_000,
    async (note) => {
      // Nothing from an earlier test in the report.
      lastPort = 0
      lastChild = undefined
      note(`backend listens on ${backendPort}; starting the stand-in`)
      await expect(start('probe-hangs', { backend })).rejects.toThrow(
        'did not query the fixture backend'
      )
      note(`start stopped; the app had port ${lastPort}`)
      let last = ''
      await waitUntilGone(lastPort, (state) => {
        if (state !== last) note(`port ${lastPort}: ${state}`)
        last = state
      })
      note(`port ${lastPort} refuses connections`)
    },
    () => [lastPort, backendPort]
  )
})

test("the caller's kill stops a started server", async () => {
  const backend = createServer((_req, res) => res.end('{}'))
  const port = await listen(backend)
  const app = await start('ours', {
    backend,
    backendUrl: `http://127.0.0.1:${port}/api/query`,
  })
  app.kill()
  await expectGone(lastPort)
})

test('an interrupted check stops its server', async () => {
  // A check in its own process, given SIGINT alone (not its group).
  const parent = join(dir, 'interrupted-check.ts')
  writeFileSync(
    parent,
    `import { startProductionApp } from ${JSON.stringify(join(__dirname, 'production-app.ts'))}
const app = await startProductionApp({
  command: ${JSON.stringify(COMMAND)},
  buildDir: ${JSON.stringify(dir)},
  env: { MODE: 'ours', BUILD: ${JSON.stringify(BUILD_ID)} },
})
console.log('READY ' + app.port)
setInterval(() => {}, 1000)
`
  )
  const check = spawn('bun', [parent], { stdio: ['ignore', 'pipe', 'pipe'] })
  cleanups.push(() => check.kill('SIGKILL'))
  let output = ''
  const port = await new Promise<number>((resolve, reject) => {
    check.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
      const ready = /READY (\d+)/.exec(output)
      if (ready) resolve(Number(ready[1]))
    })
    check.on('exit', (code) => reject(new Error(`check exited ${code}`)))
  })
  check.kill('SIGINT')
  await new Promise((resolve) => check.once('exit', resolve))
  await expectGone(port)
}, 20_000)
