/**
 * The report on all steps: what the chain holds, what each step would do, and
 * everything that stands in the way. It reads and simulates; it sends nothing
 * and needs no signer.
 */
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'

import { confirmNetwork } from '../deploy-v2/network'
import {
  Kept,
  accountKey,
  codeKey,
  instanceKey,
  roleKeys,
  tokenKeys,
  type Entry,
} from './chain'
import { ATTESTER, PAUSER, UPGRADER, accessOf, restoreKeys } from './envelope'
import { Refusal, type RefusalCode } from './errors'
import {
  FORWARD,
  accountFor,
  isResume,
  wayOf,
  SIGNER,
  stepCeiling,
  stepsFor,
  type CodeStep,
  type SignerRole,
  type StepName,
  type Way,
} from './expect'
import { StepLog } from './log'
import { installedStage, installedWindow, resumeRoute } from './installed'
import {
  archivedOf,
  build,
  checkBuilt,
  checkFee,
  checkFunding,
  deployerNeeds,
  entryName,
  gate,
  keptForWayBack,
  open,
  readSequences,
  realDeps,
  settleOpen,
  spendable,
  tokensAtUpgrade,
  type Deps,
  type RunOptions,
} from './run'
import {
  STEP,
  isPaused,
  minterExists,
  requireCodeWindow,
  requireUpgrader,
  stateDifferences,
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
  /** Why the numbers are not those of the real call. It counts for nothing. */
  estimate?: string
  call?: string[]
  /** The most the transaction could be charged now, in stroops. */
  bid?: string
  restores?: string[]
  /** The keys of the simulation and the keys the step may have, by name. */
  footprint?: { readOnly: string[]; readWrite: string[] }
  allowed?: Record<'reads' | 'writes', string[]>
  refused?: string
}

export type Report = {
  network: string
  ledger: number
  /** The oldest and the newest ledger of all reads. */
  readAt: { lowest: number; highest: number }
  /** Close time of the latest ledger, in UTC, as the time bounds use it. */
  ledgerClosedAt: string
  /**
   * True when nothing stands in the way: `blockers` is empty, and a dry run
   * of `next` would plan.
   */
  ok: boolean
  blockers: string[]
  /** What else to know. It stops nothing. */
  notes: string[]
  /** The first step forward that is not done; null when all are. */
  next: StepName | null
  code: 'old' | 'new' | 'unknown' | 'none'
  /** Stored values that are not the expected ones. */
  differences: string[]
  paused: boolean
  /** The role that administers the attester role, in words; null for none. */
  attesterAdmin: string | null
  steps: Rows
  simulated: SimulatedStep[]
  /** Steps that landed without a proof. Their own rerun comes first. */
  unproven: StepName[]
  /** `chain` must equal `expected`: the start of the file plus the log. */
  sequences: { role: SignerRole; expected: string; chain: string | null }[]
  /** For each way: its ceiling, and what is charged and left of it. */
  budgets: Record<
    Way,
    { ceiling: string; chargedBefore: string; charged: string; left: string }
  >
  /** Every entry a step reads or writes, and the entries of the pauser. */
  lifetimes: {
    entry: string
    /** The last ledger it lives; 0 once evicted, null when there is none. */
    liveUntil: number | null
    remaining: number | null
    archives: string
    /**
     * The steps that restore it when it is archived. The code that runs is not
     * followed here: it stands in the way while it is archived.
     */
    restoredBy: StepName[]
  }[]
  /**
   * `wayBack`: the part that a step forward must leave for the way back.
   * `needed`: that and the ceilings of its steps forward that are not done;
   * for the deployer, the rest of the forward ceiling and the funding.
   */
  balances: {
    role: SignerRole
    stroops: string | null
    spendable: string | null
    wayBack: string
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

type Rows = Record<CodeStep, Row> & Partial<Record<StepName, Row>>
async function readSteps(c: StepContext, log: StepLog): Promise<Rows> {
  const rows = {} as Rows
  const notYet = (step: StepName) =>
    ['due', 'waits'].includes(rows[step]!.state)
  const stage = c.expect.version === 3 ? installedStage(log) : undefined
  for (const name of stepsFor(c.expect)) {
    if (stage) {
      if (stage.finished || log.landed(name)) {
        rows[name] = { state: 'done' }
        continue
      }
      if (
        (!stage.restored && name !== 'restore-roles') ||
        (!stage.paused && !['restore-roles', 'pause'].includes(name)) ||
        (isResume(name) && name !== resumeRoute(stage)) ||
        (name === 'rollback-code' && !stage.upgraded)
      ) {
        rows[name] = { state: 'waits' }
        continue
      }
    }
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
  wasm?: Uint8Array
  deps?: Deps
}): Promise<Report> {
  const { deps = realDeps } = options
  const kept = new Kept()
  const opened = open({ ...options, deps, kept })
  const { net, expect, chain, wasm } = opened
  const { nftContractId: id, oldWasmSha256, newWasmSha256 } = expect
  const log = new StepLog(expect, deps.now)
  await confirmNetwork(net, deps.fetcher)
  await settleOpen(chain, log)
  const blockers: string[] = []

  // Every entry whose lifetime is shown, with the steps that restore it.
  const allowed = stepsFor(expect)
  const stage = expect.version === 3 ? installedStage(log) : undefined
  const forward: StepName[] = stage
    ? [
        'restore-roles',
        'pause',
        'upload',
        'extend',
        'upgrade',
        stage.rolledBack ? 'resume-rollback' : 'resume',
      ]
    : FORWARD.filter((name) => allowed.includes(name))
  const roleChange: StepName[] = expect.version === 1 ? ['grant', 'revoke'] : []
  const minter: [string, StepName[]][] =
    expect.version === 1
      ? [[roleKeys.has(id, expect.minter, ATTESTER), roleChange]]
      : []
  const restoredBy = new Map<string, StepName[]>([
    [instanceKey(id), []],
    [codeKey(oldWasmSha256), []],
    [codeKey(newWasmSha256), ['upload']],
    [roleKeys.existing(id), roleChange],
    [roleKeys.has(id, expect.upgrader, UPGRADER), ['upgrade', 'rollback-code']],
    [roleKeys.member(id, UPGRADER), []],
    [roleKeys.count(id, UPGRADER), []],
    ...minter,
    [roleKeys.member(id, ATTESTER), roleChange],
    [roleKeys.count(id, ATTESTER), roleChange],
    [roleKeys.admin(id, ATTESTER), []],
    [roleKeys.member(id, PAUSER), []],
    [roleKeys.count(id, PAUSER), []],
    // What the proofs read of the first collectible.
    [tokenKeys.owner(id, 0), []],
    [tokenKeys.article(id, 0), []],
  ])
  // One request for them and the accounts: one ledger, and few requests.
  const accounts = [expect.deployer, expect.admin, expect.upgrader]
  if (expect.version === 1) accounts.push(expect.minter)
  if (expect.version === 3) {
    accounts.push(expect.pauser)
    for (const key of restoreKeys(expect))
      restoredBy.set(key, ['restore-roles'])
    restoredBy.set(codeKey(newWasmSha256), [])
  }
  await chain.entries([...restoredBy.keys(), ...accounts.map(accountKey)])

  const sequences = await readSequences(opened, log)
  for (const { role, expected, chain: now } of sequences)
    if (now !== expected)
      blockers.push(
        `the ${role} has the sequence number ${now ?? 'of no account'}, expected ${expected}`
      )
  const unproven = log.unproven()
  for (const step of unproven) blockers.push(`${step} landed and is not proven`)

  for (const { role, account } of sequences)
    if (
      account &&
      (!account.masterSigns ||
        (expect.version === 3 && !account.onlyMasterSigns))
    )
      blockers.push(
        expect.version === 3
          ? 'SIGNER: signer policy differs for ' + role
          : `SIGNER: the key of the ${role} cannot sign alone`
      )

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
  const differences = instance
    ? stateDifferences(
        instance,
        expect,
        stage ? Boolean(stage.paused && !stage.finished) : expect.state.paused
      )
    : []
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
  /** Adds the refusal of a check to what stands in the way. */
  const check = async (what: string, run: () => unknown) => {
    const result = await refusalOr(async () => run())
    if (result instanceof Refusal) blockers.push(`${what}: ${result.message}`)
  }
  // Report every forward blocker even when recovery remains available.
  if (expect.version === 2)
    await check('code-only', () => requireCodeWindow(c, 'forward'))
  else if (expect.version === 3)
    await check('installed', () =>
      installedWindow(
        c,
        log,
        stage?.finished && !stage.upgraded ? 'resume-abort' : 'restore-roles'
      )
    )
  else await check('the upgrader', () => requireUpgrader(c))
  // And under the old code it needs the admin alone to hand out the role.
  const above = (await chain.entry(roleKeys.admin(id, ATTESTER)))?.data
  const attesterAdmin =
    above?.type === 'contractData'
      ? String(scValToNative(above.contractData.val))
      : null
  if (attesterAdmin !== null)
    blockers.push(
      `ROLE_ADMIN_SET: the role ${attesterAdmin} administers attester`
    )
  // `grant` runs the same check, which an earlier step can keep out of sight.
  const minterIsThere =
    expect.version === 1 && (await chain.account(expect.minter)) !== undefined
  if (minterIsThere && !log.provenSince('extend-role', 'revoke'))
    await check('the minter account', () => minterExists(c))

  const steps = await readSteps(c, log)
  for (const name of allowed)
    if (steps[name]!.state === 'refused')
      blockers.push(`${name}: ${steps[name]!.why}`)
  if (code === 'old' && steps.revoke?.state === 'due')
    blockers.push('the minter holds the role while the old code runs')

  // ---- the next step forward, as its own dry run sees it

  const next = forward.find((name) => steps[name]!.state !== 'done') ?? null
  if (next && isResume(next))
    blockers.push(
      'resume requires a fresh independent review and quiet statement in the step dry run'
    )
  if (next)
    await check(`the next step is ${next}`, () =>
      gate(opened, log, STEP[next], sequences, c)
    )

  // ---- each call, long before its step may run

  const simulated: SimulatedStep[] = []
  const touched = new Set<string>()
  const newCodeLive = await live(codeKey(newWasmSha256))
  // Until the new code is there, its two calls are shown with the old one.
  const early = { ...expect, newWasmSha256: oldWasmSha256 }
  for (const step of allowed) {
    const { soroban } = STEP[step]
    const { state } = steps[step]!
    const skipped =
      stage && (state === 'waits' || isResume(step))
        ? 'requires the ordered step dry run'
        : step === 'upload' && !wasm
          ? 'no Wasm file is given'
          : step === 'extend-role' && state === 'waits'
            ? 'the entry does not exist yet'
            : state === 'refused'
              ? 'the step is refused'
              : state === 'done'
                ? (STEP[step].nothing ?? 'the step is done')
                : undefined
    if (skipped) {
      simulated.push({ step, skipped })
      continue
    }
    const standsIn = !newCodeLive && (step === 'extend' || step === 'upgrade')
    const given = standsIn ? early : expect
    const planned = STEP[step].plan({ ...c, expect: given })
    const access = accessOf(step, given, running)
    const names = (keys: string[]) => keys.map((key) => entryName(expect, key))
    const line: SimulatedStep = { step, call: planned.call }
    // The rent follows the size of the code, which is not the new one's.
    if (standsIn && step === 'extend')
      line.estimate = 'the rent of the old code, not of the new one'
    if (access)
      line.allowed = {
        reads: names(access.reads),
        writes: names(access.writes),
      }
    simulated.push(line)
    const { expected: sequence } = sequences.find(
      ({ role }) => role === SIGNER[step]
    )!
    const result = await refusalOr(async () => {
      const archived = await archivedOf(chain, access)
      const from = { address: accountFor(expect, SIGNER[step]), sequence }
      const built = await build(opened, planned, from, soroban)
      line.bid = built.tx.fee
      if (access) {
        const { readOnly, readWrite } = built.footprint
        for (const key of [...readOnly, ...readWrite]) touched.add(key)
        line.restores = names(
          step === 'restore-roles' ? archived : built.restores
        )
        line.footprint = {
          readOnly: names(readOnly),
          readWrite: names(readWrite),
        }
      }
      checkBuilt(expect, built.tx, planned, access, archived)
      if (!line.estimate) checkFee(expect, log, step, BigInt(built.tx.fee))
    })
    if (result instanceof Refusal) {
      line.refused = result.message
      // The next step has had its say above.
      if (!line.estimate && step !== next)
        blockers.push(`the call of ${step}: ${result.message}`)
    }
  }

  // ---- how long each entry lives

  const valueOf = async (key: string) => {
    const data = (await chain.entry(key))?.data
    return data?.type === 'contractData' ? data.contractData.val : undefined
  }
  const pauser = await valueOf(roleKeys.member(id, PAUSER))
  if (pauser && expect.version !== 3)
    restoredBy.set(
      roleKeys.has(id, Address.fromScVal(pauser).toString(), PAUSER),
      []
    )
  if (instance?.tokens === 0) {
    restoredBy.delete(tokenKeys.owner(id, 0))
    restoredBy.delete(tokenKeys.article(id, 0))
  }
  const article = await valueOf(tokenKeys.article(id, 0))
  if (article) restoredBy.set(tokenKeys.minted(id, article), [])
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
  if (expect.version === 1 && !minterIsThere)
    await check('the minter account', () => checkFunding(expect, reserve))
  const balances = sequences.map(({ role, account }) => {
    const wayBack =
      stage?.finished || (stage?.rolledBack && role === 'upgrader')
        ? BigInt(0)
        : keptForWayBack(expect, role, Boolean(stage?.upgraded))
    const needed = stage?.finished
      ? BigInt(0)
      : role === 'deployer'
        ? deployerNeeds(expect, log, minterIsThere)
        : forward
            .filter(
              (name) =>
                wayOf(name) === 'forward' &&
                SIGNER[name] === role &&
                steps[name]!.state !== 'done'
            )
            .reduce(
              (sum, name) => sum + BigInt(stepCeiling(expect, name)),
              wayBack
            )
    const left = account ? spendable(account, reserve) : null
    if (left !== null && left < needed)
      blockers.push(`FUNDS: the ${role} can spend ${left} stroops of ${needed}`)
    return {
      role,
      stroops: account ? String(account.balance) : null,
      spendable: left === null ? null : String(left),
      wayBack: String(wayBack),
      needed: String(needed),
    }
  })
  const budgetOf = (way: Way) => ({
    ceiling: expect.fees[way],
    chargedBefore: expect.chargedBefore[way],
    charged: String(log.charged(way)),
    left: String(log.left(way)),
  })
  const closeTime = await chain.closeTime()
  const quiet = allowed.filter((name) => STEP[name].quiet)

  return {
    network: net.network,
    ledger,
    readAt: {
      lowest: Math.min(...kept.ledgers),
      highest: Math.max(...kept.ledgers),
    },
    ledgerClosedAt: new Date(closeTime * 1000).toISOString(),
    ok: blockers.length === 0,
    blockers,
    notes: [
      ...(stage && resumeRoute(stage) === 'resume-abort'
        ? [
            'To end the pause on the original code, review resume-abort separately.',
          ]
        : []),
      `these steps need a quiet statement, which this report does not check: ${quiet.join(', ')}`,
    ],
    next,
    code,
    differences,
    paused: instance !== undefined && isPaused(instance) !== false,
    attesterAdmin,
    steps,
    simulated,
    unproven,
    sequences: sequences.map((line) => ({
      role: line.role,
      expected: String(line.expected),
      chain: line.chain === null ? null : String(line.chain),
    })),
    budgets: { forward: budgetOf('forward'), back: budgetOf('back') },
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
