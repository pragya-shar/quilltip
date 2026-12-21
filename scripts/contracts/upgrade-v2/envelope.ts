/**
 * What the transaction of a step may hold: which ledger keys it reads, writes
 * and restores, and who authorizes it. The server proposes the footprint and
 * the authorization; the signer only sees an envelope that is exactly this.
 *
 * The tables follow from the contract's code (contracts/article-nft/src,
 * contracts/shared/src/roles.rs and the OpenZeppelin access control). The
 * rehearsal compares them with the envelopes that landed.
 */
import type { Transaction, xdr } from '@stellar/stellar-sdk'

import { codeKey, instanceKey, roleKeys } from './chain'
import { Refusal } from './errors'
import {
  installed,
  withMinter,
  type InstalledExpectation,
  type UpgradeExpectation as Expectation,
  type StepName,
} from './expect'

export const ATTESTER = 'attester'
export const UPGRADER = 'upgrader'
export const PAUSER = 'pauser'

/** Every ledger key of a step, in base64, by what the step does with it. */
export type Access = {
  /** Read-only. Among the written keys only while the call restores it. */
  reads: string[]
  /** Read-write. */
  writes: string[]
}

export function restoreKeys(e: InstalledExpectation) {
  const id = e.nftContractId
  return [PAUSER, UPGRADER].flatMap((role) => [
    roleKeys.has(id, role === PAUSER ? e.pauser : e.upgrader, role),
    roleKeys.member(id, role),
    roleKeys.count(id, role),
  ])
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
  const newCode = codeKey(expect.newWasmSha256)
  const upgradeTo = (hash: string): Access => ({
    reads: [
      ...code(running, hash),
      roleKeys.has(id, expect.upgrader, UPGRADER),
    ],
    writes: [instanceKey(id)],
  })
  switch (step) {
    case 'restore-roles':
      return { reads: [], writes: restoreKeys(installed(expect)) }
    case 'pause':
      return {
        reads: [
          ...code(running),
          roleKeys.has(id, installed(expect).pauser, PAUSER),
        ],
        writes: [instanceKey(id)],
      }
    case 'resume':
    case 'resume-abort':
    case 'resume-rollback':
      return { reads: code(running), writes: [instanceKey(id)] }
    case 'account':
      return undefined
    case 'upload':
      return { reads: [], writes: [newCode] }
    case 'extend':
      return { reads: [newCode], writes: [] }
    case 'extend-role':
      return {
        reads: [roleKeys.has(id, withMinter(expect).minter, ATTESTER)],
        writes: [],
      }
    case 'upgrade':
      return upgradeTo(expect.newWasmSha256)
    case 'rollback-code':
      return upgradeTo(expect.oldWasmSha256)
    case 'grant':
    case 'revoke':
      return {
        reads: [
          instanceKey(id),
          ...code(running),
          // Only the old code asks for the role that administers this one.
          ...(running === expect.oldWasmSha256
            ? [roleKeys.admin(id, ATTESTER)]
            : []),
        ],
        // The one holder comes or goes: each of these changes.
        writes: [
          roleKeys.has(id, withMinter(expect).minter, ATTESTER),
          roleKeys.count(id, ATTESTER),
          roleKeys.member(id, ATTESTER),
          roleKeys.existing(id),
        ],
      }
  }
}

export type Footprint = { readOnly: string[]; readWrite: string[] }

/** Keys that are not as the table of the step, each with what is wrong. */
export function footprintFaults(
  { readOnly, readWrite }: Footprint,
  { reads, writes }: Access,
  restored: string[]
): { key: string; fault: string }[] {
  const all = [...readOnly, ...readWrite]
  const table = [...reads, ...writes]
  return [
    ...all
      .filter((key) => !table.includes(key))
      .map((key) => ({ key, fault: 'is not a key of this step' })),
    ...readWrite
      .filter((key) => reads.includes(key) && !restored.includes(key))
      .map((key) => ({ key, fault: 'may only be read' })),
    ...readOnly
      .filter((key) => writes.includes(key))
      .map((key) => ({ key, fault: 'must be written' })),
    ...table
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
 * source account and nothing else, and the keys of the step. `archived` holds
 * the keys of the step that a read before the simulation found archived: the
 * call restores these and no other.
 */
export function checkEnvelope(
  tx: Transaction,
  planned: xdr.Operation,
  access: Access | undefined,
  archived: string[],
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
  const indexes =
    more.type === 'resourceExt' ? more.resourceExt.archivedSorobanEntries : []
  const restored = indexes.map((index) => readWrite[index] ?? '')
  // Before the footprint: a restore that is wrong has its own answer.
  const names = (list: string[]) =>
    list.map((key) => (key ? nameOf(key) : 'a key it does not name')).join(', ')
  const extra = restored.filter((key) => !archived.includes(key))
  if (extra.length > 0 || new Set(indexes).size !== indexes.length)
    throw new Refusal(
      'RESTORE',
      `the call would restore what is not an archived key of this step: ${names(extra)}`
    )
  if (restored.length > 0 && body.type !== 'invokeHostFunction')
    throw new Refusal('RESTORE', 'an extension restores nothing')
  // A separate RestoreFootprint operation names the entire set as writes.
  // It has no inline archive indices.
  if (
    body.type === 'restoreFootprint' &&
    (archived.length !== readWrite.length ||
      readWrite.some((key) => !archived.includes(key)))
  )
    throw new Refusal('RESTORE', 'the restore set changed')
  const left =
    body.type === 'restoreFootprint'
      ? []
      : archived.filter((key) => !restored.includes(key))
  if (left.length > 0)
    throw new Refusal(
      'RESTORE',
      `the call does not restore what is archived: ${names(left)}`
    )
  const faults = footprintFaults(
    { readOnly: keys(resources.footprint.readOnly), readWrite },
    access,
    restored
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
