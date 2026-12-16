/**
 * Operator approval for one scheduled maintenance window on the live Convex
 * deployment (the payments v2 cutover, docs/operations/payments-v2-cutover.md).
 *
 * The network guard refuses every deploy-kind action on a live deployment.
 * This module is the one narrow exception. `scripts/live-window.ts` uses it to
 * run a fixed list of window operations, and only when all of these hold:
 *
 * - LIVE_WINDOW_APPROVAL_ENV is set in the shell (never in a `.env` file or a
 *   committed file) to `<deployment>@<release commit>@<UTC start>+<hours>h`;
 * - the deployment is a live deployment and the only Convex target, selected
 *   by a development deploy key for that deployment;
 * - the checkout is at the release commit, with no changes and no untracked
 *   files, and the command runs from that checkout (a second check: the
 *   code a run pushes is not taken from the checkout but built from the
 *   commit's objects, scripts/lib/live-window-build.ts);
 * - the window has started and has not ended (at most LIVE_WINDOW_MAX_HOURS);
 * - the operation and its arguments are on the lists below;
 * - the Stellar checks pass for TESTNET (mainnet is refused as always).
 *
 * Every evaluation appends a line to a local log outside the repository.
 */
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

import {
  LIVE_CONVEX_DEPLOYMENTS,
  LIVE_WINDOW_APPROVAL_ENV,
  NetworkGuardError,
  parseConvexDeploymentRef,
  type NetworkGuardRefusal,
  type NetworkGuardResult,
} from '../../convex/lib/networkGuard'
import { TESTNET_PASSPHRASE } from '../../convex/lib/stellarNetwork'
import { SYSTEM_BIN_DIRS, systemBinary } from './live-window-build'
import {
  checkOperatorNetwork,
  maskedField,
  maskedTarget,
  operatorBoundary,
  operatorError,
  operatorRefusal as refusal,
  type ConvexSummary,
  type DeploymentVerification,
  type RefusalDetails,
} from './live-operator-output'
import type { PrivateArtifact } from './live-private-output'
import { convexInputs, stellarInputs } from './network-guard'
import {
  approvedRestoreCounts,
  assertRestoreArchiveSize,
  type RestoreCounts,
  type RestoreFieldCount,
} from './live-restore-fields'

export { LIVE_WINDOW_APPROVAL_ENV }

type EnvLike = Record<string, string | undefined>

/** Path of the local log. Defaults to LIVE_WINDOW_DEFAULT_LOG. */
export const LIVE_WINDOW_LOG_ENV = 'QUILLTIP_LIVE_WINDOW_LOG'
export const LIVE_WINDOW_DEFAULT_LOG = path.join('.quilltip', 'live-window.log')

/**
 * Binding for a replace-all import (runbook section 6.2): the reviewed restore
 * archive, by deployment and SHA-256, `<deployment>@sha256:<64 hex>`. The
 * restore file is rebuilt from the stage 0 snapshot and the second export, so
 * its digest is recorded after review, not taken from either export.
 */
export const LIVE_WINDOW_RESTORE_ENV = 'QUILLTIP_LIVE_WINDOW_RESTORE'
export const LIVE_WINDOW_RESTORE_FORMAT =
  '<deployment>@sha256:<64 hex digits>[@legacy:<table.field=count,...>]'
const RESTORE_PATTERN =
  /^([a-z0-9]+(?:-[a-z0-9]+)*)@sha256:([0-9a-f]{64})(?:@legacy:([^\r\n]+))?$/

/**
 * Internal helper. Wrapper diagnostics are reviewed at the executables and evaluator entry points.
 * SHA-256 of a file, read in chunks.
 */
export function sha256File(file: string): string {
  const hash = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(1 << 20)
    let read = 0
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

/** Internal helper. Wrapper diagnostics are reviewed at the executable and evaluator boundaries. */
export function restoreArchiveDigest(file: string): string {
  assertRestoreArchiveSize(file)
  return sha256File(file)
}

/**
 * Internal helper. Wrapper diagnostics are reviewed at the executables and evaluator entry points.
 * Copy a restore archive into a new private directory, so the file that is
 * hashed is the file that is imported. `cleanup` removes the copy.
 */
export function stageRestoreCopy(file: string): {
  path: string
  cleanup: () => void
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltip-restore-'))
  fs.chmodSync(dir, 0o700)
  const copy = path.join(dir, 'restore.zip')
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL)
  fs.chmodSync(copy, 0o600)
  return {
    path: copy,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

/** Longest window an approval may name, in hours. */
export const LIVE_WINDOW_MAX_HOURS = 4

/** Value format, for messages and documentation. */
export const LIVE_WINDOW_FORMAT =
  '<deployment>@<40-character commit>@<YYYY-MM-DDTHH:MMZ>+<hours>h'

const APPROVAL_PATTERN =
  /^([a-z0-9]+(?:-[a-z0-9]+)*)@([0-9a-f]{40})@(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})Z\+([1-9]\d?)h$/

export type LiveWindowApproval = {
  deployment: string
  commit: string
  start: Date
  end: Date
  hours: number
}

/**
 * Parse the approval value. The value is matched exactly: no trimming, no
 * upper case, no short commit, a real UTC date and 1 to LIVE_WINDOW_MAX_HOURS
 * hours.
 */
export function parseLiveWindowApproval(
  value: string | undefined
): { approval: LiveWindowApproval } | { refusal: NetworkGuardRefusal } {
  const malformed = refusal(
    'LIVE_WINDOW_INVALID',
    `${LIVE_WINDOW_APPROVAL_ENV} is not in the format ${LIVE_WINDOW_FORMAT} (at most ${LIVE_WINDOW_MAX_HOURS} hours).`,
    ...(value ? [maskedField('credential-reference', value)] : [])
  )
  const match = value ? APPROVAL_PATTERN.exec(value) : null
  if (!match) return { refusal: malformed }
  const [, deployment, commit, y, mo, d, h, mi, hoursText] =
    match as unknown as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ]
  const hours = Number(hoursText)
  const startMs = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi)
  )
  const start = new Date(startMs)
  const roundTrip = start.toISOString().slice(0, 16)
  if (roundTrip !== `${y}-${mo}-${d}T${h}:${mi}`) return { refusal: malformed }
  if (!Number.isInteger(hours) || hours < 1 || hours > LIVE_WINDOW_MAX_HOURS) {
    return { refusal: malformed }
  }
  return {
    approval: {
      deployment,
      commit,
      start,
      end: new Date(startMs + hours * 3_600_000),
      hours,
    },
  }
}

// ---------------------------------------------------------------------------
// Window operations
// ---------------------------------------------------------------------------

/** Operation names the window accepts. Everything else is refused. */
export const LIVE_WINDOW_OPERATIONS = [
  'deploy-dry-run',
  'deploy',
  'export',
  'import',
  'env-set',
  'env-remove',
  'convex-run',
  'pause',
  'resume',
] as const

export type LiveWindowOperation = (typeof LIVE_WINDOW_OPERATIONS)[number]

type HiddenArgument =
  | '<address>'
  | '<cursor>'
  | '<events>'
  | '<hash>'
  | '<id>'
  | '<note>'
  | '<number>'
  | '<page>'

type ArgumentForm = 'value' | 'ledger' | 'resume' | HiddenArgument
type Check = (value: unknown) => string | null

/** A validator and its explicit representation in operator logs. */
export type ArgCheck = Check & { readonly logForm: ArgumentForm }

function argument(check: Check, logForm: ArgumentForm): ArgCheck {
  return Object.assign(check, { logForm })
}

type FunctionShape = {
  /** Arguments the function may take, each with a value check. */
  args: Readonly<Record<string, ArgCheck>>
  /** Arguments that must be present. */
  required?: readonly string[]
  /** Extra rule across arguments, for example a note with every apply. */
  rule?: (args: Readonly<Record<string, unknown>>) => string | null
}

const isBoolean = argument(
  (v) => (typeof v === 'boolean' ? null : 'must be true or false'),
  'value'
)

const isCursor = argument(
  (v) =>
    v === null || (typeof v === 'string' && /^[\x21-\x7e]{1,2048}$/.test(v))
      ? null
      : 'must be a page cursor or null',
  '<cursor>'
)

function oneOf(...values: readonly string[]): ArgCheck {
  if (values.length < 1 || values.length > 16) {
    throw new Error('A logged choice list must have 1 to 16 values.')
  }
  return argument(
    (v) =>
      typeof v === 'string' && values.includes(v)
        ? null
        : `must be one of ${values.join(', ')}`,
    'value'
  )
}

function integer(min: number, max: number): ArgCheck {
  return argument(
    (v) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
        ? null
        : `must be an integer from ${min} to ${max}`,
    max - min < 1000 ? 'value' : '<number>'
  )
}

/** A Convex document ID (lower-case letters and digits). */
const isDocumentId = argument(
  (v) =>
    typeof v === 'string' && /^[a-z0-9]{16,64}$/.test(v)
      ? null
      : 'must be a document ID',
  '<id>'
)

/**
 * Convex pagination options with exactly `numItems` (1 to `max`) and
 * `cursor` (a page cursor or null), nothing else: no `maximumRowsRead`,
 * `endCursor` or `id`.
 */
export function pageOptions(max: number): ArgCheck {
  const count = integer(1, max)
  return argument((v) => {
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      Object.getPrototypeOf(v) !== Object.prototype
    ) {
      return 'must be an object with numItems and cursor'
    }
    const keys = Object.keys(v).sort()
    if (keys.join(',') !== 'cursor,numItems') {
      return 'must have exactly numItems and cursor'
    }
    const o = v as { numItems: unknown; cursor: unknown }
    return count(o.numItems) ?? isCursor(o.cursor)
  }, '<page>')
}

export const isNote = argument(
  (v) =>
    typeof v === 'string' && /^[\x20-\x7e]{1,500}$/.test(v)
      ? null
      : 'must be a printable note of up to 500 characters',
  '<note>'
)

/** A Stellar transaction hash: 64 lower-case hex characters. */
const isTxHash = argument(
  (v) =>
    typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
      ? null
      : 'must be a transaction hash (64 lower-case hex characters)',
  '<hash>'
)

/** Reject empty notes and obvious personal data or key material. */
const isPracticeNote = argument(
  (v) =>
    isNote(v) ??
    ((v as string).trim() === ''
      ? 'must not be only spaces'
      : (v as string).includes('@')
        ? 'must not contain an email address'
        : /[GCMS][A-Z2-7]{55}/.test(v as string)
          ? 'must not contain an account or key'
          : null),
  '<note>'
)

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** CRC16-XModem, the checksum of a Stellar strkey. */
function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte << 8
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
  }
  return crc
}

/**
 * True for a 56-character strkey of one kind (SEP-23): base32 that decodes
 * to `version`, 32 key bytes and a matching CRC16 checksum. Decoded here,
 * so the guard loads no package code.
 */
function isStrkey(value: string, prefix: 'G' | 'C', version: number) {
  if (!new RegExp(`^${prefix}[A-Z2-7]{55}$`).test(value)) return false
  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (const char of value) {
    buffer = (buffer << 5) | BASE32.indexOf(char)
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
  }
  // 56 characters are 280 bits: 35 bytes and no bits left over.
  if (bytes.length !== 35 || (buffer & ((1 << bits) - 1)) !== 0) return false
  if (bytes[0] !== version) return false
  const body = Uint8Array.from(bytes.slice(0, 33))
  const checksum = (bytes[33] as number) | ((bytes[34] as number) << 8)
  return crc16Xmodem(body) === checksum
}

/** True for a Stellar account address (`G…`), checksum included. */
export function isStellarAccountAddress(value: string): boolean {
  return isStrkey(value, 'G', 6 << 3)
}

/** True for a Stellar contract address (`C…`), checksum included. */
export function isStellarContractAddress(value: string): boolean {
  return isStrkey(value, 'C', 2 << 3)
}

/**
 * A Stellar account address. Muxed (`M…`), contract (`C…`) and secret
 * (`S…`) keys, lower case and a wrong checksum are refused.
 */
export const isAccountAddress = argument(
  (v) =>
    typeof v === 'string' && isStellarAccountAddress(v)
      ? null
      : 'must be a Stellar account address (G…)',
  '<address>'
)

/** Exactly true, for an apply that must be explicitly requested. */
const isTrue = argument((v) => (v === true ? null : 'must be true'), 'value')

/** A plain JSON object with exactly the `required` keys and some `optional`. */
function plainObject(
  v: unknown,
  required: readonly string[],
  optional: readonly string[] = []
): v is Record<string, unknown> {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.getPrototypeOf(v) !== Object.prototype
  )
    return false
  const keys = Object.keys(v)
  return (
    required.every((k) => keys.includes(k)) &&
    keys.every((k) => required.includes(k) || optional.includes(k))
  )
}

const MAX_RESUME_PAIRS = 10_000
/**
 * The digest holds the account's figures and one row per voucher (id, state
 * and three amounts of up to 39 digits): under 200 characters a row.
 */
const MAX_RESUME_DIGEST = MAX_RESUME_PAIRS * 200 + 1_000
const isCount = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isAmount = (v: unknown) =>
  typeof v === 'string' && /^(0|[1-9][0-9]{0,38})$/.test(v)
const isContractId = (v: unknown) =>
  typeof v === 'string' && isStellarContractAddress(v)
/**
 * A writer's receiving address: an account (`G…`), or the contract address
 * a passkey account verifies.
 */
const isWriter = (v: unknown) =>
  typeof v === 'string' &&
  (isStellarAccountAddress(v) || isStellarContractAddress(v))
const isPair = (v: unknown) =>
  plainObject(v, ['keyId', 'writer']) && isCount(v.keyId) && isWriter(v.writer)
const listOf = (v: unknown, item: (x: unknown) => boolean) =>
  Array.isArray(v) && v.length <= MAX_RESUME_PAIRS && v.every(item)

/**
 * The `resume` value a `chain/tabReconcile:run` answer of `continuing`
 * carries (`resumeValidator` in convex/chain/tabReconcile.ts), passed back
 * unchanged: exact keys, bounded lists, integers, amounts and addresses.
 * The function checks that it belongs to the same reader and pair limit.
 */
export const isReconcileResume = argument((v) => {
  if (
    !plainObject(v, ['snapshot', 'progress', 'invocation', 'attempt', 'scope'])
  )
    return 'must be the resume value of a continuing answer'
  const { snapshot: snap, progress: p, scope } = v
  const ok =
    plainObject(snap, [
      'tabAccountId',
      'readerAddress',
      'tabContractId',
      'digest',
      'pairs',
      'unmarkedKeyIds',
    ]) &&
    isDocumentId(snap.tabAccountId) === null &&
    isAccountAddress(snap.readerAddress) === null &&
    isContractId(snap.tabContractId) &&
    typeof snap.digest === 'string' &&
    snap.digest.length <= MAX_RESUME_DIGEST &&
    /^[\x20-\x7e]+$/.test(snap.digest) &&
    listOf(snap.pairs, isPair) &&
    listOf(snap.unmarkedKeyIds, isCount) &&
    plainObject(
      p,
      ['marksRead', 'granted', 'start', 'paid', 'pairLedger', 'restarts'],
      ['grantViews']
    ) &&
    isCount(p.marksRead) &&
    listOf(p.granted, isCount) &&
    (p.start === null ||
      (plainObject(p.start, ['ledger', 'balance', 'gift']) &&
        isCount(p.start.ledger) &&
        isAmount(p.start.balance) &&
        isAmount(p.start.gift))) &&
    listOf(
      p.paid,
      (x) =>
        plainObject(x, ['keyId', 'writer', 'paid']) &&
        isPair({ keyId: x.keyId, writer: x.writer }) &&
        isAmount(x.paid)
    ) &&
    isCount(p.pairLedger) &&
    isCount(p.restarts) &&
    (p.grantViews === undefined || typeof p.grantViews === 'boolean') &&
    isCount(v.invocation) &&
    isCount(v.attempt) &&
    plainObject(scope, [], ['keyId', 'writer']) &&
    (scope.keyId === undefined || isCount(scope.keyId)) &&
    (scope.writer === undefined || isWriter(scope.writer))
  return ok ? null : 'must be the resume value of a continuing answer'
}, 'resume')

const isEventList = argument(
  (v) =>
    Array.isArray(v) &&
    v.length >= 1 &&
    v.length <= 1000 &&
    v.every((e) => e !== null && typeof e === 'object' && !Array.isArray(e))
      ? null
      : 'must be a list of 1 to 1000 event objects',
  '<events>'
)

const NO_ARGS: FunctionShape = { args: {} }

/**
 * The Convex functions the cutover runbook runs on the live deployment, each
 * with the argument names and values it may take. The list is closed: any
 * other function, argument name or value shape is refused. The backend
 * validators check the arguments again.
 */
export const LIVE_WINDOW_FUNCTION_SHAPES: Readonly<
  Record<string, FunctionShape>
> = {
  // Stage 1: v1 maintenance jobs.
  'legacyTipCleanup:run': {
    args: {
      table: oneOf('tips', 'highlightTips'),
      apply: isBoolean,
      cursor: isCursor,
    },
    required: ['table'],
  },
  'authorEarningsBackfill:run': {
    args: { dryRun: isBoolean },
    required: ['dryRun'],
  },
  // Stage 1 check and stage 3.
  'chain/config:getChainConfig': NO_ARGS,
  // Stage 1, step 4: read-only count of article images by host (#615).
  'articleImageHosts:countImageHosts': NO_ARGS,
  'chain/config:refreshChainConfig': NO_ARGS,
  // Stage 6, before the switch-on: tab tip readiness and its causes (#692).
  // An internal query: it reads the environment and the cached config only.
  'chain/tabReadiness:read': NO_ARGS,
  // Stage 3 and section 7.2: events that waited for a variable.
  'chain/indexer:redispatch': { args: { limit: integer(1, 500) } },
  // Stage 4 and the restore.
  'chain/backfill:setContractVersionV1': {
    args: {
      table: oneOf('tips', 'highlightTips', 'articleNFTs'),
      apply: isBoolean,
      cursor: isCursor,
    },
    required: ['table'],
  },
  'chain/tabClaims:seedClaimRecords': {
    args: { apply: isBoolean, cursor: isCursor },
  },
  'chain/tabClaims:recomputeCollected': {
    args: {
      apply: isBoolean,
      note: isNote,
      userId: isDocumentId,
      cursor: isCursor,
    },
    // An applied correction carries the incident note (section 6.2).
    rule: (a) =>
      a.apply === true && a.note === undefined ? 'apply needs a note' : null,
  },
  // Chain runbook, "Stale settlement reserves", step 3: the apply only, with
  // its note (kept on the reserve release record). The dry run is a
  // read-only operation (scripts/lib/live-read.ts), never a window step.
  // `keyId` and `writer` (one pair) are left out: the runbook applies per
  // reader.
  'chain/tabReconcile:run': {
    args: { reader: isAccountAddress, apply: isTrue, note: isNote },
    required: ['reader', 'apply', 'note'],
  },
  // The same apply for a reader of any size: `runApply` goes on through the
  // scheduler while the read answers `continuing` (50 contract reads per
  // call), so one window step finishes it. Its last result is in the
  // function logs (`tabReconcile.run result`). No `resume` here: the
  // function passes it on itself.
  'chain/tabReconcile:runApply': {
    args: { reader: isAccountAddress, note: isNote },
    required: ['reader', 'note'],
  },
  // Stage 5A: writers' lifetime totals.
  'earningsTotalsBackfill:dryRun': {
    args: { cursor: isCursor, limit: integer(1, 50) },
  },
  'earningsTotalsBackfill:progress': NO_ARGS,
  'earningsTotalsBackfill:retryFailed': { args: { id: isDocumentId } },
  'earningsTotalsBackfill:reset': {
    args: { mode: oneOf('restart', 'remove') },
    required: ['mode'],
  },
  // Section 6.2 rebuild of chain events.
  'chain/indexer:replayFrom': {
    args: {
      fromLedger: argument(integer(1, 2 ** 32 - 1), 'ledger'),
      gapBackfilled: isBoolean,
    },
    required: ['fromLedger'],
  },
  'chain/indexer:ingestBackfill': {
    args: { events: isEventList },
    required: ['events'],
  },
  // Email lookup keys: one account per call, as the dry run lists it. It
  // writes the key only, never an address.
  'auth:applyEmailKey': {
    args: { accountId: isDocumentId },
    required: ['accountId'],
  },
  // Practice money, "A grant stuck pending": closes one pending grant past
  // its signed time bound that the reconciler could not resolve. The note
  // says what was found, with no address or other personal data.
  'practiceStore:closeStuckGrant': {
    args: { txHash: isTxHash, note: isPracticeNote },
    required: ['txHash', 'note'],
  },
}

/** Internal backfills, maintenance and check functions the cutover runs. */
export const LIVE_WINDOW_FUNCTIONS: readonly string[] = Object.keys(
  LIVE_WINDOW_FUNCTION_SHAPES
)

/**
 * Check JSON arguments against a function's shape. Returns the reason for a
 * refusal, without echoing any value.
 */
export function functionArgsRefusal(
  fn: string,
  args: Readonly<Record<string, unknown>>
): string | null {
  const shape = Object.hasOwn(LIVE_WINDOW_FUNCTION_SHAPES, fn)
    ? LIVE_WINDOW_FUNCTION_SHAPES[fn]
    : undefined
  if (!shape) return 'that function is not allowed'
  for (const name of Object.keys(args)) {
    const check = Object.hasOwn(shape.args, name) ? shape.args[name] : undefined
    if (!check) {
      const allowed = Object.keys(shape.args)
      return `argument <name> is not allowed for ${fn} (allowed: ${allowed.length ? allowed.join(', ') : 'none'})`
    }
    const reason = check(args[name])
    if (reason) return `argument "${name}" of ${fn} ${reason}`
  }
  for (const name of shape.required ?? []) {
    if (!Object.hasOwn(args, name)) {
      return `${fn} needs the argument "${name}"`
    }
  }
  return shape.rule?.(args) ?? null
}

const POSITIVE_INTEGER = /^[1-9]\d{0,18}$/
const BOOLEAN = /^(true|false)$/

function httpsTestnetUrl(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'is not a URL'
  }
  if (url.protocol !== 'https:') return 'must be an https URL'
  try {
    checkOperatorNetwork({
      operation: 'live window env value',
      requireOptIn: false,
      checkConvex: false,
      stellarNetworks: ['TESTNET'],
      stellarUrls: [value],
    })
  } catch (error) {
    if (error instanceof NetworkGuardError) {
      return `is refused by the network guard (${error.codes.join(', ')})`
    }
    throw error
  }
  return null
}

function matches(pattern: RegExp, description: string) {
  return (value: string) => (pattern.test(value) ? null : description)
}

type EnvLogForm =
  | 'boolean'
  | 'number'
  | 'contract'
  | 'epoch'
  | 'passphrase'
  | 'url'
  | 'identifiers'
  | 'domains'
type EnvCheck = ((value: string) => string | null) & {
  readonly logForm: EnvLogForm
}
const EPOCH = /^testnet-[a-z0-9-]{1,40}$/

function setting(
  check: (value: string) => string | null,
  logForm: EnvLogForm
): EnvCheck {
  return Object.assign(check, { logForm })
}

const switchSetting = () =>
  setting(matches(BOOLEAN, 'must be true or false'), 'boolean')
const contractSetting = () =>
  setting(
    (value) =>
      isStellarContractAddress(value)
        ? null
        : 'must be a contract address (C…) with a valid checksum',
    'contract'
  )

/** Allowlisted settings and the fields their operator logs can reveal. */
export const LIVE_WINDOW_ENV_SET: Readonly<Record<string, EnvCheck>> = {
  NETWORK_PASSPHRASE: setting(
    (v) =>
      v === TESTNET_PASSPHRASE ? null : `must be "${TESTNET_PASSPHRASE}"`,
    'passphrase'
  ),
  STELLAR_RPC_URL: setting(httpsTestnetUrl, 'url'),
  CHAIN_V2_ENABLED: switchSetting(),
  CHAIN_V1_PREPARES_ENABLED: switchSetting(),
  SETTLEMENT_ENABLED: switchSetting(),
  CHAIN_EPOCH: setting(matches(EPOCH, 'must start with "testnet-"'), 'epoch'),
  CORE_CONTRACT_ID: contractSetting(),
  TAB_CONTRACT_ID: contractSetting(),
  NFT_CONTRACT_ID: contractSetting(),
  TOKEN_CONTRACT_ID: contractSetting(),
  INDEXER_START_LEDGER: setting(
    matches(POSITIVE_INTEGER, 'must be a ledger number'),
    'number'
  ),
  TAB_DAILY_LIMIT: setting(
    matches(POSITIVE_INTEGER, 'must be a positive integer'),
    'number'
  ),
  TAB_TIP_MAX: setting(
    matches(POSITIVE_INTEGER, 'must be a positive integer'),
    'number'
  ),
  OPS_USER_IDS: setting(
    matches(
      /^[a-z0-9]{1,64}(,[a-z0-9]{1,64}){0,49}$/,
      'must be comma-separated Convex user IDs'
    ),
    'identifiers'
  ),
  EARNINGS_TOTALS_REBUILD_ENABLED: switchSetting(),
  INTERNAL_ACCOUNT_EMAIL_DOMAINS: setting(
    matches(
      /^[a-z0-9.-]{1,253}(,[a-z0-9.-]{1,253}){0,49}$/,
      'must be comma-separated lower-case domains'
    ),
    'domains'
  ),
}

function envSetDetail(variable: string, value: string, form: EnvLogForm) {
  return `env-set ${variable} <${form} length=${value.length}>`
}

/** Variables the window may remove (runbook stage 3 rollback). */
export const LIVE_WINDOW_ENV_REMOVE: readonly string[] = [
  'CORE_CONTRACT_ID',
  'TAB_CONTRACT_ID',
  'NFT_CONTRACT_ID',
  'TOKEN_CONTRACT_ID',
  'INDEXER_START_LEDGER',
]

/**
 * Project checked arguments into the log. Open inputs remain intact in CLI
 * arguments. Future or unknown log forms default to a fixed placeholder.
 */
export function logSafeArgs(
  shape: Readonly<Record<string, ArgCheck>>,
  args: Readonly<Record<string, unknown>>
): string {
  const entries = Object.entries(shape)
    .filter(([name]) => Object.hasOwn(args, name))
    .map(([name, check]) => [name, logSafeArg(check.logForm, args[name])])
  return JSON.stringify(Object.fromEntries(entries))
}

function logSafeArg(form: ArgumentForm, value: unknown): unknown {
  switch (form) {
    case 'value':
    case 'ledger':
      return value
    case 'resume':
      return resumeLabel(value)
    case '<address>':
    case '<cursor>':
    case '<events>':
    case '<hash>':
    case '<id>':
    case '<note>':
    case '<number>':
    case '<page>':
      return form
    default:
      void (form satisfies never)
      return '<hidden>'
  }
}

/** A resume value's JSON size and SHA-256 prefix. */
export function resumeLabel(resume: unknown): string {
  const json = JSON.stringify(resume)
  const hash = createHash('sha256').update(json).digest('hex').slice(0, 16)
  return `<resume, ${Buffer.byteLength(json)} bytes, sha256 ${hash}>`
}

export type LiveWindowRequest = {
  operation: LiveWindowOperation
  /** Convex CLI arguments, or null for a dashboard step (pause, resume). */
  convexArgs: string[] | null
  /** Log detail with only allowlisted values and archive extension and basename length. */
  detail: string
  /** export and import: the archive path. */
  file?: string
  /** import: the approved SHA-256 the archive matched. */
  sha256?: string
  /** import: the approved per-field counts, with omitted counts treated as zero. */
  restoreCounts?: RestoreCounts
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  )
}

/**
 * Check the operation and its arguments, and build the Convex CLI arguments.
 * The caller never passes CLI flags through, so no flag can select another
 * deployment.
 */
export function parseLiveWindowRequest(
  args: readonly string[],
  checkoutRoot: string,
  fileExists: (file: string) => boolean = fs.existsSync
): { request: LiveWindowRequest } | { refusals: NetworkGuardRefusal[] } {
  const [name, ...rest] = args
  const refuse = (
    message: string,
    ...fields: ReturnType<typeof maskedField>[]
  ) => ({
    refusals: [
      refusal(
        'LIVE_WINDOW_OPERATION',
        message,
        ...fields,
        ...((name === 'export' || name === 'import') && rest[0] !== undefined
          ? [maskedField('path', rest[0])]
          : [])
      ),
    ],
  })
  if (!name || !(LIVE_WINDOW_OPERATIONS as readonly string[]).includes(name)) {
    return refuse(
      `That is not a window operation. Allowed: ${LIVE_WINDOW_OPERATIONS.join(', ')}.`
    )
  }
  const operation = name as LiveWindowOperation
  const arity = (count: number) =>
    rest.length === count
      ? null
      : refuse(
          `${operation} takes ${count} argument${count === 1 ? '' : 's'}; got ${rest.length}.`
        )

  switch (operation) {
    case 'deploy-dry-run':
    case 'deploy':
    case 'pause':
    case 'resume': {
      const bad = arity(0)
      if (bad) return bad
      const convexArgs =
        operation === 'deploy-dry-run'
          ? ['deploy', '--dry-run']
          : operation === 'deploy'
            ? ['deploy']
            : null
      return { request: { operation, convexArgs, detail: operation } }
    }
    case 'export':
    case 'import': {
      const bad = arity(1)
      if (bad) return bad
      // Resolve symbolic links in the folder, so a link cannot place the
      // archive inside the repository.
      const requested = path.resolve(rest[0] as string)
      const file = path.join(
        realpath(path.dirname(requested)),
        path.basename(requested)
      )
      if (!file.endsWith('.zip')) {
        return refuse(`${operation} needs a .zip file.`)
      }
      if (isInside(checkoutRoot, file)) {
        return refuse(
          `${operation} files hold deployment data and must be outside the repository.`
        )
      }
      if (operation === 'export' && fileExists(file)) {
        return refuse('export never overwrites an existing file.')
      }
      if (operation === 'import' && !fileExists(file)) {
        return refuse('import needs an existing restore file.')
      }
      const convexArgs =
        operation === 'export'
          ? ['export', '--include-file-storage', '--path', file]
          : ['import', '--replace-all', '-y', file]
      return {
        request: {
          operation,
          convexArgs,
          detail: `${operation} <archive .zip length=${path.basename(file).length}>`,
          file,
        },
      }
    }
    case 'env-set': {
      const bad = arity(2)
      if (bad) return bad
      const [variable, value] = rest as [string, string]
      const check = Object.hasOwn(LIVE_WINDOW_ENV_SET, variable)
        ? LIVE_WINDOW_ENV_SET[variable]
        : undefined
      if (!check) {
        return refuse(
          `env-set is not allowed for "<variable>". Allowed: ${Object.keys(LIVE_WINDOW_ENV_SET).join(', ')}. Set secrets in the Convex dashboard.`
        )
      }
      const problem = check(value)
      if (problem) {
        return refuse(
          `${variable} ${problem}.`,
          maskedField(check.logForm === 'url' ? 'url' : 'setting', value)
        )
      }
      return {
        request: {
          operation,
          convexArgs: ['env', 'set', variable, value],
          detail: envSetDetail(variable, value, check.logForm),
        },
      }
    }
    case 'env-remove': {
      const bad = arity(1)
      if (bad) return bad
      const variable = rest[0] as string
      if (!LIVE_WINDOW_ENV_REMOVE.includes(variable)) {
        return refuse(
          `env-remove is not allowed for "<variable>". Allowed: ${LIVE_WINDOW_ENV_REMOVE.join(', ')}.`
        )
      }
      return {
        request: {
          operation,
          convexArgs: ['env', 'remove', variable],
          detail: `env-remove ${variable}`,
        },
      }
    }
    case 'convex-run': {
      if (rest.length < 1 || rest.length > 2) {
        return refuse(
          'convex-run takes a function name and optional JSON args.'
        )
      }
      const [fn, json] = rest as [string, string | undefined]
      if (!LIVE_WINDOW_FUNCTIONS.includes(fn)) {
        return refuse(
          `convex-run is not allowed for that function. Allowed: ${LIVE_WINDOW_FUNCTIONS.join(', ')}.`
        )
      }
      let argsJson = '{}'
      if (json !== undefined) {
        let parsed: unknown
        try {
          parsed = JSON.parse(json)
        } catch {
          return refuse(
            'convex-run args are not valid JSON.',
            maskedField('json', json)
          )
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return refuse('convex-run args must be a JSON object.')
        }
        argsJson = JSON.stringify(parsed)
      }
      const values = JSON.parse(argsJson) as Record<string, unknown>
      const shapeRefusal = functionArgsRefusal(fn, values)
      if (shapeRefusal) return refuse(`convex-run: ${shapeRefusal}.`)
      return {
        request: {
          operation,
          convexArgs: ['run', fn, argsJson],
          detail: `convex-run ${fn} ${logSafeArgs(LIVE_WINDOW_FUNCTION_SHAPES[fn]!.args, values)}`,
        },
      }
    }
  }
}

function listedVariableName(
  operation: 'env-set' | 'env-remove',
  name: string | undefined
): string {
  if (name === undefined) return '<variable>'
  const listed =
    operation === 'env-set'
      ? Object.hasOwn(LIVE_WINDOW_ENV_SET, name)
      : LIVE_WINDOW_ENV_REMOVE.includes(name)
  return listed ? name : '<variable>'
}

/**
 * Log-safe label for requested arguments, refused or not: the operation name
 * and the variable or function name, never a value, path or JSON argument.
 */
export function describeLiveWindowArgs(args: readonly string[] | null): string {
  if (!args || args.length === 0) return 'check'
  const [name, target] = args
  if (!(LIVE_WINDOW_OPERATIONS as readonly string[]).includes(name ?? '')) {
    return '<unknown operation>'
  }
  if (
    name === 'env-set' &&
    target &&
    Object.hasOwn(LIVE_WINDOW_ENV_SET, target) &&
    args[2] !== undefined
  ) {
    return envSetDetail(target, args[2], LIVE_WINDOW_ENV_SET[target]!.logForm)
  }
  if (name === 'env-set' || name === 'env-remove') {
    return `${name} ${listedVariableName(name, target)}`
  }
  if (name === 'convex-run') {
    return `${name} ${LIVE_WINDOW_FUNCTIONS.includes(target ?? '') ? target : '<function>'}`
  }
  return name as string
}

// ---------------------------------------------------------------------------
// Local facts: checkout, clock, files
// ---------------------------------------------------------------------------

export type LiveWindowFacts = {
  now: Date
  /** Full HEAD commit of the checkout, or null when unknown. */
  head: string | null
  /** True when the checkout has changes or untracked files; null if unknown. */
  dirty: boolean | null
  /** Up to 10 paths that differ from HEAD or are untracked. */
  dirtyPaths?: string[]
  /** The checkout that holds this guard (and the code that is pushed). */
  checkoutRoot: string
  /** Top level of the checkout the command runs from, or null. */
  cwdRoot: string | null
  /** `.env*` files (by name) that assign the approval variable. */
  envFileHits: string[]
  /** Bun was launched with an explicit dotenv source. */
  explicitEnvFile?: boolean
  /** Tracked files that contain the approval value or assign one. */
  committedHits: string[]
}

const ASSIGNMENT = new RegExp(
  `^\\s*(export\\s+)?(${LIVE_WINDOW_APPROVAL_ENV}|${LIVE_WINDOW_RESTORE_ENV})\\s*[=:]`,
  'm'
)
/** A committed assignment with a real-looking value (not a placeholder). */
const COMMITTED_ASSIGNMENT =
  `(${LIVE_WINDOW_APPROVAL_ENV}[[:space:]]*=[[:space:]]*["']?[a-z0-9-]+@[0-9a-f]{40}|` +
  `${LIVE_WINDOW_RESTORE_ENV}[[:space:]]*=[[:space:]]*["']?[a-z0-9-]+@sha256:[0-9a-f]{64})`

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
 * The second, non-authoritative check of the checkout (the pushed code comes
 * from the window build, not from these files). Paths where the checkout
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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltip-window-index-'))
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

function realpath(dir: string): string {
  try {
    return fs.realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}

/** `.env*` files in `dirs` that assign either approval variable. */
export function envFilesAssigningApproval(dirs: readonly string[]): string[] {
  const hits: string[] = []
  for (const dir of new Set(dirs.map(realpath))) {
    let names: string[] = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names
      .filter((n) => n.toLowerCase().startsWith('.env'))
      .sort()) {
      const file = path.join(dir, name)
      try {
        if (!fs.statSync(file).isFile()) continue
        if (ASSIGNMENT.test(fs.readFileSync(file, 'utf8'))) hits.push(file)
      } catch {
        // Unreadable: Bun cannot load it either.
      }
    }
  }
  return hits
}

/** The repository that holds this file: the code a window run pushes. */
export const GUARD_CHECKOUT_ROOT = fileURLToPath(
  new URL('../..', import.meta.url)
)

/** Read the checkout state, the clock and the files. No network access. */
export function readLiveWindowFacts(
  env: EnvLike,
  options: { checkoutRoot?: string; cwd?: string; now?: Date } = {}
): LiveWindowFacts {
  const checkoutRoot = realpath(options.checkoutRoot ?? GUARD_CHECKOUT_ROOT)
  const cwd = options.cwd ?? process.cwd()
  const head = git(checkoutRoot, ['rev-parse', 'HEAD'])?.trim() || null
  const changes = checkoutChanges(checkoutRoot)
  const cwdTop = git(cwd, ['rev-parse', '--show-toplevel'])?.trim()
  const committedHits = new Set<string>()
  const grep = (args: string[]) =>
    (git(checkoutRoot, ['grep', '-l', '-I', ...args]) ?? '')
      .split('\n')
      .filter(Boolean)
  for (const name of [LIVE_WINDOW_APPROVAL_ENV, LIVE_WINDOW_RESTORE_ENV]) {
    const value = env[name]
    if (value) grep(['-F', '-e', value]).forEach((f) => committedHits.add(f))
  }
  grep(['-E', '-e', COMMITTED_ASSIGNMENT]).forEach((f) => committedHits.add(f))
  return {
    now: options.now ?? new Date(),
    head,
    dirty: changes === null ? null : changes.length > 0,
    ...(changes && changes.length > 0
      ? { dirtyPaths: changes.slice(0, 10) }
      : {}),
    checkoutRoot,
    cwdRoot: cwdTop ? realpath(cwdTop) : null,
    envFileHits: envFilesAssigningApproval([checkoutRoot, cwd]),
    explicitEnvFile: process.execArgv.some(
      (arg) => arg === '--env-file' || arg.startsWith('--env-file=')
    ),
    committedHits: [...committedHits].sort(),
  }
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/** Convex CLI target variables that must be unset in a window run. */
const OTHER_CLI_TARGETS = [
  'CONVEX_DEPLOYMENT',
  'CONVEX_DEPLOYMENT_TOKEN',
  'CONVEX_SELF_HOSTED_URL',
  'CONVEX_SELF_HOSTED_ADMIN_KEY',
  // Send the CLI's requests (and the deploy key) to another control plane,
  // or authenticate with another identity.
  'CONVEX_PROVISION_HOST',
  'CONVEX_OVERRIDE_ACCESS_TOKEN',
] as const

/**
 * Variables that load or resolve extra code in the Convex CLI (a Node
 * program) or in Bun, so the pushed bundle could differ from the approved
 * commit.
 */
const CODE_LOADING_ENV = ['NODE_OPTIONS', 'NODE_PATH', 'BUN_OPTIONS'] as const

export function approvalTimeRefusals(
  approval: LiveWindowApproval,
  now: Date
): NetworkGuardRefusal[] {
  const refusals: NetworkGuardRefusal[] = []
  if (now.getTime() < approval.start.getTime()) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_NOT_STARTED',
        `The window starts at ${approval.start.toISOString()}.`
      )
    )
  }
  if (now.getTime() >= approval.end.getTime()) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_EXPIRED',
        `The window ended at ${approval.end.toISOString()}.`
      )
    )
  }
  return refusals
}

function approvalRefusals(
  approval: LiveWindowApproval,
  facts: LiveWindowFacts
): NetworkGuardRefusal[] {
  const refusals: NetworkGuardRefusal[] = []
  // Only the built-in live list. QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS adds
  // protection to more deployments; it must never open one to the window.
  if (!LIVE_CONVEX_DEPLOYMENTS.includes(approval.deployment)) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_INVALID',
        'The approval does not name a live deployment.',
        maskedField('deployment', approval.deployment)
      )
    )
  }
  refusals.push(...approvalTimeRefusals(approval, facts.now))
  if (facts.head !== approval.commit) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_COMMIT',
        'The checkout is not at the approved release commit.',
        ...(facts.head ? [maskedField('diagnostic', facts.head)] : [])
      )
    )
  }
  if (facts.dirty !== false) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_DIRTY',
        facts.dirty === null
          ? 'The checkout state cannot be read.'
          : 'The checkout has changes or untracked files. Use a clean checkout of the release commit.',
        ...(facts.dirtyPaths ?? []).map((file) => maskedField('file', file))
      )
    )
  }
  if (facts.cwdRoot !== facts.checkoutRoot) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_DIRTY',
        'Run the command from the release checkout.',
        maskedField('path', facts.checkoutRoot)
      )
    )
  }
  return refusals
}

function credentialRefusals(
  approval: LiveWindowApproval,
  env: EnvLike
): NetworkGuardRefusal[] {
  const refusals: NetworkGuardRefusal[] = []
  for (const name of OTHER_CLI_TARGETS) {
    const value = env[name]?.trim()
    if (value) {
      refusals.push(
        refusal(
          'LIVE_WINDOW_OTHER_TARGET',
          `${name} is set. A window run selects the deployment with CONVEX_DEPLOY_KEY only; unset ${name}.`,
          maskedTarget(name, value)
        )
      )
    }
  }
  for (const name of CODE_LOADING_ENV) {
    if (env[name]?.trim()) {
      refusals.push(
        refusal(
          'LIVE_WINDOW_DIRTY',
          `${name} is set. It can load code that is not in the release commit into the Convex CLI; unset ${name}.`
        )
      )
    }
  }
  const key = env.CONVEX_DEPLOY_KEY?.trim() ?? ''
  if (!key) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_CREDENTIAL',
        'CONVEX_DEPLOY_KEY is not set. Use a development deploy key for the approved deployment.'
      )
    )
  } else if (key.includes('|')) {
    const ref = parseConvexDeploymentRef(key)
    if (ref.type !== 'dev' || ref.name !== approval.deployment) {
      refusals.push(
        refusal(
          'LIVE_WINDOW_CREDENTIAL',
          'CONVEX_DEPLOY_KEY must be a development deploy key for the approved deployment.',
          maskedField('credential-reference', key.slice(0, key.indexOf('|')))
        )
      )
    }
  }
  return refusals
}

export type LiveWindowDecision = {
  approval: LiveWindowApproval
  request: LiveWindowRequest | null
  guard: NetworkGuardResult
}

/**
 * Evaluate the window approval and, when `args` is given, the operation.
 * Throws NetworkGuardError with every refusal. `args` null is the dry check
 * of the approval alone.
 */
export type LiveWindowFiles = {
  exists?: (file: string) => boolean
  sha256?: (file: string) => string
}

/** Check an import against LIVE_WINDOW_RESTORE_ENV; returns the digest. */
function restoreRefusals(
  file: string,
  approval: LiveWindowApproval,
  env: EnvLike,
  digestOf: (file: string) => string
): {
  refusals: NetworkGuardRefusal[]
  sha256?: string
  counts?: RestoreCounts
} {
  const value = env[LIVE_WINDOW_RESTORE_ENV]
  const refuse = (
    message: string,
    ...fields: ReturnType<typeof maskedField>[]
  ) => ({
    refusals: [refusal('LIVE_WINDOW_RESTORE', message, ...fields)],
  })
  if (!value) {
    return refuse(
      `import needs ${LIVE_WINDOW_RESTORE_ENV}=${LIVE_WINDOW_RESTORE_FORMAT} for the reviewed restore archive.`
    )
  }
  const match = RESTORE_PATTERN.exec(value)
  if (!match) {
    return refuse(
      `${LIVE_WINDOW_RESTORE_ENV} is not in the format ${LIVE_WINDOW_RESTORE_FORMAT}.`,
      maskedField('credential-reference', value)
    )
  }
  const [, deployment, expected, declared] = match as unknown as [
    string,
    string,
    string,
    string?,
  ]
  const counts = approvedRestoreCounts(declared)
  if (!counts) {
    return refuse(
      'The restore approval has invalid field counts.',
      maskedField('credential-reference', declared ?? '')
    )
  }
  if (deployment !== approval.deployment) {
    return refuse(
      `${LIVE_WINDOW_RESTORE_ENV} does not name the approved deployment.`,
      maskedField('deployment', deployment)
    )
  }
  let actual: string
  try {
    actual = digestOf(file)
  } catch {
    return refuse(
      'The restore archive cannot be read.',
      maskedField('path', file)
    )
  }
  if (actual !== expected) {
    return refuse(
      'The restore archive digest does not match the approved digest.',
      maskedField('diagnostic', actual)
    )
  }
  return { refusals: [], sha256: actual, counts }
}

export function evaluateLiveWindow(
  args: readonly string[] | null,
  env: EnvLike,
  facts: LiveWindowFacts,
  files: LiveWindowFiles = {}
): LiveWindowDecision {
  return operatorBoundary('LIVE_WINDOW_OPERATION', () =>
    evaluateWindow(args, env, facts, files)
  )
}

function evaluateWindow(
  args: readonly string[] | null,
  env: EnvLike,
  facts: LiveWindowFacts,
  files: LiveWindowFiles
): LiveWindowDecision {
  const operation = `live window: ${describeLiveWindowArgs(args)}`
  const value = env[LIVE_WINDOW_APPROVAL_ENV]
  if (!value) {
    // No approval: the deploy guard refuses a live target exactly as before.
    const inputs = convexInputs(env)
    if (
      ![
        inputs.convexDeployment,
        inputs.convexDeployKey,
        inputs.convexDeploymentToken,
        env.CONVEX_SELF_HOSTED_URL,
      ].some((candidate) => candidate?.trim())
    ) {
      throw operatorError([
        refusal('UNKNOWN_CONVEX', 'No Convex CLI target is set.'),
      ])
    }
    checkOperatorNetwork({
      operation,
      kind: 'deploy',
      checkStellar: false,
      ...inputs,
    })
    throw operatorError([
      refusal(
        'LIVE_WINDOW_INVALID',
        `${LIVE_WINDOW_APPROVAL_ENV} is not set. This tool runs only in an approved maintenance window.`
      ),
    ])
  }

  const refusals: NetworkGuardRefusal[] = []
  if (facts.envFileHits.length > 0) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_IN_FILE',
        'A live window or restore approval is assigned in a dotenv file. Set approvals in the shell only.',
        ...facts.envFileHits.map((file) => maskedField('file', file))
      )
    )
  }
  if (
    facts.explicitEnvFile &&
    (args?.[0] === 'import' || env[LIVE_WINDOW_RESTORE_ENV])
  ) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_IN_FILE',
        'Restore approval requires a shell without an explicit dotenv file.'
      )
    )
  }
  if (facts.committedHits.length > 0) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_IN_FILE',
        'A committed file holds an approval value.',
        ...facts.committedHits.map((file) => maskedField('file', file))
      )
    )
  }

  const parsed = parseLiveWindowApproval(value)
  if ('refusal' in parsed) {
    throw operatorError([...refusals, parsed.refusal])
  }
  const { approval } = parsed
  refusals.push(...approvalRefusals(approval, facts))
  refusals.push(...credentialRefusals(approval, env))

  let request: LiveWindowRequest | null = null
  if (args) {
    const result = parseLiveWindowRequest(
      args,
      facts.checkoutRoot,
      files.exists
    )
    if ('refusals' in result) refusals.push(...result.refusals)
    else request = result.request
  }
  if (request?.operation === 'import' && request.file) {
    const restore = restoreRefusals(
      request.file,
      approval,
      env,
      files.sha256 ?? restoreArchiveDigest
    )
    refusals.push(...restore.refusals)
    if (restore.sha256) {
      request = {
        ...request,
        sha256: restore.sha256,
        restoreCounts: restore.counts,
        detail: `${request.detail} sha256:${restore.sha256}`,
      }
    }
  }

  // Control 1 and control 2 as for any deploy-kind run, with the Stellar
  // checks on, so mainnet values in the shell are refused here too.
  let guard: NetworkGuardResult | null = null
  try {
    guard = checkOperatorNetwork({
      operation,
      kind: 'deploy',
      ...convexInputs(env),
      ...stellarInputs(env),
      liveWindowDeployment: approval.deployment,
    })
  } catch (error) {
    if (!(error instanceof NetworkGuardError)) throw error
    refusals.push(...error.refusals)
  }
  if (
    guard &&
    (!guard.liveWindowApproved ||
      guard.convexDeployments.join(',') !== approval.deployment)
  ) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_OTHER_TARGET',
        'The only Convex target must be the approved deployment.'
      )
    )
  }
  if (refusals.length > 0 || !guard) {
    throw operatorError(refusals)
  }
  return { approval, request, guard }
}

// ---------------------------------------------------------------------------
// Warning and log
// ---------------------------------------------------------------------------

export function minutesLeft(approval: LiveWindowApproval, now: Date): number {
  return Math.max(
    0,
    Math.floor((approval.end.getTime() - now.getTime()) / 60_000)
  )
}

/** The warning printed before every window operation. */
export function liveWindowWarning(
  decision: LiveWindowDecision,
  now: Date
): string {
  const { approval, request } = decision
  return [
    '',
    '!!! LIVE DEPLOYMENT: APPROVED MAINTENANCE WINDOW !!!',
    `  Deployment: ${approval.deployment} (live)`,
    `  Commit:     ${approval.commit}`,
    `  Operation:  ${request?.detail ?? 'check'}`,
    `  Expires:    ${approval.end.toISOString()} (${minutesLeft(approval, now)} min left)`,
    '',
  ].join('\n')
}

export type LiveWindowLogEntry = {
  event:
    | 'check'
    | 'allowed'
    | 'refused'
    | 'built'
    | 'restore-scan'
    | 'finished'
    | 'dashboard'
    | 'takeover'
  operation: string
  deployment?: string
  deploymentVerification?: DeploymentVerification
  destinationCheck?: 'GIT_UNAVAILABLE'
  commit?: string
  windowEnd?: string
  codes?: string[]
  refusals?: RefusalDetails[]
  exitCode?: number | null
  withheldLines?: ConvexSummary['withheldLines']
  counts?: ConvexSummary['counts']
  restoreFields?: RestoreFieldCount[]
  errorClass?: ConvexSummary['errorClass']
  confirmationKind?: ConvexSummary['confirmationKind']
  artifact?: PrivateArtifact
  /** SHA-256 of the archive an export wrote or an import read. */
  sha256?: string
  /** The git tree the run's build was exported from and checked against. */
  tree?: string
  /** takeover: the holder of the lock this run replaced (scripts/lib/live-lock.ts). */
  replaced?: string
}

export function liveWindowLogPath(env: EnvLike, home = os.homedir()): string {
  const configured = env[LIVE_WINDOW_LOG_ENV]?.trim()
  return path.resolve(configured || path.join(home, LIVE_WINDOW_DEFAULT_LOG))
}

/** One JSON line. Built from named fields only, so no env value leaks in. */
export function formatLiveWindowLogLine(
  entry: LiveWindowLogEntry,
  now: Date
): string {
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
    windowEnd: entry.windowEnd ?? null,
    codes: entry.codes ?? [],
    ...(entry.refusals ? { refusals: entry.refusals } : {}),
    exitCode: entry.exitCode ?? null,
    ...(entry.withheldLines ? { withheldLines: entry.withheldLines } : {}),
    ...(entry.counts ? { counts: entry.counts } : {}),
    ...(entry.restoreFields ? { restoreFields: entry.restoreFields } : {}),
    ...(entry.errorClass ? { errorClass: entry.errorClass } : {}),
    ...(entry.confirmationKind
      ? { confirmationKind: entry.confirmationKind }
      : {}),
    ...(entry.artifact ? { artifact: entry.artifact } : {}),
    sha256: entry.sha256 ?? null,
    tree: entry.tree ?? null,
    replaced: entry.replaced ?? null,
  })}\n`
}

/**
 * Append to the local log. Refuses a log path inside the checkout (it would
 * be committed) and fails closed when the line cannot be written.
 */
export function appendLiveWindowLog(
  entry: LiveWindowLogEntry,
  env: EnvLike,
  checkoutRoot: string,
  now: Date = new Date()
): string {
  const file = liveWindowLogPath(env)
  const resolvedRoot = realpath(checkoutRoot)
  const resolvedDir = realpath(path.dirname(file))
  if (isInside(resolvedRoot, path.join(resolvedDir, path.basename(file)))) {
    throw operatorError([
      refusal(
        'LIVE_WINDOW_LOG',
        `${LIVE_WINDOW_LOG_ENV} points inside the repository. Use a path outside it.`,
        maskedField('path', file)
      ),
    ])
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.appendFileSync(file, formatLiveWindowLogLine(entry, now), {
      mode: 0o600,
    })
  } catch {
    throw operatorError([
      refusal(
        'LIVE_WINDOW_LOG',
        'Cannot write the window log.',
        maskedField('path', file)
      ),
    ])
  }
  return file
}

/** Every deployment URL in Convex CLI output. */
export function convexUrlsInOutput(output: string): string[] {
  return [
    ...new Set(
      [...output.matchAll(/https:\/\/([a-z0-9-]+)\.convex\.cloud/g)].map(
        (m) => m[1] as string
      )
    ),
  ]
}
