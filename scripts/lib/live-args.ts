/**
 * Argument checks for the functions `scripts/live-read.ts` may run, and how
 * each checked value appears in the operator log.
 */
import { createHash } from 'crypto'

type HiddenArgument = '<address>' | '<cursor>' | '<id>' | '<page>'

type ArgumentForm = 'resume' | HiddenArgument
type Check = (value: unknown) => string | null

/** A validator and its explicit representation in operator logs. */
export type ArgCheck = Check & { readonly logForm: ArgumentForm }

function argument(check: Check, logForm: ArgumentForm): ArgCheck {
  return Object.assign(check, { logForm })
}

const isCursor = argument(
  (v) =>
    v === null || (typeof v === 'string' && /^[\x21-\x7e]{1,2048}$/.test(v))
      ? null
      : 'must be a page cursor or null',
  '<cursor>'
)

/**
 * Convex pagination options with exactly `numItems` (1 to `max`) and
 * `cursor` (a page cursor or null), nothing else: no `maximumRowsRead`,
 * `endCursor` or `id`.
 */
export function pageOptions(max: number): ArgCheck {
  const count = (n: unknown) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= max
      ? null
      : `must be an integer from 1 to ${max}`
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

/** A Convex document ID (lower-case letters and digits). */
export const isDocumentId = argument(
  (v) =>
    typeof v === 'string' && /^[a-z0-9]{16,64}$/.test(v)
      ? null
      : 'must be a document ID',
  '<id>'
)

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
    case 'resume':
      return resumeLabel(value)
    case '<address>':
    case '<cursor>':
    case '<id>':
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
