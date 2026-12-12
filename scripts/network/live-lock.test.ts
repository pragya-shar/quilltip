import { spawn, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NetworkGuardError } from '../../convex/lib/networkGuard'
import {
  acquireLiveLock,
  processIsAlive,
  runningLiveChildren,
  type LockEnv,
  type LockHolder,
} from '../lib/live-lock'

const LIVE = 'upbeat-mockingbird-579'

let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-lock-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

let nonces = 0
function lockEnv(overrides: Partial<LockEnv> = {}): LockEnv {
  return {
    dir: path.join(dir, 'locks'),
    host: 'host-a',
    user: 'op',
    pid: process.pid,
    now: () => new Date('2026-12-20T09:00:00Z'),
    isAlive: () => true,
    liveChildren: () => [],
    nonce: () => `nonce-${++nonces}`,
    ...overrides,
  }
}

function codes(fn: () => unknown): string[] {
  try {
    fn()
    return []
  } catch (error) {
    if (error instanceof NetworkGuardError) return error.codes
    throw error
  }
}

function message(fn: () => unknown): string {
  try {
    fn()
    return ''
  } catch (error) {
    return (error as Error).message
  }
}

const lockFile = () => path.join(dir, 'locks', `live-${LIVE}.lock`)
const read = (
  tool: 'live-read' | 'live-window' = 'live-read',
  takeOver = false
) => ({
  tool,
  operation:
    tool === 'live-read' ? 'read chain/config:getChainConfig' : 'deploy',
  deployment: LIVE,
  takeOver,
})

/** A pid that existed and has ended. */
function endedPid(): number {
  const child = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
  expect(child.status).toBe(0)
  expect(child.pid).toBeGreaterThan(0)
  return child.pid as number
}

describe('live run lock', () => {
  it('refuses a second run while the first holds it, without disclosing the holder', () => {
    const first = acquireLiveLock(read('live-window'), lockEnv({ pid: 111 }))
    const env = lockEnv({ pid: 222 })
    expect(codes(() => acquireLiveLock(read('live-read'), env))).toEqual([
      'LIVE_LOCK_BUSY',
    ])
    const text = message(() => acquireLiveLock(read('live-read'), env))
    expect(text).toContain('Another live run holds the lock')
    expect(text).not.toMatch(/host-a|pid 111|2026-12-20T09:00:00/)
    first.release()
    const second = acquireLiveLock(read('live-read'), env)
    expect(second.replaced).toBeNull()
    second.release()
    expect(fs.existsSync(lockFile())).toBe(false)
  })

  it('makes the read and window tools exclude each other on one deployment only', () => {
    const window = acquireLiveLock(read('live-window'), lockEnv())
    expect(codes(() => acquireLiveLock(read('live-read'), lockEnv()))).toEqual([
      'LIVE_LOCK_BUSY',
    ])
    const other = acquireLiveLock(
      { ...read('live-read'), deployment: 'efficient-tern-39' },
      lockEnv()
    )
    other.release()
    window.release()
  })

  it('two runs at once: exactly one gets the lock', () => {
    const results = [1, 2, 3, 4].map((pid) =>
      codes(() => acquireLiveLock(read(), lockEnv({ pid })))
    )
    expect(results.filter((c) => c.length === 0)).toHaveLength(1)
    expect(results.filter((c) => c[0] === 'LIVE_LOCK_BUSY')).toHaveLength(3)
  })

  it('takes over from a killed holder on this host and reports it', () => {
    const dead = endedPid()
    expect(processIsAlive(dead)).toBe(false)
    const holder = acquireLiveLock(
      read('live-window'),
      lockEnv({ pid: dead, host: os.hostname() })
    )
    expect(holder.replaced).toBeNull()
    const next = acquireLiveLock(
      read('live-read'),
      lockEnv({ host: os.hostname(), isAlive: processIsAlive })
    )
    expect(next.replaced?.pid).toBe(dead)
    expect(next.replaced?.tool).toBe('live-window')
    expect(
      JSON.parse(fs.readFileSync(lockFile(), 'utf8')).nonce as string
    ).toBe(next.holder.nonce)
    next.release()
  })

  it('never takes over from a live process on this host, even when asked', () => {
    acquireLiveLock(
      read('live-window'),
      lockEnv({ pid: process.pid, host: os.hostname() })
    )
    expect(
      codes(() =>
        acquireLiveLock(
          read('live-read', true),
          lockEnv({ host: os.hostname(), isAlive: processIsAlive })
        )
      )
    ).toEqual(['LIVE_LOCK_BUSY'])
  })

  it('needs --take-over-lock for a holder on another host, and reports it', () => {
    acquireLiveLock(read('live-window'), lockEnv({ host: 'host-b', pid: 7 }))
    const here = lockEnv({ host: 'host-a', isAlive: () => false })
    const text = message(() => acquireLiveLock(read('live-read'), here))
    expect(text).toContain('LIVE_LOCK_BUSY')
    expect(text).toContain('on another host')
    expect(text).not.toContain('host-b')
    expect(text).toContain('--take-over-lock')
    const taken = acquireLiveLock(read('live-read', true), here)
    expect(taken.replaced?.host).toBe('host-b')
    taken.release()
  })

  it('a timestamp alone never makes a lock stale', () => {
    acquireLiveLock(
      read('live-window'),
      lockEnv({ now: () => new Date('2020-01-01T00:00:00Z') })
    )
    expect(codes(() => acquireLiveLock(read('live-read'), lockEnv()))).toEqual([
      'LIVE_LOCK_BUSY',
    ])
  })

  it('stands down when the lock changes while a stale one is checked', () => {
    acquireLiveLock(read('live-window'), lockEnv({ pid: 5 }))
    // While this run judges the holder dead, another run takes over first.
    const winner: LockHolder = {
      tool: 'live-read',
      operation: 'read chain/config:getChainConfig',
      deployment: LIVE,
      pid: 6,
      host: 'host-a',
      user: 'op',
      startedAt: '2026-12-20T09:00:01.000Z',
      nonce: 'winner',
    }
    const racing = lockEnv({
      pid: 9,
      isAlive: () => {
        fs.writeFileSync(lockFile(), JSON.stringify(winner))
        return false
      },
    })
    expect(codes(() => acquireLiveLock(read('live-read'), racing))).toEqual([
      'LIVE_LOCK_BUSY',
    ])
    // The winner's lock is back in place, untouched.
    expect(JSON.parse(fs.readFileSync(lockFile(), 'utf8')).nonce).toBe('winner')
    expect(
      fs
        .readdirSync(path.join(dir, 'locks'))
        .filter((n) => n.includes('takeover') || n.includes('draft'))
    ).toEqual([])
  })

  it('a late takeover of an already replaced lock never removes the live one', () => {
    // A held the lock and is gone. B and C both judge A stale; B finishes its
    // takeover first and runs. C must not touch B's lock. A fourth run D that
    // arrives while C works (here: whenever anything renames a file in the
    // locks folder, as an earlier version did) must find B's lock held.
    acquireLiveLock(read('live-window'), lockEnv({ pid: 5 }))
    const alive = (pid: number) => pid !== 5
    let b: ReturnType<typeof acquireLiveLock> | null = null
    const dCodes: string[][] = []
    const realRename = fs.renameSync
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      realRename(from, to)
      dCodes.push(
        codes(() =>
          acquireLiveLock(
            read('live-window'),
            lockEnv({ pid: 8, isAlive: alive })
          )
        )
      )
    })
    try {
      const c = lockEnv({
        pid: 7,
        isAlive: (pid) => {
          if (pid === 5 && !b) {
            b = acquireLiveLock(
              read('live-read'),
              lockEnv({ pid: 6, isAlive: alive })
            )
          }
          return alive(pid)
        },
      })
      expect(codes(() => acquireLiveLock(read('live-read'), c))).toEqual([
        'LIVE_LOCK_BUSY',
      ])
    } finally {
      rename.mockRestore()
    }
    expect(b).not.toBeNull()
    // B still holds the lock; no other run got it.
    expect(
      (JSON.parse(fs.readFileSync(lockFile(), 'utf8')) as LockHolder).pid
    ).toBe(6)
    // The rename spy fires only on an earlier version, which moved the lock
    // aside; there it let D take the path and B's lock was lost.
    expect(dCodes.every((c) => c[0] === 'LIVE_LOCK_BUSY')).toBe(true)
    expect(
      codes(() =>
        acquireLiveLock(
          read('live-window'),
          lockEnv({ pid: 8, isAlive: alive })
        )
      )
    ).toEqual(['LIVE_LOCK_BUSY'])
  })

  it('a run that takes the free path during a takeover keeps it; the taker stands down', () => {
    // C takes over a stale lock. Right after C removes it, a normal run D
    // links into the free path. C's own link then fails: D holds the lock,
    // C is refused, and nothing is left behind.
    acquireLiveLock(read('live-window'), lockEnv({ pid: 5 }))
    const realRm = fs.rmSync
    let d: ReturnType<typeof acquireLiveLock> | null = null
    const rm = vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      realRm(target, options)
      if (target === lockFile() && !d) {
        d = acquireLiveLock(read('live-read'), lockEnv({ pid: 8 }))
      }
    })
    let cCodes: string[] = []
    try {
      cCodes = codes(() =>
        acquireLiveLock(
          read('live-read'),
          lockEnv({ pid: 7, isAlive: (pid) => pid !== 5 })
        )
      )
    } finally {
      rm.mockRestore()
    }
    expect(d).not.toBeNull()
    expect(cCodes).toEqual(['LIVE_LOCK_BUSY'])
    expect(
      (JSON.parse(fs.readFileSync(lockFile(), 'utf8')) as LockHolder).pid
    ).toBe(8)
    expect(
      fs
        .readdirSync(path.join(dir, 'locks'))
        .filter((n) => n.includes('takeover') || n.includes('draft'))
    ).toEqual([])
  })

  it('a leftover takeover refusal gives only a reviewed recovery instruction', () => {
    acquireLiveLock(read('live-window'), lockEnv({ pid: 5 }))
    const takeover = `${lockFile()}.takeover`
    fs.writeFileSync(takeover, 'not json')
    const text = message(() =>
      acquireLiveLock(
        read('live-read'),
        lockEnv({ pid: 7, isAlive: () => false })
      )
    )
    expect(text).toContain('before removing the takeover lock')
    expect(text).not.toContain(takeover)
  })

  it('one takeover at a time; a stopped one is left for a person', () => {
    acquireLiveLock(read('live-window'), lockEnv({ pid: 5 }))
    const takeover = `${lockFile()}.takeover`
    const other: LockHolder = {
      tool: 'live-read',
      operation: 'read x',
      deployment: LIVE,
      pid: 6,
      host: 'host-a',
      user: 'op',
      startedAt: '2026-12-20T09:00:00.000Z',
      nonce: 'other',
    }
    fs.writeFileSync(takeover, JSON.stringify(other))
    // The other takeover is alive: wait.
    const busy = message(() =>
      acquireLiveLock(
        read('live-read'),
        lockEnv({ pid: 7, isAlive: (pid) => pid === 6 })
      )
    )
    expect(busy).toContain('Another run is taking over')
    // It stopped part-way: a person removes it.
    const stopped = message(() =>
      acquireLiveLock(
        read('live-read'),
        lockEnv({ pid: 7, isAlive: () => false })
      )
    )
    expect(stopped).toContain('stopped part-way')
    expect(stopped).toContain('before removing it')
    expect(stopped).not.toContain(takeover)
    expect(JSON.parse(fs.readFileSync(lockFile(), 'utf8')).pid).toBe(5)
  })

  it('does not take over while a Convex CLI from a live run still runs here', () => {
    acquireLiveLock(read('live-window'), lockEnv({ pid: 5 }))
    const env = (children: number[] | null) =>
      lockEnv({ pid: 7, isAlive: () => false, liveChildren: () => children })
    const running = message(() =>
      acquireLiveLock(read('live-read'), env([4321]))
    )
    expect(running).toContain('LIVE_LOCK_BUSY')
    expect(running).toContain('Convex CLI from a live run is still running')
    expect(running).not.toContain('4321')
    expect(
      message(() => acquireLiveLock(read('live-read'), env(null)))
    ).toContain('cannot be read')
    expect(acquireLiveLock(read('live-read'), env([])).replaced?.pid).toBe(5)
  })

  it('refuses an explicit takeover when the holder pid runs here (a renamed host)', () => {
    acquireLiveLock(read('live-window'), lockEnv({ host: 'old-name', pid: 5 }))
    const text = message(() =>
      acquireLiveLock(
        read('live-read', true),
        lockEnv({ host: 'new-name', isAlive: (pid) => pid === 5 })
      )
    )
    expect(text).toContain('LIVE_LOCK_BUSY')
    expect(text).toContain('A process matching the lock runs on this host')
    expect(text).not.toContain('old-name')
  })

  it('does not disclose the PID or path of an active lock', () => {
    acquireLiveLock(read('live-window'), lockEnv({ pid: 5 }))
    const text = message(() => acquireLiveLock(read('live-read'), lockEnv()))
    expect(text).toContain('Wait for it to end')
    expect(text).not.toContain('pid 5')
    expect(text).not.toContain(lockFile())
  })

  it('finds a running Convex CLI by its build folder', () => {
    const roots = [path.join(dir, 'builds')]
    fs.mkdirSync(roots[0]!, { recursive: true })
    const script = path.join(roots[0]!, 'sleeper.js')
    fs.writeFileSync(script, 'setTimeout(() => {}, 20000)')
    const child = spawn(process.execPath, [script])
    try {
      const deadline = Date.now() + 5000
      let found: number[] | null = []
      while (Date.now() < deadline) {
        found = runningLiveChildren(roots)
        if (found?.includes(child.pid!)) break
      }
      expect(found).toContain(child.pid)
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('release removes only its own lock', () => {
    const first = acquireLiveLock(read(), lockEnv())
    fs.writeFileSync(
      lockFile(),
      JSON.stringify({ ...first.holder, nonce: 'x' })
    )
    first.release()
    expect(fs.existsSync(lockFile())).toBe(true)
  })

  it('refuses an unreadable lock instead of guessing', () => {
    fs.mkdirSync(path.join(dir, 'locks'), { recursive: true })
    fs.writeFileSync(lockFile(), 'not json')
    const text = message(() => acquireLiveLock(read(), lockEnv()))
    expect(text).toContain('LIVE_LOCK_UNREADABLE')
    expect(text).toContain('remove it by hand')
  })

  it('refuses a lock folder that is a link, and a deployment name that is a path', () => {
    const real = path.join(dir, 'elsewhere')
    fs.mkdirSync(real)
    fs.symlinkSync(real, path.join(dir, 'locks'))
    expect(codes(() => acquireLiveLock(read(), lockEnv()))).toEqual([
      'LIVE_LOCK_UNREADABLE',
    ])
    fs.unlinkSync(path.join(dir, 'locks'))
    expect(
      codes(() =>
        acquireLiveLock({ ...read(), deployment: '../escape' }, lockEnv())
      )
    ).toEqual(['LIVE_LOCK_UNREADABLE'])
  })

  it('keeps the lock file private', () => {
    acquireLiveLock(read(), lockEnv())
    expect(fs.statSync(lockFile()).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.join(dir, 'locks')).mode & 0o777).toBe(0o700)
  })
})

// Separate processes, as two operators' runs are. Bun runs the child (it
// imports the TypeScript module directly); CI installs it on PATH.
const hasBun = spawnSync('bun', ['--version']).status === 0

function childScript(): string {
  const file = path.join(dir, 'child.ts')
  const lib = path.resolve(__dirname, '../lib/live-lock.ts')
  fs.writeFileSync(
    file,
    `import { acquireLiveLock, defaultLockEnv } from ${JSON.stringify(lib)}
const [lockDir, holdMs] = process.argv.slice(2)
try {
  const lock = acquireLiveLock(
    { tool: 'live-read', operation: 'read x', deployment: ${JSON.stringify(LIVE)}, takeOver: false },
    { ...defaultLockEnv(), dir: lockDir }
  )
  console.log('acquired')
  await Bun.sleep(Number(holdMs))
  lock.release()
} catch (error) {
  console.log('busy ' + (error.codes ?? []).join(','))
}
`
  )
  return file
}

function startChild(script: string, holdMs: number) {
  const child = spawn('bun', [script, path.join(dir, 'locks'), String(holdMs)])
  let out = ''
  child.stdout.on('data', (chunk) => (out += String(chunk)))
  const done = new Promise<string>((resolve) =>
    child.on('exit', () => resolve(out.trim()))
  )
  return { child, done, output: () => out }
}

describe('live run lock across processes', () => {
  it.skipIf(!hasBun)(
    'four runs started together: exactly one gets the lock',
    async () => {
      const script = childScript()
      const runs = [1, 2, 3, 4].map(() => startChild(script, 1500))
      const results = await Promise.all(runs.map((r) => r.done))
      expect(results.filter((r) => r === 'acquired')).toHaveLength(1)
      expect(results.filter((r) => r === 'busy LIVE_LOCK_BUSY')).toHaveLength(3)
      expect(fs.existsSync(lockFile())).toBe(false)
    },
    60_000
  )

  it.skipIf(!hasBun)(
    'a holder killed mid-run: the next run takes over and reports it',
    async () => {
      const script = childScript()
      const run = startChild(script, 60_000)
      const deadline = Date.now() + 30_000
      while (!run.output().includes('acquired') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(run.output()).toContain('acquired')
      run.child.kill('SIGKILL')
      await run.done
      // The killed run never released its lock.
      expect(fs.existsSync(lockFile())).toBe(true)
      const next = acquireLiveLock(read('live-window'), {
        ...lockEnv({ host: os.hostname(), isAlive: processIsAlive }),
      })
      expect(next.replaced?.pid).toBe(run.child.pid)
      next.release()
    },
    60_000
  )
})
