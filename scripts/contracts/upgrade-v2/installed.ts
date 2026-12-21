/** The installed upgrade is for one existing token and, locally, a second
 * app-minted token. The pinned contracts use the same storage on both paths. */
import { Address, xdr } from '@stellar/stellar-sdk'

import {
  accountKey,
  args,
  codeKey,
  digest,
  instanceKey,
  roleKeys,
  storedKey,
  tokenKeys,
  type ContractInstance,
} from './chain'
import { ATTESTER, PAUSER, UPGRADER, restoreKeys } from './envelope'
import { Refusal } from './errors'
import {
  INSTALLED_ROLES,
  installed,
  isResume,
  type InstalledExpectation,
  type StepName,
} from './expect'
import type { StepLog } from './log'
import {
  EXTENDED,
  ROLLBACK_MIN,
  stateDifferences,
  type StepContext,
} from './steps'

const vec = (...entries: xdr.ScVal[]) => xdr.ScVal.scvVec(entries)
const pauseKey = vec(args.symbol('Paused')).toXDR('base64')
// Reserve a ledger for every second of the 120-second envelope window.
// This is a safety margin, not an estimate of the current ledger cadence.
const SEND_MARGIN = 120

// Preserve unknown entries and types too. Only the contract's Paused field
// can change, and its required value follows from the journal.
export function storageDigest(instance: ContractInstance) {
  return digest(instance.storage.filter(([key]) => key !== pauseKey))
}

export function temporary(id: string, name: string, ...values: xdr.ScVal[]) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(id).toScAddress(),
      durability: (
        xdr.ContractDataDurability as unknown as {
          temporary: xdr.ContractDataDurability
        }
      ).temporary,
      key: vec(args.symbol(name), ...values),
    })
  ).toXDR('base64')
}

type Check = { label: string; value: xdr.ScVal | null; optional?: boolean }
export function inventory(e: InstalledExpectation) {
  const id = e.nftContractId
  const checks = new Map<string, Check>()
  function check(
    key: string,
    label: string,
    value: xdr.ScVal | null = null,
    optional = false
  ) {
    checks.set(key, { label, value, optional })
  }
  check(temporary(id, 'PendingAdmin'), 'pending admin')
  check(
    roleKeys.existing(id),
    'existing roles',
    vec(args.symbol(PAUSER), args.symbol(UPGRADER))
  )
  for (const role of [PAUSER, UPGRADER, ATTESTER])
    check(roleKeys.admin(id, role), 'role admin ' + role)
  for (const role of [PAUSER, UPGRADER] as const) {
    check(roleKeys.has(id, e[role], role), role + ' membership', args.u32(0))
    check(roleKeys.member(id, role), role + ' member 0', args.address(e[role]))
    check(roleKeys.count(id, role), role + ' count', args.u32(1))
  }
  // Revoking the last holder leaves an explicit zero in OpenZeppelin.
  check(roleKeys.count(id, ATTESTER), 'attester count', args.u32(0), true)
  check(roleKeys.member(id, ATTESTER), 'attester member 0')
  check(storedKey(id, 'DefaultRoyalty'), 'default royalty')
  const balances = new Map<string, number>()
  for (const [i, token] of e.tokens.entries()) {
    const n = args.u32(i)
    const article = args.bytes(token.article)
    check(tokenKeys.owner(id, i), 'owner ' + i, args.address(token.owner))
    check(tokenKeys.article(id, i), 'article ' + i, article)
    check(tokenKeys.minted(id, article), 'reverse article ' + i, n)
    check(temporary(id, 'Approval', n), 'approval ' + i)
    check(
      storedKey(id, 'TokenRoyalty', n),
      'royalty ' + i,
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: args.symbol('basis_points'),
          val: args.u32(1000),
        }),
        new xdr.ScMapEntry({
          key: args.symbol('receiver'),
          val: args.address(token.author),
        }),
      ])
    )
    if (!balances.has(token.author)) balances.set(token.author, 0)
    balances.set(token.owner, (balances.get(token.owner) ?? 0) + 1)
  }
  const accounts = new Set([
    ...INSTALLED_ROLES.map((role) => e[role]),
    ...balances.keys(),
  ])
  for (const account of accounts)
    check(roleKeys.has(id, account, ATTESTER), 'attester membership')
  for (const [account, balance] of balances) {
    check(
      storedKey(id, 'Balance', args.address(account)),
      'token balance',
      args.u32(balance)
    )
    for (const operator of accounts)
      check(
        temporary(
          id,
          'ApprovalForAll',
          args.address(account),
          args.address(operator)
        ),
        'operator approval'
      )
  }
  return checks
}

function refuse(reason: string): never {
  throw new Refusal('STATE_DIFFERS', reason)
}

/** A successful outcome is required. A no-op or a proof line by itself
 * cannot stand in for a journalled transition. */
export function installedStage(log: StepLog) {
  const restored = log.landed('restore-roles')?.ledger
  const paused = log.landed('pause')?.ledger
  const upgradeSent = log.dispatched('upgrade')
  const upgraded = log.landed('upgrade')?.ledger
  const rolledBack = log.landed('rollback-code')?.ledger
  const resumed = log.landed('resume')?.ledger
  const recovered = log.landed('resume-rollback')?.ledger
  const aborted = log.landed('resume-abort')?.ledger
  if (
    (paused && (!restored || paused <= restored)) ||
    (upgraded && (!paused || upgraded <= paused)) ||
    (rolledBack && (!upgraded || rolledBack <= upgraded)) ||
    (resumed && (!upgraded || rolledBack || resumed <= upgraded)) ||
    (recovered && (!rolledBack || recovered <= rolledBack)) ||
    (aborted && (!paused || upgradeSent || aborted <= paused))
  )
    throw new Refusal('LOG_ANCHOR', 'installed steps are out of order')
  return {
    restored,
    paused,
    upgradeSent,
    upgraded,
    rolledBack,
    finished: resumed ?? recovered ?? aborted,
  }
}

/** The explicit exit is never selected by the forward plan. */
export function resumeRoute(stage: ReturnType<typeof installedStage>) {
  if (!stage.paused) return undefined
  if (!stage.upgraded)
    return stage.upgradeSent || stage.finished ? undefined : 'resume-abort'
  return stage.rolledBack ? 'resume-rollback' : 'resume'
}

export function checkOrder(
  e: InstalledExpectation,
  log: StepLog,
  step: StepName
) {
  const stage = installedStage(log)
  const { restored, paused, upgraded, rolledBack, finished } = stage
  if (!log.lines.length && (step !== 'restore-roles' || e.previous))
    throw new Refusal('LOG_ANCHOR', 'the installed journal is missing')
  if (isResume(step)) {
    log.requireReviewedHistory()
    if (step !== resumeRoute(stage))
      throw new Refusal(
        'LOG_ANCHOR',
        'no matching pause, upgrade or rollback in this journal'
      )
  }
  if (finished && !isResume(step)) refuse('the run has ended')
  if (step === 'restore-roles') return
  if (!restored) refuse('restore the six role entries first')
  if (step === 'pause') return
  if (!paused) refuse('the journal has no pause')
  if (rolledBack && !['rollback-code', 'resume-rollback'].includes(step))
    refuse('the code was rolled back')
  if (step === 'rollback-code' && !upgraded)
    refuse('the journal has no upgrade')
}

/** One getLedgerEntries snapshot. Known-key checks are supplemented at
 * resume by the independent inventory, since RPC cannot enumerate operators. */
export async function installedWindow(
  c: StepContext,
  log: StepLog,
  step: StepName
) {
  const e = installed(c.expect)
  const id = e.nftContractId
  const { restored, paused, upgradeSent, upgraded, rolledBack, finished } =
    installedStage(log)
  const checks = inventory(e)
  const roleSet = new Set(restoreKeys(e))
  const chain = await c.chain.snapshot([
    instanceKey(id),
    codeKey(e.oldWasmSha256),
    codeKey(e.newWasmSha256),
    ...INSTALLED_ROLES.map((role) => accountKey(e[role])),
    ...checks.keys(),
  ])
  const instance = await chain.instance(id)
  if (!instance || instance.entry.remaining < 0)
    throw new Refusal('CONTRACT_MISSING', 'no live installed instance')
  const wanted = upgraded && !rolledBack ? e.newWasmSha256 : e.oldWasmSha256
  if (instance.wasmHash !== wanted)
    refuse('running hash differs from the journal')
  const differences = stateDifferences(
    instance,
    e,
    Boolean(paused && !finished)
  )
  if (differences.length || storageDigest(instance) !== e.storageSha256)
    refuse(
      'installed storage differs: ' + (differences.join(', ') || 'raw entries')
    )
  for (const role of INSTALLED_ROLES) {
    const account = await chain.account(e[role])
    if (!account?.onlyMasterSigns)
      throw new Refusal('SIGNER', 'signer policy differs for ' + role)
    const expected =
      BigInt(e.startSequences[role]) + BigInt(log.consumed(e[role]))
    if (account.sequence !== expected)
      throw new Refusal(
        account.sequence > expected ? 'UNKNOWN_SEND' : 'SEQUENCE',
        'sequence differs for ' + role
      )
  }
  const old = await chain.code(e.oldWasmSha256)
  // A pause can land just before a long interruption. Recording that fact
  // must remain possible even when it is too late to proceed with an upgrade.
  const provingPause =
    step === 'pause' &&
    paused &&
    !upgradeSent &&
    log.unproven().includes('pause')
  if (provingPause || step === 'resume-abort') {
    if (!old || old.remaining < 0)
      throw new Refusal('CODE_MISSING', step + ' requires live original code')
    if (!provingPause && !finished && old.remaining < SEND_MARGIN)
      throw new Refusal('CODE_SHORT', 'insufficient lifetime to send an abort')
  } else {
    const margin = step === 'pause' && !paused ? SEND_MARGIN : 0
    if (!old || old.remaining < ROLLBACK_MIN + margin)
      throw new Refusal('CODE_SHORT', 'insufficient rollback lifetime')
  }
  // A lost unused target cannot strand the old collection. This includes
  // proving a landed pause after an interruption, before the abort review.
  if (
    step !== 'resume-abort' &&
    !(step === 'pause' && paused && !upgradeSent)
  ) {
    const target = await chain.code(e.newWasmSha256)
    if (!target || target.remaining < 0)
      throw new Refusal('CODE_MISSING', 'no live target to reuse')
    if (step === 'upgrade' && !upgraded && target.remaining <= EXTENDED)
      throw new Refusal('CODE_SHORT', 'extend the target before activation')
  }
  for (const [key, { label, value, optional }] of checks) {
    const entry = await chain.entry(key)
    if (!entry && (optional || value === null)) continue
    if (
      !entry ||
      entry.data.type !== 'contractData' ||
      entry.data.contractData.val.toXDR('base64') !== value?.toXDR('base64')
    )
      refuse('unexpected ' + label)
    const archived = entry.remaining < 0
    if (archived !== (!restored && roleSet.has(key)))
      throw new Refusal('RESTORE', 'archive set changed at ' + label)
  }
  return { hash: instance.wasmHash, storage: instance.storage }
}
