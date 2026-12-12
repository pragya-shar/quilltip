import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { NetworkGuardError } from '../../convex/lib/networkGuard'
import {
  maskedField,
  operatorRefusal,
  type CapturedCommand,
} from './live-operator-output'

export const LIVE_PRIVATE_OUTPUT_ENV = 'QUILLTIP_LIVE_OUTPUT'

// These operations can return an opaque continuation or private account rows.
const REQUIRES_DESTINATION = new Set([
  'auth:planEmailKeys',
  'chain/tabReconcile:run',
  'chain/tabReconcile:runApply',
  'legacyTipCleanup:run',
  'chain/backfill:setContractVersionV1',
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
  return new NetworkGuardError('private output', [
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
    if (from === checkoutRoot || tryStat(path.join(from, '.git'))) {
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

function verifyParent(destination: Destination) {
  const { file, checkoutRoot, parent } = destination
  if (!identityMatches(parentOf(file, checkoutRoot), parent)) {
    throw outputError(file)
  }
}

const REVIEWED_EXTENSIONS = new Set(['.zip', '.json', '.jsonl', '.txt'])

function artifactOf(fd: number, file: string): PrivateArtifact {
  const stat = fs.fstatSync(fd)
  if (!stat.isFile() || !ownedFile(stat, 0o600) || stat.nlink !== 1) {
    throw outputError(file)
  }
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(64 * 1024)
  let bytes = 0
  let read: number
  while ((read = fs.readSync(fd, buffer, 0, buffer.length, bytes)) > 0) {
    bytes += read
    hash.update(buffer.subarray(0, read))
  }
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
    sha256: hash.digest('hex'),
  }
}

export function privateArchiveInfo(destination: Destination): PrivateArtifact {
  const { file } = destination
  let fd: number | undefined
  try {
    verifyParent(destination)
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    )
    return artifactOf(fd, file)
  } catch {
    throw outputError(file)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Reserve the output before the call; on success preserve only stdout. */
export function runWithPrivateResult(
  destination: Destination | null,
  run: () => CapturedCommand
): {
  command: CapturedCommand
  artifact?: PrivateArtifact
  outputError?: NetworkGuardError
} {
  if (!destination) return { command: run() }
  const { file } = destination
  let fd: number
  try {
    verifyParent(destination)
    fd = fs.openSync(
      file,
      fs.constants.O_RDWR |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        fs.constants.O_NOFOLLOW,
      0o600
    )
  } catch {
    throw outputError(file)
  }
  let keep = false
  try {
    fs.fchmodSync(fd, 0o600)
    const command = run()
    if (command.status !== 0 || command.captureFailed) return { command }
    try {
      verifyParent(destination)
      const stat = tryStat(file)
      if (!stat || !identityMatches(stat, fs.fstatSync(fd)))
        throw outputError(file)
      fs.writeFileSync(fd, command.stdout)
      const artifact = artifactOf(fd, file)
      keep = true
      return { command, artifact }
    } catch {
      return { command, outputError: outputError(file) }
    }
  } finally {
    try {
      const stat = tryStat(file)
      if (!keep && stat && identityMatches(stat, fs.fstatSync(fd))) {
        fs.unlinkSync(file)
      }
    } finally {
      fs.closeSync(fd)
    }
  }
}
