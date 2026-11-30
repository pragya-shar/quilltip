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
  assertTestnetOnly,
  parseConvexDeploymentRef,
  type NetworkGuardRefusal,
  type NetworkGuardResult,
} from '../../convex/lib/networkGuard'
import { TESTNET_PASSPHRASE } from '../../convex/lib/stellarNetwork'
import { SYSTEM_BIN_DIRS, systemBinary } from './live-window-build'
import {
  assertScriptConvexDeployAllowed,
  convexInputs,
  stellarInputs,
} from './network-guard'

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
export const LIVE_WINDOW_RESTORE_FORMAT = '<deployment>@sha256:<64 hex digits>'
const RESTORE_PATTERN = /^([a-z0-9]+(?:-[a-z0-9]+)*)@sha256:([0-9a-f]{64})$/

/** SHA-256 of a file, read in chunks. */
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

/**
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

function refusal(
  code: NetworkGuardRefusal['code'],
  message: string
): NetworkGuardRefusal {
  return { code, message }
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
    `${LIVE_WINDOW_APPROVAL_ENV} is not in the format ${LIVE_WINDOW_FORMAT} (at most ${LIVE_WINDOW_MAX_HOURS} hours).`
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

/** One argument check: null when the value is allowed, else the reason. */
/**
 * The text a log line shows in place of an open value. Fixed words: no
 * length, shape or part of the value.
 */
export type Placeholder =
  | '<id>'
  | '<address>'
  | '<note>'
  | '<cursor>'
  | '<page>'
  | '<events>'
  | '<number>'

/**
 * How an argument appears in the request detail (run log, warning, check
 * output). `value` only for a closed check: true or false, a fixed choice
 * list, or an integer with a small range. `chain-number` for a public chain
 * number (ledgerNumber); it is logged too. Every other check is open and
 * shows its placeholder.
 */
export type LogForm =
  | { readonly kind: 'value' }
  | { readonly kind: 'chain-number' }
  | { readonly kind: 'placeholder'; readonly text: Placeholder }

/**
 * One argument check: null when the value is allowed, else the reason. The
 * log form is part of the type, so a check without one does not compile.
 */
export type ArgCheck = ((value: unknown) => string | null) & {
  readonly logForm: LogForm
}

type Check = (value: unknown) => string | null

/** Only the closed constructors below call this. */
function closed(check: Check): ArgCheck {
  return Object.assign(check, { logForm: { kind: 'value' } as const })
}

function open(check: Check, text: Placeholder): ArgCheck {
  return Object.assign(check, {
    logForm: { kind: 'placeholder', text } as const,
  })
}

/** Largest choice list and integer range a log line may show as a value. */
const MAX_LOGGED_CHOICES = 16
const MAX_LOGGED_RANGE = 1000

type FunctionShape = {
  /** Arguments the function may take, each with a value check. */
  args: Readonly<Record<string, ArgCheck>>
  /** Arguments that must be present. */
  required?: readonly string[]
  /** Extra rule across arguments, for example a note with every apply. */
  rule?: (args: Readonly<Record<string, unknown>>) => string | null
}

const isBoolean: ArgCheck = closed((v) =>
  typeof v === 'boolean' ? null : 'must be true or false'
)

const isCursor: ArgCheck = open(
  (v) =>
    v === null || (typeof v === 'string' && /^[\x21-\x7e]{1,2048}$/.test(v))
      ? null
      : 'must be a page cursor or null',
  '<cursor>'
)

/** A fixed choice list: closed, so the chosen value is logged. */
export function oneOf(...values: readonly string[]): ArgCheck {
  if (values.length < 1 || values.length > MAX_LOGGED_CHOICES) {
    throw new Error(`oneOf takes 1 to ${MAX_LOGGED_CHOICES} values.`)
  }
  return closed((v) =>
    typeof v === 'string' && values.includes(v)
      ? null
      : `must be one of ${values.join(', ')}`
  )
}

/**
 * An integer. Logged as a value only when its range is at most
 * MAX_LOGGED_RANGE wide, too small to carry an identifier. The integer
 * arguments today: `limit` of chain/indexer:redispatch (1 to 500) and of
 * earningsTotalsBackfill:dryRun (1 to 50), logged. `fromLedger` of
 * chain/indexer:replayFrom is a ledger number (ledgerNumber), not this rule.
 */
export function integer(min: number, max: number): ArgCheck {
  const check: Check = (v) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
      ? null
      : `must be an integer from ${min} to ${max}`
  return max - min < MAX_LOGGED_RANGE ? closed(check) : open(check, '<number>')
}

/**
 * A Stellar ledger sequence number (1 to 2^32 - 1), logged as is. A ledger
 * number is public chain data: it names a point in the chain's history, not
 * a person, and the log must say where a replay started. Used only by
 * `fromLedger` of chain/indexer:replayFrom; a test pins that list. Other
 * integers keep the range rule of integer().
 */
function ledgerNumber(): ArgCheck {
  const check = integer(1, 2 ** 32 - 1)
  return Object.assign((v: unknown) => check(v), {
    logForm: { kind: 'chain-number' } as const,
  })
}

/** A Convex document ID (lower-case letters and digits). */
const isDocumentId: ArgCheck = open(
  (v) =>
    typeof v === 'string' && /^[a-z0-9]{16,64}$/.test(v)
      ? null
      : 'must be a document ID',
  '<id>'
)

/**
 * An email address: printable ASCII without spaces, one "@" between a
 * local part and a domain with a dot, at most 254 characters. Only
 * testAccounts:setTestAccount takes one; the refusal never echoes it.
 */
const isEmailAddress: ArgCheck = open(
  (v) =>
    typeof v === 'string' &&
    v.length <= 254 &&
    /^[\x21-\x3f\x41-\x7e]+@[\x21-\x2d\x2f-\x3f\x41-\x7e]+(\.[\x21-\x2d\x2f-\x3f\x41-\x7e]+)+$/.test(
      v
    )
      ? null
      : 'must be an email address',
  '<address>'
)

/**
 * Convex pagination options with exactly `numItems` (1 to `max`) and
 * `cursor` (a page cursor or null), nothing else: no `maximumRowsRead`,
 * `endCursor` or `id`.
 */
export function pageOptions(max: number): ArgCheck {
  const count = integer(1, max)
  return open((v) => {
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

export const isNote: ArgCheck = open(
  (v) =>
    typeof v === 'string' && /^[\x20-\x7e]{1,500}$/.test(v)
      ? null
      : 'must be a printable note of up to 500 characters',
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
 * True for a Stellar strkey of one kind: 56 base32 characters that decode
 * to that kind's version byte, 32 key bytes and a matching CRC16 checksum
 * (SEP-23). Decoded here, so the guard loads no package code.
 */
function isStellarStrkey(
  value: string,
  prefix: 'G' | 'C',
  versionByte: number
): boolean {
  if (value[0] !== prefix || !/^[A-Z2-7]{56}$/.test(value)) return false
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
  if (bytes[0] !== versionByte) return false
  const body = Uint8Array.from(bytes.slice(0, 33))
  const checksum = (bytes[33] as number) | ((bytes[34] as number) << 8)
  return crc16Xmodem(body) === checksum
}

/** A Stellar account address (`G…`, version byte 6 << 3). */
export function isStellarAccountAddress(value: string): boolean {
  return isStellarStrkey(value, 'G', 6 << 3)
}

/** A Stellar contract address (`C…`, version byte 2 << 3). */
export function isStellarContractId(value: string): boolean {
  return isStellarStrkey(value, 'C', 2 << 3)
}

/**
 * A Stellar account address. Muxed (`M…`), contract (`C…`) and secret
 * (`S…`) keys, lower case and a wrong checksum are refused.
 */
export const isAccountAddress: ArgCheck = open(
  (v) =>
    typeof v === 'string' && isStellarAccountAddress(v)
      ? null
      : 'must be a Stellar account address (G…)',
  '<address>'
)

/** Exactly `true`: an apply that must be asked for in so many words. */
const isTrue: ArgCheck = closed((v) => (v === true ? null : 'must be true'))

const isEventList: ArgCheck = open(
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
    args: { fromLedger: ledgerNumber(), gapBackfilled: isBoolean },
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
  // QA: set the server-side test flag on one account, by user ID or by
  // address. Setting only: the flag must be literally true, so this tool
  // cannot clear it.
  'testAccounts:setTestAccount': {
    args: {
      userId: isDocumentId,
      email: isEmailAddress,
      isTestAccount: isTrue,
    },
    required: ['isTestAccount'],
    rule: (a) =>
      (a.userId === undefined) === (a.email === undefined)
        ? 'needs exactly one of userId and email'
        : null,
  },
}

/** Internal backfills, maintenance and check functions the cutover runs. */
export const LIVE_WINDOW_FUNCTIONS: readonly string[] = Object.keys(
  LIVE_WINDOW_FUNCTION_SHAPES
)

/**
 * Log-safe form of checked arguments: the keys in the order of the shape,
 * with the value of a closed check and the placeholder of an open one.
 * Call it only after the arguments passed their checks.
 */
export function logSafeArgs(
  shape: Readonly<Record<string, ArgCheck>>,
  args: Readonly<Record<string, unknown>>
): string {
  const shown: Record<string, unknown> = {}
  for (const [name, check] of Object.entries(shape)) {
    if (!Object.hasOwn(args, name)) continue
    shown[name] = loggedArg(check.logForm, args[name])
  }
  return JSON.stringify(shown)
}

/** What a log line shows for a form unknown at run time: never the value. */
export const UNKNOWN_FORM_PLACEHOLDER = '<hidden>'

/**
 * One argument as a log line shows it. Every form is listed; a new form
 * fails to compile here until it is added, and at run time an unknown form
 * shows UNKNOWN_FORM_PLACEHOLDER, never the value.
 */
function loggedArg(form: LogForm, value: unknown): unknown {
  switch (form.kind) {
    case 'value':
    case 'chain-number':
      return value
    case 'placeholder':
      return form.text
    default: {
      const unknownForm: never = form
      void unknownForm
      return UNKNOWN_FORM_PLACEHOLDER
    }
  }
}

/**
 * The request detail of env-set: the value for `value`, the value in its
 * strict shape for a public kind (else the name), the name for `name`.
 * Every env log form is listed; a new form fails to compile here, and at
 * run time an unknown form logs the name only, never the value.
 */
export function envSetDetail(
  variable: string,
  value: string,
  form: EnvCheck['logForm']
): string {
  const withValue = `env-set ${variable}=${value}`
  const nameOnly = `env-set ${variable}`
  // The kinds below log the value only in its strict shape, exactly as
  // checked; anything else the check accepts logs the name only.
  switch (form) {
    case 'value':
      return withValue
    case 'ledger-number':
    case 'amount-limit':
      return CANONICAL_INTEGER.test(value) ? withValue : nameOnly
    case 'contract-id':
      return isStellarContractId(value) ? withValue : nameOnly
    case 'epoch':
      return EPOCH.test(value) ? withValue : nameOnly
    case 'name':
      return nameOnly
    default: {
      const unknownForm: never = form
      void unknownForm
      return `env-set ${variable}`
    }
  }
}

/**
 * Check JSON arguments against a function's shape. Returns the reason for a
 * refusal, without echoing any value.
 */
export function functionArgsRefusal(
  fn: string,
  args: Readonly<Record<string, unknown>>
): string | null {
  // Own keys only, as for env-set (#928).
  const shape = Object.hasOwn(LIVE_WINDOW_FUNCTION_SHAPES, fn)
    ? LIVE_WINDOW_FUNCTION_SHAPES[fn]
    : undefined
  if (!shape) return 'that function is not allowed'
  for (const name of Object.keys(args)) {
    const check = Object.hasOwn(shape.args, name) ? shape.args[name] : undefined
    if (!check) {
      // The name is not echoed: an unknown key can itself be a value.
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
    assertTestnetOnly({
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

/**
 * A Stellar contract address with a matching strkey checksum
 * (`isStellarContractId`). The reason never contains the value (#877).
 */
function contractId(value: string): string | null {
  return isStellarContractId(value)
    ? null
    : 'must be a contract address (C…) with a valid checksum'
}

/**
 * A variable check and how its value appears in the request detail. The
 * type requires the form, so a new variable cannot be listed without one.
 * - `value`: the check accepts a fixed set (a switch, one exact value).
 * - `ledger-number`, `amount-limit`, `contract-id`, `epoch`: public chain
 *   data or a money limit, logged only in its strict shape (envSetDetail).
 * - `name`: everything else, including anything personal or secret.
 */
export type EnvCheck = ((value: string) => string | null) & {
  readonly logForm:
    | 'value'
    | 'ledger-number'
    | 'amount-limit'
    | 'contract-id'
    | 'epoch'
    | 'name'
}

/** Canonical decimal: no sign, no leading zero, no space, no exponent. */
const CANONICAL_INTEGER = /^[1-9]\d{0,18}$/
const EPOCH = /^testnet-[a-z0-9-]{1,40}$/

/** A public value of one kind; the check that accepts it is unchanged. */
function envPublic(
  check: (value: string) => string | null,
  logForm: 'ledger-number' | 'amount-limit' | 'contract-id' | 'epoch'
): EnvCheck {
  return Object.assign((v: string) => check(v), { logForm })
}

/** true or false: the value is logged (`env-set SETTLEMENT_ENABLED=true`). */
function envSwitch(): EnvCheck {
  return Object.assign(matches(BOOLEAN, 'must be true or false'), {
    logForm: 'value' as const,
  })
}

/** Exactly one accepted value, which is public: logged. */
function envExactly(expected: string): EnvCheck {
  return Object.assign(
    (v: string) => (v === expected ? null : `must be "${expected}"`),
    { logForm: 'value' as const }
  )
}

/** Any other accepted value: the name only. */
function envOpen(check: (value: string) => string | null): EnvCheck {
  return Object.assign((v: string) => check(v), { logForm: 'name' as const })
}

/**
 * Non-secret variables of runbook section 3.1 that the window may set, with a
 * check of each value. Secrets (TAB_ACCEPTOR_SECRET, TAB_SETTLER_SECRET,
 * ARWEAVE_WALLET_KEY) stay in the dashboard, and ARWEAVE_ENABLED is not
 * changed in the window. STELLAR_NETWORK (already TESTNET, checked only) and
 * HORIZON_URL (unchanged) are not set by the runbook, so they are not listed.
 */
export const LIVE_WINDOW_ENV_SET: Readonly<Record<string, EnvCheck>> = {
  NETWORK_PASSPHRASE: envExactly(TESTNET_PASSPHRASE),
  STELLAR_RPC_URL: envOpen(httpsTestnetUrl),
  CHAIN_V2_ENABLED: envSwitch(),
  CHAIN_V1_PREPARES_ENABLED: envSwitch(),
  SETTLEMENT_ENABLED: envSwitch(),
  CHAIN_EPOCH: envPublic(matches(EPOCH, 'must start with "testnet-"'), 'epoch'),
  // The full strkey check, checksum included (#877): a one-character paste
  // error is refused before anything is set or logged.
  CORE_CONTRACT_ID: envPublic(contractId, 'contract-id'),
  TAB_CONTRACT_ID: envPublic(contractId, 'contract-id'),
  NFT_CONTRACT_ID: envPublic(contractId, 'contract-id'),
  TOKEN_CONTRACT_ID: envPublic(contractId, 'contract-id'),
  INDEXER_START_LEDGER: envPublic(
    matches(POSITIVE_INTEGER, 'must be a ledger number'),
    'ledger-number'
  ),
  TAB_DAILY_LIMIT: envPublic(
    matches(POSITIVE_INTEGER, 'must be a positive integer'),
    'amount-limit'
  ),
  TAB_TIP_MAX: envPublic(
    matches(POSITIVE_INTEGER, 'must be a positive integer'),
    'amount-limit'
  ),
  OPS_USER_IDS: envOpen(
    matches(
      /^[a-z0-9]{1,64}(,[a-z0-9]{1,64}){0,49}$/,
      'must be comma-separated Convex user IDs'
    )
  ),
  EARNINGS_TOTALS_REBUILD_ENABLED: envSwitch(),
  INTERNAL_ACCOUNT_EMAIL_DOMAINS: envOpen(
    matches(
      /^[a-z0-9.-]{1,253}(,[a-z0-9.-]{1,253}){0,49}$/,
      'must be comma-separated lower-case domains'
    )
  ),
}

/** Variables the window may remove (runbook stage 3 rollback). */
export const LIVE_WINDOW_ENV_REMOVE: readonly string[] = [
  'CORE_CONTRACT_ID',
  'TAB_CONTRACT_ID',
  'NFT_CONTRACT_ID',
  'TOKEN_CONTRACT_ID',
  'INDEXER_START_LEDGER',
]

export type LiveWindowRequest = {
  operation: LiveWindowOperation
  /** Convex CLI arguments, or null for a dashboard step (pause, resume). */
  convexArgs: string[] | null
  /**
   * Log-safe description: the operation, a variable name or file base name,
   * and for convex-run the argument keys with closed values only
   * (logSafeArgs). No credential, path or open value.
   */
  detail: string
  /** export and import: the archive path. */
  file?: string
  /** import: the approved SHA-256 the archive matched. */
  sha256?: string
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
  const refuse = (message: string) => ({
    refusals: [refusal('LIVE_WINDOW_OPERATION', message)],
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
          // The base name only: the folder can name a person.
          detail: `${operation} ${path.basename(file)}`,
          file,
        },
      }
    }
    case 'env-set': {
      const bad = arity(2)
      if (bad) return bad
      const [variable, value] = rest as [string, string]
      // Own keys only: a name inherited from Object.prototype is not a
      // listed variable (#928).
      const check = Object.hasOwn(LIVE_WINDOW_ENV_SET, variable)
        ? LIVE_WINDOW_ENV_SET[variable]
        : undefined
      if (!check) {
        return refuse(
          `env-set is not allowed for "${listedVariableName('env-set', variable)}". Allowed: ${Object.keys(LIVE_WINDOW_ENV_SET).join(', ')}. Set secrets in the Convex dashboard.`
        )
      }
      const problem = check(value)
      if (problem) return refuse(`${variable} ${problem}.`)
      return {
        request: {
          operation,
          convexArgs: ['env', 'set', variable, value],
          // The value only for a closed check (a switch, one exact value).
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
          `env-remove is not allowed for "${listedVariableName('env-remove', variable)}". Allowed: ${LIVE_WINDOW_ENV_REMOVE.join(', ')}.`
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
          return refuse('convex-run args are not valid JSON.')
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return refuse('convex-run args must be a JSON object.')
        }
        argsJson = JSON.stringify(parsed)
      }
      const shapeRefusal = functionArgsRefusal(
        fn,
        JSON.parse(argsJson) as Record<string, unknown>
      )
      if (shapeRefusal) return refuse(`convex-run: ${shapeRefusal}.`)
      return {
        request: {
          operation,
          convexArgs: ['run', fn, argsJson],
          detail: `convex-run ${fn} ${logSafeArgs(
            LIVE_WINDOW_FUNCTION_SHAPES[fn]?.args ?? {},
            JSON.parse(argsJson) as Record<string, unknown>
          )}`,
        },
      }
    }
  }
}

/**
 * The variable name when it is one the operation lists, else `<variable>`:
 * text typed in the name position by mistake can be a value (#931), so it is
 * never shown, in a refusal or in the run log.
 */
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
  /** Tracked files that contain the approval value or assign one. */
  committedHits: string[]
}

const ASSIGNMENT = new RegExp(
  `^\\s*(export\\s+)?${LIVE_WINDOW_APPROVAL_ENV}\\s*[=:]`,
  'm'
)
/** A committed assignment with a real-looking value (not a placeholder). */
const COMMITTED_ASSIGNMENT = `${LIVE_WINDOW_APPROVAL_ENV}=["']?[a-z0-9-]+@[0-9a-f]{40}`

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

/** `.env*` files in `dirs` that assign the approval variable. */
export function envFilesAssigningApproval(dirs: readonly string[]): string[] {
  const hits: string[] = []
  for (const dir of new Set(dirs.map(realpath))) {
    let names: string[] = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names.filter((n) => n.startsWith('.env')).sort()) {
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
  const value = env[LIVE_WINDOW_APPROVAL_ENV]
  const committedHits = new Set<string>()
  const grep = (args: string[]) =>
    (git(checkoutRoot, ['grep', '-l', '-I', ...args]) ?? '')
      .split('\n')
      .filter(Boolean)
  if (value) grep(['-F', '-e', value]).forEach((f) => committedHits.add(f))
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
        `The approval names "${approval.deployment}", which is not a live deployment.`
      )
    )
  }
  const now = facts.now.getTime()
  if (now < approval.start.getTime()) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_NOT_STARTED',
        `The window starts at ${approval.start.toISOString()}.`
      )
    )
  }
  if (now >= approval.end.getTime()) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_EXPIRED',
        `The window ended at ${approval.end.toISOString()}.`
      )
    )
  }
  if (facts.head !== approval.commit) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_COMMIT',
        `The checkout is at ${facts.head ?? 'an unknown commit'}, not the approved release commit ${approval.commit}.`
      )
    )
  }
  if (facts.dirty !== false) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_DIRTY',
        facts.dirty === null
          ? 'The checkout state cannot be read.'
          : `The checkout has changes or untracked files${facts.dirtyPaths?.length ? ` (${facts.dirtyPaths.join(', ')})` : ''}. Use a clean checkout of the release commit.`
      )
    )
  }
  if (facts.cwdRoot !== facts.checkoutRoot) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_DIRTY',
        `Run the command from the release checkout (${facts.checkoutRoot}).`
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
    if (env[name]?.trim()) {
      refusals.push(
        refusal(
          'LIVE_WINDOW_OTHER_TARGET',
          `${name} is set. A window run selects the deployment with CONVEX_DEPLOY_KEY only; unset ${name}.`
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
        `CONVEX_DEPLOY_KEY is not set. Use a development deploy key for ${approval.deployment}.`
      )
    )
  } else if (key.includes('|')) {
    const ref = parseConvexDeploymentRef(key)
    if (ref.type !== 'dev' || ref.name !== approval.deployment) {
      // Print the type and name only, never the key.
      refusals.push(
        refusal(
          'LIVE_WINDOW_CREDENTIAL',
          `CONVEX_DEPLOY_KEY is a "${ref.type ?? 'unknown'}" key for "${ref.name}". The window needs a development deploy key for ${approval.deployment}.`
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
): { refusals: NetworkGuardRefusal[]; sha256?: string } {
  const value = env[LIVE_WINDOW_RESTORE_ENV]
  const refuse = (message: string) => ({
    refusals: [refusal('LIVE_WINDOW_RESTORE', message)],
  })
  if (!value) {
    return refuse(
      `import needs ${LIVE_WINDOW_RESTORE_ENV}=${LIVE_WINDOW_RESTORE_FORMAT} for the reviewed restore archive.`
    )
  }
  const match = RESTORE_PATTERN.exec(value)
  if (!match) {
    return refuse(
      `${LIVE_WINDOW_RESTORE_ENV} is not in the format ${LIVE_WINDOW_RESTORE_FORMAT}.`
    )
  }
  const [, deployment, expected] = match as unknown as [string, string, string]
  if (deployment !== approval.deployment) {
    return refuse(
      `${LIVE_WINDOW_RESTORE_ENV} names "${deployment}", not the window deployment ${approval.deployment}.`
    )
  }
  let actual: string
  try {
    actual = digestOf(file)
  } catch {
    return refuse('The restore archive cannot be read.')
  }
  if (actual !== expected) {
    return refuse(
      `The restore archive has SHA-256 ${actual}, not the approved ${expected}. Check that this is the reviewed file.`
    )
  }
  return { refusals: [], sha256: actual }
}

export function evaluateLiveWindow(
  args: readonly string[] | null,
  env: EnvLike,
  facts: LiveWindowFacts,
  files: LiveWindowFiles = {}
): LiveWindowDecision {
  const operation = `live window: ${describeLiveWindowArgs(args)}`
  const value = env[LIVE_WINDOW_APPROVAL_ENV]
  if (!value) {
    // No approval: the deploy guard refuses a live target exactly as before.
    assertScriptConvexDeployAllowed(operation, env)
    throw new NetworkGuardError(operation, [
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
        `${LIVE_WINDOW_APPROVAL_ENV} is assigned in ${facts.envFileHits.join(', ')}. Set it in the shell only and remove it from the file.`
      )
    )
  }
  if (facts.committedHits.length > 0) {
    refusals.push(
      refusal(
        'LIVE_WINDOW_IN_FILE',
        `A committed file holds an approval value: ${facts.committedHits.join(', ')}.`
      )
    )
  }

  const parsed = parseLiveWindowApproval(value)
  if ('refusal' in parsed) {
    throw new NetworkGuardError(operation, [...refusals, parsed.refusal])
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
      files.sha256 ?? sha256File
    )
    refusals.push(...restore.refusals)
    if (restore.sha256) {
      request = {
        ...request,
        sha256: restore.sha256,
        detail: `${request.detail} sha256:${restore.sha256}`,
      }
    }
  }

  // Control 1 and control 2 as for any deploy-kind run, with the Stellar
  // checks on, so mainnet values in the shell are refused here too.
  let guard: NetworkGuardResult | null = null
  try {
    guard = assertTestnetOnly({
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
        `The only Convex target must be ${approval.deployment}.`
      )
    )
  }
  if (refusals.length > 0 || !guard) {
    throw new NetworkGuardError(operation, refusals)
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
    | 'finished'
    | 'dashboard'
    | 'takeover'
  operation: string
  deployment?: string
  commit?: string
  windowEnd?: string
  codes?: string[]
  exitCode?: number | null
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
    commit: entry.commit ?? null,
    windowEnd: entry.windowEnd ?? null,
    codes: entry.codes ?? [],
    exitCode: entry.exitCode ?? null,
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
    throw new NetworkGuardError('live window log', [
      refusal(
        'LIVE_WINDOW_LOG',
        `${LIVE_WINDOW_LOG_ENV} points inside the repository. Use a path outside it.`
      ),
    ])
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.appendFileSync(file, formatLiveWindowLogLine(entry, now), {
      mode: 0o600,
    })
  } catch {
    throw new NetworkGuardError('live window log', [
      refusal('LIVE_WINDOW_LOG', `Cannot write the window log at ${file}.`),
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
