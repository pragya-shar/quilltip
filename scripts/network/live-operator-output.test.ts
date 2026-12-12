import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  captureConvex,
  formatOperatorRefusal,
  operatorBoundary,
  summarizeConvex,
} from '../lib/live-operator-output'
import { NetworkGuardError } from '../../convex/lib/networkGuard'
import {
  privateDestination,
  runWithPrivateArchive,
  runWithPrivateResult,
} from '../lib/live-private-output'

let dir: string
const checkout = '/fixture/checkout'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) }
})

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'operator-test-'))
  )
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  vi.clearAllMocks()
})

it('closes stdin and sets a wall-clock limit for a captured deploy', () => {
  // Run an inert command with deploy argv to test the spawn boundary without a CLI.
  captureConvex(
    { file: '/usr/bin/true', args: ['deploy'], cwd: dir, env: {} },
    false
  )
  expect(spawnSync).toHaveBeenCalledWith(
    '/usr/bin/true',
    ['deploy'],
    expect.objectContaining({
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 4 * 60 * 60 * 1000,
      killSignal: 'SIGKILL',
    })
  )
})

it('reports a child timeout without exposing its partial output', () => {
  const stderr = 'private partial output'
  vi.mocked(spawnSync).mockReturnValueOnce({
    pid: 42,
    output: [null, '', stderr],
    status: null,
    stdout: '',
    stderr,
    signal: 'SIGKILL',
    error: Object.assign(new Error('fixture timeout'), { code: 'ETIMEDOUT' }),
  })
  const result = captureConvex(
    { file: '/usr/bin/true', args: ['deploy'], cwd: dir, env: {} },
    false
  )
  expect(summarizeConvex(result, undefined, true)).toEqual({
    exitCode: null,
    withheldLines: { stdout: 0, stderr: 1 },
    errorClass: 'CHILD_TIMEOUT',
  })
})

it('captures both child streams and projects only known result counts', () => {
  const stdout = JSON.stringify({
    rows: [{ email: 'fixture@example.invalid' }],
    privateCount: 12,
  })
  const stderr = 'private directory and continuation\n'
  const result = captureConvex(
    {
      file: process.execPath,
      args: [
        '-e',
        'process.stdout.write(process.argv[1]); process.stderr.write(process.argv[2])',
        stdout,
        stderr,
      ],
      cwd: dir,
      env: {},
    },
    false
  )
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

it('reserves a new private result before the child and will not overwrite a collision', () => {
  const file = path.join(dir, 'result.json')
  const destination = privateDestination(file, checkout)
  fs.writeFileSync(file, 'previous result')
  let called = false
  expect(() =>
    runWithPrivateResult(destination, () => {
      called = true
      return { status: 0, stdout: 'new result', stderr: '' }
    })
  ).toThrow()
  expect(called).toBe(false)
  expect(fs.readFileSync(file, 'utf8')).toBe('previous result')
})

it('gives an exclusive archive-writing child an owner-only creation mask', () => {
  const file = path.join(dir, 'archive.zip')
  const destination = privateDestination(file, checkout)
  const original = process.umask(0)
  try {
    const result = runWithPrivateArchive(destination, (staged) =>
      captureConvex(
        {
          file: process.execPath,
          args: [
            '-e',
            "require('node:fs').writeFileSync(process.argv[1], 'fixture archive', { flag: 'wx', mode: 0o644 })",
            staged,
          ],
          cwd: dir,
          env: {},
        },
        true
      )
    )
    expect(result.command.status).toBe(0)
    expect(process.umask()).toBe(0)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(result.artifact).toMatchObject({
      extension: '.zip',
      basenameLength: 11,
      bytes: 15,
    })
    expect(fs.readFileSync(file, 'utf8')).toBe('fixture archive')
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
  'removes a partial archive when the child exits %s',
  (status) => {
    const file = path.join(dir, 'snapshot.zip')
    const destination = privateDestination(file, checkout)
    const result = runWithPrivateArchive(destination, (staged) => {
      expect(staged).not.toBe(file)
      expect(fs.existsSync(file)).toBe(false)
      fs.writeFileSync(staged, 'partial')
      return { status, stdout: '', stderr: '', timedOut: status === null }
    })
    expect(result.command.status).toBe(status)
    expect(fs.readdirSync(dir)).toEqual([])
  }
)

it('checks the original destination identity and cleans up after a parent swap', () => {
  const parent = path.join(dir, 'parent')
  const moved = path.join(dir, 'moved')
  fs.mkdirSync(parent, { mode: 0o700 })
  const file = path.join(parent, 'snapshot.zip')
  const result = runWithPrivateArchive(
    privateDestination(file, checkout),
    (staged) => {
      fs.writeFileSync(staged, 'fixture bytes')
      fs.renameSync(parent, moved)
      fs.mkdirSync(parent, { mode: 0o700 })
      return { status: 0, stdout: '', stderr: '' }
    }
  )
  expect(result.outputError?.codes).toEqual(['LIVE_WINDOW_OPERATION'])
  expect(fs.readdirSync(parent)).toEqual([])
  expect(fs.readdirSync(moved)).toEqual([])
})

it('leaves an existing final directory or file untouched', () => {
  const file = path.join(dir, 'snapshot.zip')
  fs.mkdirSync(file, { mode: 0o700 })
  expect(() => privateDestination(file, checkout)).toThrow()
  fs.rmdirSync(file)
  const result = runWithPrivateArchive(
    privateDestination(file, checkout),
    (staged) => {
      fs.writeFileSync(staged, 'fixture archive')
      fs.writeFileSync(file, 'prior artifact')
      return { status: 0, stdout: '', stderr: '' }
    }
  )
  expect(result.outputError?.codes).toEqual(['LIVE_WINDOW_OPERATION'])
  expect(fs.readFileSync(file, 'utf8')).toBe('prior artifact')
  expect(fs.readdirSync(dir)).toEqual(['snapshot.zip'])
})

it('publishes only one regular child file and applies the final private mode', () => {
  const file = path.join(dir, 'snapshot.zip')
  const destination = privateDestination(file, checkout)
  const extra = runWithPrivateArchive(destination, (staged) => {
    expect(fs.statSync(path.dirname(staged)).mode & 0o777).toBe(0o700)
    fs.writeFileSync(staged, 'fixture archive', { mode: 0o644 })
    fs.writeFileSync(path.join(path.dirname(staged), 'unexpected'), 'extra')
    return { status: 0, stdout: '', stderr: '' }
  })
  expect(extra.outputError?.codes).toEqual(['LIVE_WINDOW_OPERATION'])
  expect(fs.readdirSync(dir)).toEqual([])
  const result = runWithPrivateArchive(destination, (staged) => {
    fs.writeFileSync(staged, 'fixture archive')
    fs.chmodSync(staged, 0o644)
    return { status: 0, stdout: '', stderr: '' }
  })
  expect(result.artifact?.bytes).toBe(15)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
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
    operatorBoundary('LIVE_WINDOW_BUILD', () => {
      throw error
    })
    expect.unreachable()
  } catch (caught) {
    expect(caught).toBeInstanceOf(NetworkGuardError)
    const reviewed = caught as NetworkGuardError
    expect(reviewed.message).toContain('LIVE_WINDOW_BUILD')
    expect(reviewed.message).not.toContain(hiddenMessage)
    expect(reviewed.cause).toBeUndefined()
    expect(reviewed.stack).toBeUndefined()
    expect(JSON.stringify(reviewed)).not.toMatch(
      /private-storage|private nested|private attached/
    )
    expect(formatOperatorRefusal(reviewed)).toEqual({
      codes: ['LIVE_WINDOW_BUILD'],
      refusals: [
        {
          code: 'LIVE_WINDOW_BUILD',
          fields: [
            { class: 'diagnostic', length: hiddenMessage.length },
            { class: 'path', length: hiddenPath.length },
          ],
        },
      ],
    })
  }
})
