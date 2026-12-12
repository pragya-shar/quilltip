import { spawnSync } from 'child_process'
import { stripVTControlCharacters } from 'util'
import type {
  NetworkGuardError,
  NetworkGuardRefusal,
} from '../../convex/lib/networkGuard'
import type { PrivateArtifact } from './live-private-output'

type RefusalCode = NetworkGuardRefusal['code']
type PrivateClass = 'credential-reference' | 'deployment' | 'file' | 'path'
export type RefusalField = { class: PrivateClass; length: number }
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
  if (fields.length) refusalFields.set(refusal, fields)
  return refusal
}

export function formatOperatorRefusal(error: NetworkGuardError) {
  const refusals: RefusalDetails[] = []
  for (const refusal of error.refusals) {
    const fields = refusalFields.get(refusal)
    if (fields) refusals.push({ code: refusal.code, fields })
  }
  return { codes: error.codes, ...(refusals.length ? { refusals } : {}) }
}

export function reportOperatorRefusal(error: NetworkGuardError) {
  const fields = formatOperatorRefusal(error)
  console.error(`Refused: ${JSON.stringify(fields)}`)
  return fields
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

/** Convex's export creates the supplied file exclusively with this inherited mask. */
export function captureConvex(
  command: {
    file: string
    args: string[]
    cwd: string
    env: Record<string, string>
  },
  privateArchive: boolean
): CapturedCommand {
  const originalMask = privateArchive ? process.umask(0o077) : null
  try {
    const result = spawnSync(command.file, command.args, {
      cwd: command.cwd,
      env: command.env as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: CHILD_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    })
    const error = result.error as NodeJS.ErrnoException | undefined
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      captureFailed: Boolean(error),
      ...(error?.code === 'ETIMEDOUT' ? { timedOut: true } : {}),
    }
  } finally {
    if (originalMask !== null) process.umask(originalMask)
  }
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
  artifact?: PrivateArtifact
) {
  console.log(
    JSON.stringify({
      operation,
      deployment,
      ...summary,
      ...(artifact ? { artifact } : {}),
    })
  )
}
