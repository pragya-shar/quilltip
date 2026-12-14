/**
 * Runs one step of the collectible upgrade. `report.ts` reports on all.
 *
 * Every guard is in `runStep`, whoever calls it: the network, the expected
 * values, the Wasm file, the envelopes of an earlier run, the quiet statement,
 * the envelope itself, the fee ceilings, the confirmation value and the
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
  Kept,
  accountKey,
  codeKey,
  instanceKey,
  roleEntryName,
  sha256,
  type AccountState,
} from './chain'
import { accessOf, checkEnvelope, type Access } from './envelope'
import { ReadFailed, Refusal } from './errors'
import {
  CODE_PINS,
  WAY_BACK,
  checkQuiet,
  parseExpectation,
  type CodePins,
  type Expectation,
  type StepName,
} from './expect'
import { StepLog } from './log'
import {
  STEP,
  checkInterface,
  type Planned,
  type SignerRole,
  type Step,
  type StepContext,
} from './steps'

export const OPERATION = 'upgrade-v2-testnet'

/** An envelope can land for this long after the latest ledger closed. */
const VALID_SECONDS = 120
/** A signer is not asked with less time than this left. */
const SIGN_SECONDS = 45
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
  /**
   * The most this approval covers, in stroops: the ceiling of the step. The
   * fee is simulated again before the send and may come out higher than now.
   */
  approvedUpTo: string
  /** The most the transaction could be charged if it were sent now. */
  bidEstimate: string
  /** Archived entries the transaction restores, by name. */
  restores: string[]
  /** What else to know before the step is approved. */
  notes: string[]
  /** Close time of the latest ledger, in UTC. */
  ledgerClosedAt: string
  /** Seconds until this envelope can no longer land, from that time. */
  secondsLeft: number
  confirm: string
}

export type RunResult = {
  step: StepName
  /** `done`: nothing to send. `planned`: a dry run. `sent`: landed and proven. */
  status: 'done' | 'planned' | 'sent'
  plan?: Plan
  hash?: string
  /** The fee of the envelope that was signed. */
  bid?: string
  ledger?: number
  feeCharged?: string
  proof: string[]
}

export type Opened = {
  net: DeployNetwork
  expect: Expectation
  chain: Chain
  wasm?: Uint8Array
}

/** Everything that is checked before the first request. */
export function open(options: {
  env: RunOptions['env']
  expect: unknown
  wasm?: Uint8Array
  deps: Deps
  /** For a report: see `Chain`. */
  readOnce?: boolean
}): Opened {
  const { env, wasm, deps, readOnce } = options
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
  const kept = readOnce ? new Kept() : undefined
  const chain = new Chain(net, deps.fetcher, deps.sleep, kept)
  return { net, expect, wasm, chain }
}

export const openLog = ({ net, expect }: Opened, path: string, deps: Deps) =>
  new StepLog(
    path,
    {
      network: net.network,
      contract: expect.nftContractId,
      oldWasmSha256: expect.oldWasmSha256,
      newWasmSha256: expect.newWasmSha256,
    },
    deps.now
  )

export const signerAddress = (expect: Expectation, role: SignerRole) =>
  expect[role]

/**
 * The transaction as it will be signed. Resources, fee, footprint and
 * authorization come from a simulation; a classic operation has none.
 */
export async function build(
  { net, expect, chain }: Opened,
  planned: Planned,
  from: { address: string; sequence: bigint },
  soroban: boolean
): Promise<{
  tx: Transaction
  maxTime: number
  restores: string[]
  footprint: { readOnly: string[]; readWrite: string[] }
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
  if (!soroban)
    return {
      tx,
      maxTime,
      restores: [],
      footprint: { readOnly: [], readWrite: [] },
    }
  const { raw, restores, footprint } = await chain.simulate(tx)
  return {
    tx: sdk.assembleTransaction(tx, raw).build(),
    maxTime,
    restores,
    footprint,
  }
}

/** Refuses a transaction that is not the planned one, see `envelope.ts`. */
export const checkBuilt = (
  expect: Expectation,
  tx: Transaction,
  planned: Planned,
  access: Access | undefined
) =>
  checkEnvelope(tx, planned.operation, access, (key) => entryName(expect, key))

/** A ledger entry in words; one that no step touches stays a key. */
export function entryName(expect: Expectation, key: string): string {
  if (key === codeKey(expect.newWasmSha256)) return 'new code'
  if (key === codeKey(expect.oldWasmSha256)) return 'old code'
  if (key === instanceKey(expect.nftContractId)) return 'instance'
  for (const role of ROLES)
    if (key === accountKey(expect[role])) return `${role} account`
  return roleEntryName(key, expect.nftContractId) ?? key
}

const ROLES: SignerRole[] = ['deployer', 'admin', 'upgrader']

const digest = (value: unknown) => sha256(Buffer.from(JSON.stringify(value)))

/**
 * Finds out what became of every envelope an earlier run left open. From here
 * on no read is older than the last transaction of the log.
 */
export async function settleOpen(chain: Chain, log: StepLog) {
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

type Sequence = {
  role: SignerRole
  /** The start of the file plus the envelopes of the log that landed. */
  expected: bigint
  /** Null when the account does not exist. */
  chain: bigint | null
  account?: AccountState
}

export async function readSequences(
  { chain, expect }: Opened,
  log: StepLog
): Promise<Sequence[]> {
  const read: Sequence[] = []
  for (const role of ROLES) {
    const address = signerAddress(expect, role)
    const account = await chain.account(address)
    read.push({
      role,
      expected:
        BigInt(expect.startSequences[role]) + BigInt(log.consumed(address)),
      chain: account?.sequence ?? null,
      account,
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

/** What an account may spend: not its reserve, and nothing it has on offer. */
export const spendable = (account: AccountState, baseReserve: bigint) =>
  account.balance -
  account.selling -
  baseReserve * BigInt(Math.max(0, account.reserves))

/** Why the minter account cannot be created as planned; empty when it can. */
export function fundingFaults(
  expect: Expectation,
  deployer: AccountState | undefined,
  reserve: bigint
): string[] {
  const funding = BigInt(expect.minterFunding)
  const needed = funding + BigInt(expect.fees.forward)
  const held = deployer ? spendable(deployer, reserve) : BigInt(0)
  const least = reserve * BigInt(2)
  return [
    ...(funding < least
      ? [`the funding of the minter is below the least balance of ${least}`]
      : []),
    ...(held < needed
      ? [
          `the deployer can spend ${held} stroops, the funding and the forward ceiling are ${needed}`,
        ]
      : []),
  ]
}

/** How many collectibles there were at the last upgrade, as the log has it. */
export const tokensAtUpgrade = (expect: Expectation, log: StepLog): number =>
  (log.landed('upgrade')?.before as { tokens?: number } | undefined)?.tokens ??
  expect.state.tokenCount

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
  sent: { closedAt: number; maxTime: number; bid: string }
): Promise<Settled> {
  for (let poll = 0; poll < POLLS; poll++) {
    try {
      const outcome = await chain.lookup(hash, sent)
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
  const log = openLog(opened, options.logPath, deps)
  try {
    if (submit) log.lock()
    await confirmNetwork(net, deps.fetcher)
    await settleOpen(chain, log)
    const sequences = await readSequences(opened, log)
    checkSequences(sequences)
    const passed = checkProven(log, step)

    const c: StepContext = {
      chain,
      expect,
      wasm,
      tokensAtUpgrade: tokensAtUpgrade(expect, log),
    }
    if ((await step.state(c)) === 'done') {
      const landed = log.landed(step.name)
      const lines = step.nothing ? [step.nothing] : []
      if (passed.length > 0) lines.push(`passed, not proven: ${passed}`)
      if (!step.nothing || landed)
        lines.push(...(await step.prove(c, { sent: false, ...landed })).lines)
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
    const { expected: sequence, account } = sequences.find(
      ({ role }) => role === step.signer
    )!
    if (step.name === 'account') {
      const reserve = await chain.baseReserve()
      const faults = fundingFaults(expect, account, reserve)
      if (faults.length > 0) throw new Refusal('FUNDS', faults.join('; '))
    }
    // Read after `state`, so the code is one that the tool knows.
    const running = step.quiet
      ? (await chain.instance(expect.nftContractId))?.wasmHash
      : undefined
    const { tx, maxTime, restores } = await build(
      opened,
      planned,
      { address: source, sequence },
      step.soroban
    )
    checkBuilt(expect, tx, planned, accessOf(step.name, expect, running))

    const bid = BigInt(tx.fee)
    const ceiling = step.fee(expect)
    if (bid > BigInt(ceiling))
      throw new Refusal(
        'CEILING',
        `the fee can reach ${bid} stroops, the step allows ${ceiling}`
      )
    const way = WAY_BACK.includes(step.name) ? 'back' : 'forward'
    const charged = log.charged(way)
    if (charged + bid > BigInt(expect.fees[way]))
      throw new Refusal(
        'CEILING',
        `with ${charged} stroops charged, a fee of ${bid} can pass the ${expect.fees[way]} for the way ${way}`
      )

    const notes = (await step.notes?.(c)) ?? []
    const before = submit ? await step.before?.(c) : undefined
    const latest = await chain.closeTime()
    const plan: Plan = {
      call: planned.call,
      signer: source,
      approvedUpTo: ceiling,
      bidEstimate: String(bid),
      restores: restores.map((key) => entryName(expect, key)),
      notes,
      ledgerClosedAt: new Date(latest * 1000).toISOString(),
      secondsLeft: maxTime - latest,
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
        expect.fees.forward,
        expect.fees.back,
      ]).slice(0, 12),
    }
    if (!submit) return { step: step.name, status: 'planned', plan, proof: [] }
    if (options.confirm !== plan.confirm)
      throw new Refusal(
        'CONFIRM',
        `this call has the confirmation value ${plan.confirm}; compare it with the dry run`
      )

    if (plan.secondsLeft < SIGN_SECONDS)
      throw new Refusal(
        'TOO_LATE',
        `under ${SIGN_SECONDS} seconds are left to sign; run the step again`
      )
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
    const outcome = fee(
      await waitFor(chain, deps, hash, { closedAt, maxTime, bid: String(bid) })
    )
    log.append({ event: 'outcome', step: step.name, hash, ...outcome })
    if (outcome.status === 'absent')
      throw new Refusal('TX_ABSENT', `envelope ${hash} never landed`)
    if (outcome.status === 'failed')
      throw new Refusal('TX_FAILED', `transaction ${hash} failed`)

    const { ledger, feeCharged } = outcome
    chain.floor = ledger
    const { lines } = await step.prove(c, { sent: true, before, ledger })
    log.append({ event: 'proof', step: step.name, lines })
    return {
      step: step.name,
      status: 'sent',
      plan,
      hash,
      bid: String(bid),
      ledger,
      feeCharged,
      proof: lines,
    }
  } finally {
    log.unlock()
  }
}
