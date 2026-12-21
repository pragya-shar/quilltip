/**
 * Composition for checked adds. There is deliberately no client-callable
 * funding action until the signer policy, checked Tab and indexer are ready.
 * The store methods each run in a separate transaction.
 */
import type { RpcClient } from '../chain/rpc'
import { TESTNET_PASSPHRASE } from '../stellarNetwork'
import type { Add, Choice, reserve } from './fundingStore'
import { specForAdd } from './fundingStore'
import type { fundingWindow } from './fundingReconcile'
import {
  otherDeposit,
  readExecution,
  readFee,
  type DecodeReceipt,
  type ExecutionEvidence,
  type FeeEvidence,
} from './fundingProof'
import { refuse } from './policy'
import {
  runPrepare,
  runSubmit,
  type SponsorDeps,
  type SponsorServer,
} from './run'

type FundingStore = {
  reserve(
    choice: Choice,
    latestLedger: number | null
  ): ReturnType<typeof reserve>
  release(id: string, entries: string[], latestLedger: number): Promise<void>
  refuseUnreleased(id: string): Promise<void>
  claim(id: string): Promise<Add>
  dispatch(
    id: string,
    hash: string,
    fee: string,
    maxTime: number,
    source: string
  ): Promise<void>
}

export type Limits = {
  ledger: number
  paused: boolean
  token: string
  unlock: number
  minDeposit: bigint
  maxBalance: bigint
  balanceIncludingGift: bigint
  availableAtAddress: bigint
  maxKeyLimit: bigint
}

type Runtime = {
  store: FundingStore
  latestLedger(): Promise<number>
  // Server readiness, allowlisted checked Tab executable, fresh on-chain
  // account and limits. Never use a value supplied by the browser.
  ready(row: Add): Promise<{ deps: SponsorDeps; limits: Limits }>
  verifySigner(row: Add, signed: string[]): Promise<void>
}

async function checked(runtime: Runtime, row: Add) {
  const { deps: d, limits: l } = await runtime.ready(row)
  const spec = specForAdd(row)
  if (
    d.passphrase !== TESTNET_PASSPHRASE ||
    d.cfg.publicKey !== row.funding.sponsorSource ||
    d.sponsor.publicKey() !== row.funding.sponsorSource ||
    d.cfg.tabContractId !== spec.tabContractId ||
    d.cfg.tokenContractId !== spec.tokenContractId ||
    l.token !== spec.tokenContractId ||
    l.paused !== false ||
    l.unlock !== row.funding.expectedUnlock ||
    !Number.isInteger(l.ledger) ||
    l.ledger < row.funding.firstLedger - 1 ||
    l.ledger >= row.funding.lastValid ||
    ![
      l.minDeposit,
      l.maxBalance,
      l.balanceIncludingGift,
      l.availableAtAddress,
      l.maxKeyLimit,
    ].every((n) => typeof n === 'bigint') ||
    l.minDeposit <= BigInt(0) ||
    l.balanceIncludingGift < BigInt(0) ||
    spec.amount < l.minDeposit ||
    spec.amount + l.balanceIncludingGift > l.maxBalance ||
    spec.amount > l.availableAtAddress ||
    (spec.key &&
      (spec.key.spendLimit > l.maxKeyLimit || spec.key.validUntil <= l.ledger))
  )
    refuse('SPONSOR_INVALID', 'Review the account and amount again.')
  return { d, spec }
}

export async function prepareAdd(runtime: Runtime, choice: Choice) {
  const { store } = runtime
  // A lookup during a node outage can still return the existing review.
  // The mutation requires a ledger only when opening a new one.
  const ledger = await runtime.latestLedger().catch(() => null)
  const attempt = await store.reserve(choice, ledger)
  if (attempt.kind !== 'reserved') return attempt
  const { row } = attempt
  const { requestId } = row
  try {
    const { d, spec } = await checked(runtime, row)
    const prepared = await runPrepare(
      d,
      { ...spec, key: spec.key ? { ...spec.key, extractable: false } : null },
      Date.now()
    )
    await store.release(requestId, prepared.entries, prepared.latestLedger)
    return {
      kind: 'review',
      requestId,
      reader: row.reader,
      tabContractId: spec.tabContractId,
      tokenContractId: spec.tokenContractId,
      chainEpoch: row.funding.chainEpoch,
      call: row.call,
      amount: row.amount,
      quotedCents: row.funding.quotedCents ?? null,
      key: row.key,
      check: spec.funding!,
      entries: prepared.entries,
      expiration: prepared.maxExpiration,
      contexts: prepared.contexts,
    } as const
  } catch (error) {
    // Release may have committed before its reply was lost. Only a still
    // reserved record can be closed here, re-read by ID in the mutation.
    await store.refuseUnreleased(requestId)
    throw error
  }
}

export async function submitAdd(
  runtime: Runtime,
  requestId: string,
  signed: string[]
) {
  const { store } = runtime
  const row = await store.claim(requestId)
  const { d, spec } = await checked(runtime, row)
  await runtime.verifySigner(row, signed)
  // A send error is not a reader outcome. Even a refused envelope can
  // coexist with a successful relay of the very same approval.
  await runSubmit(d, spec, row.entries, signed, row.maxExpiration, {
    reserveSignature: (hash, fee, maxTime) =>
      store.dispatch(requestId, hash, fee, maxTime, d.sponsor.publicKey()),
  })
  return { kind: 'checking', requestId } as const
}

export async function readAdd(
  row: Add,
  deps: {
    events: Pick<RpcClient, 'getEvents'>
    server: Pick<SponsorServer, 'getTransaction'>
    decode: DecodeReceipt
    window: (row: Add) => ReturnType<typeof fundingWindow>
  }
) {
  const execution: ExecutionEvidence =
    !row.fundingOpen ||
    row.fundingParked ||
    row.status === 'reserved' ||
    row.funding.execution
      ? { kind: 'waiting' }
      : await readExecution(
          row,
          deps.events,
          deps.server,
          TESTNET_PASSPHRASE,
          deps.decode
        )
  const fee = await readFee(row, deps.server, TESTNET_PASSPHRASE)
  if (execution.kind === 'absent') {
    const candidates = await deps.window(row)
    if (Array.isArray(candidates)) {
      execution.unrelated = []
      for (const event of candidates) {
        if (!(await otherDeposit(row, event, deps.server, TESTNET_PASSPHRASE)))
          break
        execution.unrelated.push(event)
      }
    }
  }
  return { execution, fee }
}

export async function checkAdd(
  row: Add,
  deps: Parameters<typeof readAdd>[1] & {
    record: (
      row: Add,
      execution: ExecutionEvidence,
      fee: FeeEvidence
    ) => Promise<
      { pollIndex: boolean; overflow?: boolean; conflict?: boolean } | undefined
    >
    pollIndex: () => Promise<void>
  }
) {
  const { execution, fee } = await readAdd(row, deps)
  const outcome = await deps.record(row, execution, fee)
  if (outcome?.pollIndex) await deps.pollIndex()
  return outcome
}
