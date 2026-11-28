/**
 * One run at a time per live deployment, for both live tools
 * (`scripts/live-window.ts` and `scripts/live-read.ts`).
 *
 * The lock is a file, `~/.quilltip/locks/live-<deployment>.lock`, created
 * with `wx` (fails if it exists) before a run's build starts and removed when
 * the run ends. It names its holder: tool, operation, process id, host, user
 * and start time, plus a random nonce that only the holder knows.
 *
 * A second run finds the file and is refused with the holder's details,
 * unless the lock is stale:
 * - on this host, the holder's process is gone (`process.kill(pid, 0)`
 *   answers that no such process exists). The next run takes the lock over
 *   and logs it. A timestamp alone never makes a lock stale;
 * - from another host, this host cannot see the process. The operator must
 *   pass `--take-over-lock`, which is logged.
 *
 * The lock lives in this user's home on this machine, so it cannot stop an
 * operator on another machine or under another OS user. One named operator
 * per window stays a runbook rule.
 */
import { randomBytes } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  NetworkGuardError,
  type NetworkGuardRefusal,
} from '../../convex/lib/networkGuard'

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
  // The holder is written to a private file first and then linked into
  // place: `link` fails if the lock exists, and a reader never sees a lock
  // file without its holder.
  const draft = path.join(env.dir, `.draft-${env.pid}-${holder.nonce}`)
  const fd = fs.openSync(draft, 'wx', 0o600)
  try {
    fs.writeSync(fd, `${JSON.stringify(holder)}\n`)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    return takeWithDraft(file, draft, holder, request, env)
  } finally {
    fs.rmSync(draft, { force: true })
  }
}

function takeWithDraft(
  file: string,
  draft: string,
  holder: LockHolder,
  request: { deployment: string; takeOver: boolean },
  env: LockEnv
): LiveLock {
  let replaced: LockHolder | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.linkSync(draft, file)
      return {
        holder,
        replaced,
        release: () => {
          if (readHolder(file)?.nonce === holder.nonce) {
            try {
              fs.unlinkSync(file)
            } catch {
              // Already gone.
            }
          }
        },
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }

    const current = readHolder(file)
    if (!current) {
      refuse(
        'LIVE_LOCK_UNREADABLE',
        `The lock ${file} cannot be read. If no live run is going on, remove it by hand.`
      )
    }
    const sameHost = current.host === env.host
    if (sameHost && env.isAlive(current.pid)) {
      refuse(
        'LIVE_LOCK_BUSY',
        `Another live run holds ${request.deployment}: ${describeHolder(current)}. Wait for it to end.`
      )
    }
    if (!sameHost && !request.takeOver) {
      refuse(
        'LIVE_LOCK_BUSY',
        `A live run on another host holds ${request.deployment}: ${describeHolder(current)}. This host cannot see that process. If you are sure it has ended, run again with --take-over-lock.`
      )
    }

    // Stale (gone on this host) or an explicit takeover: move the file aside,
    // and keep it only if it is still the lock that was judged.
    const aside = `${file}.taken-${env.pid}-${holder.nonce}`
    try {
      fs.renameSync(file, aside)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    const moved = readHolder(aside)
    if (moved?.nonce !== current.nonce) {
      // Another run took the lock meanwhile: put it back and stand down.
      try {
        fs.linkSync(aside, file)
      } catch {
        // A third run has a lock there now; the moved one cannot return.
      }
      fs.rmSync(aside, { force: true })
      refuse(
        'LIVE_LOCK_BUSY',
        `The lock for ${request.deployment} changed while it was checked. Run again.`
      )
    }
    fs.rmSync(aside, { force: true })
    replaced = current
  }
  refuse(
    'LIVE_LOCK_BUSY',
    `The lock for ${request.deployment} could not be taken. Run again.`
  )
}
