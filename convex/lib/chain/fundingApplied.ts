import { StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk'
import type { Doc } from '../../_generated/dataModel'
import { isHexOfLength } from './ids'

export const FUNDING_APPLIED = 'funding_applied'

/** Before conversion to JS loses integer widths, bytes and duplicate map keys. */
export function fundingWireShape(topics: xdr.ScVal[], value: xdr.ScVal) {
  if (
    topics.length !== 3 ||
    topics[0]?.type !== 'scvSymbol' ||
    topics[1]?.type !== 'scvAddress' ||
    topics[2]?.type !== 'scvBytes' ||
    value.type !== 'scvMap' ||
    !value.map ||
    (value.map.length !== 3 && value.map.length !== 4)
  )
    return false
  // Soroban maps order symbol keys lexicographically. Only sessions have key_id.
  const keys = ['amount', 'expected_unlock', 'last_valid']
  if (value.map.length === 4) keys.splice(2, 0, 'key_id')
  return value.map.every(
    ({ key, val }, index) =>
      key.type === 'scvSymbol' &&
      scValToNative(key) === keys[index] &&
      val.type === (index === 0 ? 'scvI128' : 'scvU32')
  )
}

const isU32 = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 0xffff_ffff

/** A stored companion receipt, never by itself proof of an applied deposit.
 * The caller must scope the transaction to the expected network, epoch and
 * Tab and match the actual deposit, cancellation and registration effects. */
export function fundingAppliedOf(
  doc: Pick<Doc<'chainEvents'>, 'type' | 'topics' | 'data' | 'ledger'>
) {
  const [name, reader, reference] = doc.topics as unknown[]
  const data: unknown = doc.data
  if (
    doc.type !== FUNDING_APPLIED ||
    name !== FUNDING_APPLIED ||
    doc.topics.length !== 3 ||
    typeof reader !== 'string' ||
    !(
      StrKey.isValidEd25519PublicKey(reader) || StrKey.isValidContract(reader)
    ) ||
    typeof reference !== 'string' ||
    !isHexOfLength(reference, 32) ||
    reference.slice(8) === '0'.repeat(56) ||
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data)
  )
    return null
  const {
    amount,
    expected_unlock: expectedUnlock,
    last_valid: lastValid,
    key_id: keyId,
  } = data as Record<string, unknown>
  const session = Object.prototype.hasOwnProperty.call(data, 'key_id')
  if (
    Object.keys(data).length !== (session ? 4 : 3) ||
    typeof amount !== 'string' ||
    !/^[1-9][0-9]{0,38}$/.test(amount) ||
    BigInt(amount) >= BigInt(1) << BigInt(127) ||
    !isU32(expectedUnlock) ||
    !isU32(doc.ledger) ||
    doc.ledger === 0 ||
    !isU32(lastValid) ||
    lastValid < doc.ledger ||
    lastValid - doc.ledger > 120 ||
    parseInt(reference.slice(0, 8), 16) !== lastValid ||
    (session && !isU32(keyId))
  )
    return null
  return {
    reader,
    reference,
    amount: BigInt(amount),
    expectedUnlock,
    lastValid,
    ...(isU32(keyId) ? { keyId } : {}),
  }
}
