/**
 * The report on all steps: what the chain holds, what each step would do, and
 * everything that stands in the way. It reads and simulates; it sends nothing
 * and needs no signer.
 */
import { Address, xdr } from '@stellar/stellar-sdk'

import { confirmNetwork } from '../deploy-v2/network'
import { accountKey, codeKey, instanceKey, roleKeys, type Entry } from './chain'
import { ATTESTER, PAUSER, UPGRADER, accessOf } from './envelope'
import { Refusal, type RefusalCode } from './errors'
import { STEPS, type StepName } from './expect'
import {
  build,
  checkBuilt,
  entryName,
  fundingFaults,
  open,
  openLog,
  readSequences,
  realDeps,
  settleOpen,
  signerAddress,
  spendable,
  tokensAtUpgrade,
  type Deps,
  type RunOptions,
} from './run'
import {
  STEP,
  isPaused,
  roleHolders,
  stateDifferences,
  type SignerRole,
  type StepContext,
} from './steps'

/**
 * `waits`: refused only because an earlier step has not run. `refused`: a
 * refusal that no earlier step explains.
 */
export type Row = { state: 'done' | 'due' | 'waits' | 'refused'; why?: string }

export type SimulatedStep = {
  step: StepName
  /** Why there was nothing to simulate. */
  skipped?: string
  call?: string[]
  /** The most the transaction could be charged now, in stroops. */
  bid?: string
  restores?: string[]
  /** The keys of the simulation and the keys the step may have, by name. */
  footprint?: { readOnly: string[]; readWrite: string[] }
  allowed?: Record<'reads' | 'writes' | 'optional' | 'restores', string[]>
  refused?: string
}

export type Report = {
  network: string
  ledger: number
  /** True when nothing stands in the way: `blockers` is empty. */
  ok: boolean
  blockers: string[]
  code: 'old' | 'new' | 'unknown' | 'none'
  /** Stored values that are not the expected ones. */
  differences: string[]
  paused: boolean
  steps: Record<StepName, Row>
  simulated: SimulatedStep[]
  /** Steps that landed without a proof. Their own rerun comes first. */
  unproven: StepName[]
  /** `chain` must equal `expected`: the start of the file plus the log. */
  sequences: { role: SignerRole; expected: string; chain: string | null }[]
  /** Every entry a step reads or writes, and the entries of the pauser. */
  lifetimes: {
    entry: string
    /** The last ledger it lives; 0 once evicted, null when there is none. */
    liveUntil: number | null
    remaining: number | null
    archives: string
    /** The steps that restore it when it is archived. */
    restoredBy: StepName[]
  }[]
  /** `needed`: the ceilings of the steps it signs, and what it hands out. */
  balances: {
    role: SignerRole
    stroops: string | null
    spendable: string | null
    needed: string
  }[]
}

/** Seconds between ledgers, for a date next to a ledger count. */
const LEDGER_SECONDS = { TESTNET: 5, LOCAL: 1 }

/** The refusals that only say an earlier step has not run yet. */
const WAITS: Partial<Record<StepName, [StepName, RefusalCode[]][]>> = {
  extend: [['upload', ['CODE_MISSING', 'CODE_ARCHIVED']]],
  upgrade: [['extend', ['CODE_SHORT']]],
  account: [['upgrade', ['CODE_NOT_NEW']]],
  grant: [
    ['upgrade', ['CODE_NOT_NEW']],
    ['account', ['MINTER_CONFLICT']],
  ],
  'extend-role': [
    ['upgrade', ['CODE_NOT_NEW']],
    ['account', ['MINTER_CONFLICT']],
    ['grant', ['ROLE_MISSING']],
  ],
}

async function refusalOr<T>(read: () => Promise<T>): Promise<T | Refusal> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof Refusal) return error
    throw error
  }
}

async function readSteps(c: StepContext): Promise<Record<StepName, Row>> {
  const rows = {} as Record<StepName, Row>
  const notYet = (step: StepName) => ['due', 'waits'].includes(rows[step].state)
  for (const name of STEPS) {
    const state = await refusalOr(() => STEP[name].state(c))
    if (!(state instanceof Refusal)) {
      rows[name] = { state }
      continue
    }
    const waits = (WAITS[name] ?? []).some(
      ([earlier, codes]) => codes.includes(state.code) && notYet(earlier)
    )
    rows[name] = { state: waits ? 'waits' : 'refused', why: state.message }
  }
  return rows
}

export async function report(options: {
  env: RunOptions['env']
  expect: unknown
  logPath: string
  wasm?: Uint8Array
  deps?: Deps
}): Promise<Report> {
  const { deps = realDeps } = options
  const opened = open({ ...options, deps, readOnce: true })
  const { net, expect, chain, wasm } = opened
  const { nftContractId: id, oldWasmSha256, newWasmSha256 } = expect
  const log = openLog(opened, options.logPath, deps)
  await confirmNetwork(net, deps.fetcher)
  await settleOpen(chain, log)
  const blockers: string[] = []

  // Every entry whose lifetime is shown, with the steps that restore it.
  const roleChange: StepName[] = ['grant', 'revoke']
  const restoredBy = new Map<string, StepName[]>([
    [instanceKey(id), []],
    [codeKey(oldWasmSha256), []],
    [codeKey(newWasmSha256), ['upload']],
    [roleKeys.existing(id), roleChange],
    [roleKeys.has(id, expect.upgrader, UPGRADER), ['upgrade', 'rollback-code']],
    [roleKeys.member(id, UPGRADER), []],
    [roleKeys.count(id, UPGRADER), []],
    [roleKeys.has(id, expect.minter, ATTESTER), roleChange],
    [roleKeys.member(id, ATTESTER), roleChange],
    [roleKeys.count(id, ATTESTER), roleChange],
    [roleKeys.admin(id, ATTESTER), []],
    [roleKeys.member(id, PAUSER), []],
    [roleKeys.count(id, PAUSER), []],
  ])
  // One request for them and the accounts: one ledger, and few requests.
  const accounts = [expect.deployer, expect.admin, expect.upgrader]
  await chain.entries([
    ...restoredBy.keys(),
    ...[...accounts, expect.minter].map(accountKey),
  ])

  const sequences = await readSequences(opened, log)
  for (const { role, expected, chain: now } of sequences)
    if (now !== expected)
      blockers.push(
        `the ${role} has the sequence number ${now ?? 'of no account'}, expected ${expected}`
      )
  const unproven = log.unproven()
  for (const step of unproven) blockers.push(`${step} landed and is not proven`)

  // ---- the contract

  const instance = await chain.instance(id)
  const running = instance?.wasmHash
  const code = !instance
    ? 'none'
    : running === oldWasmSha256
      ? 'old'
      : running === newWasmSha256
        ? 'new'
        : 'unknown'
  const differences = instance ? stateDifferences(instance, expect) : []
  if (!instance) blockers.push('the contract instance does not exist')
  if (code === 'unknown') blockers.push('the contract runs an unknown code')
  for (const name of differences) blockers.push(`not as expected: ${name}`)
  const live = async (key: string) =>
    ((await chain.entry(key))?.remaining ?? -1) >= 0
  if (instance && instance.entry.remaining < 0)
    blockers.push('the contract instance is archived')
  if (running && !(await live(codeKey(running))))
    blockers.push('the running code is archived or absent')

  const c: StepContext = {
    chain,
    expect,
    wasm,
    tokensAtUpgrade: tokensAtUpgrade(expect, log),
  }
  // In every phase: the way back needs the upgrader as much as the upgrade.
  const held = await refusalOr(() => roleHolders(c, UPGRADER, expect.upgrader))
  if (held instanceof Refusal)
    blockers.push(`the upgrader could not be checked: ${held.message}`)
  else if (held.index === null)
    blockers.push('the expected upgrader does not hold its role')

  const steps = await readSteps(c)
  for (const name of STEPS)
    if (steps[name].state === 'refused')
      blockers.push(`${name}: ${steps[name].why}`)
  if (code === 'old' && steps.revoke.state === 'due')
    blockers.push('the minter holds the role while the old code runs')

  // ---- each call, long before its step may run

  const simulated: SimulatedStep[] = []
  const touched = new Set<string>()
  const newCodeLive = await live(codeKey(newWasmSha256))
  // Until the new code is there, its two calls are shown with the old one.
  const early = { ...expect, newWasmSha256: oldWasmSha256 }
  for (const step of STEPS) {
    const { soroban, signer } = STEP[step]
    if (!soroban) continue
    const { state } = steps[step]
    const skipped =
      step === 'upload' && !wasm
        ? 'no Wasm file is given'
        : step === 'extend-role' && state === 'waits'
          ? 'the entry does not exist yet'
          : state === 'done'
            ? (STEP[step].nothing ?? 'the step is done')
            : undefined
    if (skipped) {
      simulated.push({ step, skipped })
      continue
    }
    const given =
      !newCodeLive && (step === 'extend' || step === 'upgrade') ? early : expect
    const planned = STEP[step].plan({ ...c, expect: given })
    const access = accessOf(step, given, running)!
    const names = (keys: string[]) => keys.map((key) => entryName(expect, key))
    const line: SimulatedStep = {
      step,
      call: planned.call,
      allowed: {
        reads: names(access.reads),
        writes: names(access.writes),
        optional: names(access.optional),
        restores: names(access.restores),
      },
    }
    simulated.push(line)
    const sequence = sequences.find(({ role }) => role === signer)!.expected
    const result = await refusalOr(async () => {
      const address = signerAddress(expect, signer)
      const built = await build(opened, planned, { address, sequence }, true)
      const { readOnly, readWrite } = built.footprint
      for (const key of [...readOnly, ...readWrite]) touched.add(key)
      line.bid = built.tx.fee
      line.restores = names(built.restores)
      line.footprint = {
        readOnly: names(readOnly),
        readWrite: names(readWrite),
      }
      checkBuilt(expect, built.tx, planned, access)
    })
    if (result instanceof Refusal) {
      line.refused = result.message
      blockers.push(`the call of ${step}: ${result.message}`)
    }
  }

  // ---- how long each entry lives

  const pauser = (await chain.entry(roleKeys.member(id, PAUSER)))?.data
  if (pauser?.type === 'contractData')
    restoredBy.set(
      roleKeys.has(
        id,
        Address.fromScVal(pauser.contractData.val).toString(),
        PAUSER
      ),
      []
    )
  // What a simulation names beyond these is shown too. An account has no
  // lifetime.
  for (const key of touched)
    if (
      !restoredBy.has(key) &&
      xdr.LedgerKey.fromXDR(key, 'base64').type !== 'account'
    )
      restoredBy.set(key, [])
  const keys = [...restoredBy.keys()]
  const { ledger, found } = await chain.entries(keys)
  const until = (entry: Entry | undefined) =>
    !entry
      ? 'no entry'
      : entry.remaining < 0
        ? 'archived'
        : new Date(
            deps.now() + entry.remaining * LEDGER_SECONDS[net.network] * 1000
          ).toISOString()

  // ---- what each account can pay

  const reserve = await chain.baseReserve()
  const minterIsThere = (await chain.account(expect.minter)) !== undefined
  if (!minterIsThere)
    blockers.push(
      ...fundingFaults(
        expect,
        sequences.find(({ role }) => role === 'deployer')!.account,
        reserve
      )
    )
  const balances = sequences.map(({ role, account }) => {
    const needed =
      role === 'deployer'
        ? BigInt(expect.fees.forward) +
          BigInt(minterIsThere ? 0 : expect.minterFunding)
        : STEPS.filter((name) => STEP[name].signer === role).reduce(
            (sum, name) => sum + BigInt(expect.fees.steps[name]),
            BigInt(0)
          )
    const left = account ? spendable(account, reserve) : null
    if (
      left !== null &&
      left < needed &&
      (role !== 'deployer' || minterIsThere)
    )
      blockers.push(`the ${role} can spend ${left} stroops of ${needed}`)
    return {
      role,
      stroops: account ? String(account.balance) : null,
      spendable: left === null ? null : String(left),
      needed: String(needed),
    }
  })

  return {
    network: net.network,
    ledger,
    ok: blockers.length === 0,
    blockers,
    code,
    differences,
    paused: instance !== undefined && isPaused(instance) !== false,
    steps,
    simulated,
    unproven,
    sequences: sequences.map((line) => ({
      role: line.role,
      expected: String(line.expected),
      chain: line.chain === null ? null : String(line.chain),
    })),
    lifetimes: keys.map((key, index) => ({
      entry: entryName(expect, key),
      liveUntil: found[index]?.liveUntil ?? null,
      remaining: found[index]?.remaining ?? null,
      archives: until(found[index]),
      restoredBy: restoredBy.get(key)!,
    })),
    balances,
  }
}
