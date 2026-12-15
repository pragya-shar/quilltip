import { AsyncLocalStorage } from 'async_hooks'
import { spawn } from 'child_process'
import fs from 'fs'
import { setTimeout as nextTurn } from 'timers/promises'
import { stripVTControlCharacters } from 'util'
import {
  NetworkGuardError,
  assertTestnetOnly,
  type NetworkGuardInput,
  type NetworkGuardRefusal,
} from '../../convex/lib/networkGuard'
import type { PrivateArtifact } from './live-private-output'
import {
  COPY_FIELDS,
  USER_FIELD_LIMITS,
} from '../../lib/profile/storedFieldLimits'

type RefusalCode = NetworkGuardRefusal['code']
type PrivateClass =
  | 'credential-reference'
  | 'deployment'
  | 'file'
  | 'path'
  | 'url'
  | 'setting'
  | 'diagnostic'
  | 'json'
export type RefusalField =
  | { class: PrivateClass; length: number }
  | { class: 'staging-directory'; count: number }
export type RefusalDetails = {
  code: RefusalCode
  fields: RefusalField[]
}

const refusalFields = new WeakMap<NetworkGuardRefusal, RefusalField[]>()

export function maskedField(kind: PrivateClass, value: string): RefusalField {
  return { class: kind, length: value.length }
}

/** Keep operator metadata separate from the error's free-form diagnostic. */
export function operatorRefusal(
  code: RefusalCode,
  message: string,
  ...fields: RefusalField[]
): NetworkGuardRefusal {
  const refusal = { code, message }
  refusalFields.set(refusal, fields)
  return refusal
}

const WRAPPER_CODES = new Set<RefusalCode>([
  'LIVE_WINDOW_BUILD',
  'LIVE_WINDOW_LOG',
  'LIVE_WINDOW_OPERATION',
  'LIVE_WINDOW_RESTORE',
  'LIVE_READ_OPERATION',
  'LIVE_READ_CHECKOUT',
  'LIVE_LOCK_BUSY',
  'LIVE_LOCK_UNREADABLE',
])

export function operatorError(
  refusals: NetworkGuardRefusal[]
): NetworkGuardError {
  const error = new NetworkGuardError(
    'live command',
    refusals.map((refusal) => {
      const fields = refusalFields.get(refusal)
      if (fields)
        return operatorRefusal(refusal.code, refusal.message, ...fields)
      const code = WRAPPER_CODES.has(refusal.code)
        ? refusal.code
        : 'LIVE_WINDOW_OPERATION'
      return operatorRefusal(
        code,
        'The operation was refused.',
        maskedField('diagnostic', refusal.message)
      )
    })
  )
  error.stack = undefined
  return error
}

export function operatorBoundary<T>(code: RefusalCode, run: () => T): T {
  try {
    return run()
  } catch (error) {
    throw operatorFailure(code, error)
  }
}

export function operatorFailure(
  code: RefusalCode,
  error: unknown
): NetworkGuardError {
  if (error instanceof NetworkGuardError) return operatorError(error.refusals)
  const fields: RefusalField[] = []
  if (typeof error === 'string') fields.push(maskedField('diagnostic', error))
  if (error instanceof Error) {
    fields.push(maskedField('diagnostic', error.message))
    const { path, dest } = error as NodeJS.ErrnoException & { dest?: string }
    for (const file of [path, dest]) {
      if (typeof file === 'string') fields.push(maskedField('path', file))
    }
  }
  return operatorError([
    operatorRefusal(code, 'The operation failed.', ...fields),
  ])
}

export function maskedTarget(variable: string, value: string): RefusalField {
  if (
    variable === 'CONVEX_DEPLOY_KEY' ||
    variable === 'CONVEX_DEPLOYMENT_TOKEN'
  ) {
    return maskedField('credential-reference', value.split('|', 1)[0]!)
  }
  if (variable === 'CONVEX_DEPLOYMENT') return maskedField('deployment', value)
  if (variable.endsWith('_URL') || variable === 'CONVEX_PROVISION_HOST') {
    return maskedField('url', value)
  }
  return maskedField('setting', value)
}

/** Project the shared diagnostics before constructing an operator error. */
export function checkOperatorNetwork(
  input: NetworkGuardInput,
  extras: NetworkGuardRefusal[] = []
) {
  const targets: (string | RefusalField | null | undefined)[] = [
    ...(input.convexUrls ?? []).map(
      (value) => value && maskedField('url', value)
    ),
    ...(input.stellarUrls ?? []).map(
      (value) => value && maskedField('url', value)
    ),
    input.convexDeployment &&
      maskedTarget('CONVEX_DEPLOYMENT', input.convexDeployment),
    input.convexDeployKey &&
      maskedTarget('CONVEX_DEPLOY_KEY', input.convexDeployKey),
    input.convexDeploymentToken &&
      maskedTarget('CONVEX_DEPLOYMENT_TOKEN', input.convexDeploymentToken),
    input.liveBackendApproval &&
      maskedField('deployment', input.liveBackendApproval),
    ...[
      ...(input.stellarNetworks ?? []),
      input.networkPassphrase,
      ...(input.networkPassphrases ?? []),
      input.extraAllowedDeployments,
      input.extraProductionDeployments,
      input.optIn,
    ].map((value) =>
      typeof value === 'string' ? maskedField('setting', value) : undefined
    ),
  ]
  const fields = targets.filter(
    (item): item is RefusalField => !!item && typeof item !== 'string'
  )
  let result
  try {
    result = assertTestnetOnly(input)
  } catch (error) {
    if (!(error instanceof NetworkGuardError)) throw error
    const refusals = error.refusals.map(({ code }) =>
      operatorRefusal(code, 'The network configuration was refused.', ...fields)
    )
    throw operatorError([...refusals, ...extras])
  }
  if (extras.length) throw operatorError(extras)
  return result
}

export function formatOperatorRefusal(error: NetworkGuardError) {
  const refusals: RefusalDetails[] = []
  for (const refusal of error.refusals) {
    const fields = refusalFields.get(refusal)
    if (fields?.length) refusals.push({ code: refusal.code, fields })
  }
  return { codes: error.codes, ...(refusals.length ? { refusals } : {}) }
}

const executableTerminal = new AsyncLocalStorage<true>()

export class OperatorOutputFailure extends Error {
  constructor(readonly fd: 1 | 2) {
    super('The live command could not write its terminal output.')
  }
}

function writeLine(fd: 1 | 2, line: string) {
  const bytes = Buffer.from(line + '\n')
  try {
    if (fs.writeSync(fd, bytes) !== bytes.length)
      throw new OperatorOutputFailure(fd)
  } catch {
    throw new OperatorOutputFailure(fd)
  }
}

function terminalLine(method: 'log' | 'warn' | 'error', line: string) {
  // A descriptor write keeps an EPIPE out of Bun's unhandled stream errors.
  if (executableTerminal.getStore()) writeLine(method === 'log' ? 1 : 2, line)
  else console[method](line)
}

export const operatorTerminal = {
  log: (line: string) => terminalLine('log', line),
  warn: (line: string) => terminalLine('warn', line),
  error: (line: string) => terminalLine('error', line),
}

export function reportOperatorRefusal(error: NetworkGuardError) {
  const fields = formatOperatorRefusal(operatorError(error.refusals))
  operatorTerminal.error(`Refused: ${JSON.stringify(fields)}`)
  return fields
}

export function reportUnexpectedOperatorFailure() {
  operatorTerminal.error(
    'The live command failed unexpectedly. [LIVE_TOOL_UNEXPECTED]'
  )
}

export type CapturedCommand = {
  status: number | null
  stdout: string
  stderr: string
  captureFailed?: boolean
  timedOut?: boolean
}

// Give large exports and validation work the maximum live-window duration.
const CHILD_TIMEOUT_MS = 4 * 60 * 60 * 1000

class OperatorInterrupted extends Error {
  constructor(readonly signal: 'SIGINT' | 'SIGTERM') {
    super('The live command was interrupted.')
  }
}

export async function operatorAsyncBoundary<T>(
  code: RefusalCode,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (
      error instanceof OperatorInterrupted ||
      error instanceof OperatorOutputFailure
    )
      throw error
    throw operatorFailure(code, error)
  }
}

const committedOutputs = new WeakSet<AbortSignal>()

export function markOperatorOutputCommitted(signal?: AbortSignal) {
  if (signal) committedOutputs.add(signal)
}

/** Dispatch signals queued during synchronous work before the next step. */
export async function checkOperatorInterrupt(signal?: AbortSignal) {
  if (!signal) return
  await nextTurn(0)
  if (!committedOutputs.has(signal)) signal.throwIfAborted()
}

function reportOutputFailure(error: OperatorOutputFailure) {
  try {
    writeLine(
      error.fd === 1 ? 2 : 1,
      JSON.stringify({ errorClass: 'OPERATOR_OUTPUT_FAILED' })
    )
  } catch {
    // Both descriptors are unavailable. The exit status still reports failure.
  }
}

export function runOperatorExecutable(
  run: (signal: AbortSignal) => Promise<number>
): Promise<number> {
  return executableTerminal.run(true, () => executeOperator(run))
}

async function executeOperator(
  run: (signal: AbortSignal) => Promise<number>
): Promise<number> {
  const controller = new AbortController()
  const { signal } = controller
  const interrupt = (kind: 'SIGINT' | 'SIGTERM') => {
    controller.abort(new OperatorInterrupted(kind))
  }
  const onInt = () => interrupt('SIGINT')
  const onTerm = () => interrupt('SIGTERM')
  process.on('SIGINT', onInt)
  process.on('SIGTERM', onTerm)
  try {
    const code = await run(signal)
    await checkOperatorInterrupt(signal)
    return code
  } catch (error) {
    await nextTurn(0)
    const interruption = signal.reason
    try {
      if (
        !committedOutputs.has(signal) &&
        interruption instanceof OperatorInterrupted
      ) {
        operatorTerminal.error(
          JSON.stringify({
            errorClass: 'OPERATOR_INTERRUPTED',
            signal: interruption.signal,
          })
        )
        return interruption.signal === 'SIGINT' ? 130 : 143
      }
      if (error instanceof OperatorOutputFailure) reportOutputFailure(error)
      else reportUnexpectedOperatorFailure()
    } catch (failure) {
      if (failure instanceof OperatorOutputFailure) reportOutputFailure(failure)
    }
    return 1
  } finally {
    process.off('SIGINT', onInt)
    process.off('SIGTERM', onTerm)
  }
}

type OperatorCommand = {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

/** Convex's export creates the supplied file exclusively with this inherited mask. */
export function captureConvex(
  command: OperatorCommand,
  privateArchive: boolean,
  signal?: AbortSignal
): Promise<CapturedCommand> {
  return operatorAsyncBoundary('LIVE_WINDOW_OPERATION', async () => {
    await checkOperatorInterrupt(signal)
    const originalMask = privateArchive ? process.umask(0o077) : null
    try {
      return captureOperatorChild(command, { signal })
    } finally {
      if (originalMask !== null) process.umask(originalMask)
    }
  })
}

/** Internal child runner. The executables and evaluator entry points review diagnostics. */
export function captureOperatorChild(
  command: OperatorCommand,
  options: {
    signal?: AbortSignal
    timeoutMs?: number | null
    descriptors?: number[]
    maxBuffer?: number
  } = {}
): Promise<CapturedCommand> {
  const {
    signal,
    timeoutMs = CHILD_TIMEOUT_MS,
    descriptors = [],
    maxBuffer = 64 * 1024 * 1024,
  } = options
  signal?.throwIfAborted()
  const child = spawn(command.file, command.args, {
    cwd: command.cwd,
    env: command.env as NodeJS.ProcessEnv,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe', ...descriptors],
  })
  return new Promise<CapturedCommand>((resolve) => {
    let timedOut = false
    let captureFailed = false
    const stop = () => {
      if (child.pid === undefined) return
      // The child starts in its own process group. Its descendants can
      // otherwise keep the output pipes open after the child exits.
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
    const fail = () => {
      if (captureFailed) return
      captureFailed = true
      stop()
    }
    const timeout =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            timedOut = true
            fail()
          }, timeoutMs)
    signal?.addEventListener('abort', stop, { once: true })
    const streams = [child.stdout, child.stderr].map((stream) => {
      const chunks: Buffer[] = []
      let bytes = 0
      stream?.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes <= maxBuffer) chunks.push(chunk)
        else fail()
      })
      stream?.on('error', fail)
      return chunks
    })
    child.once('error', fail)
    child.once('close', (status) => {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', stop)
      resolve({
        status,
        stdout: Buffer.concat(streams[0]!).toString('utf8'),
        stderr: Buffer.concat(streams[1]!).toString('utf8'),
        captureFailed,
        ...(timedOut ? { timedOut } : {}),
      })
    })
  }).then((result) => {
    signal?.throwIfAborted()
    return result
  })
}

// Numbers only from named fields of known function results. A value with
// private data, an unknown key, or an unparseable result stays in the streams.
const NUMBER_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'authorEarningsBackfill:run': ['rows', 'changedRows', 'skippedRows'],
  'legacyTipCleanup:run': ['scanned'],
  'chain/backfill:setContractVersionV1': ['scanned', 'toUpdate', 'updated'],
  'chain/tabClaims:seedClaimRecords': ['checked', 'seeded'],
  'chain/tabClaims:recomputeCollected': ['checked'],
  'chain/indexer:redispatch': ['checked', 'resolved'],
  'chain/indexer:ingestBackfill': ['stored', 'duplicates', 'skipped'],
  'earningsTotalsBackfill:retryFailed': ['retried'],
  'earningsTotalsBackfill:reset': ['reset'],
  'earningsTotalsBackfill:progress': [
    'total',
    'rebuilt',
    'waiting',
    'settledTabRowsWithoutApplied',
  ],
  'chain/tabReconcile:run': ['marksRead', 'pairsRead'],
  'chain/tabReconcile:runApply': ['marksRead', 'pairsRead'],
  'chain/tabReconcile:countAccountContracts': [
    'tabContract',
    'otherContract',
    'truncated',
  ],
}

const LIST_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'legacyTipCleanup:run': ['unverified', 'counterChanges'],
  'auth:planEmailKeys': ['rows'],
  'chain/tabClaims:recomputeCollected': ['differences'],
  'chain/config:refreshChainConfig': ['errors'],
  'chain/indexer:ingestBackfill': ['fenced'],
  'earningsTotalsBackfill:dryRun': ['rows'],
  'earningsTotalsBackfill:progress': ['inProgress', 'failed'],
  'chain/tabReconcile:run': ['pairs'],
  'chain/tabReconcile:runApply': ['pairs'],
}

function auditObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function storedFieldCounts(
  fn: string,
  result: Record<string, unknown>,
  counts: Record<string, number>
) {
  function add(table: string, fields: object, source: unknown) {
    const row = auditObject(source)
    for (const field of Object.keys(fields)) {
      const value = Object.hasOwn(row, field) ? row[field] : undefined
      if (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
      ) {
        counts[`${table}.${field}`] = value
      }
    }
  }
  if (fn === 'userFieldLimits:countUserFieldsOverLimit') {
    add('users', USER_FIELD_LIMITS, result.counts)
  } else if (fn === 'userFieldLimits:countUserCopiesOverLimit') {
    const tables = auditObject(result.tables)
    for (const [table, fields] of Object.entries(COPY_FIELDS)) {
      add(table, fields, auditObject(tables[table]).over)
    }
  }
}

function countFields(fn: string, stdout: string): Record<string, number> {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const result = parsed as Record<string, unknown>
  const counts: Record<string, number> = {}
  for (const key of Object.hasOwn(NUMBER_FIELDS, fn)
    ? NUMBER_FIELDS[fn]!
    : []) {
    const value = result[key]
    if (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0
    ) {
      counts[key] = value
    }
  }
  for (const key of Object.hasOwn(LIST_FIELDS, fn) ? LIST_FIELDS[fn]! : []) {
    const value = result[key]
    if (Array.isArray(value)) counts[key] = value.length
  }
  if (fn === 'articleImageHosts:countImageHosts') {
    const articles = result.articles as Record<string, unknown> | null
    for (const key of ['published', 'draft']) {
      const value = articles?.[key]
      if (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
      ) {
        counts[key] = value
      }
    }
  }
  storedFieldCounts(fn, result, counts)
  return counts
}

function lines(output: string): number {
  return output === ''
    ? 0
    : output.split(/\r\n|\r|\n/).length - Number(/[\r\n]$/.test(output))
}

export type ConvexSummary = {
  exitCode: number | null
  withheldLines: { stdout: number; stderr: number }
  counts?: Record<string, number>
  errorClass?:
    | 'capture-failed'
    | 'child-interrupted'
    | 'child-exit'
    | 'CONFIRMATION_REQUIRED'
    | 'CHILD_TIMEOUT'
  confirmationKind?: 'index-deletion' | 'index-backfill' | 'staged-schema'
}

export type DeploymentVerification = 'locally-approved' | 'dry-run-verified'

function deployConfirmation(stderr: string): ConvexSummary['confirmationKind'] {
  const output = stripVTControlCharacters(stderr)
  // The two index checks share one non-interactive error. Their preceding
  // warnings have distinct fixed text in the pinned CLI.
  if (!output.includes('To confirm the push:')) return
  if (
    output.includes(
      'run the deploy command with the --allow-unstaging-schema flag'
    )
  ) {
    return 'staged-schema'
  }
  if (
    !output.includes(
      'run the deploy command with the --skip-large-indexes-check flag'
    )
  )
    return
  if (/This code push will delete the following index(?:es)?\b/.test(output)) {
    return 'index-deletion'
  }
  if (
    /This push will create the following (?:index on a large table|indexes on large tables)\b/.test(
      output
    )
  ) {
    return 'index-backfill'
  }
}

export function summarizeConvex(
  command: CapturedCommand,
  fn?: string,
  isDeploy = false
): ConvexSummary {
  const counts =
    command.status === 0 && !command.captureFailed && fn
      ? countFields(fn, command.stdout)
      : {}
  const summary: ConvexSummary = {
    exitCode: command.status,
    withheldLines: {
      stdout: lines(command.stdout),
      stderr: lines(command.stderr),
    },
    ...(Object.keys(counts).length ? { counts } : {}),
  }
  if (command.timedOut) return { ...summary, errorClass: 'CHILD_TIMEOUT' }
  if (command.captureFailed) return { ...summary, errorClass: 'capture-failed' }
  if (command.status === null)
    return { ...summary, errorClass: 'child-interrupted' }
  const confirmationKind =
    isDeploy && command.status === 1
      ? deployConfirmation(command.stderr)
      : undefined
  if (confirmationKind)
    return { ...summary, errorClass: 'CONFIRMATION_REQUIRED', confirmationKind }
  if (command.status !== 0) return { ...summary, errorClass: 'child-exit' }
  return summary
}

export function reportConvex(
  operation: string,
  deployment: string,
  summary: ConvexSummary,
  artifact?: PrivateArtifact,
  deploymentVerification: DeploymentVerification = 'locally-approved'
) {
  operatorTerminal.log(
    JSON.stringify({
      operation,
      deployment,
      deploymentVerification,
      ...summary,
      ...(artifact ? { artifact } : {}),
    })
  )
}
