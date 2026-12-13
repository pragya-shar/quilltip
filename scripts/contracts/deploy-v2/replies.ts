/**
 * The boundary for values that come from outside: replies of the RPC server
 * and output of the Stellar CLI. Both can hold any text, the RPC URL setting
 * included, so a value is stored, printed or put in an error only after it
 * fits the shape its call must answer with. One that does not fit is replaced
 * by a fixed word.
 */
import { StrKey } from '@stellar/stellar-sdk'

/** Stands for a value that does not fit its shape. */
export const UNEXPECTED = 'unexpected'

/** Stands for a value that was not read. */
export const UNREAD = 'unread'

/** A read that failed, with a reason in fixed words (never outside text). */
export class Unread {
  constructor(readonly reason: string) {}
}

/** The value to keep, rebuilt from what was checked; undefined: no fit. */
export type Shape = (value: unknown) => unknown

/** The only way from an outside value to one that can be kept or shown. */
export function fit(shape: Shape, value: unknown): unknown {
  if (value instanceof Unread) return `${UNREAD}: ${value.reason}`
  const kept = shape(value)
  return kept === undefined ? UNEXPECTED : kept
}

/** Exactly this text. Anything else, whatever it looks like, does not fit. */
export const exactly =
  (expected: string): Shape =>
  (value) =>
    value === expected ? expected : undefined

/** One of these words. */
const oneOf =
  (words: readonly string[]): Shape =>
  (value) =>
    words.find((word) => word === value)

export const bool: Shape = (value) =>
  typeof value === 'boolean' ? value : undefined

/** An integer from `min` to `max`, as a JSON number. */
export const integer =
  (min: number, max: number) =>
  (value: unknown): number | undefined =>
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
      ? value
      : undefined

const U32_MAX = 0xffff_ffff
export const u32 = integer(0, U32_MAX)

/** A ledger that closed: the first one is 1. */
export const closedLedger = integer(1, U32_MAX)

/** An `i128` as the CLI prints it: a decimal string of at most 39 digits. */
export const amount: Shape = (value) =>
  typeof value === 'string' && /^-?[0-9]{1,39}$/.test(value) ? value : undefined

/** A charged fee in stroops, as text. */
export const stroops: Shape = (value) =>
  typeof value === 'string' && /^[0-9]{1,19}$/.test(value) ? value : undefined

export const wasmHash: Shape = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : undefined

/** A transaction hash: the same 64 hex digits as a code hash. */
export const txHash = wasmHash

/** A whole transaction record, with no other field; undefined: no fit. */
export function txRecord(
  value: unknown
): { hash: string; ledger: number; feeCharged: string } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const given = value as Record<string, unknown>
  const hash = txHash(given.hash)
  const ledger = closedLedger(given.ledger)
  const feeCharged = stroops(given.feeCharged)
  if (hash === undefined || ledger === undefined || feeCharged === undefined)
    return undefined
  return { hash: hash as string, ledger, feeCharged: feeCharged as string }
}

/** A full commit hash. */
export const commitHash: Shape = (value) =>
  typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : undefined

/** An error code JSON-RPC reserves. A server can put any number there. */
export const rpcErrorCode = integer(-32768, -32000)

/** A public address with a valid checksum: an account or a contract. */
export const publicAddress: Shape = (value) =>
  typeof value === 'string' &&
  (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))
    ? value
    : undefined

/** A list of at most 16 items. An item that does not fit is replaced. */
export const listOf =
  (item: Shape): Shape =>
  (value) =>
    Array.isArray(value) && value.length <= 16
      ? value.map((entry) => fit(item, entry))
      : undefined

/** A list of these words, sorted: the contract gives them in any order. */
export const wordsOf =
  (words: readonly string[]): Shape =>
  (value) => {
    const list = listOf(oneOf(words))(value) as string[] | undefined
    return list?.sort()
  }

/** An object with exactly these fields. A field that does not fit is replaced. */
export const fieldsOf =
  (fields: Record<string, Shape>): Shape =>
  (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return undefined
    const names = Object.keys(fields)
    if (
      Object.keys(value).length !== names.length ||
      !names.every((name) => Object.hasOwn(value, name))
    )
      return undefined
    const given = value as Record<string, unknown>
    return Object.fromEntries(
      names.map((name) => [name, fit(fields[name]!, given[name])])
    )
  }
