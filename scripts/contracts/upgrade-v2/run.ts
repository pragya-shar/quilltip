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
  accountKey,
  codeKey,
  digest,
  instanceKey,
  sha256,
  storedName,
  type AccountState,
  type Kept,
} from './chain'
import { accessOf, checkEnvelope, type Access } from './envelope'
import { ReadFailed, Refusal } from './errors'
import {
  CODE_PINS,
  accountFor,
  rolesFor,
  sequenceFor,
  isResume,
  checkReview,
  SIGNER,
  WAY_BACK,
  checkQuiet,
  parseExpectation,
  wayOf,
  type CodePins,
  stepCeiling,
  stepsFor,
  type UpgradeExpectation as Expectation,
  type SignerRole,
  type StepName,
} from './expect'
import { StepLog, type StartAcknowledgements } from './log'
import { parseJson } from './files'
import { checkOrder, installedWindow } from './installed'
import { INSTALLED_NFT } from './installed-id'
import {
  STEP,
  checkInterface,
  requireCodeWindow,
  type Given,
  type Planned,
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
  wasm?: Uint8Array
  /** Reads the quiet statement from its source, every time it is called. */
  quiet?: () => unknown
  /** Reopen on every check. The independent reviewer supplies the pin separately. */
  review?: () => Uint8Array
  reviewSha256?: string
  /** Required for every v3 journal-writing invocation. */
  startAcknowledgements?: StartAcknowledgements
  submit?: boolean
  confirm?: string
  signers?: (role: SignerRole, address: string) => Promise<StepSigner>
  deps?: Deps
}

export type Plan = {
  call: string[]
  signer: string
  /** Exact bytes cleared by the independent reviewer for this resume only. */
  reviewSha256?: string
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
  kept?: Kept
}): Opened {
  const { env, wasm, deps, kept } = options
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
  const chain = new Chain(net, deps.fetcher, deps.sleep, kept)
  return { net, expect, wasm, chain }
}

export type Built = {
  tx: Transaction
  maxTime: number
  restores: string[]
  footprint: { readOnly: string[]; readWrite: string[] }
}

/**
 * The transaction as it will be signed. Resources, fee, footprint and
 * authorization come from a simulation; a classic operation has none.
 */
export async function build(
  { net, expect, chain }: Opened,
  planned: Planned,
  from: { address: string; sequence: bigint },
  soroban: boolean
): Promise<Built> {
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
  if (
    expect.version === 3 &&
    BigInt(expect.fees.inclusion) + BigInt(raw.minResourceFee!) >
      BigInt(4_294_967_295)
  )
    throw new Refusal('CEILING', 'the total fee exceeds the envelope field')
  return {
    tx: sdk.assembleTransaction(tx, raw).build(),
    maxTime,
    restores,
    footprint,
  }
}

/** The keys of a step that are archived, read before its simulation. */
export async function archivedOf(chain: Chain, access: Access | undefined) {
  if (!access) return []
  const keys = [...access.reads, ...access.writes]
  const { found } = await chain.entries(keys)
  return keys.filter((_, index) => (found[index]?.remaining ?? 0) < 0)
}

/** Refuses a transaction that is not the planned one, see `envelope.ts`. */
export const checkBuilt = (
  expect: Expectation,
  tx: Transaction,
  planned: Planned,
  access: Access | undefined,
  archived: string[]
) =>
  checkEnvelope(tx, planned.operation, access, archived, (key) =>
    entryName(expect, key)
  )

/** Refuses a fee above the ceiling of the step, or above what its way has left. */
export function checkFee(
  expect: Expectation,
  log: StepLog,
  step: StepName,
  bid: bigint
): void {
  const ceiling = stepCeiling(expect, step)
  if (bid > BigInt(ceiling))
    throw new Refusal(
      'CEILING',
      `the fee can reach ${bid} stroops, the step allows ${ceiling}`
    )
  const way = wayOf(step)
  if (bid > log.left(way))
    throw new Refusal(
      'CEILING',
      `with ${log.charged(way)} stroops charged, a fee of ${bid} can pass the ${expect.fees[way]} for the way ${way}`
    )
}

/** A ledger entry in words; one that no step touches stays a key. */
export function entryName(expect: Expectation, key: string): string {
  if (key === codeKey(expect.newWasmSha256)) return 'new code'
  if (key === codeKey(expect.oldWasmSha256)) return 'old code'
  if (key === instanceKey(expect.nftContractId)) return 'instance'
  for (const role of rolesFor(expect))
    if (key === accountKey(accountFor(expect, role))) return `${role} account`
  return storedName(key, expect.nftContractId) ?? key
}

/**
 * Finds out what became of the envelope that an earlier run left open. From
 * here on no read is older than the last transaction of the log.
 */
export async function settleOpen(chain: Chain, log: StepLog) {
  const line = log.open()
  if (line) {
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
      ...outcome,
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
  const accounts =
    expect.version === 3
      ? await chain.snapshot(
          rolesFor(expect).map((role) => accountKey(expect[role]))
        )
      : chain
  for (const role of rolesFor(expect)) {
    const address = accountFor(expect, role)
    const account = await accounts.account(address)
    read.push({
      role,
      expected:
        BigInt(sequenceFor(expect, role)) + BigInt(log.consumed(address)),
      chain: account?.sequence ?? null,
      account,
    })
  }
  return read
}

function checkSequences(
  sequences: Sequence[],
  expect: Expectation,
  step: StepName
): void {
  for (const { role, expected, chain, account } of sequences) {
    // An admin grant can itself be the reason to roll back. Only the
    // upgrader signs that call. The report still flags all accounts.
    if (expect.version !== 1 && step === 'rollback-code' && role !== 'upgrader')
      continue
    if (chain === null)
      throw new Refusal('SIGNER', `the ${role} account does not exist`)
    if (expect.version === 3 && !account?.onlyMasterSigns)
      throw new Refusal('SIGNER', 'signer policy differs for ' + role)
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

/**
 * What the deployer must be able to spend: what is left of the ceiling for the
 * way forward, and the funding until the minter account is there.
 */
export function deployerNeeds(
  expect: Expectation,
  log: StepLog,
  minterIsThere: boolean
): bigint {
  const left = log.left('forward')
  const fees = left > BigInt(0) ? left : BigInt(0)
  return expect.version !== 1 || minterIsThere
    ? fees
    : fees + BigInt(expect.minterFunding)
}

/** Refuses a funding that the network does not let an account hold. */
export function checkFunding(expect: Expectation, reserve: bigint): void {
  if (expect.version !== 1) return
  const least = reserve * BigInt(2)
  if (BigInt(expect.minterFunding) < least)
    throw new Refusal(
      'FUNDS',
      `the funding of the minter is below the least balance of ${least}`
    )
}

/** The ceilings of the steps with which this account undoes the others. */
export function keptForWayBack(
  expect: Expectation,
  role: SignerRole,
  upgraded = false
) {
  if (expect.version === 3 && role === 'admin') {
    // Before activation only one of these mutually exclusive exits can land.
    const recover = BigInt(expect.fees.steps['resume-rollback'])
    const abort = BigInt(expect.fees.steps['resume-abort'])
    return upgraded || recover >= abort ? recover : abort
  }
  return WAY_BACK.filter(
    (step) =>
      stepsFor(expect).includes(step) &&
      accountFor(expect, SIGNER[step]) === accountFor(expect, role)
  ).reduce((sum, step) => sum + BigInt(stepCeiling(expect, step)), BigInt(0))
}

/**
 * Refuses a step forward that its signer cannot pay for. What the signer needs
 * for the way back must be left after the bid, and the minter account takes
 * its funding and everything the way forward may still cost. Nothing asks this
 * about the way back itself.
 */
export function checkFunds(
  expect: Expectation,
  log: StepLog,
  step: StepName,
  account: AccountState | undefined,
  bid: bigint,
  reserve: bigint
): void {
  const role = SIGNER[step]
  const held = account ? spendable(account, reserve) : BigInt(0)
  const kept = keptForWayBack(expect, role, Boolean(log.landed('upgrade')))
  if (held - bid < kept)
    throw new Refusal(
      'FUNDS',
      `the ${role} can spend ${held} stroops; after a fee of ${bid} it must have ${kept} left for the way back`
    )
  if (step !== 'account') return
  checkFunding(expect, reserve)
  const needed = deployerNeeds(expect, log, false)
  if (held < needed)
    throw new Refusal(
      'FUNDS',
      `the deployer can spend ${held} stroops, the funding and the rest of the forward ceiling are ${needed}`
    )
}

/** How many collectibles there were at the last upgrade, as the log has it. */
export const tokensAtUpgrade = (expect: Expectation, log: StepLog): number =>
  (log.landed('upgrade')?.before as { tokens?: number } | undefined)?.tokens ??
  expect.state.tokenCount

/**
 * A step that landed without a proof is never sent again: its rerun only
 * reads. Until that has proven it, it stops every other step forward. It never
 * stops the way back, which may be the only answer to a proof that fails.
 */
function checkProven(log: StepLog, step: StepName): void {
  const unproven = log.unproven()
  if (unproven.includes(step))
    throw new Refusal(
      'UNPROVEN',
      `step ${step} landed and is not proven; its rerun proves it and sends nothing`
    )
  if (unproven.length > 0 && (wayOf(step) === 'forward' || isResume(step)))
    throw new Refusal(
      'UNPROVEN',
      `step ${unproven[0]} landed and is not proven; run it again first`
    )
}

async function readWindow(c: StepContext, log: StepLog, name: StepName) {
  if (c.expect.version === 1) return undefined
  if (c.expect.version === 3 && name !== 'rollback-code')
    return installedWindow(c, log, name)
  return requireCodeWindow(c, wayOf(name))
}

export type Ready = Built & {
  planned: Planned
  bid: bigint
  source: string
  codeWindow?: Awaited<ReturnType<typeof requireCodeWindow>>
}

/**
 * The one answer to whether a step can run now: `done`, or its transaction,
 * built and checked up to the signature, or a refusal. A dry run, a send and
 * the report all ask here.
 */
export async function gate(
  opened: Opened,
  log: StepLog,
  step: Step,
  sequences: Sequence[],
  c: StepContext
): Promise<'done' | Ready> {
  const { expect, chain } = opened
  checkSequences(sequences, expect, step.name)
  checkProven(log, step.name)
  if (expect.version === 3) {
    log.assertCurrent()
    checkOrder(expect, log, step.name)
  }
  const codeWindow = await readWindow(c, log, step.name)
  if ((await step.state(c)) === 'done') return 'done'

  const role = SIGNER[step.name]
  const source = accountFor(expect, role)
  const { expected: sequence, account } = sequences.find(
    (line) => line.role === role
  )!
  if (!account!.masterSigns)
    throw new Refusal('SIGNER', `the key of the ${role} cannot sign alone`)
  const planned = step.plan(c)
  // Read after `state`, so the code is one that the tool knows.
  const running = step.quiet
    ? (await chain.instance(expect.nftContractId))?.wasmHash
    : undefined
  const access = accessOf(step.name, expect, running)
  const archived = await archivedOf(chain, access)
  if (expect.version === 3 && step.name !== 'restore-roles' && archived.length)
    throw new Refusal(
      'RESTORE',
      'installed steps cannot restore entries inline'
    )
  const from = { address: source, sequence }
  const built = await build(opened, planned, from, step.soroban)
  checkBuilt(expect, built.tx, planned, access, archived)
  const bid = BigInt(built.tx.fee)
  checkFee(expect, log, step.name, bid)
  if (wayOf(step.name) === 'forward')
    checkFunds(expect, log, step.name, account, bid, await chain.baseReserve())
  if (expect.version === 3) {
    if (
      wayOf(step.name) === 'back' &&
      (!account || spendable(account, await chain.baseReserve()) < bid)
    )
      throw new Refusal('FUNDS', 'insufficient balance for ' + step.name)
    if (step.name === 'pause') {
      const admin = sequences.find((s) => s.role === 'admin')?.account
      if (
        !admin ||
        spendable(admin, await chain.baseReserve()) <
          keptForWayBack(expect, 'admin')
      )
        throw new Refusal('FUNDS', 'reserve the admin exit fee before pausing')
    }
    if (step.name !== 'resume-rollback' && step.name !== 'resume-abort') {
      const recover = BigInt(expect.fees.steps['resume-rollback'])
      const rollback = BigInt(expect.fees.steps['rollback-code'])
      const left = log.left('back')
      if (
        left < recover + (step.name === 'rollback-code' ? bid : rollback) ||
        (!log.landed('upgrade') &&
          left < BigInt(expect.fees.steps['resume-abort']))
      )
        throw new Refusal(
          'CEILING',
          'keep enough for recovery and admin resume'
        )
    }
  }
  return {
    ...built,
    restores: step.name === 'restore-roles' ? archived : built.restores,
    planned,
    bid,
    source,
    codeWindow,
  }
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
async function signed(tx: Transaction, signer: StepSigner): Promise<string> {
  const signature = Buffer.from(
    await signer.sign(Buffer.from(tx.hash()), tx.toXDR())
  )
  const { address } = signer
  if (!Keypair.fromPublicKey(address).verify(tx.hash(), signature))
    throw new Refusal('SIGNER', 'the signature is not for this transaction')
  tx.addSignature(address, signature.toString('base64'))
  return tx.toXDR()
}

export async function runStep(options: RunOptions): Promise<RunResult> {
  const { submit = false, deps = realDeps } = options
  const opened = open({ ...options, deps })
  const { net, expect, chain, wasm } = opened
  if (submit && expect.nftContractId === INSTALLED_NFT && expect.version !== 3)
    throw new Refusal(
      'BAD_FILE',
      'the installed collectible requires the four-account journal'
    )
  const ceiling = stepCeiling(expect, options.step)
  const step = STEP[options.step]
  const log = new StepLog(expect, deps.now)
  try {
    if (submit) log.lock()
    const start =
      submit && expect.version === 3
        ? log.recordStart(step.name, options.startAcknowledgements)
        : undefined
    await confirmNetwork(net, deps.fetcher)
    await settleOpen(chain, log)
    const c: StepContext = {
      chain,
      expect,
      wasm,
      tokensAtUpgrade: tokensAtUpgrade(expect, log),
    }
    const name = step.name
    const note = (result: 'passed' | 'failed', lines: string[]) => {
      if (submit) log.append({ event: 'proof', step: name, result, lines })
    }
    /** Reads the result back, and writes down how that went. */
    const prove = async (given: Given) => {
      try {
        if (expect.version === 3 && name !== 'rollback-code')
          await installedWindow(c, log, name)
        const { lines } = await step.prove(c, given)
        note('passed', lines)
        return lines
      } catch (error) {
        if (error instanceof Refusal) note('failed', [error.message])
        throw error
      }
    }

    const sequences = await readSequences(opened, log)
    const unproven = log.unproven()
    if (unproven.includes(name)) {
      checkSequences(sequences, expect, name)
      const proof = await prove({ sent: false, ...log.landed(name) })
      return { step: name, status: 'done', proof }
    }
    const reviewPin = options.reviewSha256
    const reviewNow = () => {
      if (expect.version !== 3 || !isResume(name)) return undefined
      log.requireReviewedHistory()
      // The reviewer pinned the journal just before the start was recorded.
      // A newly resolved envelope requires fresh review of its outcome first.
      if (start && log.journalSha256() !== start.after)
        throw new Refusal(
          'LOG_ANCHOR',
          'review the updated journal before resuming'
        )
      if (!options.review || !reviewPin)
        throw new Refusal('LOG_ANCHOR', 'no independent resume review')
      const bytes = Buffer.from(options.review())
      if (sha256(bytes) !== reviewPin)
        throw new Refusal('LOG_ANCHOR', 'independent review digest differs')
      const review = checkReview(
        parseJson(bytes, 'the resume review'),
        {
          step: name,
          runId: expect.runId,
          expectation: digest(expect),
          journalSha256: start?.before ?? log.journalSha256(),
          runningHash:
            name === 'resume' ? expect.newWasmSha256 : expect.oldWasmSha256,
        },
        log.latestLedger(),
        deps.now()
      )
      chain.floor = Math.max(chain.floor, review.ledger)
      return reviewPin
    }
    const review = reviewNow()
    const passed = unproven
    const ready = await gate(opened, log, step, sequences, c)
    if (ready === 'done') {
      const landed = log.landed(name)
      const lines = step.nothing ? [step.nothing] : []
      if (passed.length > 0) lines.push(`passed, not proven: ${passed}`)
      if (!step.nothing || landed)
        lines.push(...(await prove({ sent: false, ...landed })))
      else note('passed', lines)
      return { step: name, status: 'done', proof: lines }
    }

    const quietNow = async () => {
      if (typeof options.quiet !== 'function')
        throw new Refusal('QUIET', 'no source of the quiet statement is given')
      return checkQuiet(await options.quiet(), expect, deps.now())
    }
    const quiet =
      step.quiet && (isResume(name) || submit || options.quiet !== undefined)
        ? await quietNow()
        : undefined
    const { tx, maxTime, restores, planned, source } = ready
    const bid = String(ready.bid)
    const notes = (await step.notes?.(c)) ?? []
    const before = submit ? await step.before?.(c) : undefined
    const latest = await chain.closeTime()
    const plan: Plan = {
      call: planned.call,
      signer: source,
      ...(review ? { reviewSha256: review } : {}),
      approvedUpTo: ceiling,
      bidEstimate: bid,
      restores: restores.map((key) => entryName(expect, key)),
      notes,
      ledgerClosedAt: new Date(latest * 1000).toISOString(),
      secondsLeft: maxTime - latest,
      // Ties a send to its dry run. The sequence number ends its use with the
      // next transaction of the signer.
      confirm: digest([
        digest(expect),
        ...(review ? [review] : []),
        ...(ready.codeWindow ? [ready.codeWindow] : []),
        quiet && [
          quiet.nftContractId,
          quiet.coreContractId,
          quiet.balanceContractId,
          quiet.chainEpoch,
          quiet.deployment,
        ],
        name,
        callDigest(tx, net.passphrase),
        tx.source,
        tx.sequence,
        restores,
        ceiling,
        expect.fees.forward,
        expect.fees.back,
      ]).slice(0, 12),
    }
    if (!submit) return { step: name, status: 'planned', plan, proof: [] }
    if (options.confirm !== plan.confirm)
      throw new Refusal(
        'CONFIRM',
        `this call has the confirmation value ${plan.confirm}; compare it with the dry run`
      )

    // A human may wait at either signer prompt. A different running hash,
    // storage, required role, pause or signing sequence invalidates this simulation.
    const recheck = async () => {
      if (!ready.codeWindow) return
      if (expect.version === 3) {
        log.assertCurrent()
        reviewNow()
        if (step.quiet) await quietNow()
      }
      checkSequences(await readSequences(opened, log), expect, name)
      // Keep the complete installed snapshot as the final state read.
      const due = expect.version === 3 ? await step.state(c) : undefined
      const current = await readWindow(c, log, name)
      if (
        digest(current) !== digest(ready.codeWindow) ||
        (due ?? (await step.state(c))) !== 'due'
      )
        throw new Refusal(
          'STATE_DIFFERS',
          'the contract changed after simulation'
        )
    }
    if (expect.version === 3) await recheck()
    const signer = await options.signers?.(SIGNER[name], source)
    if (!signer) throw new Refusal('SIGNER', 'no signer is given')
    if (signer.address !== source)
      throw new Refusal('SIGNER', `the signer is not ${source}`)
    await recheck()
    // The last thing before the signature: getting the signer can take long.
    if (maxTime - (await chain.closeTime()) < SIGN_SECONDS)
      throw new Refusal(
        'TOO_LATE',
        `under ${SIGN_SECONDS} seconds are left to sign; run the step again`
      )
    const envelope = await signed(tx, signer)
    const hash = Buffer.from(tx.hash()).toString('hex')
    // Signing can wait for a person: what may have changed is read again.
    let closedAt: number
    try {
      if (expect.version !== 3) {
        await recheck()
        if (step.quiet) await quietNow()
      }
      await confirmNetwork(net, deps.fetcher)
      if (expect.version === 3) await recheck()
      closedAt = await chain.closeTime()
      const now = Math.max(closedAt, Math.floor(deps.now() / 1000))
      if (maxTime - now < SEND_SECONDS)
        throw new Refusal(
          'TOO_LATE',
          `the signature took too long: under ${SEND_SECONDS} seconds are left; run the step again`
        )
      // The last network read can also take time. Check the independent
      // pin and age before recording the dispatch, with no further wait.
      reviewNow()
    } catch (error) {
      const reason = error instanceof Refusal ? error.code : 'a failed read'
      log.append({ event: 'unsent', step: name, hash, reason })
      throw error
    }
    log.append({
      event: 'sending',
      step: name,
      hash,
      signer: source,
      sequence: tx.sequence,
      closedAt,
      maxTime,
      bid,
      restores: plan.restores,
      ...(passed.length > 0 ? { passed } : {}),
      ...(before === undefined ? {} : { before }),
    })
    // Whatever the send answers, only the ledger says what became of it.
    await chain.send(envelope).catch(() => undefined)
    const outcome = await waitFor(chain, deps, hash, { closedAt, maxTime, bid })
    log.append({ event: 'outcome', step: name, hash, ...outcome })
    if (outcome.status === 'absent')
      throw new Refusal('TX_ABSENT', `envelope ${hash} never landed`)
    if (outcome.status === 'failed')
      throw new Refusal('TX_FAILED', `transaction ${hash} failed`)

    const { ledger, feeCharged } = outcome
    chain.floor = ledger
    const proof = await prove({ sent: true, before, ledger })
    return {
      step: name,
      status: 'sent',
      plan,
      hash,
      bid,
      ledger,
      feeCharged,
      proof,
    }
  } finally {
    log.unlock()
  }
}
