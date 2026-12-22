import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnSyncOptions,
} from 'child_process'
import { createHash } from 'crypto'
import { once } from 'events'
import { setTimeout as delay } from 'timers/promises'
import { fileURLToPath } from 'url'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  captureConvex,
  captureOperatorChild,
  checkOperatorNetwork,
  formatOperatorRefusal,
  operatorBoundary,
  summarizeConvex,
} from '../lib/live-operator-output'
import { NetworkGuardError } from '../../convex/lib/networkGuard'
import {
  privateDestination,
  reportPrivateGitCheck,
  runWithPrivateResult,
} from '../lib/live-private-output'
import { systemBinary } from '../lib/live-build'

let dir: string
const checkout = '/fixture/checkout'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    spawn: vi.fn(actual.spawn),
    spawnSync: vi.fn(actual.spawnSync),
  }
})

// Most cases start real processes, which a busy machine slows down.
vi.setConfig({ testTimeout: 30_000 })

const actualSpawnSync = (
  await vi.importActual<typeof import('child_process')>('child_process')
).spawnSync

/** What git prints outside any repository: the destination check accepts it. */
const OUTSIDE_GIT = {
  pid: 0,
  output: [],
  status: 128,
  stdout: '',
  stderr:
    'fatal: not a git repository (or any of the parent directories): .git\n',
  signal: null,
}

/**
 * The destination check starts git once each time it runs, up to three times
 * in one private result. Where that check is not what a case tests, this
 * answers it, so the case starts only the file helper it tests. Every other
 * spawnSync stays real.
 */
function answerGitCheck() {
  const git = systemBinary('git')
  expect(git).not.toBeNull()
  vi.mocked(spawnSync).mockImplementation(((
    file: string,
    args?: readonly string[],
    options?: SpawnSyncOptions
  ) =>
    file === git && args?.[0] === 'rev-parse'
      ? OUTSIDE_GIT
      : actualSpawnSync(file, args, options)) as unknown as typeof spawnSync)
}

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'operator-test-'))
  )
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  vi.clearAllMocks()
  vi.mocked(spawnSync).mockImplementation(actualSpawnSync)
})

it('closes stdin and sets a wall-clock limit for a captured command', async () => {
  const timer = vi.spyOn(globalThis, 'setTimeout')
  try {
    await captureConvex({
      file: '/usr/bin/true',
      args: ['run'],
      cwd: dir,
      env: {},
    })
    expect(spawn).toHaveBeenCalledWith(
      '/usr/bin/true',
      ['run'],
      expect.objectContaining({
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    )
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 4 * 60 * 60 * 1000)
  } finally {
    timer.mockRestore()
  }
})

// The test's own budget covers a slow child start; the limit is the 750 ms.
it(
  'reports a child timeout without exposing its partial output',
  { timeout: 60_000 },
  async () => {
    // Only the limit runs on the fake clock. The child is real: its output is
    // its readiness signal, and it then stays until it is killed.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pending = captureOperatorChild(
        {
          file: process.execPath,
          args: [
            '-e',
            'process.stderr.write("private partial output"); setInterval(() => {}, 1000)',
          ],
          cwd: dir,
          env: {},
        },
        { timeoutMs: 750 }
      )
      const child = vi.mocked(spawn).mock.results.at(-1)!.value as ChildProcess
      const kill = vi.spyOn(process, 'kill')
      try {
        await once(child.stderr!, 'data')
        vi.advanceTimersByTime(749)
        expect(kill).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
        expect(kill).toHaveBeenCalledWith(-child.pid!, 'SIGKILL')
      } finally {
        kill.mockRestore()
        if (child.exitCode === null && child.signalCode === null)
          child.kill('SIGKILL')
      }
      expect(summarizeConvex(await pending)).toEqual({
        exitCode: null,
        withheldLines: { stdout: 0, stderr: 1 },
        errorClass: 'CHILD_TIMEOUT',
      })
    } finally {
      vi.useRealTimers()
    }
  }
)

it('captures both child streams and projects only known result counts', async () => {
  const stdout = JSON.stringify({
    rows: [{ email: 'fixture@example.invalid' }],
    privateCount: 12,
  })
  const stderr = 'private directory and continuation\n'
  const result = await captureConvex({
    file: process.execPath,
    args: [
      '-e',
      'process.stdout.write(process.argv[1]); process.stderr.write(process.argv[2])',
      stdout,
      stderr,
    ],
    cwd: dir,
    env: {},
  })
  expect(result).toEqual({ status: 0, stdout, stderr, captureFailed: false })
  expect(summarizeConvex(result, 'auth:planEmailKeys')).toEqual({
    exitCode: 0,
    withheldLines: { stdout: 1, stderr: 1 },
    counts: { rows: 1 },
  })
})

it('requires an owner-only directory outside any checkout and refuses symlinks', () => {
  const file = path.join(dir, 'result.json')
  expect(() => privateDestination('result.json', checkout)).toThrow()
  fs.chmodSync(dir, 0o750)
  expect(() => privateDestination(file, checkout)).toThrow()
  fs.chmodSync(dir, 0o700)
  expect(() => privateDestination(file, checkout)).not.toThrow()
  const child = path.join(dir, 'child')
  fs.mkdirSync(child, { mode: 0o700 })
  fs.mkdirSync(path.join(child, 'owned'), { mode: 0o700 })
  const link = path.join(dir, 'child-link')
  fs.symlinkSync(child, link)
  expect(() =>
    privateDestination(path.join(link, 'owned', 'result.json'), checkout)
  ).toThrow()
  fs.symlinkSync(path.join(dir, 'absent.json'), file)
  expect(() => privateDestination(file, checkout)).toThrow()
  fs.writeFileSync(path.join(dir, '.git'), 'gitdir: fixture')
  expect(() =>
    privateDestination(path.join(child, 'result.json'), checkout)
  ).toThrow()
})

it('reserves a new private result before the child and will not overwrite a collision', async () => {
  answerGitCheck()
  const file = path.join(dir, 'result.json')
  const destination = privateDestination(file, checkout)
  fs.writeFileSync(file, 'previous result')
  let called = false
  await expect(
    runWithPrivateResult(destination, () => {
      called = true
      return { status: 0, stdout: 'new result', stderr: '' }
    })
  ).rejects.toThrow()
  expect(called).toBe(false)
  expect(fs.readFileSync(file, 'utf8')).toBe('previous result')
})

it('publishes the result with an owner-only mode under an open mask', async () => {
  answerGitCheck()
  const file = path.join(dir, 'result.json')
  const original = process.umask(0)
  try {
    const result = await runWithPrivateResult(
      privateDestination(file, checkout),
      () => ({ status: 0, stdout: 'fixture result', stderr: '' })
    )
    expect(process.umask()).toBe(0)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(result.artifact).toMatchObject({
      extension: '.json',
      basenameLength: 11,
      bytes: 14,
    })
    expect(fs.readFileSync(file, 'utf8')).toBe('fixture result')
  } finally {
    process.umask(original)
  }
})

it('refuses a bare Git directory among the destination ancestors', () => {
  const bare = path.join(dir, 'archive.git')
  const result = spawnSync(
    '/usr/bin/git',
    ['init', '--bare', '--quiet', bare],
    {
      env: { PATH: '/usr/bin:/bin', NODE_ENV: 'test' },
      stdio: 'ignore',
    }
  )
  expect(result.status).toBe(0)
  const child = path.join(bare, 'private')
  fs.mkdirSync(child, { mode: 0o700 })
  expect(() =>
    privateDestination(path.join(child, 'result.json'), checkout)
  ).toThrow()
})

it.each([7, null])(
  'publishes nothing when the child exits %s',
  async (status) => {
    answerGitCheck()
    const file = path.join(dir, 'result.json')
    const result = await runWithPrivateResult(
      privateDestination(file, checkout),
      () => ({
        status,
        stdout: 'partial',
        stderr: '',
        timedOut: status === null,
      })
    )
    expect(result.command.status).toBe(status)
    expect(fs.readdirSync(dir)).toEqual([])
  }
)

it('checks the original destination identity and cleans up after a parent swap', async () => {
  answerGitCheck()
  const parent = path.join(dir, 'parent')
  const moved = path.join(dir, 'moved')
  fs.mkdirSync(parent, { mode: 0o700 })
  const file = path.join(parent, 'result.json')
  const result = await runWithPrivateResult(
    privateDestination(file, checkout),
    () => {
      fs.renameSync(parent, moved)
      fs.mkdirSync(parent, { mode: 0o700 })
      return { status: 0, stdout: 'fixture result', stderr: '' }
    }
  )
  expect(result.outputError?.codes).toEqual(['LIVE_READ_OPERATION'])
  expect(fs.readdirSync(parent)).toEqual([])
  expect(fs.readdirSync(moved)).toEqual([])
})

it('leaves an existing final directory or file untouched', async () => {
  answerGitCheck()
  const file = path.join(dir, 'result.json')
  fs.mkdirSync(file, { mode: 0o700 })
  expect(() => privateDestination(file, checkout)).toThrow()
  fs.rmdirSync(file)
  const result = await runWithPrivateResult(
    privateDestination(file, checkout),
    () => {
      fs.writeFileSync(file, 'prior artifact')
      return { status: 0, stdout: 'fixture result', stderr: '' }
    }
  )
  expect(result.outputError?.codes).toEqual(['LIVE_READ_OPERATION'])
  expect(fs.readFileSync(file, 'utf8')).toBe('prior artifact')
  expect(fs.readdirSync(dir)).toEqual(['result.json'])
})

it('publishes only when the staging folder holds nothing else', async () => {
  answerGitCheck()
  const file = path.join(dir, 'result.json')
  const extra = await runWithPrivateResult(
    privateDestination(file, checkout),
    () => {
      const [stage] = fs.readdirSync(dir)
      const folder = path.join(dir, stage!)
      expect(fs.statSync(folder).mode & 0o777).toBe(0o700)
      fs.writeFileSync(path.join(folder, 'unexpected'), 'extra')
      return { status: 0, stdout: 'fixture result', stderr: '' }
    }
  )
  expect(extra.outputError?.codes).toEqual(['LIVE_READ_OPERATION'])
  expect(fs.readdirSync(dir)).toEqual([])
})

it('drops filesystem text, causes and attached paths at the exception boundary', () => {
  const hiddenPath = path.join(dir, 'private-storage')
  const hiddenMessage = 'permission failed at ' + hiddenPath
  const error = Object.assign(
    new Error(hiddenMessage, {
      cause: new Error('private nested diagnostic'),
    }),
    { path: hiddenPath, detail: 'private attached detail' }
  )
  try {
    operatorBoundary('LIVE_READ_BUILD', () => {
      throw error
    })
    expect.unreachable()
  } catch (caught) {
    expect(caught).toBeInstanceOf(NetworkGuardError)
    const reviewed = caught as NetworkGuardError
    expect(reviewed.message).toContain('LIVE_READ_BUILD')
    expect(reviewed.message).not.toContain(hiddenMessage)
    expect(reviewed.cause).toBeUndefined()
    expect(reviewed.stack).toBeUndefined()
    expect(JSON.stringify(reviewed)).not.toMatch(
      /private-storage|private nested|private attached/
    )
    expect(formatOperatorRefusal(reviewed)).toEqual({
      codes: ['LIVE_READ_BUILD'],
      refusals: [
        {
          code: 'LIVE_READ_BUILD',
          fields: [
            { class: 'diagnostic', length: hiddenMessage.length },
            { class: 'path', length: hiddenPath.length },
          ],
        },
      ],
    })
  }
})

it('detects a Git ancestor whose objects directory uses a symbolic link', () => {
  const repo = path.join(dir, 'bare')
  expect(
    spawnSync('/usr/bin/git', ['init', '--bare', '--quiet', repo], {
      env: { PATH: '/usr/bin:/bin', NODE_ENV: 'test' },
      stdio: 'ignore',
    }).status
  ).toBe(0)
  const objects = path.join(repo, 'objects')
  fs.renameSync(objects, path.join(dir, 'objects'))
  fs.symlinkSync(path.join(dir, 'objects'), objects)
  const parent = path.join(repo, 'private')
  fs.mkdirSync(parent, { mode: 0o700 })
  vi.stubEnv('GIT_DIR', path.join(dir, 'absent'))
  vi.stubEnv('GIT_WORK_TREE', dir)
  try {
    expect(() =>
      privateDestination(path.join(parent, 'new.json'), checkout)
    ).toThrow()
    expect(spawnSync).toHaveBeenCalledWith(
      expect.any(String),
      ['rev-parse', '--is-inside-work-tree', '--is-bare-repository'],
      expect.objectContaining({
        cwd: parent,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 2000,
      })
    )
    const gitCall = vi
      .mocked(spawnSync)
      .mock.calls.find((args) => args[1]?.[0] === 'rev-parse')
    expect(gitCall?.[2]).not.toHaveProperty('env.GIT_DIR')
    expect(gitCall?.[2]).not.toHaveProperty('env.GIT_WORK_TREE')
  } finally {
    vi.unstubAllEnvs()
  }
})

it('reports the heuristic-only check when Git is unavailable', () => {
  vi.mocked(spawnSync).mockReturnValueOnce({
    pid: 0,
    output: [],
    status: null,
    stdout: '',
    stderr: '',
    signal: null,
    error: Object.assign(new Error('fixture'), { code: 'ENOENT' }),
  })
  const sink = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    reportPrivateGitCheck(
      privateDestination(path.join(dir, 'new.json'), checkout)
    )
    expect(sink).toHaveBeenCalledWith('{"destinationCheck":"GIT_UNAVAILABLE"}')
  } finally {
    sink.mockRestore()
  }
})

it('refuses to reuse a parent with leftover owned staging and reports only its count', () => {
  const name = '.quilltip-output-' + 'a'.repeat(32)
  fs.mkdirSync(path.join(dir, name), { mode: 0o700 })
  fs.mkdirSync(path.join(dir, '.quilltip-output-other'), { mode: 0o700 })
  fs.symlinkSync(
    path.join(dir, name),
    path.join(dir, '.quilltip-output-' + 'b'.repeat(32))
  )
  expect(() =>
    privateDestination(path.join(dir, 'new.json'), checkout)
  ).toThrow()
  try {
    privateDestination(path.join(dir, 'new.json'), checkout)
  } catch (error) {
    const refusal = formatOperatorRefusal(error as NetworkGuardError)
    expect(refusal).toEqual({
      codes: ['LIVE_READ_OPERATION'],
      refusals: [
        {
          code: 'LIVE_READ_OPERATION',
          fields: [{ class: 'staging-directory', count: 1 }],
        },
      ],
    })
    expect(JSON.stringify(refusal)).not.toContain(name)
  }
  expect(fs.readdirSync(dir)).toHaveLength(3)
})

it('reports the on-disk digest before exposing the final name', async () => {
  answerGitCheck()
  const file = path.join(dir, 'result.json')
  const bytes = 'fixture result'
  const reportReady = vi.fn(() => expect(fs.existsSync(file)).toBe(false))
  const result = await runWithPrivateResult(
    privateDestination(file, checkout),
    () => ({ status: 0, stdout: bytes, stderr: '' }),
    { reportReady }
  )
  expect(reportReady).toHaveBeenCalledOnce()
  expect(reportReady).toHaveBeenCalledWith(
    expect.objectContaining({
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
  )
  expect(result.artifact?.bytes).toBe(bytes.length)
  expect(fs.readdirSync(dir)).toEqual(['result.json'])
})

it('provides lengths for otherwise unreviewed network configuration values', () => {
  const values = [
    'unknown-net',
    'unknown-passphrase',
    'extra-allowlisted',
    'extra-denylisted',
  ]
  try {
    checkOperatorNetwork({
      operation: 'fixture',
      stellarNetworks: [values[0]],
      networkPassphrases: [values[1]],
      extraAllowedDeployments: values[2],
      extraProductionDeployments: values[3],
    })
    expect.unreachable()
  } catch (error) {
    const covered = formatOperatorRefusal(error as NetworkGuardError)
    expect(covered.refusals?.[0]?.fields).toEqual(
      values.map((value) => ({
        class: 'setting',
        length: value.length,
      }))
    )
    for (const value of values)
      expect(String(error) + JSON.stringify(covered)).not.toContain(value)
  }
})

it('evaluates the shared guard once for accepted input', () => {
  let modeReads = 0
  expect(
    checkOperatorNetwork({
      operation: 'fixture',
      requireOptIn: false,
      checkConvex: false,
      get checkStellar() {
        ++modeReads
        return false
      },
    }).network
  ).toBe('TESTNET')
  expect(modeReads).toBe(2)
})

const interruptFixture = `
import fs from 'node:fs'
import { runLiveReadCli } from ${JSON.stringify(fileURLToPath(new URL('../live-read.ts', import.meta.url)))}
import { captureConvex, runOperatorExecutable } from ${JSON.stringify(fileURLToPath(new URL('../lib/live-operator-output.ts', import.meta.url)))}
import { LIVE_CONVEX_DEPLOYMENTS } from ${JSON.stringify(fileURLToPath(new URL('../../convex/lib/networkGuard.ts', import.meta.url)))}
const [kind, destination, ready, inertRuntime] = process.argv.slice(1)
const afterLink = kind === 'after-link' || kind === 'closed-publication-summary'
// These publish a private file; the others run a read with no destination.
const publishes = afterLink || ['read', 'before-link', 'closed-digest'].includes(kind)
function pause() {
  fs.writeFileSync(ready, 'ready')
  const stop = Date.now() + 5000
  while (!fs.existsSync(ready + '.release') && Date.now() < stop) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
  }
}
if (kind === 'before-link') {
  const original = fs.writeSync
  fs.writeSync = (fd, bytes, ...rest) => {
    const count = original(fd, bytes, ...rest)
    if (fd === 1 && String(bytes).includes('private-output-staged')) pause()
    return count
  }
}
if (afterLink) {
  const original = fs.linkSync
  fs.linkSync = (from, to) => {
    original(from, to)
    pause()
  }
}
let checks = 0
const live = LIVE_CONVEX_DEPLOYMENTS[0]
const commit = 'a'.repeat(40)
const checkout = '/fixture/checkout'
const env = {
  QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  CONVEX_DEPLOY_KEY: 'dev:' + live + '|fixture-only',
  QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL: live,
  ...(publishes ? { QUILLTIP_LIVE_OUTPUT: destination } : {}),
}
const childSource = [
  "const fs = require('node:fs');",
  "const [ready] = process.argv.slice(1);",
  "process.stdout.write('private partial file');",
  "process.stderr.write('private child diagnostic');",
  "const descendant = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit', env: {} });",
  "fs.writeFileSync(ready + '.tmp', JSON.stringify([process.pid, descendant.pid]));",
  "fs.renameSync(ready + '.tmp', ready);",
  "setTimeout(() => {}, 30000);",
].join(' ')
const deps = {
  facts: () => {
    checks += 1
    if ((kind === 'recheck' && checks === 2) || (kind === 'check' && checks === 1)) pause()
    return {
      now: new Date('2026-12-15T03:00:00Z'), head: commit, dirty: false,
      checkoutRoot: checkout, cwdRoot: checkout, envFileHits: [],
    }
  },
  build: () => ({ tree: 'b'.repeat(40) }),
  close: () => { if (kind === 'cleanup') pause() },
  log: () => {},
  lock: () => ({ replaced: null, release: () => {} }),
  spawn: (argv, signal) => {
    if (kind === 'read') {
      return captureConvex({
        file: inertRuntime,
        args: ['-e', childSource, ready],
        cwd: process.cwd(), env: {},
      }, signal)
    }
    fs.writeFileSync(ready + '.spawned', '')
    if (kind === 'closed-digest' || kind === 'closed-summary') pause()
    return { status: 0, stdout: 'fixture result', stderr: 'private child diagnostic' }
  },
}
process.exitCode = await runOperatorExecutable((signal) => {
  if (kind === 'closed-stderr') pause()
  const argv = publishes
    ? ['run', 'auth:planEmailKeys', '{"paginationOpts":{"numItems":1,"cursor":null}}']
    : kind === 'check' ? ['check']
    : kind === 'closed-stderr' ? ['unknown']
    : ['run', 'chain/config:getChainConfig']
  return runLiveReadCli(argv, env, deps, signal)
})
`

/**
 * How long a stop may take on a busy machine. The fixture's child stays for
 * 30 seconds, so a wrapper that waits for it still fails.
 */
const STOP_LIMIT_MS = 10_000

async function waitForReady(
  ready: string,
  wrapper: Pick<ChildProcess, 'exitCode' | 'signalCode'>,
  refusalCodes = () => ''
) {
  const deadline = Date.now() + 15_000
  while (
    !fs.existsSync(ready) &&
    wrapper.exitCode === null &&
    wrapper.signalCode === null &&
    Date.now() < deadline
  ) {
    await delay(20)
  }
  expect(
    fs.existsSync(ready),
    `Wrapper readiness marker missing (exit ${wrapper.exitCode}, signal ${wrapper.signalCode}, ${refusalCodes()}).`
  ).toBe(true)
}

it(
  'allows a slow wrapper startup before the readiness deadline',
  { timeout: 8000 },
  async () => {
    const ready = path.join(dir, 'delayed-ready')
    const writeMarker = delay(3400).then(() => fs.writeFileSync(ready, 'ready'))
    try {
      await waitForReady(ready, { exitCode: null, signalCode: null })
    } finally {
      await writeMarker
    }
  }
)

it.each([
  ['read', 'SIGTERM', 143],
  ['read', 'SIGINT', 130],
] as const)(
  'stops the %s wrapper and clears staging on %s',
  async (kind, signal, exitCode) => {
    const file = path.join(dir, 'result.zip')
    const ready = path.join(dir, 'ready')
    const wrapper = spawn(
      'bun',
      ['-e', interruptFixture, kind, file, ready, process.execPath],
      {
        cwd: dir,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_ENV: 'test' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
    let terminal = ''
    wrapper.stdout.on('data', (data) => {
      terminal += data
    })
    wrapper.stderr.on('data', (data) => {
      terminal += data
    })
    const closed = new Promise<number | null>((resolve, reject) => {
      wrapper.once('error', reject)
      wrapper.once('close', resolve)
    })
    let childPids: number[] = []
    try {
      await waitForReady(ready, wrapper, () =>
        (terminal.match(/(?:LIVE_READ|OPERATOR|CHILD)_[A-Z_]+/g) ?? []).join(
          ', '
        )
      )
      childPids = JSON.parse(fs.readFileSync(ready, 'utf8')) as number[]
      expect(childPids).toHaveLength(2)
      const [childPid] = childPids
      expect(childPid).toBeGreaterThan(0)
      expect(
        fs.readdirSync(dir).some((name) => name.startsWith('.quilltip-output-'))
      ).toBe(true)
      expect(wrapper.kill(signal)).toBe(true)
      const stopped = await Promise.race([
        closed,
        delay(STOP_LIMIT_MS, 'still running', { ref: false }),
      ])
      expect(stopped).toBe(exitCode)
      expect(() => process.kill(childPid!, 0)).toThrow(
        expect.objectContaining({ code: 'ESRCH' })
      )
      expect(fs.readdirSync(dir)).toEqual(['ready'])
      expect(terminal).toContain(
        JSON.stringify({ errorClass: 'OPERATOR_INTERRUPTED', signal })
      )
      expect(terminal).not.toMatch(
        /private child diagnostic|private partial file|private-output-staged/
      )
    } finally {
      if (wrapper.exitCode === null && wrapper.signalCode === null)
        wrapper.kill('SIGKILL')
      for (const pid of childPids) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          /* Already stopped. */
        }
      }
      await closed
    }
  }
)

it('refuses an unexpected Git exit 128 even if its diagnostic contains the canonical words', () => {
  vi.mocked(spawnSync).mockReturnValueOnce({
    pid: 1,
    output: [],
    status: 128,
    stdout: '',
    stderr:
      'fatal: config includes the text not a git repository (or any of the parent directories): .git\n',
    signal: null,
  })
  expect(() =>
    privateDestination(path.join(dir, 'result.zip'), checkout)
  ).toThrow()
})

it.each([
  ['recheck', 'SIGINT', 130],
  ['check', 'SIGTERM', 143],
  ['cleanup', 'SIGTERM', 143],
  ['before-link', 'SIGINT', 130],
  ['after-link', 'SIGTERM', 0],
  ['closed-digest', 'stdout', 1],
  ['closed-summary', 'stdout', 1],
  ['closed-publication-summary', 'stdout', 1],
  ['closed-stderr', 'stderr', 1],
] as const)(
  'handles the %s boundary under Bun',
  async (kind, action, exitCode) => {
    const file = path.join(dir, 'result.zip')
    const ready = path.join(dir, 'ready')
    const wrapper = spawn('bun', ['-e', interruptFixture, kind, file, ready], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    wrapper.stdout.on('data', (data) => {
      stdout += data
    })
    wrapper.stderr.on('data', (data) => {
      stderr += data
    })
    const closed = new Promise<number | null>((resolve, reject) => {
      wrapper.once('error', reject)
      wrapper.once('close', resolve)
    })
    try {
      await waitForReady(ready, wrapper)
      expect(fs.existsSync(file)).toBe(
        kind === 'after-link' || kind === 'closed-publication-summary'
      )
      if (action === 'stdout' || action === 'stderr') wrapper[action].destroy()
      else expect(wrapper.kill(action)).toBe(true)
      fs.writeFileSync(ready + '.release', '')
      expect(
        await Promise.race([
          closed,
          delay(STOP_LIMIT_MS, 'still running', { ref: false }),
        ])
      ).toBe(exitCode)
      expect(
        fs.readdirSync(dir).some((name) => name.startsWith('.quilltip-output-'))
      ).toBe(false)
      expect(fs.existsSync(file)).toBe(
        kind === 'after-link' || kind === 'closed-publication-summary'
      )
      const terminal = stdout + stderr
      if (action === 'stdout' || action === 'stderr') {
        expect(terminal).toContain('OPERATOR_OUTPUT_FAILED')
        expect(terminal).not.toMatch(
          /EPIPE|writeSync|live-private-output\.ts|private child diagnostic/
        )
      } else if (kind === 'after-link') {
        expect(terminal).not.toContain('OPERATOR_INTERRUPTED')
        const records = stdout
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line))
        expect(records).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ phase: 'private-output-staged' }),
            expect.objectContaining({
              operation: 'read auth:planEmailKeys',
              exitCode: 0,
              artifact: expect.any(Object),
            }),
          ])
        )
        expect(fs.readFileSync(file, 'utf8')).toBe('fixture result')
      } else {
        expect(terminal).toContain(
          JSON.stringify({ errorClass: 'OPERATOR_INTERRUPTED', signal: action })
        )
      }
      if (kind === 'check' || kind === 'recheck') {
        expect(fs.existsSync(ready + '.spawned')).toBe(false)
        expect(stdout).toBe('')
      }
    } finally {
      if (wrapper.exitCode === null && wrapper.signalCode === null)
        wrapper.kill('SIGKILL')
      await closed
    }
  }
)
