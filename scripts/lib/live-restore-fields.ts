import { spawn } from 'child_process'
import { statSync } from 'fs'
import { createInterface } from 'readline'
import { Readable } from 'stream'
import { fileURLToPath } from 'url'
import {
  deliveryEmail,
  emailKey,
  hasStoredEmailShape,
} from '../../convex/lib/email'
import {
  HANDLE_MIN_LENGTH,
  handleKey,
  handleShapeError,
  isGeneratedHandle,
  normalizeHandle,
} from '../../lib/profile/handleRules'
import { cleanProfileText } from '../../lib/profile/profileRules'
import {
  COPY_FIELDS,
  COPY_FIELD_LIMITS,
  USER_FIELD_LIMITS,
  countsAsStoredCopy,
} from '../../lib/profile/storedFieldLimits'
import {
  checkOperatorInterrupt,
  maskedField,
  operatorError,
  operatorRefusal,
} from './live-operator-output'
import { systemBinary } from './live-window-build'

const restoreFields = new Set([
  ...Object.keys(USER_FIELD_LIMITS).map((field) => `users.${field}`),
  ...Object.entries(COPY_FIELDS).flatMap(([table, fields]) =>
    Object.keys(fields).map((field) => `${table}.${field}`)
  ),
])

export type RestoreCounts = Record<string, number>
export type RestoreFieldCount = {
  field: string
  found: number
  approved: number
}

export function approvedRestoreCounts(
  text: string | undefined
): RestoreCounts | null {
  if (text === undefined) return {}
  if (text.length > 4096) return null
  const counts: RestoreCounts = {}
  for (const entry of text.split(',')) {
    const [field, count, extra] = entry.split('=')
    if (
      !field ||
      !restoreFields.has(field) ||
      Object.hasOwn(counts, field) ||
      count === undefined ||
      extra !== undefined ||
      !/^(0|[1-9][0-9]*)$/.test(count) ||
      !Number.isSafeInteger(Number(count))
    ) {
      return null
    }
    counts[field] = Number(count)
  }
  return counts
}

export function restoreFieldCounts(
  found: RestoreCounts,
  approved: RestoreCounts
): RestoreFieldCount[] {
  return [...restoreFields]
    .map((field) => ({
      field,
      found: found[field] ?? 0,
      approved: approved[field] ?? 0,
    }))
    .filter(({ found, approved }) => found !== 0 || approved !== 0)
}

const maxArchiveBytes = 2 * 1024 ** 3

/** Bound the file before the evaluator hashes it or the wrapper stages it. */
export function assertRestoreArchiveSize(file: string) {
  const info = statSync(file)
  if (!info.isFile() || info.size > maxArchiveBytes) {
    throw restoreScanError('The restore file exceeds the archive bounds.')
  }
}

export function restoreScanError(message: string, file?: string) {
  return operatorError([
    operatorRefusal(
      'LIVE_WINDOW_RESTORE',
      message,
      ...(file ? [maskedField('file', file)] : [])
    ),
  ])
}

type Document = Record<string, unknown>
type CopyKind = keyof typeof COPY_FIELD_LIMITS
const copyFields: Record<string, Record<string, CopyKind>> = COPY_FIELDS

function invalid(): never {
  throw new Error('Invalid snapshot row.')
}

function string(value: unknown): string {
  if (typeof value !== 'string') invalid()
  return value
}

function requiredString(value: unknown) {
  if (typeof value !== 'string' || value.length === 0) invalid()
}

function optionalTypes(
  row: Document,
  fields: readonly string[],
  type: 'string' | 'number' | 'boolean'
) {
  for (const key of fields) {
    if (Object.hasOwn(row, key) && typeof row[key] !== type) invalid()
  }
}

function identityMetadata(row: Document) {
  requiredString(row._id)
  if (typeof row._creationTime !== 'number') invalid()
}

const userNumbers = [
  'emailVerificationTime',
  'stellarAddressVerifiedAt',
  'articleCount',
  'highlightCount',
  'tipsSentCount',
  'tipsReceivedCount',
  'nftsCreated',
  'nftsOwned',
] as const
const userStrings = ['hashedPassword', 'stellarAddressVerifiedNetwork'] as const
const userBooleans = ['onboardingCompleted', 'isTestAccount'] as const
const userKeys = new Set([
  '_id',
  '_creationTime',
  'createdAt',
  'updatedAt',
  'stellarAddress',
  ...userNumbers,
  ...userStrings,
  ...userBooleans,
  ...Object.keys(USER_FIELD_LIMITS),
])
const accountKeys = new Set([
  '_id',
  '_creationTime',
  'userId',
  'provider',
  'secret',
  'phoneVerified',
  ...Object.keys(COPY_FIELDS.authAccounts),
])

function countOver(
  counts: RestoreCounts,
  field: string,
  value: string,
  limit: number
) {
  if (value.length > limit) counts[field] = (counts[field] ?? 0) + 1
}

function checkHandle(value: string) {
  if (
    value.length < HANDLE_MIN_LENGTH ||
    normalizeHandle(value) !== value ||
    (!isGeneratedHandle(value) && handleShapeError(value) !== null)
  )
    invalid()
}

function checkEmail(value: string) {
  if (deliveryEmail(value) !== value || !hasStoredEmailShape(value)) invalid()
}

function checkUser(row: Document, counts: RestoreCounts) {
  identityMetadata(row)
  if (Object.keys(row).some((field) => !userKeys.has(field))) invalid()
  if (typeof row.createdAt !== 'number' || typeof row.updatedAt !== 'number') {
    invalid()
  }
  optionalTypes(row, userNumbers, 'number')
  optionalTypes(row, userStrings, 'string')
  optionalTypes(row, userBooleans, 'boolean')
  if (
    Object.hasOwn(row, 'stellarAddress') &&
    row.stellarAddress !== null &&
    typeof row.stellarAddress !== 'string'
  )
    invalid()

  const handle = string(row.username)
  checkHandle(handle)
  for (const [field, limit] of Object.entries(USER_FIELD_LIMITS)) {
    if (!Object.hasOwn(row, field)) continue
    const value = string(row[field])
    if (
      ((field === 'name' || field === 'bio') &&
        cleanProfileText(value) !== value) ||
      (field === 'avatar' && value.trim() !== value) ||
      (field === 'usernameLower' && value !== handleKey(handle))
    )
      invalid()
    if (field === 'email') checkEmail(value)
    countOver(counts, `users.${field}`, value, limit)
  }
}

function checkAccount(row: Document) {
  identityMetadata(row)
  if (Object.keys(row).some((field) => !accountKeys.has(field))) invalid()
  requiredString(row.userId)
  requiredString(row.provider)
  const accountId = string(row.providerAccountId)
  requiredString(accountId)
  optionalTypes(row, ['secret', 'phoneVerified'], 'string')
  if (Object.hasOwn(row, 'emailVerified')) {
    checkEmail(string(row.emailVerified))
  }
  if (row.provider === 'password') {
    checkEmail(accountId)
  }
  if (Object.hasOwn(row, 'emailKey')) {
    const key = string(row.emailKey)
    if (row.provider !== 'password' || key !== emailKey(accountId)) invalid()
  }
}

function checkCopies(table: string, row: Document, counts: RestoreCounts) {
  for (const [field, kind] of Object.entries(copyFields[table] ?? {})) {
    if (!countsAsStoredCopy(table, field, row.provider)) continue
    if (!Object.hasOwn(row, field) && kind !== 'handle') continue
    const value = string(row[field])
    if (kind === 'handle') checkHandle(value)
    if (table === 'usernameHistory' && field === 'usernameLower') {
      if (value !== handleKey(string(row.username))) invalid()
    }
    countOver(counts, `${table}.${field}`, value, COPY_FIELD_LIMITS[kind])
  }
}

const scanScript = fileURLToPath(
  new URL('./live-restore-scan.py', import.meta.url)
)
const scanTimeoutMs = 10 * 60 * 1000
const maxDocumentRows = 2_000_000

/** The helper sends records over a private descriptor with stdout and stderr closed. */
export async function inspectRestoreFields(
  file: string,
  signal?: AbortSignal,
  maxRows = maxDocumentRows
): Promise<RestoreCounts> {
  // A caller may lower the bound, never raise it.
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > maxDocumentRows) {
    throw restoreScanError('The document row bound is invalid.')
  }
  const tables = new Set(['users', ...Object.keys(COPY_FIELDS)])
  const python = systemBinary('python3')
  if (!python) throw restoreScanError('The snapshot reader is unavailable.')
  await checkOperatorInterrupt(signal)

  try {
    const child = spawn(
      python,
      ['-I', '-S', scanScript, file, String(maxRows), ...tables],
      {
        cwd: '/',
        env: { LC_ALL: 'C', NODE_ENV: 'production' },
        stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
      }
    )
    const finished = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null))
      child.once('close', resolve)
    })
    const stop = () => child.kill('SIGKILL')
    const timeout = setTimeout(stop, scanTimeoutMs)
    signal?.addEventListener('abort', stop, { once: true })
    let complete = false
    const counts: RestoreCounts = {}
    try {
      const pipe = child.stdio[3]
      if (!(pipe instanceof Readable)) invalid()
      const lines = createInterface({ input: pipe, crlfDelay: Infinity })
      for await (const line of lines) {
        if (complete) invalid()
        const record: unknown = JSON.parse(line)
        if (record === null) {
          complete = true
          continue
        }
        if (
          !Array.isArray(record) ||
          record.length !== 2 ||
          !tables.has(record[0])
        ) {
          invalid()
        }
        const [table, row] = record as [string, Document]
        if (table === 'users') checkUser(row, counts)
        else {
          if (table === 'authAccounts') checkAccount(row)
          checkCopies(table, row, counts)
        }
      }
      if ((await finished) !== 0 || !complete) invalid()
      return counts
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', stop)
      stop()
      await finished
    }
  } catch {
    throw restoreScanError('The archive failed the restore field scan.', file)
  } finally {
    await checkOperatorInterrupt(signal)
  }
}
