/**
 * The local state a read-only run on a live deployment depends on: the
 * checkout, the clock and the operator log (`scripts/live-read.ts`).
 * No network access.
 */
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

import { SYSTEM_BIN_DIRS, systemBinary } from './live-build'
import {
  maskedField,
  operatorError,
  operatorRefusal as refusal,
  type ConvexSummary,
  type RefusalDetails,
} from './live-operator-output'
import type { PrivateArtifact } from './live-private-output'

type EnvLike = Record<string, string | undefined>

/** Path of the local log. Defaults to LIVE_READ_DEFAULT_LOG. */
export const LIVE_READ_LOG_ENV = 'QUILLTIP_LIVE_READ_LOG'
export const LIVE_READ_DEFAULT_LOG = path.join('.quilltip', 'live-read.log')

export type CheckoutFacts = {
  now: Date
  /** Full HEAD commit of the checkout, or null when unknown. */
  head: string | null
  /** True when the checkout has changes or untracked files; null if unknown. */
  dirty: boolean | null
  /** Up to 10 paths that differ from HEAD or are untracked. */
  dirtyPaths?: string[]
  /** The checkout that holds this tool. */
  checkoutRoot: string
  /** Top level of the checkout the command runs from, or null. */
  cwdRoot: string | null
}

/**
 * The environment for git: none of the caller's variables (no GIT_* that
 * could point the checks at another repository, and no CONVEX_DEPLOY_KEY or
 * approval for git to see), and no global or system config.
 */
function gitEnv(): Record<string, string> {
  return {
    PATH: SYSTEM_BIN_DIRS.join(':'),
    HOME: os.homedir(),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
}

function git(
  root: string,
  args: string[],
  input?: string,
  options: { workTree?: boolean; indexFile?: string } = {}
): string | null {
  // System git by absolute path: under `bun run`, PATH starts with the
  // checkout's node_modules/.bin.
  const binary = systemBinary('git')
  if (!binary) return null
  try {
    return execFileSync(
      binary,
      [
        // Replace refs (`git replace`) would show another commit's tree for
        // the approved commit.
        '--no-replace-objects',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-C',
        root,
        // `core.worktree` in the repository config could point the checks
        // at another folder than the one that is pushed.
        ...(options.workTree ? [`--work-tree=${root}`] : []),
        ...args,
      ],
      {
        encoding: 'utf8',
        env: {
          ...gitEnv(),
          ...(options.indexFile ? { GIT_INDEX_FILE: options.indexFile } : {}),
        } as NodeJS.ProcessEnv,
        input,
        maxBuffer: 64 * 1024 * 1024,
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
      }
    )
  } catch {
    return null
  }
}

/**
 * Untracked paths that cannot change the pushed code: the installed
 * dependencies (installed with `bun install --frozen-lockfile`), Next.js build
 * output, TypeScript build info and Finder metadata. Every other untracked
 * path, ignored or not, makes the checkout dirty.
 *
 * `node_modules` and `.next` are allowed at the top level only. The other
 * names are allowed only as regular files: a folder (or a link to one) named
 * `x.tsbuildinfo` or `.DS_Store` inside `convex/` would be bundled, because
 * the Convex CLI filters entry points by file name, not by folder name.
 */
export function isAllowedUntrackedPath(
  relative: string,
  root: string
): boolean {
  const trimmed = relative.replace(/\/$/, '')
  if (trimmed === 'node_modules' || trimmed === '.next') return true
  const base = path.posix.basename(trimmed)
  const fileName =
    trimmed === 'next-env.d.ts' ||
    base === '.DS_Store' ||
    base.endsWith('.tsbuildinfo')
  if (!fileName || relative.endsWith('/')) return false
  try {
    return fs.lstatSync(path.join(root, trimmed)).isFile()
  } catch {
    return false
  }
}

/**
 * The second, non-authoritative check of the checkout (the code a run uses
 * comes from its own build, not from these files). Paths where the checkout
 * differs from HEAD, read from the files themselves:
 * each tracked file is hashed without filters and compared with the HEAD tree,
 * so the index flags `assume-unchanged` and `skip-worktree`, an fsmonitor,
 * clean filters and exclude files cannot hide a change. Untracked paths are
 * listed without any exclude rule, against a fresh index read from HEAD, so a
 * file staged with `git add` but not committed counts as untracked. Replace
 * refs and `core.worktree` are ignored. Returns null when git cannot read it.
 */
export function checkoutChanges(root: string): string[] | null {
  const tree = git(
    root,
    ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'],
    undefined,
    {
      workTree: true,
    }
  )
  const others = untrackedAgainstHead(root)
  if (tree === null || others === null) return null
  const changes: string[] = []
  const regular: { path: string; sha: string }[] = []
  for (const entry of tree.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t')
    const [mode, , sha] = entry.slice(0, tab).split(' ')
    const file = entry.slice(tab + 1)
    if (
      (mode !== '100644' && mode !== '100755') ||
      !sha ||
      file.includes('\n')
    ) {
      changes.push(file)
      continue
    }
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(path.join(root, file))
    } catch {
      changes.push(file)
      continue
    }
    if (!stat.isFile()) changes.push(file)
    else regular.push({ path: file, sha })
  }
  if (regular.length > 0) {
    const hashes = git(
      root,
      ['hash-object', '--no-filters', '--stdin-paths'],
      `${regular.map((r) => r.path).join('\n')}\n`,
      { workTree: true }
    )
    if (hashes === null) return null
    const lines = hashes.split('\n').filter(Boolean)
    if (lines.length !== regular.length) return null
    regular.forEach((r, i) => {
      if (lines[i] !== r.sha) changes.push(r.path)
    })
  }
  for (const file of others.split('\0').filter(Boolean)) {
    if (!isAllowedUntrackedPath(file, root)) changes.push(file)
  }
  return changes.sort()
}

/**
 * Untracked paths relative to the HEAD commit, not to the repository's index:
 * a temporary index is read from HEAD, so staged files and index flags do not
 * matter. No exclude rule applies.
 */
function untrackedAgainstHead(root: string): string | null {
  let dir: string
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltip-live-index-'))
  } catch {
    return null
  }
  try {
    const indexFile = path.join(dir, 'index')
    const options = { workTree: true, indexFile }
    if (git(root, ['read-tree', 'HEAD'], undefined, options) === null) {
      return null
    }
    return git(
      root,
      ['ls-files', '--others', '--directory', '-z'],
      undefined,
      options
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function realpath(dir: string): string {
  try {
    return fs.realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}

/** The repository that holds this file. */
const CHECKOUT_ROOT = fileURLToPath(new URL('../..', import.meta.url))

/** Read the checkout state and the clock. */
export function readCheckoutFacts(
  options: { checkoutRoot?: string; cwd?: string; now?: Date } = {}
): CheckoutFacts {
  const checkoutRoot = realpath(options.checkoutRoot ?? CHECKOUT_ROOT)
  const head = git(checkoutRoot, ['rev-parse', 'HEAD'])?.trim() || null
  const changes = checkoutChanges(checkoutRoot)
  const cwdTop = git(options.cwd ?? process.cwd(), [
    'rev-parse',
    '--show-toplevel',
  ])?.trim()
  return {
    now: options.now ?? new Date(),
    head,
    dirty: changes === null ? null : changes.length > 0,
    ...(changes && changes.length > 0
      ? { dirtyPaths: changes.slice(0, 10) }
      : {}),
    checkoutRoot,
    cwdRoot: cwdTop ? realpath(cwdTop) : null,
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  )
}

export type LiveLogEntry = {
  event: 'check' | 'allowed' | 'refused' | 'built' | 'finished' | 'takeover'
  operation: string
  deployment?: string
  deploymentVerification?: 'locally-approved'
  destinationCheck?: 'GIT_UNAVAILABLE'
  commit?: string
  codes?: string[]
  refusals?: RefusalDetails[]
  exitCode?: number | null
  withheldLines?: ConvexSummary['withheldLines']
  counts?: ConvexSummary['counts']
  errorClass?: ConvexSummary['errorClass']
  artifact?: PrivateArtifact
  /** The git tree the run's build was exported from and checked against. */
  tree?: string
  /** takeover: the holder of the lock this run replaced (scripts/lib/live-lock.ts). */
  replaced?: string
}

export function liveLogPath(env: EnvLike, home = os.homedir()): string {
  const configured = env[LIVE_READ_LOG_ENV]?.trim()
  return path.resolve(configured || path.join(home, LIVE_READ_DEFAULT_LOG))
}

/** One JSON line. Built from named fields only, so no env value leaks in. */
export function formatLiveLogLine(entry: LiveLogEntry, now: Date): string {
  return `${JSON.stringify({
    time: now.toISOString(),
    event: entry.event,
    operation: entry.operation,
    deployment: entry.deployment ?? null,
    ...(entry.deploymentVerification
      ? { deploymentVerification: entry.deploymentVerification }
      : {}),
    ...(entry.destinationCheck
      ? { destinationCheck: entry.destinationCheck }
      : {}),
    commit: entry.commit ?? null,
    codes: entry.codes ?? [],
    ...(entry.refusals ? { refusals: entry.refusals } : {}),
    exitCode: entry.exitCode ?? null,
    ...(entry.withheldLines ? { withheldLines: entry.withheldLines } : {}),
    ...(entry.counts ? { counts: entry.counts } : {}),
    ...(entry.errorClass ? { errorClass: entry.errorClass } : {}),
    ...(entry.artifact ? { artifact: entry.artifact } : {}),
    tree: entry.tree ?? null,
    replaced: entry.replaced ?? null,
  })}\n`
}

/**
 * Append to the local log. Refuses a log path inside the checkout (it would
 * be committed) and fails closed when the line cannot be written.
 */
export function appendLiveLog(
  entry: LiveLogEntry,
  env: EnvLike,
  checkoutRoot: string,
  now: Date = new Date()
): string {
  const file = liveLogPath(env)
  const resolvedRoot = realpath(checkoutRoot)
  const resolvedDir = realpath(path.dirname(file))
  if (isInside(resolvedRoot, path.join(resolvedDir, path.basename(file)))) {
    throw operatorError([
      refusal(
        'LIVE_READ_LOG',
        `${LIVE_READ_LOG_ENV} points inside the repository. Use a path outside it.`,
        maskedField('path', file)
      ),
    ])
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.appendFileSync(file, formatLiveLogLine(entry, now), {
      mode: 0o600,
    })
  } catch {
    throw operatorError([
      refusal(
        'LIVE_READ_LOG',
        'Cannot write the log.',
        maskedField('path', file)
      ),
    ])
  }
  return file
}
