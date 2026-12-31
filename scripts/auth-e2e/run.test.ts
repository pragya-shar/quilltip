import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { createServer, type Server } from 'http'
import { createServer as createTcpServer } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { listenOnFreePort } from '../perf/listen-on-free-port'
import { waitUntilGone } from '../perf/port-state'
import {
  DASHBOARD_DOWNLOAD_FAILED,
  runSuite,
  startApp,
  startBackendWithRetry,
  startUntil,
  StartExitError,
} from './run'

// Most tests here start the next-start stand-in. The slowest without a
// timeout of its own took 1.3 s at load 19 (2026-11-28), against vitest's
// 5 s default.
vi.setConfig({ testTimeout: 15_000 })

/**
 * The sign-in suite's runner (run.ts) serves its build through the perf
 * checks' helper (scripts/perf/production-app.ts), and its backend and app
 * stop with it. A small stand-in server plays `next start` and the local
 * backend; it runs under another process, as next-server runs under `bunx`
 * and the local backend under `convex dev`.
 */

const dir = mkdtempSync(join(tmpdir(), 'auth-e2e-run-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const BUILD_ID = 'auth-e2e-test-build-0001'
writeFileSync(join(dir, 'BUILD_ID'), BUILD_ID)
const STAND_IN = join(dir, 'stand-in.mjs')
writeFileSync(
  STAND_IN,
  `import { createServer } from 'http'
const { PORT, MODE, BUILD } = process.env
const server = createServer((_req, res) => {
  res.end(MODE === 'other' ? '<html>another app</html>' : '<html>' + BUILD + '</html>')
})
server.listen(Number(PORT), () => {
  console.log('- Local:         http://localhost:' + server.address().port)
  console.log('READY')
})
`
)
/** Runs the stand-in as a child, so the stand-in is a grandchild. */
const WRAPPER = join(dir, 'wrapper.mjs')
writeFileSync(
  WRAPPER,
  `import { spawn } from 'child_process'
spawn(process.execPath, [${JSON.stringify(STAND_IN)}], { stdio: 'inherit' })
`
)
const COMMAND: [string, ...string[]] = [
  'sh',
  '-c',
  `"${process.execPath}" "${STAND_IN}"; exit $?`,
]

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** Starts the stand-in on `port`, or on a port it picks and reports. */
function start(port?: number, mode = 'ours') {
  const app = startApp(
    { MODE: mode, BUILD: BUILD_ID },
    { command: COMMAND, buildDir: dir, port }
  )
  void app.then((child) => cleanups.push(() => child.kill())).catch(() => {})
  return app
}

/** The stopped run left no server on its port (../perf/port-state.ts). */
const expectGone = waitUntilGone

test('a port that accepts connections but never answers stops the run', async () => {
  // The run's checks give up on a request that gets no answer (each has its
  // own limit), so the run stops on such a port. A request without a limit
  // would hang it, and the test's timeout ends that: no duration here.
  const silent = createTcpServer((socket) => socket.on('error', () => {}))
  // On every interface, as a server holding the port would be.
  const port = await listenOnFreePort(silent)
  cleanups.push(() => silent.close())
  await expect(start(port)).rejects.toThrow(`Port ${port} is taken`)
}, 20_000)

test('it stops when another server already answers on the port', async () => {
  const other: Server = createServer((_req, res) => res.end('another app'))
  const port = await listenOnFreePort(other, '127.0.0.1')
  cleanups.push(() => other.close())
  await expect(start(port)).rejects.toThrow('Another server already answers')
})

test('it stops when the server serves another build', async () => {
  const error = await start(undefined, 'other').catch((e: Error) => e)
  expect(String(error)).toContain('serves another build')
  // The port the stand-in picked, from the message.
  await expectGone(Number(/127\.0\.0\.1:(\d+)/.exec(String(error))?.[1]))
})

test('it serves this build, and kill stops the server', async () => {
  const app = await start()
  expect(app.exitCode).toBeNull()
  app.kill()
  await expectGone(app.port)
})

test.each(['SIGINT', 'end'] as const)(
  'the backend keeps its files in a folder of the run, which goes with it (%s)',
  async (how) => {
    const writer = join(dir, `writer-${how}.mjs`)
    writeFileSync(
      writer,
      `import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const own = mkdtempSync(join(tmpdir(), '.tmp'))
writeFileSync(join(own, 'local.cjs'), 'x')
console.log('READY')
setInterval(() => {}, 1000)
`
    )
    const parent = join(dir, `run-${how}.ts`)
    writeFileSync(
      parent,
      `import { readdirSync } from 'fs'
import { backendTemporaryFolder, startUntil } from ${JSON.stringify(join(__dirname, 'run.ts'))}
const folder = backendTemporaryFolder()
const backend = await startUntil([${JSON.stringify(writer)}], { ...process.env, TMPDIR: folder }, /READY/, 'backend')
console.log('FOLDER ' + folder + ' ' + readdirSync(folder).length)
if (${JSON.stringify(how)} === 'end') {
  backend.kill()
  process.exit(0)
}
setInterval(() => {}, 1000)
`
    )
    const run = spawn('bun', [parent])
    cleanups.push(() => run.kill('SIGKILL'))
    const line = await new Promise<string>((done) => {
      let text = ''
      run.stdout.on('data', (part) => {
        text += String(part)
        const found = /FOLDER (.+) 1\n/.exec(text)
        if (found) done(found[1]!)
      })
    })
    const ended = new Promise((done) => run.once('exit', done))
    if (how === 'SIGINT') run.kill('SIGINT')
    await ended
    expect(existsSync(line)).toBe(false)
  }
)

test('an interrupted run stops its backend and its app', async () => {
  // The runner's start-up steps in their own process, given SIGINT alone.
  const parent = join(dir, 'interrupted-run.ts')
  writeFileSync(
    parent,
    `import { startApp, startUntil } from ${JSON.stringify(join(__dirname, 'run.ts'))}
await startUntil([${JSON.stringify(WRAPPER)}], { ...process.env, PORT: '0' }, /READY/, 'backend')
const app = await startApp({ MODE: 'ours', BUILD: ${JSON.stringify(BUILD_ID)} }, {
  command: ${JSON.stringify(COMMAND)},
  buildDir: ${JSON.stringify(dir)},
})
console.log('STARTED ' + app.port)
setInterval(() => {}, 1000)
`
  )
  const run = spawn('bun', [parent], { stdio: ['ignore', 'pipe', 'pipe'] })
  cleanups.push(() => run.kill('SIGKILL'))
  let output = ''
  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      output += chunk.toString()
      if (/STARTED \d+/.test(output)) resolve()
    }
    run.stdout.on('data', onData)
    run.stderr.on('data', onData)
    run.on('exit', (code) =>
      reject(new Error(`run exited ${code}:\n${output}`))
    )
  })
  run.kill('SIGINT')
  const code = await new Promise((resolve) => run.once('exit', resolve))
  expect(code).toBe(130)
  // The backend's port from its "- Local:" line, the app's from STARTED.
  const backendPort = Number(
    /\[backend\][^\n]*- Local:\s+\S+?:(\d+)/.exec(output)?.[1]
  )
  const appPort = Number(/STARTED (\d+)/.exec(output)?.[1])
  expect(backendPort).toBeGreaterThan(0)
  expect(appPort).not.toBe(backendPort)
  await expectGone(backendPort)
  await expectGone(appPort)
}, 30_000)

test('the run writes its secrets for CI before the suite starts', async () => {
  const secretsFile = join(dir, 'secrets.json')
  const secrets = { password: 'Aa1abcdef0123456789', privateKey: 'key' }
  const seen: { args?: readonly string[]; secrets?: unknown } = {}
  const status = await runSuite(
    ['--grep', 'sign'],
    { ...process.env },
    secrets,
    {
      secretsFile,
      outputDir: '/runner/temp/auth-e2e-output',
      // The suite, as spawn would start it: a process that exits with 0.
      run: ((_file: string, args: readonly string[]) => {
        seen.args = args
        seen.secrets = existsSync(secretsFile)
          ? JSON.parse(readFileSync(secretsFile, 'utf8'))
          : undefined
        return spawn(process.execPath, ['-e', 'process.exit(0)'])
      }) as never,
    }
  )
  expect(status).toBe(0)
  expect(seen.secrets).toEqual(secrets)
  // Playwright writes outside the workspace; CI uploads only clean copies.
  expect(seen.args).toEqual(
    expect.arrayContaining(['--output', '/runner/temp/auth-e2e-output'])
  )
  expect(seen.args?.slice(-2)).toEqual(['--grep', 'sign'])
})

test('the suite answers its exit code, and 1 when a signal stopped it', async () => {
  const secrets = { password: 'Aa1abcdef0123456789', privateKey: 'key' }
  const runWith = (code: string) =>
    runSuite([], { ...process.env }, secrets, {
      run: (() => spawn(process.execPath, ['-e', code])) as never,
    })
  await expect(runWith('process.exit(3)')).resolves.toBe(3)
  await expect(runWith("process.kill(process.pid, 'SIGKILL')")).resolves.toBe(1)
})

test("the backend's output is still read while the suite runs", async () => {
  // A backend that prints a line every 50 ms once it is ready, and a suite
  // that waits 600 ms: lines printed during the suite reach the writer.
  const backend = join(dir, 'talking-backend.mjs')
  writeFileSync(
    backend,
    `console.log('READY')\nlet n = 0\nsetInterval(() => console.log('during ' + n++), 50)\n`
  )
  const lines: string[] = []
  const child = await startUntil(
    [backend],
    process.env,
    /READY/,
    'convex',
    (text) => {
      lines.push(text)
    }
  )
  cleanups.push(() => child.kill())
  const secrets = { password: 'Aa1abcdef0123456789', privateKey: 'key' }
  const status = await runSuite([], { ...process.env }, secrets, {
    run: (() =>
      spawn(process.execPath, [
        '-e',
        'setTimeout(() => process.exit(0), 600)',
      ])) as never,
  })
  child.kill()
  expect(status).toBe(0)
  expect(lines.join('')).toMatch(/during [3-9]/)
})

/**
 * `convex dev` stops when its dashboard download gets any answer but 200,
 * although the file exists. The backend start tries again only for that.
 */
const DASHBOARD_LINES = [
  'Downloading Convex dashboard',
  '\u2716 File not found at https://github.com/convex/convex-backend/releases/download/precompiled-2026-11-21-cf39368/dashboard.zip.',
]
const fakeChild = { pid: undefined } as unknown as ChildProcess
const exitWith = (output: string) =>
  new StartExitError('convex exited with 1', fakeChild, output)

function retryHarness(results: Array<ChildProcess | Error>) {
  const log: string[] = []
  const stopped: ChildProcess[] = []
  let calls = 0
  const run = () =>
    startBackendWithRetry(
      async () => {
        const next = results[calls++]!
        if (next instanceof Error) throw next
        return next
      },
      {
        pauseMs: 1,
        log: (line) => log.push(line),
        stopTry: (child) => {
          stopped.push(child)
        },
      }
    )
  return { run, log, stopped, calls: () => calls }
}

test('a start that ends on the dashboard download prints the line the retry looks for', async () => {
  const script = join(dir, 'dashboard-fails.mjs')
  writeFileSync(
    script,
    `for (const line of ${JSON.stringify(DASHBOARD_LINES)}) console.error(line)\nprocess.exit(1)\n`
  )
  const error = await startUntil(
    [script],
    process.env,
    /Convex functions ready/,
    'convex'
  ).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(StartExitError)
  expect((error as StartExitError).message).toBe('convex exited with 1')
  expect(DASHBOARD_DOWNLOAD_FAILED.test((error as StartExitError).output)).toBe(
    true
  )
})

test('the backend starts again after a failed dashboard download', async () => {
  const ready = { pid: 42 } as unknown as ChildProcess
  const h = retryHarness([exitWith(DASHBOARD_LINES.join('\n')), ready])
  await expect(h.run()).resolves.toBe(ready)
  expect(h.calls()).toBe(2)
  expect(h.stopped).toEqual([fakeChild])
  expect(h.log).toEqual([
    expect.stringContaining('dashboard download failed (try 1 of 3)'),
    'auth e2e: the backend started on try 2 of 3',
  ])
})

test('the dashboard retry stops after three tries with the last error', async () => {
  const errors = [1, 2, 3].map(() => exitWith(DASHBOARD_LINES.join('\n')))
  const h = retryHarness([...errors, { pid: 42 } as unknown as ChildProcess])
  await expect(h.run()).rejects.toBe(errors[2])
  expect(h.calls()).toBe(3)
  expect(h.stopped).toHaveLength(2)
  expect(h.log).toEqual([
    expect.stringContaining('dashboard download failed (try 1 of 3)'),
    expect.stringContaining('dashboard download failed (try 2 of 3)'),
    'auth e2e: the Convex dashboard download failed on all 3 tries; the backend did not start',
  ])
})

test('any other backend start failure stops at once with its own error', async () => {
  for (const error of [
    exitWith('\u2716 Port 3210 is already in use.'),
    exitWith('File not found at https://example.test/dashboard.zip.'),
    new Error('convex did not start'),
  ]) {
    const h = retryHarness([error, { pid: 42 } as unknown as ChildProcess])
    await expect(h.run()).rejects.toBe(error)
    expect(h.calls()).toBe(1)
    expect(h.log).toEqual([])
    expect(h.stopped).toEqual([])
  }
})

test('a start that needs no retry logs nothing', async () => {
  const ready = { pid: 42 } as unknown as ChildProcess
  const h = retryHarness([ready])
  await expect(h.run()).resolves.toBe(ready)
  expect(h.log).toEqual([])
})

test('a failed try is stopped with its own kill by default', async () => {
  let killed = 0
  const failed = { pid: undefined, kill: () => (killed++, true) }
  const ready = { pid: 42 } as unknown as ChildProcess
  let calls = 0
  await expect(
    startBackendWithRetry(
      async () => {
        if (calls++ === 0) {
          throw new StartExitError(
            'convex exited with 1',
            failed as unknown as ChildProcess,
            DASHBOARD_LINES.join('\n')
          )
        }
        return ready
      },
      { pauseMs: 1, log: () => {} }
    )
  ).resolves.toBe(ready)
  expect(killed).toBe(1)
})
