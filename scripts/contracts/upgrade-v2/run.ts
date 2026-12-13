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
  Address,
  Keypair,
  TransactionBuilder,
  rpc as sdk,
  xdr,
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
  instanceKey,
  roleEntryName,
  roleKeys,
  sha256,
} from './chain'
import { ReadFailed, Refusal } from './errors'
import {
  CODE_PINS,
  STEPS,
  checkQuiet,
  parseExpectation,
  type CodePins,
  type Expectation,
  type StepName,
} from './expect'
import { StepLog } from './log'
import {
  ATTESTER,
  PAUSER,
  STEP,
  UPGRADER,
  checkInterface,
  grantPlan,
  stateDifferences,
  upgradePlan,
  type Planned,
  type SignerRole,
  type Step,
  type StepContext,
} from './steps'

export const OPERATION = 'upgrade-v2-testnet'

/** An envelope can land for this long after the latest ledger closed. */
const VALID_SECONDS = 120
/** An envelope with less time than this left is not sent. */
const SEND_SECONDS = 10
const POLL_MS = 2_000
const POLLS = 150

type Fetcher = ConstructorParameters<typeof Chain>[1]

export type Deps = {
  fetcher: Fetcher
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** For tests with a code of their own. The command line never sets it. */
  pins?: CodePins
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
  /** Reads the quiet statement from its source, every time it is called. */
  quiet?: () => unknown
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
  const pins = deps.pins ?? CODE_PINS
  if (
    expect.oldWasmSha256 !== pins.oldWasmSha256 ||
    expect.newWasmSha256 !== pins.newWasmSha256
  )
    throw new Refusal(
      'WRONG_WASM',
      'the file names a code this tool is not for'
    )
  if (wasm) {
    if (
      wasm.length !== pins.newWasmBytes ||
      sha256(wasm) !== pins.newWasmSha256
    )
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
  from: { address: string; sequence: bigint },
  soroban: boolean
): Promise<{
  tx: Transaction
  maxTime: number
  restores: string[]
  footprint: string[]
}> {
  const maxTime = (await chain.closeTime()) + VALID_SECONDS
  const builder = new TransactionBuilder(
    new Account(from.address, String(from.sequence)),
    {
      fee: expect.fees.inclusion,
      networkPassphrase: net.passphrase,
      timebounds: { minTime: 0, maxTime },
    }
  ).addOperation(planned.operation)
  if (planned.footprint) builder.setSorobanData(planned.footprint)
  const tx = builder.build()
  if (!soroban) return { tx, maxTime, restores: [], footprint: [] }
  const { raw, restores, footprint } = await chain.simulate(tx)
  return {
    tx: sdk.assembleTransaction(tx, raw).build(),
    maxTime,
    restores,
    footprint,
  }
}

/** An archived entry in words; a key that no step may restore stays a key. */
function entryName(expect: Expectation, key: string): string {
  if (key === codeKey(expect.newWasmSha256)) return 'new code'
  if (key === codeKey(expect.oldWasmSha256)) return 'old code'
  if (key === instanceKey(expect.nftContractId)) return 'instance'
  return roleEntryName(key, expect.nftContractId) ?? key
}

const digest = (value: unknown) => sha256(Buffer.from(JSON.stringify(value)))

/**
 * Finds out what became of every envelope an earlier run left open. From here
 * on no read is older than the last transaction of the log.
 */
async function settleOpen(chain: Chain, log: StepLog) {
  for (const line of log.open()) {
    const outcome = await chain.lookup(line.hash, line)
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
  chain.floor = log.latestLedger()
}

const ROLES: SignerRole[] = ['deployer', 'admin', 'upgrader']

type Sequence = {
  role: SignerRole
  /** The start of the file plus the envelopes of the log that landed. */
  expected: bigint
  /** Null when the account does not exist. */
  chain: bigint | null
}

async function readSequences(
  { chain, expect }: Opened,
  log: StepLog
): Promise<Sequence[]> {
  const read: Sequence[] = []
  for (const role of ROLES) {
    const address = signerAddress(expect, role)
    read.push({
      role,
      expected:
        BigInt(expect.startSequences[role]) + BigInt(log.consumed(address)),
      chain: (await chain.account(address))?.sequence ?? null,
    })
  }
  return read
}

/**
 * Throws unless the log accounts for everything the signing accounts sent
 * since the start. A log that is new, shortened or another one does not.
 */
function checkSequences(sequences: Sequence[]): void {
  for (const { role, expected, chain } of sequences) {
    if (chain === null)
      throw new Refusal('SIGNER', `the ${role} account does not exist`)
    if (chain > expected)
      throw new Refusal(
        'UNKNOWN_SEND',
        `the ${role} sent ${chain - expected} transactions that this log does not know`
      )
    if (chain < expected)
      throw new Refusal(
        'SEQUENCE',
        `the sequence number of the ${role} is below the start in the file plus the sends in the log`
      )
  }
}

/**
 * A step that landed without a proof stops every other step until its own
 * rerun has proven it. It never stops the way back, which may be the only
 * answer to a proof that fails. Returns the steps that the way back passes.
 */
function checkProven(log: StepLog, step: Step): StepName[] {
  const others = log.unproven().filter((name) => name !== step.name)
  const other = others[0]
  if (other && !step.nothing)
    throw new Refusal(
      'UNPROVEN',
      `step ${other} landed and is not proven; run it again first`
    )
  return others
}

/**
 * SHA-256 of what the envelope does: the host function with its contract,
 * name and arguments; for an extension the operation and its footprint; for
 * another operation the operation. The network goes with it.
 */
function callDigest(tx: Transaction, passphrase: string): string {
  const envelope = tx.toEnvelope()
  if (envelope.type !== 'envelopeTypeTx') throw new Error('not reached')
  const { operations, ext } = envelope.v1.tx
  const { body } = operations[0]!
  const parts =
    body.type === 'invokeHostFunction'
      ? [body.invokeHostFunctionOp.hostFunction.toXDR()]
      : [
          body.toXDR(),
          ...(ext.type === 'sorobanData'
            ? [ext.sorobanData.resources.footprint.toXDR()]
            : []),
        ]
  return sha256(Buffer.concat([Buffer.from(passphrase), ...parts]))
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
  window: { closedAt: number; maxTime: number }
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
  if (!Keypair.fromPublicKey(address).verify(tx.hash(), signature))
    throw new Refusal('SIGNER', 'the signature is not for this transaction')
  tx.addSignature(address, signature.toString('base64'))
  return tx.toXDR()
}

export async function runStep(options: RunOptions): Promise<RunResult> {
  const { submit = false, deps = realDeps } = options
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
    const sequences = await readSequences(opened, log)
    checkSequences(sequences)
    const passed = checkProven(log, step)

    const c: StepContext = { chain, expect, wasm }
    if ((await step.state(c)) === 'done') {
      const landed = log.landed(step.name)
      const lines = step.nothing ? [step.nothing] : []
      if (passed.length > 0) lines.push(`passed, not proven: ${passed}`)
      if (!step.nothing || landed) {
        const { before } = landed ?? {}
        lines.push(...(await step.prove(c, { sent: false, before })).lines)
      }
      if (submit) log.append({ event: 'proof', step: step.name, lines })
      return { step: step.name, status: 'done', proof: lines }
    }

    const quietNow = async () => {
      if (typeof options.quiet !== 'function')
        throw new Refusal('QUIET', 'no source of the quiet statement is given')
      return checkQuiet(await options.quiet(), expect, deps.now())
    }
    const quiet =
      step.quiet && (submit || options.quiet !== undefined)
        ? await quietNow()
        : undefined

    const source = signerAddress(expect, step.signer)
    const planned = step.plan(c)
    const { expected: sequence } = sequences.find(
      ({ role }) => role === step.signer
    )!
    const built = await build(
      opened,
      planned,
      { address: source, sequence },
      step.soroban
    )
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
      // Ties a send to its dry run. The sequence number ends its use with the
      // next transaction of the signer.
      confirm: digest([
        digest(expect),
        quiet && [
          quiet.nftContractId,
          quiet.coreContractId,
          quiet.balanceContractId,
          quiet.chainEpoch,
          quiet.deployment,
        ],
        step.name,
        callDigest(tx, net.passphrase),
        tx.source,
        tx.sequence,
        restores,
        ceiling,
      ]).slice(0, 12),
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
    const hash = Buffer.from(tx.hash()).toString('hex')
    // Signing can wait for a person: what may have changed is read again.
    let closedAt: number
    try {
      if (step.quiet) await quietNow()
      await confirmNetwork(net, deps.fetcher)
      closedAt = await chain.closeTime()
      const now = Math.max(closedAt, Math.floor(deps.now() / 1000))
      if (maxTime - now < SEND_SECONDS)
        throw new Refusal(
          'TOO_LATE',
          `the signature took too long: under ${SEND_SECONDS} seconds are left; run the step again`
        )
    } catch (error) {
      const reason = error instanceof Refusal ? error.code : 'a failed read'
      log.append({ event: 'unsent', step: step.name, hash, reason })
      throw error
    }
    log.append({
      event: 'sending',
      step: step.name,
      hash,
      signer: source,
      sequence: tx.sequence,
      closedAt,
      maxTime,
      bid: String(bid),
      restores: plan.restores,
      ...(passed.length > 0 ? { passed } : {}),
      ...(before === undefined ? {} : { before }),
    })
    // Whatever the send answers, only the ledger says what became of it.
    await chain.send(envelope).catch(() => undefined)
    const outcome = fee(await waitFor(chain, deps, hash, { closedAt, maxTime }))
    log.append({ event: 'outcome', step: step.name, hash, ...outcome })
    if (outcome.status === 'absent')
      throw new Refusal('TX_ABSENT', `envelope ${hash} never landed`)
    if (outcome.status === 'failed')
      throw new Refusal('TX_FAILED', `transaction ${hash} failed`)

    const { ledger, feeCharged } = outcome
    chain.floor = ledger
    const { lines } = await step.prove(c, { sent: true, before })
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
  await settleOpen(chain, log)
  const sequences = await readSequences(opened, log)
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

  const c: StepContext = { chain, expect, wasm }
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
  const touched = new Set<string>()
  for (const [role, planned] of calls) {
    const { call } = planned
    const address = signerAddress(expect, role)
    const sequence = sequences.find((line) => line.role === role)!.expected
    const built = await refusalOr(() =>
      build(opened, planned, { address, sequence }, true)
    )
    if (!(built instanceof Refusal))
      for (const key of built.footprint) touched.add(key)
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
    [roleKeys.member(id, PAUSER), []],
    [roleKeys.count(id, PAUSER), []],
  ])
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
  const lifetimes = keys.map((key, index) => {
    const held = found[index]
    return {
      entry: entryName(expect, key),
      liveUntil: held?.liveUntil ?? null,
      remaining: held?.remaining ?? null,
      archives: !held
        ? 'no entry'
        : held.remaining < 0
          ? 'archived'
          : new Date(
              deps.now() + held.remaining * LEDGER_SECONDS[net.network] * 1000
            ).toISOString(),
      restoredBy: restoredBy.get(key)!,
    }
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
    ok:
      code !== 'unknown' &&
      differences.length === 0 &&
      !upgraderRefused &&
      sequences.every((line) => line.chain === line.expected),
    code,
    differences: upgraderRefused ? ['upgrader'] : differences,
    steps,
    simulated,
    unproven: log.unproven(),
    sequences: sequences.map((line) => ({
      role: line.role,
      expected: String(line.expected),
      chain: line.chain === null ? null : String(line.chain),
    })),
    lifetimes,
    balances,
  }
}
