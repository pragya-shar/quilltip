/**
 * What the transaction of a step may hold: which ledger keys it reads, writes
 * and restores, and who authorizes it. The server proposes the footprint and
 * the authorization; the signer only sees an envelope that is exactly this.
 *
 * The sets follow from the contract's code (contracts/article-nft/src,
 * contracts/shared/src/roles.rs and the OpenZeppelin access control). The
 * rehearsal compares them with the envelopes that landed.
 */
import type { Transaction, xdr } from '@stellar/stellar-sdk'

import { accountKey, codeKey, instanceKey, roleKeys } from './chain'
import { Refusal } from './errors'
import type { Expectation, StepName } from './expect'

export const ATTESTER = 'attester'
export const UPGRADER = 'upgrader'
export const PAUSER = 'pauser'

/** Ledger keys in base64. */
export type Access = {
  /** Must be there, and only be read. */
  reads: string[]
  /** Must be there, read or written. */
  writes: string[]
  /** May be there. */
  optional: string[]
  /** May be restored by the transaction. */
  restores: string[]
}

/** `running`: the code the contract runs now, if there is one. */
export function accessOf(
  step: StepName,
  expect: Expectation,
  running: string | undefined
): Access | undefined {
  const id = expect.nftContractId
  const code = (...hashes: (string | undefined)[]) =>
    [...new Set(hashes)].flatMap((hash) => (hash ? [codeKey(hash)] : []))
  const only = (part: Partial<Access>): Access => ({
    reads: [],
    writes: [],
    optional: [],
    restores: [],
    ...part,
  })
  const newCode = codeKey(expect.newWasmSha256)
  const upgradeTo = (hash: string) => {
    const role = roleKeys.has(id, expect.upgrader, UPGRADER)
    return only({
      reads: code(running, hash),
      // Read, and among the written keys when it is restored.
      writes: [instanceKey(id), role],
      optional: [accountKey(expect.upgrader)],
      restores: [role],
    })
  }
  switch (step) {
    case 'account':
      return undefined
    case 'upload':
      return only({ writes: [newCode], restores: [newCode] })
    case 'extend':
      return only({ reads: [newCode] })
    case 'extend-role':
      return only({ reads: [roleKeys.has(id, expect.minter, ATTESTER)] })
    case 'upgrade':
      return upgradeTo(expect.newWasmSha256)
    case 'rollback-code':
      return upgradeTo(expect.oldWasmSha256)
    case 'grant':
    case 'revoke': {
      const role = [
        roleKeys.has(id, expect.minter, ATTESTER),
        roleKeys.count(id, ATTESTER),
        roleKeys.member(id, ATTESTER),
        roleKeys.existing(id),
      ]
      return only({
        reads: [
          instanceKey(id),
          ...code(running),
          // Only the old code asks for the role that administers this one.
          ...(running === expect.oldWasmSha256
            ? [roleKeys.admin(id, ATTESTER)]
            : []),
        ],
        writes: role,
        optional: [accountKey(expect.admin)],
        restores: role,
      })
    }
  }
}

export type Footprint = { readOnly: string[]; readWrite: string[] }

/** Keys that differ from the set of the step, each with what is wrong. */
export function footprintFaults(
  { readOnly, readWrite }: Footprint,
  access: Access
): { key: string; fault: string }[] {
  const all = [...readOnly, ...readWrite]
  const { reads, writes, optional } = access
  return [
    ...all
      .filter((key) => ![...reads, ...writes, ...optional].includes(key))
      .map((key) => ({ key, fault: 'is not a key of this step' })),
    ...readWrite
      .filter((key) => reads.includes(key))
      .map((key) => ({ key, fault: 'may only be read' })),
    ...[...reads, ...writes]
      .filter((key) => !all.includes(key))
      .map((key) => ({ key, fault: 'is missing' })),
    ...all
      .filter((key, index) => all.indexOf(key) !== index)
      .map((key) => ({ key, fault: 'is there twice' })),
  ]
}

/**
 * Refuses an assembled transaction that is not the planned one: one operation
 * without a source of its own, the planned call, its authorization by the
 * source account and nothing else, and the keys of the step.
 */
export function checkEnvelope(
  tx: Transaction,
  planned: xdr.Operation,
  access: Access | undefined,
  nameOf: (key: string) => string
): void {
  const envelope = tx.toEnvelope()
  if (envelope.type !== 'envelopeTypeTx') throw new Error('not reached')
  const { operations, ext } = envelope.v1.tx
  const operation = operations[0]
  if (operations.length !== 1 || !operation || operation.sourceAccount)
    throw new Refusal('CALL', 'the transaction is not the one planned call')
  const { body } = operation
  const wanted = planned.body
  if (
    body.type === 'invokeHostFunction' &&
    wanted.type === 'invokeHostFunction'
  ) {
    const { hostFunction, auth } = body.invokeHostFunctionOp
    const call = hostFunction.toXDR('base64')
    if (call !== wanted.invokeHostFunctionOp.hostFunction.toXDR('base64'))
      throw new Refusal('CALL', 'the transaction is not the one planned call')
    checkAuthorization(hostFunction, auth)
  } else if (body.toXDR('base64') !== wanted.toXDR('base64')) {
    throw new Refusal('CALL', 'the transaction is not the one planned call')
  }

  if (!access) {
    if (ext.type !== 'v0')
      throw new Refusal('FOOTPRINT', 'this operation has no footprint')
    return
  }
  if (ext.type !== 'sorobanData')
    throw new Refusal('FOOTPRINT', 'the transaction has no footprint')
  const { resources, ext: more } = ext.sorobanData
  const keys = (list: xdr.LedgerKey[]) => list.map((key) => key.toXDR('base64'))
  const readWrite = keys(resources.footprint.readWrite)
  // Before the footprint: a key that may not be restored has its own answer.
  if (more.type === 'resourceExt') {
    const indexes = more.resourceExt.archivedSorobanEntries
    const foreign = indexes
      .map((index) => readWrite[index])
      .filter((key) => key === undefined || !access.restores.includes(key))
    if (foreign.length > 0 || new Set(indexes).size !== indexes.length)
      throw new Refusal(
        'RESTORE',
        `the call would restore ${foreign.map((key) => (key ? nameOf(key) : 'a key it does not name')).join(', ')}`
      )
  }
  const faults = footprintFaults(
    { readOnly: keys(resources.footprint.readOnly), readWrite },
    access
  )
  if (faults.length > 0)
    throw new Refusal(
      'FOOTPRINT',
      faults.map(({ key, fault }) => `${nameOf(key)} ${fault}`).join('; ')
    )
}

function checkAuthorization(
  call: xdr.HostFunction,
  auth: xdr.SorobanAuthorizationEntry[]
): void {
  const refuse = () =>
    new Refusal(
      'AUTHORIZATION',
      'the call is not authorized by its source account alone'
    )
  if (call.type !== 'hostFunctionTypeInvokeContract') {
    if (auth.length > 0) throw refuse()
    return
  }
  const [entry, ...more] = auth
  if (
    !entry ||
    more.length > 0 ||
    entry.credentials.type !== 'sorobanCredentialsSourceAccount'
  )
    throw refuse()
  const { function: root, subInvocations } = entry.rootInvocation
  if (
    subInvocations.length > 0 ||
    root.type !== 'sorobanAuthorizedFunctionTypeContractFn' ||
    root.contractFn.toXDR('base64') !== call.invokeContract.toXDR('base64')
  )
    throw refuse()
}
