import { spawnSync } from 'child_process'
import { randomBytes } from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import type { NetworkGuardError } from '../../convex/lib/networkGuard'
import {
  maskedField,
  operatorBoundary,
  operatorError,
  operatorRefusal,
  type CapturedCommand,
} from './live-operator-output'
import { systemBinary } from './live-window-build'

export const LIVE_PRIVATE_OUTPUT_ENV = 'QUILLTIP_LIVE_OUTPUT'

// These operations can return an opaque continuation or private account rows.
const REQUIRES_DESTINATION = new Set([
  'auth:planEmailKeys',
  'chain/tabReconcile:run',
  'chain/tabReconcile:runApply',
  'legacyTipCleanup:run',
  'chain/backfill:setContractVersionV1',
  'chain/indexer:ingestBackfill',
  'chain/tabClaims:seedClaimRecords',
  'chain/tabClaims:recomputeCollected',
  'earningsTotalsBackfill:dryRun',
])

export type PrivateArtifact = {
  extension: string
  basenameLength: number
  bytes: number
  sha256: string
}

type Destination = {
  file: string
  checkoutRoot: string
  parent: fs.Stats
}

function outputError(file: string | undefined) {
  return operatorError([
    operatorRefusal(
      'LIVE_WINDOW_OPERATION',
      'A private output destination is required. Give an unused absolute path outside a Git checkout, in a folder you own with mode 0700.',
      ...(file === undefined ? [] : [maskedField('path', file)])
    ),
  ])
}

function tryStat(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function ownedFile(stat: fs.Stats, mode: number) {
  return (
    typeof process.getuid === 'function' &&
    stat.uid === process.getuid() &&
    (stat.mode & 0o7777) === mode
  )
}

function identityMatches(a: fs.Stats, b: fs.Stats) {
  return a.dev === b.dev && a.ino === b.ino
}

function isGitDirectory(dir: string) {
  if (tryStat(path.join(dir, '.git'))) return true
  if (!tryStat(path.join(dir, 'HEAD'))?.isFile()) return false
  return (
    (tryStat(path.join(dir, 'objects'))?.isDirectory() &&
      (tryStat(path.join(dir, 'config'))?.isFile() ||
        tryStat(path.join(dir, 'refs'))?.isDirectory())) ||
    (tryStat(path.join(dir, 'commondir'))?.isFile() &&
      tryStat(path.join(dir, 'gitdir'))?.isFile())
  )
}

function parentOf(file: string, checkoutRoot: string): fs.Stats {
  if (!path.isAbsolute(file) || path.resolve(file) !== file) {
    throw outputError(file)
  }
  const dir = path.dirname(file)
  const parent = fs.lstatSync(dir)
  if (
    !parent.isDirectory() ||
    !ownedFile(parent, 0o700) ||
    fs.realpathSync(dir) !== dir
  ) {
    throw outputError(file)
  }
  // A checkout has a .git directory or a .git pointer file. Walk all
  // ancestors so this also refuses other repositories and linked worktrees.
  for (let from = dir; ; from = path.dirname(from)) {
    if (from === checkoutRoot || isGitDirectory(from)) {
      throw outputError(file)
    }
    if (path.dirname(from) === from) break
  }
  return parent
}

export function privateDestination(
  file: string,
  checkoutRoot: string
): Destination {
  try {
    const parent = parentOf(file, checkoutRoot)
    if (tryStat(file)) throw outputError(file)
    return { file, checkoutRoot, parent }
  } catch {
    throw outputError(file)
  }
}

export function privateFunctionDestination(
  fn: string,
  file: string | undefined,
  checkoutRoot: string
): Destination | null {
  if (file === undefined) {
    if (REQUIRES_DESTINATION.has(fn)) throw outputError(file)
    return null
  }
  return privateDestination(file, checkoutRoot)
}

function verifyParent(destination: Destination, fd?: number) {
  const { file, checkoutRoot, parent } = destination
  if (
    !identityMatches(parentOf(file, checkoutRoot), parent) ||
    (fd !== undefined && !identityMatches(fs.fstatSync(fd), parent))
  ) {
    throw outputError(file)
  }
}

/** A post-build check cannot swap in a new destination or directory identity. */
export function samePrivateDestination(
  before: Destination | null,
  after: Destination | null
) {
  if (
    before?.file !== after?.file ||
    (before && after && !identityMatches(before.parent, after.parent))
  )
    throw outputError(before?.file ?? after?.file)
  return before
}

const REVIEWED_EXTENSIONS = new Set(['.zip', '.json', '.jsonl', '.txt'])

function artifactOf(file: string, result: string): PrivateArtifact {
  const { bytes, sha256 } = JSON.parse(result) as {
    bytes?: unknown
    sha256?: unknown
  }
  if (
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw outputError(file)
  const basename = path.basename(file)
  const extension = path.extname(basename)
  return {
    extension: REVIEWED_EXTENSIONS.has(extension)
      ? extension
      : extension
        ? '<other>'
        : '<none>',
    basenameLength: basename.length,
    bytes,
    sha256,
  }
}

type PrivateResult = {
  command: CapturedCommand
  artifact?: PrivateArtifact
  outputError?: NetworkGuardError
}

const helper = fileURLToPath(
  new URL('./live-private-files.py', import.meta.url)
)
const helperEnv: Record<string, string> = { LC_ALL: 'C' }
const DIRECTORY_FLAGS =
  fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW

function runPrivate(
  destination: Destination,
  run: (stagedFile: string) => CapturedCommand,
  source: 'archive' | 'stdout'
): PrivateResult {
  const { file } = destination
  const python = systemBinary('python3')
  if (!python) throw outputError(file)
  const parent = path.dirname(file)
  const stage = `.quilltip-output-${randomBytes(16).toString('hex')}`
  const directory = path.join(parent, stage)
  const parentFd = fs.openSync(parent, DIRECTORY_FLAGS)
  let workFd: number | undefined
  let created = false
  let published = false
  const local = (action: string, input?: string) => {
    const result = spawnSync(
      python,
      ['-I', '-S', helper, action, parent, stage, path.basename(file)],
      {
        cwd: '/',
        env: helperEnv as NodeJS.ProcessEnv,
        input,
        stdio: [
          input === undefined ? 'ignore' : 'pipe',
          'pipe',
          'pipe',
          parentFd,
          ...(workFd === undefined ? [] : [workFd]),
        ],
        encoding: 'utf8',
        maxBuffer: 16 * 1024,
      }
    )
    if (result.status !== 0 || result.error) throw outputError(file)
    return result.stdout
  }
  try {
    verifyParent(destination, parentFd)
    local('create')
    created = true
    workFd = fs.openSync(directory, DIRECTORY_FLAGS)
    local('check')
    const command = run(path.join(directory, 'result.zip'))
    if (command.status !== 0 || command.captureFailed) return { command }
    try {
      verifyParent(destination, parentFd)
      if (source === 'stdout') local('write', command.stdout)
      const result = local('publish')
      published = true
      const artifact = artifactOf(file, result)
      return { command, artifact }
    } catch {
      return { command, outputError: outputError(file) }
    }
  } finally {
    try {
      if (created && !published)
        local(workFd === undefined ? 'remove-empty' : 'cleanup')
    } finally {
      try {
        if (workFd !== undefined) fs.closeSync(workFd)
      } finally {
        fs.closeSync(parentFd)
      }
    }
  }
}

export function runWithPrivateArchive(
  destination: Destination,
  run: (file: string) => CapturedCommand
) {
  return operatorBoundary('LIVE_WINDOW_OPERATION', () =>
    runPrivate(destination, run, 'archive')
  )
}

/** Keep only a successful function's captured stdout, under a new name. */
export function runWithPrivateResult(
  destination: Destination | null,
  run: () => CapturedCommand
) {
  return operatorBoundary('LIVE_WINDOW_OPERATION', () =>
    destination
      ? runPrivate(destination, run, 'stdout')
      : ({ command: run() } as PrivateResult)
  )
}
