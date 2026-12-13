import { spawnSync } from 'child_process'
import { randomBytes } from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import type { NetworkGuardError } from '../../convex/lib/networkGuard'
import {
  captureOperatorChild,
  checkOperatorInterrupt,
  markOperatorOutputCommitted,
  maskedField,
  operatorAsyncBoundary,
  operatorError,
  operatorRefusal,
  operatorTerminal,
  OperatorOutputFailure,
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
  gitCheck: 'checked' | 'GIT_UNAVAILABLE'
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

function parentOf(file: string, checkoutRoot: string) {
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
  return { parent, gitCheck: checkGitDirectory(dir, file) }
}

function checkGitDirectory(dir: string, file: string): Destination['gitCheck'] {
  const git = systemBinary('git')
  if (!git) return 'GIT_UNAVAILABLE'
  const result = spawnSync(
    git,
    ['rev-parse', '--is-inside-work-tree', '--is-bare-repository'],
    {
      cwd: dir,
      // A fresh environment also removes GIT_DIR, GIT_WORK_TREE and discovery overrides.
      env: {
        LC_ALL: 'C',
        NODE_ENV: 'production',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_DISCOVERY_ACROSS_FILESYSTEM: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 2000,
      killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024,
    }
  )
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT')
    return 'GIT_UNAVAILABLE'
  if (
    result.status === 0 &&
    !result.error &&
    result.stdout.trim() === 'false\nfalse'
  )
    return 'checked'
  if (
    result.status === 128 &&
    !result.error &&
    result.stdout === '' &&
    result.stderr ===
      'fatal: not a git repository (or any of the parent directories): .git\n'
  )
    return 'checked'
  throw outputError(file)
}

export function reportPrivateGitCheck(destination: Destination | null) {
  if (destination?.gitCheck !== 'GIT_UNAVAILABLE') return {}
  const fields = { destinationCheck: 'GIT_UNAVAILABLE' } as const
  operatorTerminal.warn(JSON.stringify(fields))
  return fields
}

const STAGE_PREFIX = '.quilltip-output-'
const STAGE_PATTERN = /^\.quilltip-output-[a-f0-9]{32}$/

function leftoverCount(dir: string) {
  const uid = process.getuid?.()
  return fs.readdirSync(dir).filter((name) => {
    if (!STAGE_PATTERN.test(name)) return false
    const entry = tryStat(path.join(dir, name))
    return entry?.isDirectory() && entry.uid === uid
  }).length
}

export function privateDestination(
  file: string,
  checkoutRoot: string
): Destination {
  let checked
  let count
  try {
    checked = parentOf(file, checkoutRoot)
    count = leftoverCount(path.dirname(file))
    if (!count && tryStat(file)) throw outputError(file)
  } catch {
    throw outputError(file)
  }
  if (count) {
    throw operatorError([
      operatorRefusal(
        'LIVE_WINDOW_OPERATION',
        'Remove the leftover private staging directories before running again.',
        { class: 'staging-directory', count }
      ),
    ])
  }
  return { file, checkoutRoot, ...checked }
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
    !identityMatches(parentOf(file, checkoutRoot).parent, parent) ||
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

function artifactOf(file: string, result: string) {
  const { bytes, sha256, identity } = JSON.parse(result) as {
    bytes?: unknown
    sha256?: unknown
    identity?: unknown
  }
  if (
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    typeof identity !== 'string' ||
    !/^\d+:\d+$/.test(identity)
  )
    throw outputError(file)
  const basename = path.basename(file)
  const extension = path.extname(basename)
  const artifact = {
    extension: REVIEWED_EXTENSIONS.has(extension)
      ? extension
      : extension
        ? '<other>'
        : '<none>',
    basenameLength: basename.length,
    bytes,
    sha256,
  } satisfies PrivateArtifact
  return { artifact, identity }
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

type PrivateRun = {
  signal?: AbortSignal
  reportReady?: (artifact: PrivateArtifact) => void | Promise<void>
}

export function reportPrivateArtifact(artifact: PrivateArtifact) {
  operatorTerminal.log(
    JSON.stringify({ phase: 'private-output-staged', artifact })
  )
}

async function runPrivate(
  destination: Destination,
  run: (stagedFile: string) => CapturedCommand | Promise<CapturedCommand>,
  source: 'archive' | 'stdout',
  { signal, reportReady }: PrivateRun
): Promise<PrivateResult> {
  const { file } = destination
  const python = systemBinary('python3')
  if (!python) throw outputError(file)
  const parent = path.dirname(file)
  const stage = STAGE_PREFIX + randomBytes(16).toString('hex')
  const directory = path.join(parent, stage)
  const parentFd = fs.openSync(parent, DIRECTORY_FLAGS)
  let workFd: number | undefined
  let created = false
  const commandFor = (action: string, identity?: string) => ({
    file: python,
    args: [
      '-I',
      '-S',
      helper,
      action,
      parent,
      stage,
      path.basename(file),
      ...(identity ? [identity] : []),
    ],
    cwd: '/',
    env: helperEnv,
  })
  const descriptors = () => [
    parentFd,
    ...(workFd === undefined ? [] : [workFd]),
  ]
  const local = (
    action: string,
    options: { input?: string; identity?: string } = {}
  ) => {
    const { input, identity } = options
    const { file: executable, args, cwd, env } = commandFor(action, identity)
    const spawnLocal = () =>
      spawnSync(executable, args, {
        cwd,
        env: env as NodeJS.ProcessEnv,
        input,
        stdio: [
          input === undefined ? 'ignore' : 'pipe',
          'pipe',
          'pipe',
          ...descriptors(),
        ],
        encoding: 'utf8',
        maxBuffer: 16 * 1024,
      })
    let result = spawnLocal()
    if (
      (action === 'cleanup' || action === 'remove-empty') &&
      (result.signal === 'SIGINT' || result.signal === 'SIGTERM')
    )
      result = spawnLocal()
    if (result.status !== 0 || result.error) throw outputError(file)
  }
  try {
    await checkOperatorInterrupt(signal)
    verifyParent(destination, parentFd)
    await checkOperatorInterrupt(signal)
    created = true
    local('create')
    workFd = fs.openSync(directory, DIRECTORY_FLAGS)
    await checkOperatorInterrupt(signal)
    local('check')
    await checkOperatorInterrupt(signal)
    const command = await run(path.join(directory, 'result.zip'))
    await checkOperatorInterrupt(signal)
    if (command.status !== 0 || command.captureFailed) return { command }
    let artifact: PrivateArtifact | undefined
    try {
      verifyParent(destination, parentFd)
      await checkOperatorInterrupt(signal)
      if (source === 'stdout') {
        local('write', { input: command.stdout })
        await checkOperatorInterrupt(signal)
      }
      const inspected = await captureOperatorChild(commandFor('inspect'), {
        signal,
        descriptors: descriptors(),
        maxBuffer: 16 * 1024,
      })
      await checkOperatorInterrupt(signal)
      if (inspected.status !== 0 || inspected.captureFailed)
        throw outputError(file)
      const candidate = artifactOf(file, inspected.stdout)
      local('verify-publication', { identity: candidate.identity })
      await checkOperatorInterrupt(signal)
      await reportReady?.(candidate.artifact)
      await checkOperatorInterrupt(signal)
      // Link in this process so the last signal checkpoint sits at the commit point.
      fs.linkSync(path.join(directory, 'result.zip'), file)
      markOperatorOutputCommitted(signal)
      artifact = candidate.artifact
      created = false
      local('cleanup')
      await checkOperatorInterrupt(signal)
      return { command, artifact }
    } catch (error) {
      if (error instanceof OperatorOutputFailure) throw error
      await checkOperatorInterrupt(signal)
      return { command, artifact, outputError: outputError(file) }
    }
  } finally {
    try {
      if (created) local(workFd === undefined ? 'remove-empty' : 'cleanup')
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
  run: (file: string) => CapturedCommand | Promise<CapturedCommand>,
  options: PrivateRun = {}
) {
  return operatorAsyncBoundary('LIVE_WINDOW_OPERATION', () =>
    runPrivate(destination, run, 'archive', options)
  )
}

/** Keep only a successful function's captured stdout, under a new name. */
export function runWithPrivateResult(
  destination: Destination | null,
  run: () => CapturedCommand | Promise<CapturedCommand>,
  options: PrivateRun = {}
): Promise<PrivateResult> {
  return operatorAsyncBoundary('LIVE_WINDOW_OPERATION', async () => {
    if (destination) return runPrivate(destination, run, 'stdout', options)
    await checkOperatorInterrupt(options.signal)
    const command = await run()
    await checkOperatorInterrupt(options.signal)
    return { command }
  })
}
