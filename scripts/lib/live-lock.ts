/**
 * One run at a time per live deployment, for both live tools
 * (`scripts/live-window.ts` and `scripts/live-read.ts`).
 *
 * The lock is a file, `~/.quilltip/locks/live-<deployment>.lock`, taken
 * before a run's build starts and removed when the run ends. It names its
 * holder: tool, operation, process id, host, user and start time, plus a
 * random nonce that only the holder knows. The holder is written to a private
 * draft and linked into place, so the lock is never seen without its holder.
 *
 * A second run finds the file and is refused with the holder's details,
 * unless the lock is stale:
 * - on this host, the holder's process is gone (`process.kill(pid, 0)`
 *   answers that no such process exists), and no Convex CLI started by a
 *   live run is still running here (a killed tool can leave its CLI child
 *   running). The next run takes the lock over and logs it. A timestamp
 *   alone never makes a lock stale;
 * - from another host, this host cannot see the process. The operator must
 *   pass `--take-over-lock`, which is logged. It is refused if a process with
 *   the holder's id exists here (the host name may have changed).
 *
 * Takeovers are serialized by a second lock, `<lock>.takeover`. Under it the
 * judged lock is read again and removed only if it is still the one judged
 * stale, so a live run's lock is never removed.
 *
 * The lock lives in this user's home on this machine, so it cannot stop an
 * operator on another machine or under another OS user. One named operator
 * per window stays a runbook rule.
 */
import { execFileSync } from 'child_process'
import { randomBytes } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  NetworkGuardError,
  type NetworkGuardRefusal,
} from '../../convex/lib/networkGuard'
import { systemBinary } from './live-window-build'

export type LiveTool = 'live-window' | 'live-read'

/** The argument that takes over a lock held from another host. */
export const TAKE_OVER_LOCK_FLAG = '--take-over-lock'

export type LockHolder = {
  tool: LiveTool
  /** Log-safe operation label: no value, path or JSON argument. */
  operation: string
  deployment: string
  pid: number
  host: string
  user: string
  startedAt: string
  nonce: string
}

export type LockEnv = {
  /** The folder that holds the lock files. */
  dir: string
  host: string
  user: string
  pid: number
  now: () => Date
  /** Whether a process with this id exists on this host. */
  isAlive: (pid: number) => boolean
  /**
   * Ids of processes on this host running a Convex CLI from a live run's
   * build, or null when that cannot be read (then no takeover happens).
   */
  liveChildren: () => number[] | null
  nonce: () => string
}

export type LiveLock = {
  holder: LockHolder
  /** The stale or taken-over holder this run replaced, if any. */
  replaced: LockHolder | null
  /** Removes the lock if it is still this run's. */
  release: () => void
}

/** True unless this host says no process with this id exists. */
export function processIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it exists but belongs to another user. Anything but ESRCH is
    // treated as alive, so an unknown answer never takes a lock over.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** The folders that hold live runs' builds (and so their Convex CLIs). */
export function liveBuildRoots(home = os.homedir()): string[] {
  return [
    path.join(home, '.quilltip', 'live-window', 'builds'),
    path.join(home, '.quilltip', 'live-read', 'builds'),
  ]
}

/**
 * Processes whose command line runs from a live run's build: the Convex CLI
 * a live tool started. A tool killed with SIGKILL leaves it running.
 */
export function runningLiveChildren(
  roots: readonly string[] = liveBuildRoots()
): number[] | null {
  const ps = systemBinary('ps')
  if (!ps) return null
  let out: string
  try {
    out = execFileSync(ps, ['-A', '-o', 'pid=,command='], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin' } as unknown as NodeJS.ProcessEnv,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return null
  }
  const pids: number[] = []
  for (const line of out.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (match && roots.some((root) => match[2]!.includes(root))) {
      pids.push(Number(match[1]))
    }
  }
  return pids.filter((pid) => pid !== process.pid)
}

export function liveLockDir(home = os.homedir()): string {
  return path.join(home, '.quilltip', 'locks')
}

export function defaultLockEnv(): LockEnv {
  return {
    dir: liveLockDir(),
    host: os.hostname(),
    user: os.userInfo().username,
    pid: process.pid,
    now: () => new Date(),
    isAlive: processIsAlive,
    liveChildren: () => runningLiveChildren(),
    nonce: () => randomBytes(16).toString('hex'),
  }
}

function refuse(code: NetworkGuardRefusal['code'], message: string): never {
  throw new NetworkGuardError('live run lock', [{ code, message }])
}

/** "live-read read chain/config:getChainConfig, pid 123 on host-a since …". */
export function describeHolder(holder: LockHolder): string {
  return `${holder.tool} ${holder.operation}, pid ${holder.pid} on ${holder.host} (user ${holder.user}) since ${holder.startedAt}`
}

function readHolder(file: string): LockHolder | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as LockHolder
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.host === 'string' &&
      typeof parsed.nonce === 'string' &&
      typeof parsed.startedAt === 'string'
    ) {
      return parsed
    }
  } catch {
    // Unreadable or not ours: handled by the caller.
  }
  return null
}

/** Links `draft` to `file`; false when `file` exists. */
function linkIfFree(draft: string, file: string): boolean {
  try {
    fs.linkSync(draft, file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(dir)
  if (
    !stat.isDirectory() ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  ) {
    refuse(
      'LIVE_LOCK_UNREADABLE',
      `${dir} must be a folder you own, not a link.`
    )
  }
  fs.chmodSync(dir, 0o700)
}

/**
 * Takes the lock for `deployment`, or throws NetworkGuardError
 * (`LIVE_LOCK_BUSY`, `LIVE_LOCK_UNREADABLE`) with the holder's details.
 */
export function acquireLiveLock(
  request: {
    tool: LiveTool
    operation: string
    deployment: string
    takeOver: boolean
  },
  env: LockEnv = defaultLockEnv()
): LiveLock {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(request.deployment)) {
    refuse('LIVE_LOCK_UNREADABLE', 'The deployment name is not valid.')
  }
  ensureDir(env.dir)
  const file = path.join(env.dir, `live-${request.deployment}.lock`)
  const holder: LockHolder = {
    tool: request.tool,
    operation: request.operation,
    deployment: request.deployment,
    pid: env.pid,
    host: env.host,
    user: env.user,
    startedAt: env.now().toISOString(),
    nonce: env.nonce(),
  }
  const draft = path.join(env.dir, `.draft-${env.pid}-${holder.nonce}`)
  const fd = fs.openSync(draft, 'wx', 0o600)
  try {
    fs.writeSync(fd, `${JSON.stringify(holder)}\n`)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    const replaced = take(file, draft, holder, request, env)
    return {
      holder,
      replaced,
      release: () => {
        if (readHolder(file)?.nonce === holder.nonce) {
          fs.rmSync(file, { force: true })
        }
      },
    }
  } finally {
    fs.rmSync(draft, { force: true })
  }
}

/** Takes the lock; returns the holder it replaced, or null. */
function take(
  file: string,
  draft: string,
  holder: LockHolder,
  request: { deployment: string; takeOver: boolean },
  env: LockEnv
): LockHolder | null {
  if (linkIfFree(draft, file)) return null

  const current = readHolder(file)
  if (!current) {
    refuse(
      'LIVE_LOCK_UNREADABLE',
      `The lock ${file} cannot be read. If no live run is going on, remove it by hand.`
    )
  }
  judgeStale(current, file, request, env)

  // Serialize takeovers: only one run at a time may replace a stale lock.
  const takeover = `${file}.takeover`
  if (!linkIfFree(draft, takeover)) {
    const other = readHolder(takeover)
    refuse(
      'LIVE_LOCK_BUSY',
      other && other.host === env.host && !env.isAlive(other.pid)
        ? `A takeover of ${request.deployment} by pid ${other.pid} stopped part-way. Check that no live run is going on, then remove ${takeover} by hand.`
        : `Another run is taking over the lock for ${request.deployment}${other ? ` (${describeHolder(other)})` : ''}. Run again. If this repeats and no live run is going, remove ${takeover} by hand.`
    )
  }
  try {
    // Under the takeover lock, nothing but the judged holder can change the
    // lock file; remove it only if it is still that holder's.
    if (readHolder(file)?.nonce !== current.nonce) {
      refuse(
        'LIVE_LOCK_BUSY',
        `The lock for ${request.deployment} changed while it was checked. Run again.`
      )
    }
    fs.rmSync(file, { force: true })
    if (!linkIfFree(draft, file)) {
      refuse(
        'LIVE_LOCK_BUSY',
        `Another run took the lock for ${request.deployment} first. Run again.`
      )
    }
    return current
  } finally {
    if (readHolder(takeover)?.nonce === holder.nonce) {
      fs.rmSync(takeover, { force: true })
    }
  }
}

/** Refuses unless `current` may be taken over by this run. */
function judgeStale(
  current: LockHolder,
  file: string,
  request: { deployment: string; takeOver: boolean },
  env: LockEnv
) {
  const sameHost = current.host === env.host
  if (sameHost && env.isAlive(current.pid)) {
    refuse(
      'LIVE_LOCK_BUSY',
      `Another live run holds ${request.deployment}: ${describeHolder(current)}. Wait for it to end. If pid ${current.pid} is not a live-window or live-read run (\`ps -p ${current.pid} -o command\`), remove ${file} by hand.`
    )
  }
  if (!sameHost && !request.takeOver) {
    refuse(
      'LIVE_LOCK_BUSY',
      `A live run on another host holds ${request.deployment}: ${describeHolder(current)}. This host cannot see that process. If you are sure it has ended, run again with ${TAKE_OVER_LOCK_FLAG}.`
    )
  }
  if (!sameHost && env.isAlive(current.pid)) {
    refuse(
      'LIVE_LOCK_BUSY',
      `The lock names host ${current.host}, but a process with id ${current.pid} runs on this host: it may be this machine under another name. Check \`ps -p ${current.pid} -o command\`; remove ${file} by hand if it is not a live run.`
    )
  }
  const children = env.liveChildren()
  if (children === null) {
    refuse(
      'LIVE_LOCK_BUSY',
      `The lock for ${request.deployment} looks stale (${describeHolder(current)}), but the running processes cannot be read, so it is not taken over.`
    )
  }
  if (children.length > 0) {
    refuse(
      'LIVE_LOCK_BUSY',
      `The lock for ${request.deployment} looks stale (${describeHolder(current)}), but a Convex CLI from a live run is still running here: pid ${children.join(', ')}. Wait for it to end.`
    )
  }
}
