/**
 * Runs one step of the collectible upgrade, or reports on all of them.
 *
 * Every guard is in `runStep`, whoever calls it: the network, the expected
 * values, the Wasm file, the envelopes of an earlier run, the quiet statement,
 * the restore set, the two fee ceilings, the confirmation value and the
 * signature. It sends nothing unless `submit` is set and `confirm` holds the
 * value the dry run printed. It holds no key: the caller hands in a signer.
 */
import {
  Account,
  Keypair,
  TransactionBuilder,
  rpc as sdk,
  type Transaction,
} from '@stellar/stellar-sdk'

import {
  confirmNetwork,
  resolveDeployNetwork,
  type DeployNetwork,
} from '../deploy-v2/network'
import {
  Chain,
  codeKey,
  roleEntryName,
  roleKeys,
  sha256,
  type Entry,
} from './chain'
import { ReadFailed, Refusal } from './errors'
import {
  STEPS,
  checkQuiet,
  parseExpectation,
  type Expectation,
  type StepName,
} from './expect'
import { StepLog } from './log'
import {
  ATTESTER,
  STEP,
  checkInterface,
  grantPlan,
  stateDifferences,
  upgradePlan,
  type Planned,
  type SignerRole,
  type StepContext,
} from './steps'

export const OPERATION = 'upgrade-v2-testnet'

/** An envelope can land for this long after the latest ledger closed. */
const VALID_SECONDS = 120
const POLL_MS = 2_000
const POLLS = 150

type Fetcher = ConstructorParameters<typeof Chain>[1]

export type Deps = {
  fetcher: Fetcher
  now: () => number
  sleep: (ms: number) => Promise<void>
}

export const realDeps: Deps = {
  fetcher: (url, init) => fetch(url, init),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/**
 * Signs for one address. It gets the transaction hash and the unsigned
 * envelope, so a signer that takes an envelope never gives its key away. The
 * answer is the 64-byte signature of the hash.
 */
export type StepSigner = {
  address: string
  sign: (hash: Buffer, envelopeXdr: string) => Promise<Uint8Array>
}

export type RunOptions = {
  env: Record<string, string | undefined>
  expect: unknown
  step: StepName
  logPath: string
  wasm?: Uint8Array
  quiet?: unknown
  submit?: boolean
  confirm?: string
  signers?: (role: SignerRole, address: string) => Promise<StepSigner>
  deps?: Deps
}

export type Plan = {
  call: string[]
  signer: string
  /** The most the transaction can be charged, in stroops. */
  bid: string
  ceiling: string
  /** Archived entries the transaction restores, by name. */
  restores: string[]
  confirm: string
}

export type RunResult = {
  step: StepName
  /** `done`: nothing to send. `planned`: a dry run. `sent`: landed and proven. */
  status: 'done' | 'planned' | 'sent'
  plan?: Plan
  hash?: string
  ledger?: number
  feeCharged?: string
  proof: string[]
}

type Opened = {
  net: DeployNetwork
  expect: Expectation
  chain: Chain
  wasm?: Uint8Array
}

/** Everything that is checked before the first request. */
function open(options: {
  env: RunOptions['env']
  expect: unknown
  wasm?: Uint8Array
  deps: Deps
}): Opened {
  const { env, wasm, deps } = options
  const net = resolveDeployNetwork(env, OPERATION)
  const expect = parseExpectation(options.expect)
  if (expect.network !== net.network)
    throw new Refusal(
      'NETWORK_MISMATCH',
      `the file is for ${expect.network}, the run for ${net.network}`
    )
  if (wasm) {
    if (sha256(wasm) !== expect.newWasmSha256)
      throw new Refusal('WRONG_WASM', 'the file has not the expected hash')
    checkInterface(wasm)
  }
  return { net, expect, wasm, chain: new Chain(net, deps.fetcher, deps.sleep) }
}

const signerAddress = (expect: Expectation, role: SignerRole) => expect[role]

/**
 * The transaction as it will be signed. Resources, fee and restore set come
 * from a simulation; a classic operation has none.
 */
async function build(
  { net, expect, chain }: Opened,
  planned: Planned,
  source: string,
  soroban: boolean
): Promise<{ tx: Transaction; maxTime: number; restores: string[] }> {
  const account = await chain.account(source)
  if (!account)
    throw new Refusal('SIGNER', `the account ${source} does not exist`)
  const maxTime = (await chain.closeTime()) + VALID_SECONDS
  const builder = new TransactionBuilder(
    new Account(source, account.sequence),
    {
      fee: expect.fees.inclusion,
      networkPassphrase: net.passphrase,
      timebounds: { minTime: 0, maxTime },
    }
  ).addOperation(planned.operation)
  if (planned.footprint) builder.setSorobanData(planned.footprint)
  const tx = builder.build()
  if (!soroban) return { tx, maxTime, restores: [] }
  const { raw, restores } = await chain.simulate(tx)
  return { tx: sdk.assembleTransaction(tx, raw).build(), maxTime, restores }
}

/** An archived entry in words; a key that no step may restore stays a key. */
function entryName(expect: Expectation, key: string): string {
  if (key === codeKey(expect.newWasmSha256)) return 'new code'
  if (key === codeKey(expect.oldWasmSha256)) return 'old code'
  return roleEntryName(key, expect.nftContractId) ?? key
}

/**
 * Ties a send to its dry run: the same call, arguments, network, contract,
 * signer, restore set and ceiling give the same value.
 */
function confirmation(parts: (string | string[])[]): string {
  return sha256(Buffer.from(JSON.stringify(parts))).slice(0, 12)
}

/** Finds out what became of every envelope an earlier run left open. */
async function settleOpen(chain: Chain, log: StepLog) {
  for (const line of log.open()) {
    const from = Math.floor(Date.parse(line.at) / 1000)
    const outcome = await chain.lookup(line.hash, { ...line, from })
    if (outcome.status === 'pending')
      throw new Refusal(
        'ENVELOPE_OPEN',
        `envelope ${line.hash} of step ${line.step} can still land; run again later`
      )
    log.append({
      event: 'outcome',
      step: line.step,
      hash: line.hash,
      ...fee(outcome),
    })
  }
}

type Settled = Exclude<
  Awaited<ReturnType<Chain['lookup']>>,
  { status: 'pending' }
>
/** An envelope that never landed is charged nothing. */
const fee = (outcome: Settled) =>
  outcome.status === 'absent' ? { ...outcome, feeCharged: '0' } : outcome

/**
 * Waits until the envelope landed or its time is over. A read that fails is
 * tried again: it says nothing about the envelope.
 */
async function waitFor(
  chain: Chain,
  deps: Deps,
  hash: string,
  window: { from: number; maxTime: number }
): Promise<Settled> {
  for (let poll = 0; poll < POLLS; poll++) {
    try {
      const outcome = await chain.lookup(hash, window)
      if (outcome.status !== 'pending') return outcome
    } catch (error) {
      if (!(error instanceof ReadFailed)) throw error
    }
    await deps.sleep(POLL_MS)
  }
  throw new Refusal(
    'ENVELOPE_OPEN',
    `envelope ${hash} was sent and its outcome is not known; run the step again to look it up`
  )
}

/** The signed envelope, whoever signed it: checked against our own hash. */
async function signed(
  tx: Transaction,
  address: string,
  signer: StepSigner | undefined
): Promise<string> {
  if (!signer) throw new Refusal('SIGNER', 'no signer is given')
  if (signer.address !== address)
    throw new Refusal('SIGNER', `the signer is not ${address}`)
  const signature = Buffer.from(
    await signer.sign(Buffer.from(tx.hash()), tx.toXDR())
  )
  if (
    signature.length !== 64 ||
    !Keypair.fromPublicKey(address).verify(tx.hash(), signature)
  )
    throw new Refusal('SIGNER', 'the signature is not for this transaction')
  tx.addSignature(address, signature.toString('base64'))
  return tx.toXDR()
}

export async function runStep(options: RunOptions): Promise<RunResult> {
  const { quiet, submit = false, deps = realDeps } = options
  const step = STEP[options.step]
  const opened = open({ ...options, deps })
  const { net, expect, chain, wasm } = opened
  const log = new StepLog(
    options.logPath,
    {
      network: net.network,
      contract: expect.nftContractId,
      oldWasmSha256: expect.oldWasmSha256,
      newWasmSha256: expect.newWasmSha256,
    },
    deps.now
  )
  if (submit) log.lock()
  try {
    await confirmNetwork(net, deps.fetcher)
    await settleOpen(chain, log)

    const c: StepContext = {
      chain,
      expect,
      wasm,
      landed: (name) => log.landed(name) !== undefined,
    }
    if ((await step.state(c)) === 'done') {
      const before = log.landed(step.name)?.before
      const { lines } = await step.prove(c, { since: 0, sent: false, before })
      if (submit) log.append({ event: 'proof', step: step.name, lines })
      return { step: step.name, status: 'done', proof: lines }
    }

    const quietNow = () => checkQuiet(quiet, expect, deps.now())
    if (step.quiet && (submit || quiet !== undefined)) quietNow()

    const source = signerAddress(expect, step.signer)
    const planned = step.plan(c)
    const built = await build(opened, planned, source, step.soroban)
    const { tx, maxTime, restores } = built
    const foreign = restores.filter((key) => !step.mayRestore(c, key))
    if (foreign.length > 0)
      throw new Refusal(
        'RESTORE',
        `the call would restore ${foreign.map((key) => entryName(expect, key)).join(', ')}`
      )

    const bid = BigInt(tx.fee)
    const ceiling = step.fee(expect)
    if (bid > BigInt(ceiling))
      throw new Refusal(
        'CEILING',
        `the fee can reach ${bid} stroops, the step allows ${ceiling}`
      )
    if (log.charged() + bid > BigInt(expect.fees.run))
      throw new Refusal(
        'CEILING',
        `with ${log.charged()} stroops charged, a fee of ${bid} can pass the run's ${expect.fees.run}`
      )

    const plan: Plan = {
      call: planned.call,
      signer: source,
      bid: String(bid),
      ceiling,
      restores: restores.map((key) => entryName(expect, key)),
      confirm: confirmation([
        step.name,
        net.passphrase,
        expect.nftContractId,
        source,
        planned.call,
        restores,
        ceiling,
      ]),
    }
    if (!submit) return { step: step.name, status: 'planned', plan, proof: [] }
    if (options.confirm !== plan.confirm)
      throw new Refusal(
        'CONFIRM',
        `this call has the confirmation value ${plan.confirm}; compare it with the dry run`
      )

    const before = await step.before?.(c)
    const envelope = await signed(
      tx,
      source,
      await options.signers?.(step.signer, source)
    )
    // Signing can wait for a person: both are checked again.
    if (step.quiet) quietNow()
    await confirmNetwork(net, deps.fetcher)

    const hash = Buffer.from(tx.hash()).toString('hex')
    const from = Math.floor(deps.now() / 1000)
    log.append({
      event: 'sending',
      step: step.name,
      hash,
      signer: source,
      maxTime,
      bid: String(bid),
      restores: plan.restores,
      ...(before === undefined ? {} : { before }),
    })
    // Whatever the send answers, only the ledger says what became of it.
    await chain.send(envelope).catch(() => undefined)
    const outcome = fee(await waitFor(chain, deps, hash, { from, maxTime }))
    log.append({ event: 'outcome', step: step.name, hash, ...outcome })
    if (outcome.status === 'absent')
      throw new Refusal('TX_ABSENT', `envelope ${hash} never landed`)
    if (outcome.status === 'failed')
      throw new Refusal('TX_FAILED', `transaction ${hash} failed`)

    const { ledger, feeCharged } = outcome
    const { lines } = await step.prove(c, { since: ledger, sent: true, before })
    log.append({ event: 'proof', step: step.name, lines })
    return {
      step: step.name,
      status: 'sent',
      plan,
      hash,
      ledger,
      feeCharged,
      proof: lines,
    }
  } finally {
    log.unlock()
  }
}

// ---------------------------------------------------------------- report

export type Report = {
  network: string
  ledger: number
  /** False when a value on the chain is not the expected one. */
  ok: boolean
  code: 'old' | 'new' | 'unknown'
  differences: string[]
  /** Each step: `done`, `due`, or why it may not run now. */
  steps: Record<StepName, string>
  simulated: {
    call: string[]
    bid?: string
    restores?: string[]
    refused?: string
  }[]
  lifetimes: { entry: string; remaining: number | null; archives: string }[]
  balances: { role: SignerRole; stroops: string | null; coversRun: boolean }[]
}

/** Seconds between ledgers, for a date next to a ledger count. */
const LEDGER_SECONDS = { TESTNET: 5, LOCAL: 1 }

/** Reads and simulates; sends nothing and needs no signer. */
export async function report(options: {
  env: RunOptions['env']
  expect: unknown
  logPath: string
  wasm?: Uint8Array
  deps?: Deps
}): Promise<Report> {
  const { deps = realDeps } = options
  const opened = open({ ...options, deps })
  const { net, expect, chain, wasm } = opened
  const { nftContractId: id, oldWasmSha256, newWasmSha256 } = expect
  const log = new StepLog(
    options.logPath,
    { network: net.network, contract: id, oldWasmSha256, newWasmSha256 },
    deps.now
  )
  await confirmNetwork(net, deps.fetcher)
  const instance = await chain.instance(id)
  if (!instance)
    throw new Refusal('CONTRACT_MISSING', 'the contract does not exist')
  const code =
    instance.wasmHash === oldWasmSha256
      ? 'old'
      : instance.wasmHash === newWasmSha256
        ? 'new'
        : 'unknown'
  const differences = stateDifferences(instance, expect)

  const c: StepContext = {
    chain,
    expect,
    wasm,
    landed: (name) => log.landed(name) !== undefined,
  }
  const refusalOr = async <T>(read: () => Promise<T>) => {
    try {
      return await read()
    } catch (error) {
      if (error instanceof Refusal) return error
      throw error
    }
  }
  const steps = {} as Record<StepName, string>
  for (const name of STEPS) {
    const state = await refusalOr(() => STEP[name].state(c))
    steps[name] = typeof state === 'string' ? state : state.message
  }

  // Simulated whatever the state of the steps: they show the restore set and
  // the fee long before the step may run. An extension needs its entry first.
  const calls: [SignerRole, Planned][] = [
    ...(wasm
      ? [['deployer', STEP.upload.plan(c)] as [SignerRole, Planned]]
      : []),
    ['upgrader', upgradePlan(c, oldWasmSha256)],
    ['admin', grantPlan(c)],
  ]
  const simulated: Report['simulated'] = []
  for (const [role, planned] of calls) {
    const { call } = planned
    const built = await refusalOr(() =>
      build(opened, planned, signerAddress(expect, role), true)
    )
    simulated.push(
      built instanceof Refusal
        ? { call, refused: built.message }
        : {
            call,
            bid: built.tx.fee,
            restores: built.restores.map((key) => entryName(expect, key)),
          }
    )
  }

  const names: [string, string][] = [
    ['old code', codeKey(oldWasmSha256)],
    ['new code', codeKey(newWasmSha256)],
    ['ExistingRoles', roleKeys.existing(id)],
  ]
  for (const [role, holder] of [
    ['upgrader', expect.upgrader],
    [ATTESTER, expect.minter],
  ] as const) {
    names.push(
      [`HasRole ${role}`, roleKeys.has(id, holder, role)],
      [`RoleAccounts ${role}`, roleKeys.member(id, role)],
      [`RoleAccountsCount ${role}`, roleKeys.count(id, role)]
    )
  }
  const { ledger, found } = await chain.entries(names.map(([, key]) => key))
  const lifetime = (
    entry: string,
    held: Pick<Entry, 'remaining'> | undefined
  ) => ({
    entry,
    remaining: held?.remaining ?? null,
    archives: !held
      ? 'no entry'
      : held.remaining < 0
        ? 'archived'
        : new Date(
            deps.now() + held.remaining * LEDGER_SECONDS[net.network] * 1000
          ).toISOString(),
  })

  const balances: Report['balances'] = []
  for (const role of ['deployer', 'upgrader', 'admin'] as const) {
    const held = await chain.account(signerAddress(expect, role))
    balances.push({
      role,
      stroops: held ? String(held.balance) : null,
      coversRun: held !== undefined && held.balance >= BigInt(expect.fees.run),
    })
  }
  const upgraderRefused =
    steps.upgrade.startsWith('STATE_DIFFERS') && differences.length === 0
  return {
    network: net.network,
    ledger,
    ok: code !== 'unknown' && differences.length === 0 && !upgraderRefused,
    code,
    differences: upgraderRefused ? ['upgrader'] : differences,
    steps,
    simulated,
    lifetimes: [
      lifetime('instance', instance),
      ...names.map(([name], index) => lifetime(name, found[index])),
    ],
    balances,
  }
}
