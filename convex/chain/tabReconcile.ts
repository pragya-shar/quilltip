/**
 * Settlement reserves whose `TabSettled` event was never indexed
 * (05-flows-and-admin.md, section 5.6; 07-security-and-recovery.md, I-22;
 * docs/operations/chain-runbook.md, "Stale settlement reserves").
 *
 * A settled amount stays reserved (`tabAccounts.settledUnindexed`) until its
 * event debits `confirmedBalance`. If the event is lost (an indexer gap
 * beyond RPC retention, a restore), an absolute balance from a later ledger
 * usually releases it (`releaseIncludedReserves`). For the rest an operator
 * reconciles the account against the contract:
 *
 * 1. `snapshot` records the account and its pairs.
 * 2. `run` reads the contract's `account(reader)` balance and `gift(reader)`
 *    at a ledger L0, `paid(reader, key_id, writer)` for each pair, and the
 *    balance and gift again at a ledger L1 (`advanceRead`), at most
 *    `CALLS_PER_RUN` calls per invocation. The RPC reads only the newest
 *    ledger, and the indexer applies the newest ledger once a minute, so L1
 *    is usually a little ahead of the indexer: `run` waits until the
 *    indexer has applied L1 (`reconcileWhenIndexed`).
 * 3. `reconcile` checks that nothing changed since the snapshot, that the
 *    indexer has applied every event up to L = L1, that no event changed
 *    the reader after L0 (so every read holds at L), and that the balance gap is
 *    explained by the missing paid ranges. It then applies the contract's
 *    balance as the absolute balance at the end of L and marks each pair's
 *    `[0, paid]` as indexed, which releases its reserve. A missing event
 *    that arrives later is older than that balance (no debit) and its range
 *    is already indexed (no release), so nothing is counted twice.
 *
 * Every function here is internal except the operations read, which is
 * limited to `OPS_USER_IDS`.
 */
import { getAuthUserId } from '@convex-dev/auth/server'
import { v } from 'convex/values'
import {
  Account,
  Address,
  Contract,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import {
  internalAction,
  internalMutation,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from '../_generated/server'
import { readChainEnv, type ChainEnv } from '../lib/chain/env'
import { createBackendRpcClient, type RpcClient } from '../lib/chain/rpc'
import { extraBalanceContracts } from '../lib/chain/tokens'
import {
  applyPairSettlement,
  pairOutstanding,
  pairUnindexed,
  pruneBalanceDebits,
  readerSpendable,
  recordReserveRelease,
  releasePairReserve,
  tabAccountForReader,
} from '../lib/chain/tabLedger'
import {
  applyPendingGiftDebits,
  eventReader,
  giftDebitsAfter,
  pruneGiftDebits,
  recordedEventId,
} from '../lib/chain/tabEventHandlers'
import { opsUserIds } from './indexer'

const ZERO = BigInt(0)
const big = (value: string) => BigInt(value)

/** Any valid account works as the source of a view simulation. */
const VIEW_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

/** An hour: the operations check reports reserves older than this. */
export const STALE_RESERVE_MS = 60 * 60 * 1000

/**
 * An event id after every event of `ledger` and before every event of the
 * next ledger: the RPC id is the zero-padded TOID (`ledger << 32 | tx << 12
 * | op`, transactions numbered from 1) and an event index.
 */
export function endOfLedgerEventId(ledger: number): string {
  const toid = (BigInt(ledger) + BigInt(1)) << BigInt(32)
  return `${toid.toString().padStart(19, '0')}-0000000000`
}

type Pair = { keyId: number; writer: string }

const pairValidator = v.object({ keyId: v.number(), writer: v.string() })

function pairKey(p: Pair): string {
  return `${p.keyId}:${p.writer}`
}

async function accountVouchers(
  ctx: QueryCtx | MutationCtx,
  tabAccountId: Id<'tabAccounts'>
): Promise<Doc<'tabVouchers'>[]> {
  return ctx.db
    .query('tabVouchers')
    .withIndex('by_pair', (q) => q.eq('tabAccountId', tabAccountId))
    .collect()
}

/** The account and pair figures a reconciliation depends on. */
function stateDigest(
  account: Doc<'tabAccounts'>,
  vouchers: Doc<'tabVouchers'>[]
): string {
  return JSON.stringify({
    a: [
      account.status,
      account.confirmedBalance,
      account.outstanding,
      account.settledUnindexed ?? '0',
      account.balanceEventId ?? null,
      account.settledSinceBalance,
      // A gift that moved since the snapshot makes the read's gift stale.
      account.gift ?? '0',
      account.giftEventId ?? null,
    ],
    v: vouchers
      .map((row) => [
        String(row._id),
        row.state,
        row.cumulative,
        row.paidOnChain,
        row.indexedPaid ?? null,
      ])
      .sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)),
  })
}

/**
 * The account `run` reconciles for a reader: the one in `TAB_CONTRACT_ID`,
 * or the one in the balance contract `named`. None in a contract the
 * deployment does not list, so such an account is never read or changed here.
 */
async function reconciledAccount(
  ctx: QueryCtx,
  readerAddress: string,
  named: string | undefined
): Promise<Doc<'tabAccounts'> | null> {
  const { tabContractId: own, chainEpoch } = readChainEnv()
  const tabContractId = named ?? own
  if (!tabContractId) return null
  if (
    tabContractId !== own &&
    !extraBalanceContracts().contracts.includes(tabContractId)
  ) {
    return null
  }
  return tabAccountForReader(ctx, { readerAddress, tabContractId, chainEpoch })
}

/**
 * The reader's account and its contract now: what a `resume` must name
 * before `run` goes on with it.
 */
export const resumeAccountOf = internalQuery({
  args: { reader: v.string(), tabContractId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const account = await reconciledAccount(
      ctx,
      args.reader,
      args.tabContractId
    )
    return account
      ? { tabAccountId: account._id, tabContractId: account.tabContractId }
      : null
  },
})

/** Step 1: the account to reconcile, its pairs, and a digest of its state. */
export const snapshot = internalQuery({
  args: {
    reader: v.string(),
    keyId: v.optional(v.number()),
    writer: v.optional(v.string()),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const account = await reconciledAccount(
      ctx,
      args.reader,
      args.tabContractId
    )
    if (!account) return null
    const vouchers = await accountVouchers(ctx, account._id)
    const scoped = vouchers.filter(
      (row) =>
        (args.keyId === undefined || row.keyId === args.keyId) &&
        (args.writer === undefined || row.writerAddress === args.writer)
    )
    return {
      tabAccountId: account._id,
      readerAddress: account.readerAddress,
      tabContractId: account.tabContractId,
      digest: stateDigest(account, vouchers),
      pairs: scoped.map((row) => ({
        keyId: row.keyId,
        writer: row.writerAddress,
      })),
      /** Keys the server holds unmarked: the only marks worth reading. */
      unmarkedKeyIds: await unmarkedKeys(ctx, account._id),
      hasGrants: await serverHasGrants(ctx, account),
    }
  },
})

/**
 * Whether the server's copy shows that a grant reached this reader: a gift,
 * a grant event handled (`grantSeenAt`, set only by the grant handlers; a
 * reconciliation's own `giftEventId` does not count), or a granted key.
 * Not covered: grant events missing from the server's copy together with a
 * node that misreports the old code; and a revoked granted key keeps its
 * mark, so it still counts.
 */
async function serverHasGrants(
  ctx: QueryCtx,
  account: Doc<'tabAccounts'>
): Promise<boolean> {
  if (BigInt(account.gift ?? '0') > BigInt(0)) return true
  if (account.grantSeenAt !== undefined) return true
  const granted = await ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) => q.eq('tabAccountId', account._id))
    .filter((q) => q.eq(q.field('granted'), true))
    .first()
  return granted !== null
}

async function unmarkedKeys(
  ctx: QueryCtx,
  tabAccountId: Id<'tabAccounts'>
): Promise<number[]> {
  const ids: number[] = []
  const keys = ctx.db
    .query('tabSessionKeys')
    .withIndex('by_account_key', (q) => q.eq('tabAccountId', tabAccountId))
  for await (const key of keys) if (key.granted !== true) ids.push(key.keyId)
  return ids
}

export type ChainRead = {
  /** L1: the ledger of the closing account read. */
  ledger: number
  /**
   * L0: the ledger of the opening account read. The pairs are read at
   * ledgers from L0 to L1; `reconcile` refuses when an event names the
   * reader in a ledger after L0 and at or before L1, so every read holds
   * at L1. Unset: every read was at L1.
   */
  fromLedger?: number
  balance: string
  /**
   * The unspent gift (`gift(reader)`), part of `balance`; `advanceRead`
   * always sets it. Unset leaves the stored gift (`reconcile`).
   */
  gift?: string
  /**
   * Of the keys the server holds unmarked, those the contract marks as
   * granted (`is_granted_key`). A mark is written once and never cleared
   * (`contracts/tab/src/storage.rs`, `set_granted`), so its ledger does
   * not matter.
   */
  granted?: number[]
  /**
   * The keys whose marks were read: the snapshot's unmarked keys. With it,
   * `reconcile` refuses `CHANGED` while the account holds an unmarked key
   * outside it (a key row that arrived after the snapshot).
   */
  marksRead?: number[]
  paid: Array<Pair & { paid: string }>
}

/** View calls in one invocation of `run`; the rest continue in another. */
export const CALLS_PER_RUN = 50

/**
 * Time one invocation spends on view calls before it continues in the next
 * one. With one call in flight (`RPC_TIMEOUT_MS`) and the wait for the
 * indexer (`INDEXER_WAIT_MS`) it stays below Convex's 10-minute action
 * limit, so the invocation can still write its result line.
 */
export const READ_TIME_MS = 300_000

/** Account reads that change, or pairs read before L0, before `run` stops. */
export const READ_ATTEMPTS = 3

/** How far a reconciliation read has come; carried from run to run. */
export type ReadProgress = {
  /** Of the snapshot's unmarked keys, how many marks were read. */
  marksRead: number
  granted: number[]
  /** The opening account read (L0), once made. */
  start: { ledger: number; balance: string; gift: string } | null
  /** The pairs read so far, in snapshot order. */
  paid: Array<Pair & { paid: string }>
  /** The highest ledger of a pair read. */
  pairLedger: number
  /** Reads started again because the account moved. */
  restarts: number
  /**
   * Whether the contract has the grant views (`gift`, `is_granted_key`):
   * unset until the first of them answers. A Tab from before the grant
   * work has neither; it reads as no gift and no marks.
   */
  grantViews?: boolean
  /**
   * The server's copy shows a gift, a gift event or a granted key: the Tab
   * then cannot be the code from before grants, so missing grant views stop
   * the read. Set from the snapshot at each step.
   */
  serverHasGrants?: boolean
}

export const NEW_READ: ReadProgress = {
  marksRead: 0,
  granted: [],
  start: null,
  paid: [],
  pairLedger: 0,
  restarts: 0,
}

const readProgressValidator = v.object({
  marksRead: v.number(),
  granted: v.array(v.number()),
  start: v.union(
    v.null(),
    v.object({ ledger: v.number(), balance: v.string(), gift: v.string() })
  ),
  paid: v.array(
    v.object({ keyId: v.number(), writer: v.string(), paid: v.string() })
  ),
  pairLedger: v.number(),
  restarts: v.number(),
  grantViews: v.optional(v.boolean()),
  serverHasGrants: v.optional(v.boolean()),
})

/** A view call the RPC refused: its text, ledger and diagnostic events. */
export class ViewError extends Error {
  constructor(
    readonly method: string,
    readonly rpcError: string,
    readonly latestLedger: number,
    readonly events: string[]
  ) {
    super(`${method}: ${rpcError}`)
    this.name = 'ViewError'
  }
}

const NO_FUNCTION = 'trying to invoke non-existent contract function'

/** Whether a diagnostic event is the host's error for `method` missing on `contractId`. */
function namesMissing(
  event: string,
  method: string,
  contractId: string
): boolean {
  try {
    const e = xdr.DiagnosticEvent.fromXDR(event, 'base64').event
    if (!e.contractId) return false
    const from = StrKey.encodeContract(
      Buffer.from(
        (e.contractId as unknown as { value: Uint8Array }).value ?? e.contractId
      )
    )
    if (from !== contractId) return false
    const body = e.body.v0
    const topic = body.topics[0]
    if (!topic || scValToNative(topic) !== 'error') return false
    const data = scValToNative(body.data)
    return (
      Array.isArray(data) &&
      data[0] === NO_FUNCTION &&
      String(data[1]) === method
    )
  } catch {
    return false
  }
}

/**
 * A view call that the host refused because the contract's code has no
 * function `method`. The testnet RPC answers a simulation of `gift` on the
 * Tab from before the grant work with `HostError: Error(WasmVm, MissingValue)`
 * in `error`, and names the function in a diagnostic event of that Tab:
 * `["trying to invoke non-existent contract function", "gift"]`. Both are
 * required: the same error code also comes from other faults, and only the
 * event names the contract. A missing storage entry is
 * `Error(Storage, MissingValue)` and never matches.
 */
export function isMissingFunction(
  error: unknown,
  method: string,
  contractId: string
): boolean {
  const text = error instanceof Error ? error.message : String(error)
  if (!/Error\(WasmVm, MissingValue\)/.test(text)) return false
  return (
    error instanceof ViewError &&
    error.events.some((e) => namesMissing(e, method, contractId))
  )
}

/**
 * Whether the contract is the Tab from before the grant work, after one
 * grant view was refused as missing: `config` answers (the contract and
 * its code are there) and the other grant view is refused as missing too.
 * Anything else is a fault and the read stops, so a fault is never read as
 * no gift.
 */
async function isPreGrantTab(
  view: View,
  missing: 'gift' | 'is_granted_key',
  readerArg: xdr.ScVal,
  contractId: string
): Promise<boolean> {
  let config: { codeHashes: string[] }
  try {
    config = await view('config', [])
  } catch {
    return false
  }
  // The answer must have run the code the setting names: its footprint
  // reads that contract code.
  if (!config.codeHashes.includes(PRE_GRANT_TAB_WASM)) {
    throw new Error(
      `The Tab has no grant views, but its config answer did not run the code ${PRE_GRANT_TAB_WASM.slice(0, 8)}…; the read stops.`
    )
  }
  try {
    if (missing === 'gift') {
      await view('is_granted_key', [
        readerArg,
        nativeToScVal(0, { type: 'u32' }),
      ])
    } else {
      await view('gift', [readerArg])
    }
    return false
  } catch (error) {
    const other = missing === 'gift' ? 'is_granted_key' : 'gift'
    return isMissingFunction(error, other, contractId)
  }
}

/**
 * SHA-256 of the Tab's Wasm from before the grant work (the deployed
 * testnet code; `contracts/tab/testdata/tab_v3_2773ff1e.wasm`).
 */
export const PRE_GRANT_TAB_WASM =
  '2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f'

/**
 * Whether the operator declared that the Tab runs the code from before the
 * grant work: `TAB_PRE_GRANT_WASM` is exactly `PRE_GRANT_TAB_WASM`. Only
 * then may missing grant views read as no gift and no marks; otherwise the
 * read stops. Unset it before the Tab is upgraded, so that an RPC answer
 * from the old code after the upgrade can never lift a fence.
 */
export function preGrantTabDeclared(): boolean {
  return process.env.TAB_PRE_GRANT_WASM?.trim() === PRE_GRANT_TAB_WASM
}

/**
 * A grant view (`gift`, `is_granted_key`), or null when the contract is the
 * Tab from before the grant work (`isPreGrantTab`, checked once per read,
 * and `preGrantTabDeclared`): `p.grantViews` records the answer for the
 * rest of the read.
 */
async function grantView(
  view: View,
  p: ReadProgress,
  method: 'gift' | 'is_granted_key',
  args: xdr.ScVal[],
  contractId: string
): Promise<{ value: unknown; ledger: number } | null> {
  if (p.grantViews === false) return null
  try {
    const read = await view(method, args)
    if (p.grantViews === undefined && preGrantTabDeclared()) {
      // The Tab answers the grant views, so it runs newer code, while the
      // setting still says it does not: unset TAB_PRE_GRANT_WASM.
      console.error(
        JSON.stringify({
          code: 'CHAIN_TAB_PRE_GRANT_WASM_STALE',
          method,
          contractId,
        })
      )
    }
    p.grantViews = true
    return read
  } catch (error) {
    if (
      p.grantViews === undefined &&
      isMissingFunction(error, method, contractId)
    ) {
      requirePreGrantDeclared()
      if (p.serverHasGrants) {
        throw new Error(
          "The Tab answers that it has no grant views, but the server's copy of this reader shows a gift or a granted key; the read stops."
        )
      }
      if (await isPreGrantTab(view, method, args[0]!, contractId)) {
        p.grantViews = false
        return null
      }
    }
    throw error
  }
}

/** Stops the read unless `preGrantTabDeclared`. */
function requirePreGrantDeclared(): void {
  if (!preGrantTabDeclared()) {
    throw new Error(
      `The Tab has no grant views and TAB_PRE_GRANT_WASM is not ${PRE_GRANT_TAB_WASM.slice(0, 8)}… (the code from before them); the read stops.`
    )
  }
}

async function viewAt(
  rpc: RpcClient,
  passphrase: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[]
): Promise<{ value: unknown; ledger: number; codeHashes: string[] }> {
  const tx = new TransactionBuilder(new Account(VIEW_SOURCE, '0'), {
    fee: '100',
    networkPassphrase: passphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build()
  const result = await rpc.simulateTransaction(tx.toXdr())
  if (result.error || !result.retvalXdr) {
    throw new ViewError(
      method,
      result.error ?? 'no return value',
      result.latestLedger,
      result.events ?? []
    )
  }
  return {
    value: scValToNative(xdr.ScVal.fromXdr(result.retvalXdr, 'base64')),
    ledger: result.latestLedger,
    codeHashes: codeHashesOf(result.transactionData ?? null),
  }
}

/**
 * The contract code hashes (lowercase hex) a simulation's footprint reads:
 * the code the contract ran. Empty when the answer carries no footprint.
 */
export function codeHashesOf(transactionData: string | null): string[] {
  if (!transactionData) return []
  try {
    const data = xdr.SorobanTransactionData.fromXDR(transactionData, 'base64')
    const footprint = data.resources.footprint
    return [...footprint.readOnly, ...footprint.readWrite]
      .filter((key) => key.type === 'contractCode')
      .map((key) =>
        Buffer.from(
          (
            key as unknown as {
              contractCode: { hash: { toXDR(): Uint8Array } }
            }
          ).contractCode.hash.toXDR()
        ).toString('hex')
      )
  } catch {
    return []
  }
}

type View = (
  method: string,
  args: xdr.ScVal[]
) => Promise<{ value: unknown; ledger: number; codeHashes: string[] }>

/** `account(reader)` and `gift(reader)`, or null when their ledgers differ. */
async function readAccountAndGift(
  view: View,
  readerArg: xdr.ScVal,
  p: ReadProgress,
  contractId: string
): Promise<{ ledger: number; balance: string; gift: string } | null> {
  const account = await view('account', [readerArg])
  const gift = await grantView(view, p, 'gift', [readerArg], contractId)
  if (gift && account.ledger !== gift.ledger) return null
  const value = account.value as { balance?: bigint } | null | undefined
  return {
    ledger: account.ledger,
    // A reader without an account on chain (after a withdrawal) has 0.
    balance: BigInt(value?.balance ?? 0).toString(),
    // A contract without the grant views has no gift.
    gift: BigInt((gift?.value as bigint | null | undefined) ?? 0).toString(),
  }
}

/** Starts the account and pair reads again; the marks stand. */
function restart(p: ReadProgress): ReadProgress {
  if (p.restarts + 1 >= READ_ATTEMPTS) {
    throw new Error('The chain moved during every read; try again.')
  }
  return {
    ...forgetCodeDecision(p),
    start: null,
    paid: [],
    pairLedger: 0,
    restarts: p.restarts + 1,
  }
}

/**
 * The progress with no decision on whether the contract has the grant
 * views: the next read asks again. Marks skipped because the views were
 * missing are read again too, so a key granted under newer code is never
 * left unmarked. Used at a restart and when a read resumes in another
 * invocation (a decision never crosses invocations).
 */
export function forgetCodeDecision(p: ReadProgress): ReadProgress {
  return {
    ...p,
    ...(p.grantViews === false ? { marksRead: 0, granted: [] } : {}),
    grantViews: undefined,
  }
}

/**
 * Step 2, at most `budget` view calls: the marks of the unmarked keys, the
 * opening `account` and `gift` (L0), each pair's `paid`, and the closing
 * `account` and `gift` (L1). Returns the progress to continue from, or the
 * finished read.
 *
 * - The pairs are not bound to one ledger: each read must be at or after
 *   L0 (a node behind the opening read starts the reads again), and L1 at or
 *   after every pair read.
 * - The closing balance and gift must equal the opening ones, else the reads
 *   start again. `reconcile` then refuses if any event names the reader
 *   after L0 and at or before L1.
 */
export async function advanceRead(
  rpc: RpcClient,
  chain: Pick<ChainEnv, 'passphrase'>,
  tabContractId: string,
  reader: string,
  pairs: Pair[],
  unmarkedKeyIds: number[],
  progress: ReadProgress,
  budget: number = CALLS_PER_RUN,
  /** Epoch ms after which no new call starts (`READ_TIME_MS`). */
  deadline: number = Infinity,
  /** The server's copy shows a gift, a gift event or a granted key. */
  hasGrants: boolean = false
): Promise<{ progress: ReadProgress } | { read: ChainRead }> {
  if (budget < 2) throw new Error('advanceRead: the budget is below 2 calls')
  let calls = 0
  const timeLeft = () => Date.now() < deadline
  const view: View = (method, args) => {
    calls++
    return viewAt(rpc, chain.passphrase, tabContractId, method, args)
  }
  const readerArg = new Address(reader).toScVal()
  const p: ReadProgress = {
    ...progress,
    granted: [...progress.granted],
    serverHasGrants: hasGrants,
  }

  while (p.marksRead < unmarkedKeyIds.length && calls < budget && timeLeft()) {
    const keyId = unmarkedKeyIds[p.marksRead]!
    const read = await grantView(
      view,
      p,
      'is_granted_key',
      [readerArg, nativeToScVal(keyId, { type: 'u32' })],
      tabContractId
    )
    // A contract without the grant views marks no key.
    if (!read) {
      p.marksRead = unmarkedKeyIds.length
      break
    }
    if (read.value === true) p.granted.push(keyId)
    p.marksRead++
  }
  if (p.marksRead < unmarkedKeyIds.length) return { progress: p }

  if (!p.start) {
    if (budget - calls < 2 || !timeLeft()) return { progress: p }
    const start = await readAccountAndGift(view, readerArg, p, tabContractId)
    if (!start) return { progress: restart(p) }
    p.start = start
  }

  while (p.paid.length < pairs.length && calls < budget && timeLeft()) {
    const pair = pairs[p.paid.length]!
    const read = await view('paid', [
      readerArg,
      nativeToScVal(pair.keyId, { type: 'u32' }),
      new Address(pair.writer).toScVal(),
    ])
    if (read.ledger < p.start.ledger) return { progress: restart(p) }
    p.paid = [
      ...p.paid,
      { ...pair, paid: BigInt(read.value as bigint).toString() },
    ]
    p.pairLedger = Math.max(p.pairLedger, read.ledger)
  }
  if (p.paid.length < pairs.length) return { progress: p }

  const closing = p.grantViews === false ? 3 : 2
  if (budget - calls < closing || !timeLeft()) return { progress: p }
  const end = await readAccountAndGift(view, readerArg, p, tabContractId)
  // Read as a Tab without the grant views: that holds only if `gift` is
  // still missing at or after the closing read's ledger. A contract
  // upgraded since answers it, and a node behind the closing ledger proves
  // nothing; either way the reads start again.
  if (end && p.grantViews === false) {
    // The setting is checked again at the close: unset meanwhile, the read
    // stops.
    requirePreGrantDeclared()
    try {
      await view('gift', [readerArg])
      return { progress: restart(p) }
    } catch (error) {
      if (!isMissingFunction(error, 'gift', tabContractId)) throw error
      if (!(error instanceof ViewError) || error.latestLedger < end.ledger) {
        return { progress: restart(p) }
      }
    }
  }
  if (
    !end ||
    end.ledger < p.pairLedger ||
    end.ledger < p.start.ledger ||
    end.balance !== p.start.balance ||
    end.gift !== p.start.gift
  ) {
    return { progress: restart(p) }
  }
  return {
    read: {
      ledger: end.ledger,
      ...(end.ledger > p.start.ledger ? { fromLedger: p.start.ledger } : {}),
      balance: end.balance,
      gift: end.gift,
      granted: p.granted,
      marksRead: unmarkedKeyIds,
      paid: p.paid,
    },
  }
}

type Figures = {
  confirmedBalance: string
  outstanding: string
  settledUnindexed: string
  spendable: string
}

function figuresOf(
  a: Pick<
    Doc<'tabAccounts'>,
    'confirmedBalance' | 'outstanding' | 'settledUnindexed'
  >
): Figures {
  return {
    confirmedBalance: a.confirmedBalance,
    outstanding: a.outstanding,
    settledUnindexed: a.settledUnindexed ?? '0',
    spendable: readerSpendable(a).toString(),
  }
}

export type ReconcileResult =
  | {
      status: 'refused'
      reason:
        | 'NOT_FOUND'
        | 'CHANGED'
        | 'INDEXER_BEHIND'
        | 'EVENTS_UNHANDLED'
        | 'STALE_READ'
        | 'MISSING_READ'
        | 'MISMATCH_PAID'
        | 'BALANCE_MISMATCH'
        | 'RESUME_MISMATCH'
      detail: string
    }
  | {
      /**
       * `run` read part of the chain: call it again with `resume` (a dry
       * run's caller does; `runApply` schedules it for an applying run).
       */
      status: 'continuing'
      invocation: number
      marksRead: number
      pairsRead: number
      resume: Resume
    }
  | {
      status: 'nothing_to_do' | 'dry_run' | 'applied'
      ledger: number
      before: Figures
      after: Figures
      /** Paid amount marked as indexed per pair. */
      pairs: Array<
        Pair & { paidBefore: string; paidAfter: string; marked: string }
      >
    }

/** Events between L0 and L1 that `reconcile` checks in one read. */
const WINDOW_EVENTS = 2000

/** A Tab event of this account's reader, on its contract and epoch. */
function namesReader(
  row: Doc<'chainEvents'>,
  account: Doc<'tabAccounts'>
): boolean {
  return (
    row.chainEpoch === account.chainEpoch &&
    row.contractId === account.tabContractId &&
    eventReader(row) === account.readerAddress
  )
}

/** `pending` or `error` events one reconciliation reads, per state. */
export const UNHANDLED_SCAN = 5000

const refuse = (
  reason: Extract<ReconcileResult, { status: 'refused' }>['reason'],
  detail: string
): ReconcileResult => ({ status: 'refused', reason, detail })

/**
 * Step 3: checks the chain read against the stored state and, with
 * `apply`, releases the reserve the chain confirms. Without `apply` it is a
 * dry run and writes nothing. Running it again finds nothing to do.
 */
export const reconcile = internalMutation({
  args: {
    tabAccountId: v.id('tabAccounts'),
    digest: v.string(),
    pairs: v.array(pairValidator),
    chain: v.object({
      ledger: v.number(),
      /** The opening read's ledger when the reads span ledgers. */
      fromLedger: v.optional(v.number()),
      balance: v.string(),
      /** The contract's gift at the same ledger; unset leaves the gift. */
      gift: v.optional(v.string()),
      /** Key ids the contract marks as granted; unset leaves the marks. */
      granted: v.optional(v.array(v.number())),
      /** Key ids whose marks were read (`ChainRead.marksRead`). */
      marksRead: v.optional(v.array(v.number())),
      paid: v.array(
        v.object({ keyId: v.number(), writer: v.string(), paid: v.string() })
      ),
    }),
    apply: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ReconcileResult> => {
    const now = Date.now()
    const account = await ctx.db.get(args.tabAccountId)
    if (!account) return refuse('NOT_FOUND', 'No such tab account.')
    const vouchers = await accountVouchers(ctx, account._id)
    if (stateDigest(account, vouchers) !== args.digest) {
      return refuse('CHANGED', 'The account changed since the snapshot.')
    }
    // A key the server holds unmarked and whose mark was not read (its row
    // arrived after the snapshot) may be granted on chain: lifting the fence
    // would let it tip against own money. Checked whenever the read sets
    // marks or the account is fenced; the marks read default to `granted`.
    if (args.chain.granted !== undefined || account.orderFence !== undefined) {
      const read = new Set([
        ...(args.chain.marksRead ?? []),
        ...(args.chain.granted ?? []),
      ])
      const unread = (await unmarkedKeys(ctx, account._id)).find(
        (keyId) => !read.has(keyId)
      )
      if (unread !== undefined) {
        return refuse(
          'CHANGED',
          `Key ${unread} was registered after the snapshot; read its mark.`
        )
      }
    }
    const L = args.chain.ledger
    // By the position of the account's own contract: what is applied of one
    // contract says nothing of another.
    const cursor =
      account.tabContractId === readChainEnv().tabContractId
        ? await ctx.db
            .query('chainCursor')
            .withIndex('by_network', (q) => q.eq('network', account.network))
            .first()
        : await ctx.db
            .query('tabContractCursors')
            .withIndex('by_contract', (q) =>
              q
                .eq('network', account.network)
                .eq('chainEpoch', account.chainEpoch)
                .eq('tabContractId', account.tabContractId)
            )
            .first()
    if (
      !cursor ||
      cursor.chainEpoch !== account.chainEpoch ||
      cursor.lastLedger < L
    ) {
      return refuse(
        'INDEXER_BEHIND',
        `The indexer has not applied ledger ${L} (cursor ${cursor?.lastLedger ?? 'none'}).`
      )
    }
    // A `pending` event at or before L is missing from the state the read
    // is compared with. An `error` event of the reader blocks at any ledger:
    // part of its writes may stand, and lifting the fence would let tips go
    // on against a mirror that lacks it. A full page that names no such
    // event refuses too, since an event past the page could.
    for (const handled of ['pending', 'error'] as const) {
      // Only this account's epoch and Tab: events of an old epoch or of
      // another contract can never name this account.
      const rows = await ctx.db
        .query('chainEvents')
        .withIndex('by_handled_contract', (q) =>
          q
            .eq('handled', handled)
            .eq('chainEpoch', account.chainEpoch)
            .eq('contractId', account.tabContractId)
        )
        .take(UNHANDLED_SCAN)
      const blocking = rows.find(
        (row) =>
          (handled === 'error' || row.ledger <= L) && namesReader(row, account)
      )
      if (blocking) {
        return refuse(
          'EVENTS_UNHANDLED',
          `Event ${blocking.eventId} (${blocking.type}) is ${handled}; dispatch it first.`
        )
      }
      if (rows.length === UNHANDLED_SCAN) {
        return refuse(
          'EVENTS_UNHANDLED',
          `More than ${UNHANDLED_SCAN} events are ${handled}; resolve them first.`
        )
      }
    }
    const L0 = args.chain.fromLedger
    if (L0 !== undefined) {
      // The pairs were read at ledgers from L0 to L: each read holds at L
      // only if nothing changed the reader's state after L0. The indexer
      // has applied every event up to L (above), so a stored event is the
      // whole record.
      if (L0 > L) return refuse('STALE_READ', `Read window ${L0} to ${L}.`)
      const window = await ctx.db
        .query('chainEvents')
        .withIndex('by_event_id', (q) =>
          q
            .gt('eventId', endOfLedgerEventId(L0))
            .lte('eventId', endOfLedgerEventId(L))
        )
        .take(WINDOW_EVENTS + 1)
      const moved = window.find((row) => namesReader(row, account))
      if (moved || window.length > WINDOW_EVENTS) {
        return refuse(
          'STALE_READ',
          moved
            ? `Event ${moved.eventId} (${moved.type}) changed the reader between ledgers ${L0} and ${L}; read the chain again.`
            : `More than ${WINDOW_EVENTS} events between ledgers ${L0} and ${L}; read the chain again.`
        )
      }
    }
    const synthetic = endOfLedgerEventId(L)
    // The contract's balance at L replaces the stored one, so nothing the
    // stored balance holds may come from after L: neither its absolute
    // balance nor a `TabSettled` debit applied on top of it (a read from a
    // node that lags the indexer). Debits are rows (`tabBalanceDebits`), or
    // list entries on rows written before them.
    const laterDebit = await ctx.db
      .query('tabBalanceDebits')
      .withIndex('by_account_event', (q) =>
        q.eq('tabAccountId', account._id).gt('eventId', synthetic)
      )
      .first()
    if (
      (account.balanceLedger !== undefined && account.balanceLedger > L) ||
      (account.balanceEventId !== undefined &&
        account.balanceEventId > synthetic) ||
      account.settledSinceBalance.some((s) => s.eventId > synthetic) ||
      laterDebit !== null ||
      (account.reconcileRequired !== undefined &&
        account.reconcileRequired.eventId > synthetic) ||
      (args.chain.gift !== undefined &&
        account.giftEventId !== undefined &&
        account.giftEventId > synthetic)
    ) {
      return refuse(
        'STALE_READ',
        `The stored balance or a debit on it is from after ledger ${L}; read the chain again.`
      )
    }

    const byPair = new Map(
      vouchers.map((row) => [
        pairKey({ keyId: row.keyId, writer: row.writerAddress }),
        row,
      ])
    )
    const reads = new Map(args.chain.paid.map((p) => [pairKey(p), p]))
    const plan: Array<{
      voucher: Doc<'tabVouchers'>
      chainPaid: bigint
      marked: bigint
    }> = []
    for (const p of args.pairs) {
      const voucher = byPair.get(pairKey(p))
      const read = reads.get(pairKey(p))
      if (!voucher || !read) {
        return refuse('MISSING_READ', `No row or chain read for ${pairKey(p)}.`)
      }
      const stored = big(voucher.paidOnChain)
      const chainPaid = big(read.paid)
      if (stored > chainPaid) {
        return refuse(
          'MISMATCH_PAID',
          `${pairKey(p)}: stored paid ${stored} is above the contract's ${chainPaid}.`
        )
      }
      // The ranges cover part of [0, stored]; everything else up to the
      // contract's paid is marked as indexed.
      const indexed = stored - pairUnindexed(voucher)
      plan.push({ voucher, chainPaid, marked: chainPaid - indexed })
    }

    const marked = plan.reduce((sum, p) => sum + p.marked, ZERO)
    const chainBalance = big(args.chain.balance)
    // Debits of missing events that the stored balance does not include.
    const excess = big(account.confirmedBalance) - chainBalance
    // An absolute balance that could not be applied (`reconcileRequired`)
    // explains any difference: the contract's balance replaces it.
    // An unapplied balance, or events handled out of chain order: the
    // contract's balance replaces the stored one, whatever the difference.
    const required =
      account.reconcileRequired !== undefined ||
      account.orderFence !== undefined
    if (!required && (excess < ZERO || excess > marked)) {
      return refuse(
        'BALANCE_MISMATCH',
        `Stored balance ${account.confirmedBalance}, contract ${chainBalance}: ` +
          `the difference is not explained by the ${marked} of unindexed payments.`
      )
    }

    // Predicted figures: the contract's balance, the pairs' outstanding at
    // the contract's paid, and no reserve left for the reconciled pairs.
    let outstanding = big(account.outstanding)
    let unindexed = big(account.settledUnindexed ?? '0')
    for (const p of plan) {
      if (p.voucher.state === 'ACTIVE') {
        outstanding -=
          pairOutstanding(p.voucher) -
          pairOutstanding({
            cumulative: p.voucher.cumulative,
            paidOnChain: p.chainPaid.toString(),
          })
      }
      unindexed -= pairUnindexed(p.voucher)
    }
    const after = {
      confirmedBalance: chainBalance.toString(),
      outstanding: outstanding.toString(),
      settledUnindexed: unindexed.toString(),
    }
    const pairs = plan.map((p) => ({
      keyId: p.voucher.keyId,
      writer: p.voucher.writerAddress,
      paidBefore: p.voucher.paidOnChain,
      paidAfter: p.chainPaid.toString(),
      marked: p.marked.toString(),
    }))
    const before = figuresOf(account)
    // The contract's gift replaces the mirror's (it drifts only if a gift
    // event or a granted settlement was lost).
    const chainGift = args.chain.gift
    const giftChanged =
      chainGift !== undefined && chainGift !== (account.gift ?? '0')
    // Marks the contract holds and the server does not: set them (a mark is
    // never cleared, so none is unset).
    const toMark: Doc<'tabSessionKeys'>[] = []
    for (const keyId of args.chain.granted ?? []) {
      const key = await ctx.db
        .query('tabSessionKeys')
        .withIndex('by_account_key', (q) =>
          q.eq('tabAccountId', account._id).eq('keyId', keyId)
        )
        .first()
      if (key && key.granted !== true) toMark.push(key)
    }
    const marksChanged = toMark.length > 0
    if (chainGift !== undefined && big(chainGift) > chainBalance) {
      throw new Error('tabReconcile: the contract gift is above its balance')
    }
    if (marked === ZERO && !required && !giftChanged && !marksChanged) {
      return {
        status: 'nothing_to_do',
        ledger: L,
        before,
        after: before,
        pairs,
      }
    }
    // Never above the chain: the contract's balance less what is still owed.
    const owed = vouchers.reduce((sum, row) => {
      if (row.state !== 'ACTIVE') return sum
      const scoped = plan.find((p) => p.voucher._id === row._id)
      return (
        sum +
        pairOutstanding({
          cumulative: row.cumulative,
          paidOnChain: scoped ? scoped.chainPaid.toString() : row.paidOnChain,
        })
      )
    }, ZERO)
    if (readerSpendable(after) > chainBalance - owed) {
      throw new Error('tabReconcile: the plan would exceed the chain balance')
    }
    if (!args.apply) {
      return {
        status: 'dry_run',
        ledger: L,
        before,
        after: figuresOf(after),
        pairs,
      }
    }

    for (const p of plan) {
      if (p.chainPaid > big(p.voucher.paidOnChain)) {
        await applyPairSettlement(ctx, {
          voucherId: p.voucher._id,
          paidAfter: p.chainPaid,
          // The contract's paid, not a shortfall: the rest is still owed.
          cumulative: p.chainPaid,
          sourceLedger: L,
          now,
        })
      }
      await releasePairReserve(ctx, p.voucher._id, now)
    }
    const giftDebitsLater = await giftDebitsAfter(ctx, account._id, synthetic)
    const current = (await ctx.db.get(account._id))!
    const recorded = recordedEventId(current)
    await ctx.db.patch(account._id, {
      confirmedBalance: chainBalance.toString(),
      lastEventId:
        recorded !== undefined && recorded > synthetic ? recorded : synthetic,
      balanceEventId: synthetic,
      balanceLedger: L,
      settledSinceBalance: current.settledSinceBalance.filter(
        (s) => s.eventId > synthetic
      ),
      reconcileRequired: undefined,
      orderFence: undefined,
      ...(chainGift !== undefined
        ? {
            // Granted debits after L are not in the contract's figure at L.
            gift: (() => {
              const after = big(chainGift) - giftDebitsLater
              return (after > ZERO ? after : ZERO).toString()
            })(),
            giftEventId: synthetic,
          }
        : {}),
      updatedAt: now,
    })
    for (const key of toMark) {
      await ctx.db.patch(key._id, { granted: true, updatedAt: now })
      // Its settlements indexed before the mark now count against the gift.
      await applyPendingGiftDebits(ctx, account._id, key.keyId, now)
    }
    await pruneBalanceDebits(ctx, account._id, synthetic)
    if (chainGift !== undefined) {
      await pruneGiftDebits(ctx, account._id, synthetic)
    }
    const done = (await ctx.db.get(account._id))!
    await recordReserveRelease(ctx, {
      account,
      after: done,
      source: 'reconcile',
      ledger: L,
      eventId: synthetic,
      pairs: plan.map((p, i) => ({
        voucherId: p.voucher._id,
        keyId: p.voucher.keyId,
        writerAddress: p.voucher.writerAddress,
        paidBefore: pairs[i]!.paidBefore,
        paidAfter: pairs[i]!.paidAfter,
        released: pairs[i]!.marked,
      })),
      ...(args.note ? { note: args.note } : {}),
      now,
    })
    return {
      status: 'applied',
      ledger: L,
      before,
      after: figuresOf(done),
      pairs,
    }
  },
})

/**
 * How long `run` waits for the indexer to apply the ledger it read, over all
 * its attempts: two and a half indexer runs (the cron runs every minute).
 */
export const INDEXER_WAIT_MS = 150_000
/** How often `run` reads the indexer's covered ledger while it waits. */
export const INDEXER_POLL_MS = 5_000
/** Snapshots and chain reads `run` makes at most. */
export const RECONCILE_ATTEMPTS = 3

/**
 * Refusals after which a new snapshot and a new chain read can succeed: the
 * account moved between the snapshot, the read and the check.
 */
const RETRY_AFTER: ReadonlySet<string> = new Set(['CHANGED', 'STALE_READ'])

type Snapshot = {
  tabAccountId: Id<'tabAccounts'>
  readerAddress: string
  tabContractId: string
  digest: string
  pairs: Pair[]
  /** Keys the server holds unmarked: the only marks worth reading. */
  unmarkedKeyIds: number[]
  /** The server's copy shows a gift, a gift event or a granted key. */
  hasGrants?: boolean
}

type Continuing = Extract<ReconcileResult, { status: 'continuing' }>

/** Where a read that goes on in another invocation of `run` continues. */
type Resume = {
  snapshot: Snapshot
  progress: ReadProgress
  invocation: number
  /** Snapshots taken before this one (`RECONCILE_ATTEMPTS`). */
  attempt: number
  /** The pair limit of the run it continues; a call must repeat it. */
  scope: { keyId?: number; writer?: string }
}

const resumeValidator = v.object({
  snapshot: v.object({
    tabAccountId: v.id('tabAccounts'),
    readerAddress: v.string(),
    tabContractId: v.string(),
    digest: v.string(),
    pairs: v.array(pairValidator),
    unmarkedKeyIds: v.array(v.number()),
    hasGrants: v.optional(v.boolean()),
  }),
  progress: readProgressValidator,
  invocation: v.number(),
  attempt: v.number(),
  scope: v.object({
    keyId: v.optional(v.number()),
    writer: v.optional(v.string()),
  }),
})

/** A call's contract as an argument of the next call; nothing without one. */
const contractArg = (args: { tabContractId?: string }) =>
  args.tabContractId ? { tabContractId: args.tabContractId } : {}

export type ReconcileSteps = {
  snapshot: () => Promise<Snapshot | null>
  /**
   * The chain read for `snap`, or `continuing` when the read goes on in
   * another invocation (`run`), which `reconcileWhenIndexed` returns as is.
   */
  readChain: (snap: Snapshot) => Promise<ChainRead | Continuing>
  /**
   * The ledger up to which the indexer has applied every event in this
   * epoch, or null when waiting cannot help (no cursor, another epoch, or
   * an indexer that stopped).
   */
  coveredLedger: () => Promise<number | null>
  reconcile: (snap: Snapshot, read: ChainRead) => Promise<ReconcileResult>
  now: () => number
  sleep: (ms: number) => Promise<void>
}

/** The covered ledger of the indexer's cursor, for `ReconcileSteps`. */
export function coveredLedgerOf(
  cursor: Pick<
    Doc<'chainCursor'>,
    'chainEpoch' | 'status' | 'lastLedger'
  > | null,
  chainEpoch: string
): number | null {
  if (!cursor || cursor.chainEpoch !== chainEpoch) return null
  if (
    cursor.status === 'BEHIND_RETENTION' ||
    cursor.status === 'RESET_DETECTED'
  ) {
    return null
  }
  return cursor.lastLedger
}

/**
 * Steps 1 to 3 as `run` drives them. The chain can be read only at the
 * newest ledger, so after each read this waits until the indexer has
 * applied that ledger (up to `waitMs` in all), then calls `reconcile`,
 * which checks everything as before and is the only judge: a real lag is
 * still `INDEXER_BEHIND`. When the account moved meanwhile (`CHANGED`,
 * `STALE_READ`) it starts again with a new snapshot and a new read. A read
 * is never used twice.
 */
export async function reconcileWhenIndexed(
  steps: ReconcileSteps,
  limits: { waitMs: number; pollMs: number; attempts: number } = {
    waitMs: INDEXER_WAIT_MS,
    pollMs: INDEXER_POLL_MS,
    attempts: RECONCILE_ATTEMPTS,
  }
): Promise<ReconcileResult> {
  // The wait for the indexer starts when the first read is in, so a slow
  // read does not use it up.
  let deadline: number | null = null
  let result: ReconcileResult = refuse('NOT_FOUND', 'No attempt was made.')
  for (let attempt = 0; attempt < limits.attempts; attempt++) {
    const snap = await steps.snapshot()
    if (!snap) return refuse('NOT_FOUND', 'No tab account for this reader.')
    const read = await steps.readChain(snap)
    if ('status' in read) return read
    deadline ??= steps.now() + limits.waitMs
    for (;;) {
      const covered = await steps.coveredLedger()
      if (covered === null || covered >= read.ledger) break
      const left = deadline - steps.now()
      if (left <= 0) break
      await steps.sleep(Math.min(limits.pollMs, left))
    }
    result = await steps.reconcile(snap, read)
    if (result.status !== 'refused' || !RETRY_AFTER.has(result.reason)) {
      return result
    }
  }
  return result
}

/**
 * Operator entry point (internal):
 *
 *   bunx convex run chain/tabReconcile:run '{"reader":"G…"}'
 *   bunx convex run chain/tabReconcile:run '{"reader":"G…","apply":true,"note":"…"}'
 *
 * `tabContractId` names a listed balance contract; without it the account is
 * the one in `TAB_CONTRACT_ID`.
 * `keyId` and `writer` limit it to one pair. Without `apply` it is a dry run
 * and writes nothing. One invocation makes at most `CALLS_PER_RUN` view
 * calls and never schedules anything. A reader with more keys and pairs
 * gets `continuing` with a `resume` value: call `run` again with the same
 * arguments plus that `resume`, until another status comes back. For an
 * applying run, `runApply` does that through the scheduler. The invocation
 * that finishes the read can take up to `INDEXER_WAIT_MS` while it waits
 * for the indexer.
 */
export const run = internalAction({
  args: {
    reader: v.string(),
    keyId: v.optional(v.number()),
    writer: v.optional(v.string()),
    apply: v.optional(v.boolean()),
    note: v.optional(v.string()),
    tabContractId: v.optional(v.string()),
    /** The `resume` of the previous invocation's `continuing` answer. */
    resume: v.optional(resumeValidator),
  },
  handler: async (ctx, args): Promise<ReconcileResult> => {
    const startedAt = Date.now()
    const of = contractArg(args)
    const resume = args.resume
    // A refused resume ends a chain (runApply) in a later invocation, so it
    // writes the result line too: every result after the first invocation
    // is in the logs.
    const mismatch = (detail: string): ReconcileResult => {
      const result: ReconcileResult = {
        status: 'refused',
        reason: 'RESUME_MISMATCH',
        detail,
      }
      console.log(
        'tabReconcile.run result',
        JSON.stringify({
          reader: args.reader,
          ...of,
          invocation: (resume?.invocation ?? 0) + 1,
          result,
        })
      )
      return result
    }
    // A resume continues one read: the same reader and the same pair limit.
    if (
      resume &&
      (resume.snapshot.readerAddress !== args.reader ||
        resume.scope.keyId !== args.keyId ||
        resume.scope.writer !== args.writer)
    ) {
      return mismatch(
        'The resume value belongs to another reader or pair limit.'
      )
    }
    const invocation = (resume?.invocation ?? 0) + 1
    let chain: ChainEnv
    let rpc: RpcClient
    try {
      chain = readChainEnv()
      rpc = createBackendRpcClient()
    } catch (error) {
      console.log(
        'tabReconcile.run result',
        JSON.stringify({
          reader: args.reader,
          ...of,
          invocation,
          error: error instanceof Error ? error.message : String(error),
        })
      )
      throw error
    }
    // It must also name the reader's account and contract as they are now:
    // a value of another account, or from before a restore, goes no further.
    if (resume) {
      const now = await ctx.runQuery(
        internal.chain.tabReconcile.resumeAccountOf,
        { reader: args.reader, ...of }
      )
      if (
        !now ||
        now.tabAccountId !== resume.snapshot.tabAccountId ||
        now.tabContractId !== resume.snapshot.tabContractId
      ) {
        return mismatch(
          "The resume value does not name the reader's account and contract."
        )
      }
    }
    // A snapshot after the first is a new attempt; reads in one invocation
    // after the first wait for the next invocation, so it keeps its budget.
    let attempt = resume?.attempt ?? 0
    let snapshots = 0
    let reads = 0
    const continueWith = (
      snap: Snapshot,
      progress: ReadProgress
    ): Continuing => ({
      status: 'continuing',
      invocation,
      marksRead: progress.marksRead,
      pairsRead: progress.paid.length,
      resume: {
        snapshot: snap,
        progress,
        invocation,
        attempt,
        scope: {
          ...(args.keyId !== undefined ? { keyId: args.keyId } : {}),
          ...(args.writer !== undefined ? { writer: args.writer } : {}),
        },
      },
    })
    let result: ReconcileResult
    try {
      result = await reconcileWhenIndexed(
        {
          snapshot: async () => {
            snapshots++
            if (snapshots === 1 && resume) return resume.snapshot
            if (snapshots > 1) attempt++
            const snap = await ctx.runQuery(
              internal.chain.tabReconcile.snapshot,
              {
                reader: args.reader,
                ...(args.keyId !== undefined ? { keyId: args.keyId } : {}),
                ...(args.writer !== undefined ? { writer: args.writer } : {}),
                ...of,
              }
            )
            return snap
              ? {
                  tabAccountId: snap.tabAccountId,
                  readerAddress: snap.readerAddress,
                  tabContractId: snap.tabContractId,
                  digest: snap.digest,
                  pairs: snap.pairs,
                  unmarkedKeyIds: snap.unmarkedKeyIds,
                  hasGrants: snap.hasGrants,
                }
              : null
          },
          readChain: async (snap) => {
            reads++
            const from =
              reads === 1 && snapshots === 1 && resume
                ? forgetCodeDecision(resume.progress)
                : NEW_READ
            if (reads > 1) return continueWith(snap, from)
            const step = await advanceRead(
              rpc,
              chain,
              snap.tabContractId,
              snap.readerAddress,
              snap.pairs,
              snap.unmarkedKeyIds,
              from,
              CALLS_PER_RUN,
              startedAt + READ_TIME_MS,
              snap.hasGrants === true
            )
            return 'progress' in step
              ? continueWith(snap, step.progress)
              : step.read
          },
          coveredLedger: async () =>
            coveredLedgerOf(
              await ctx.runQuery(internal.chain.indexer.readCursor, of),
              chain.chainEpoch
            ),
          reconcile: (snap, read) =>
            ctx.runMutation(internal.chain.tabReconcile.reconcile, {
              tabAccountId: snap.tabAccountId,
              digest: snap.digest,
              pairs: snap.pairs,
              chain: read,
              apply: args.apply === true,
              ...(args.note ? { note: args.note } : {}),
            }),
          now: () => Date.now(),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        },
        {
          waitMs: INDEXER_WAIT_MS,
          pollMs: INDEXER_POLL_MS,
          attempts: RECONCILE_ATTEMPTS - attempt,
        }
      )
    } catch (error) {
      // An RPC error or a read that moved every time: the result line says
      // so, and the fence (if any) stays.
      console.log(
        'tabReconcile.run result',
        JSON.stringify({
          reader: args.reader,
          ...of,
          invocation,
          error: error instanceof Error ? error.message : String(error),
        })
      )
      throw error
    }
    if (invocation > 1 && result.status !== 'continuing') {
      console.log(
        'tabReconcile.run result',
        JSON.stringify({ reader: args.reader, ...of, invocation, result })
      )
    }
    return result
  },
})

/** Automatic reconciliations of one fence before it is left to an operator. */
export const AUTO_TRIES = 6
/** The wait after the first automatic try; it doubles after each later one. */
export const AUTO_BACKOFF_MS = 10 * 60 * 1000
/** Readers one `reconcileFenced` call starts. */
export const AUTO_PER_CALL = 5
/**
 * Readers it starts beside those for each listed contract other than
 * `TAB_CONTRACT_ID`. Its readers take none of the places above.
 */
export const AUTO_PER_CALL_EXTRA = 2
/**
 * How long an automatic try holds its fence from the next try
 * (`orderFence.autoRunUntil`). Each invocation of the try renews the hold;
 * the try's end releases it. One invocation lasts at most about 6 minutes.
 */
export const AUTO_HOLD_MS = 15 * 60 * 1000
/**
 * Due fences of the current network and chain epoch one call reads, the
 * earliest due first. A full page is logged
 * (`CHAIN_TAB_FENCE_AUTO_BACKLOG`): fences wait longer than their backoff.
 */
export const AUTO_SCAN = 100

type OrderFence = NonNullable<Doc<'tabAccounts'>['orderFence']>

/**
 * When the next automatic try of a fence is due after `tries` tries (at
 * least one), the last started at `at`; 0 when no try is left.
 */
export function nextAutoDue(tries: number, at: number): number {
  if (tries >= AUTO_TRIES) return 0
  return at + AUTO_BACKOFF_MS * 2 ** (tries - 1)
}

/**
 * When a fence's next automatic try is due (0: no try left). A fence
 * written before due times gets it from its tries; untried, it is due.
 */
export function autoDueOf(fence: OrderFence): number {
  if (fence.autoDue !== undefined) return fence.autoDue
  const tries = fence.autoTries ?? 0
  if (tries === 0) return Math.max(fence.since, 1)
  return nextAutoDue(tries, fence.autoAt ?? 0)
}

/** Whether an automatic reconciliation of this fence is due at `now`. */
export function autoReconcileDue(fence: OrderFence, now: number): boolean {
  if (fence.autoRunUntil !== undefined && fence.autoRunUntil > now) {
    return false
  }
  const due = autoDueOf(fence)
  return due > 0 && due <= now
}

/**
 * Cron: starts `runApply` for fenced readers of the current network and
 * chain epoch whose next try is due (`orderFence.autoDue`), the earliest
 * due first, at most `AUTO_PER_CALL` a call, each fence at most
 * `AUTO_TRIES` times with a doubling wait. A fence whose try still runs
 * (`autoRunUntil`) waits for that try. A reconciliation refuses what it
 * cannot prove and then writes nothing, so a try that is refused (an event
 * of the reader still `pending` or `error`, an account that moved) only
 * leaves the fence. The try is counted on the fence before `run` starts.
 * `chain/indexer:returnErrors` gives a fence its tries back. Accounts
 * marked `reconcileRequired` alone are left to an operator. A fence with
 * no due time (written before due times) is read in a second range and
 * gets one. This call reads the fences of `TAB_CONTRACT_ID` alone. It
 * schedules one call of `reconcileFencedOf` for each other listed contract,
 * so a fault there cannot undo this one's work. An account of a contract that
 * is not listed keeps its fence, so it takes no tip.
 * It runs only while `TAB_FENCE_AUTO_RECONCILE` is exactly `on`; unset, it
 * starts nothing.
 */
export const reconcileFenced = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (process.env.TAB_FENCE_AUTO_RECONCILE?.trim() !== 'on') {
      return { off: true, started: [] as string[] }
    }
    const started: string[] = []
    const anyFenced = await ctx.db
      .query('tabAccounts')
      .withIndex('by_order_fence', (q) => q.gt('orderFence.since', 0))
      .first()
    if (!anyFenced) return { off: false, started }
    const chain = readChainEnv()
    const now = Date.now()
    if (chain.tabContractId) {
      started.push(
        ...(await startDueTries(ctx, chain, chain.tabContractId, now))
      )
    }
    for (const tabContractId of extraBalanceContracts().contracts) {
      await ctx.scheduler.runAfter(
        0,
        internal.chain.tabReconcile.reconcileFencedOf,
        { tabContractId }
      )
    }
    return { off: false, started }
  },
})

/**
 * `reconcileFenced` for one listed balance contract other than
 * `TAB_CONTRACT_ID`, by its own ranges and with its own limit. A contract
 * that left the list since the call was scheduled starts nothing.
 */
export const reconcileFencedOf = internalMutation({
  args: { tabContractId: v.string() },
  handler: async (ctx, { tabContractId }) => {
    const listed = extraBalanceContracts().contracts.includes(tabContractId)
    const started = listed
      ? await startDueTries(ctx, readChainEnv(), tabContractId, Date.now(), {
          perCall: AUTO_PER_CALL_EXTRA,
          of: { tabContractId },
        })
      : []
    return { started }
  },
})

/**
 * Starts the due tries of one contract's fences. `of` goes to the run and to
 * the log; it is empty for `TAB_CONTRACT_ID`.
 */
async function startDueTries(
  ctx: MutationCtx,
  chain: ChainEnv,
  tabContractId: string,
  now: number,
  { perCall, of }: { perCall: number; of: { tabContractId?: string } } = {
    perCall: AUTO_PER_CALL,
    of: {},
  }
): Promise<string[]> {
  const started: string[] = []
  const due = await ctx.db
    .query('tabAccounts')
    .withIndex('by_contract_auto_due', (q) =>
      q
        .eq('network', chain.network)
        .eq('chainEpoch', chain.chainEpoch)
        .eq('tabContractId', tabContractId)
        .gt('orderFence.autoDue', 0)
        .lte('orderFence.autoDue', now)
    )
    .take(AUTO_SCAN)
  const undated = await ctx.db
    .query('tabAccounts')
    .withIndex('by_contract_auto_due', (q) =>
      q
        .eq('network', chain.network)
        .eq('chainEpoch', chain.chainEpoch)
        .eq('tabContractId', tabContractId)
        .eq('orderFence.autoDue', undefined)
        .gt('orderFence.since', 0)
    )
    .take(AUTO_SCAN)
  for (const account of [...due, ...undated]) {
    const fence = account.orderFence
    if (!fence) continue
    if (started.length >= perCall || !autoReconcileDue(fence, now)) {
      // Leave the due range until the try that runs ends; give a fence
      // from before due times its due time.
      const dueAt = autoDueOf(fence)
      const held = fence.autoRunUntil !== undefined && fence.autoRunUntil > now
      const next =
        held && dueAt !== 0 ? Math.max(dueAt, fence.autoRunUntil!) : dueAt
      if (next !== fence.autoDue) {
        await ctx.db.patch(account._id, {
          orderFence: { ...fence, autoDue: next },
        })
      }
      continue
    }
    const tries = (fence.autoTries ?? 0) + 1
    await ctx.db.patch(account._id, {
      orderFence: {
        ...fence,
        autoTries: tries,
        autoAt: now,
        autoDue: nextAutoDue(tries, now),
        autoRunUntil: now + AUTO_HOLD_MS,
        autoRunStart: now,
      },
    })
    await ctx.scheduler.runAfter(0, internal.chain.tabReconcile.runApply, {
      reader: account.readerAddress,
      ...of,
      automatic: true,
      autoRunStart: now,
      ...(tries === AUTO_TRIES ? { lastTry: true } : {}),
      note: `automatic, order fence ${fence.reason}, try ${tries}`,
    })
    started.push(account.readerAddress)
  }
  if (due.length === AUTO_SCAN) {
    console.error(
      JSON.stringify({ code: 'CHAIN_TAB_FENCE_AUTO_BACKLOG', AUTO_SCAN, ...of })
    )
  }
  return started
}

/**
 * Renews (`until`) or releases (no `until`) the hold of the automatic try
 * that started at `autoRunStart` on the fence of the reader's account in
 * the try's contract (internal; `runApply` calls it). A fence the try lifted,
 * one with no hold, or one held by a try that started at another time is
 * left as it is.
 */
export const holdAutoRun = internalMutation({
  args: {
    reader: v.string(),
    autoRunStart: v.number(),
    until: v.optional(v.number()),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const tabContractId = args.tabContractId ?? chain.tabContractId
    if (!tabContractId) return
    const accounts = await ctx.db
      .query('tabAccounts')
      .withIndex('by_reader_contract', (q) =>
        q.eq('readerAddress', args.reader).eq('tabContractId', tabContractId)
      )
      .collect()
    for (const account of accounts) {
      if (
        account.network !== chain.network ||
        account.chainEpoch !== chain.chainEpoch
      ) {
        continue
      }
      const fence = account.orderFence
      if (!fence || fence.autoRunUntil === undefined) continue
      if (fence.autoRunStart !== args.autoRunStart) continue
      const { autoRunUntil: _held, autoRunStart: _try, ...rest } = fence
      await ctx.db.patch(account._id, {
        orderFence:
          args.until === undefined
            ? rest
            : {
                ...rest,
                autoRunUntil: args.until,
                autoRunStart: args.autoRunStart,
              },
      })
    }
  },
})

/**
 * Before a rollback to code from before the automatic reconciliation
 * (internal): removes `orderFence.autoTries`, `autoAt`, `autoDue`,
 * `autoRunUntil` and `autoRunStart` from fenced accounts, which older code refuses when its
 * schema is pushed. The
 * fence itself stays. Without `apply` it is a dry run that counts them.
 * One page per call; repeat with `cursor` until `isDone`.
 *
 *   bunx convex run chain/tabReconcile:clearAutoTries '{}'
 *   bunx convex run chain/tabReconcile:clearAutoTries '{"apply":true}'
 */
export const clearAutoTries = internalMutation({
  args: {
    apply: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query('tabAccounts')
      .withIndex('by_order_fence', (q) => q.gt('orderFence.since', 0))
      .paginate({ numItems: 500, cursor: args.cursor ?? null })
    let withFields = 0
    for (const account of page.page) {
      const fence = account.orderFence
      if (!fence) continue
      if (
        fence.autoTries === undefined &&
        fence.autoAt === undefined &&
        fence.autoDue === undefined &&
        fence.autoRunUntil === undefined &&
        fence.autoRunStart === undefined
      ) {
        continue
      }
      withFields++
      if (args.apply === true) {
        await ctx.db.patch(account._id, {
          orderFence: { since: fence.since, reason: fence.reason },
        })
      }
    }
    return {
      apply: args.apply === true,
      fenced: page.page.length,
      withFields,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    }
  },
})

/**
 * An applying reconciliation of any size (internal):
 *
 *   bunx convex run chain/tabReconcile:runApply '{"reader":"G…","note":"…"}'
 *
 * Runs `run` with `apply` and, while it answers `continuing`, schedules
 * itself with that `resume`, so a read with more keys and pairs than one
 * invocation goes on from the same snapshot. A run limited to one pair
 * (`keyId`, `writer`) stays limited to it. The last invocation's result is
 * in the function logs (`tabReconcile.run result`).
 */
export const runApply = internalAction({
  args: {
    reader: v.string(),
    keyId: v.optional(v.number()),
    writer: v.optional(v.string()),
    note: v.optional(v.string()),
    tabContractId: v.optional(v.string()),
    /**
     * Started by `reconcileFenced`: the first invocation's result goes to
     * the logs too (`run` logs the later ones), since nobody reads it.
     */
    automatic: v.optional(v.boolean()),
    /** The fence's last automatic try: its failure is logged as an alert. */
    lastTry: v.optional(v.boolean()),
    /** When the automatic try started: only its own hold is renewed or released. */
    autoRunStart: v.optional(v.number()),
    resume: v.optional(resumeValidator),
  },
  handler: async (ctx, args): Promise<ReconcileResult> => {
    const { automatic, lastTry, autoRunStart, ...rest } = args
    const of = contractArg(args)
    const lastTryFailed = () =>
      console.error(
        JSON.stringify({
          code: 'CHAIN_TAB_FENCE_AUTO_LAST_TRY',
          reader: args.reader,
          ...of,
        })
      )
    // An automatic try releases its hold on the fence when it ends.
    const release = async () => {
      if (automatic && autoRunStart !== undefined) {
        await ctx.runMutation(internal.chain.tabReconcile.holdAutoRun, {
          reader: args.reader,
          ...of,
          autoRunStart,
        })
      }
    }
    let result: ReconcileResult
    try {
      result = await ctx.runAction(internal.chain.tabReconcile.run, {
        ...rest,
        apply: true,
      })
    } catch (error) {
      if (lastTry) lastTryFailed()
      await release()
      throw error
    }
    if (automatic && !args.resume && result.status !== 'continuing') {
      console.log(
        'tabReconcile.run result',
        JSON.stringify({ reader: args.reader, ...of, invocation: 1, result })
      )
    }
    if (lastTry && result.status === 'refused') lastTryFailed()
    if (result.status !== 'continuing') {
      await release()
    } else {
      if (automatic && autoRunStart !== undefined) {
        await ctx.runMutation(internal.chain.tabReconcile.holdAutoRun, {
          reader: args.reader,
          ...of,
          autoRunStart,
          until: Date.now() + AUTO_HOLD_MS,
        })
      }
      await ctx.scheduler.runAfter(0, internal.chain.tabReconcile.runApply, {
        reader: args.reader,
        ...of,
        ...(args.keyId !== undefined ? { keyId: args.keyId } : {}),
        ...(args.writer !== undefined ? { writer: args.writer } : {}),
        ...(args.note ? { note: args.note } : {}),
        ...(automatic ? { automatic: true } : {}),
        ...(autoRunStart !== undefined ? { autoRunStart } : {}),
        ...(lastTry ? { lastTry: true } : {}),
        resume: result.resume,
      })
    }
    return result
  },
})

/**
 * The contract of a listed row, where it is not `TAB_CONTRACT_ID`: `run` must
 * be given it. A contract that left `BALANCE_CONTRACTS` is named too; `run`
 * refuses it until it is listed again.
 */
function contractNote() {
  const { tabContractId } = readChainEnv()
  return (account: Doc<'tabAccounts'>) =>
    account.tabContractId !== tabContractId
      ? { tabContractId: account.tabContractId }
      : {}
}

async function staleReserves(
  ctx: QueryCtx,
  olderThanMs: number,
  limit: number
) {
  const cutoff = Date.now() - olderThanMs
  const accounts = await ctx.db
    .query('tabAccounts')
    .withIndex('by_unindexed_since', (q) =>
      q.gt('settledUnindexedSince', 0).lt('settledUnindexedSince', cutoff)
    )
    .take(limit)
  const rows = []
  const named = contractNote()
  for (const account of accounts) {
    const pairs = (await accountVouchers(ctx, account._id))
      .filter((row) => pairUnindexed(row) > ZERO)
      .map((row) => ({
        keyId: row.keyId,
        writerAddress: row.writerAddress,
        paidOnChain: row.paidOnChain,
        unindexed: pairUnindexed(row).toString(),
        paidLedger: row.paidLedger ?? null,
      }))
    rows.push({
      tabAccountId: account._id as string,
      ...named(account),
      readerAddress: account.readerAddress,
      status: account.status,
      settledUnindexed: account.settledUnindexed ?? '0',
      since: account.settledUnindexedSince ?? null,
      balanceLedger: account.balanceLedger ?? null,
      pairs,
    })
  }
  return rows
}

/** Accounts that wait for a reconciliation (`reconcileRequired`). */
/**
 * Accounts that take no tab tip until a reconciliation, one row each:
 * `reconcileRequired` (an absolute balance that could not be applied, with
 * its event and ledger) or `orderFence` (events possibly handled out of
 * chain order, with its reason), oldest first.
 */
async function reconcileRequired(ctx: QueryCtx, limit: number) {
  const required = await ctx.db
    .query('tabAccounts')
    .withIndex('by_reconcile_required', (q) =>
      q.gt('reconcileRequired.since', 0)
    )
    .take(limit)
  const fenced = await ctx.db
    .query('tabAccounts')
    .withIndex('by_order_fence', (q) => q.gt('orderFence.since', 0))
    .take(limit)
  const named = contractNote()
  const byId = new Map(
    [...required, ...fenced].map((a) => [String(a._id), a] as const)
  )
  return [...byId.values()]
    .map((account) => ({
      tabAccountId: account._id as string,
      ...named(account),
      readerAddress: account.readerAddress,
      status: account.status,
      eventId: account.reconcileRequired?.eventId ?? null,
      ledger: account.reconcileRequired?.ledger ?? null,
      /** Why the account is fenced (`orderFence.reason`), or null. */
      fence: account.orderFence?.reason ?? null,
      /** Automatic reconciliations started for the fence (`reconcileFenced`). */
      autoTries: account.orderFence?.autoTries ?? 0,
      since: Math.min(
        account.reconcileRequired?.since ?? Infinity,
        account.orderFence?.since ?? Infinity
      ),
    }))
    .sort((x, y) => x.since - y.since)
    .slice(0, limit)
}

/**
 * Accounts that take no tab tip until `run` reconciles them: an absolute
 * balance event that could not be applied because more debits followed it
 * than one transaction may read (or a newer absolute balance applies), or
 * a fence after events handled out of chain order.
 */
export const listReconcileRequired = internalQuery({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => reconcileRequired(ctx, args.limit ?? 50),
})

/**
 * Accounts whose settlement reserve has stayed above 0 for longer than
 * `olderThanMs` (default an hour): a `TabSettled` that the indexer has not
 * applied. For scripts and the runbook check.
 */
export const listStaleReserves = internalQuery({
  args: {
    olderThanMs: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) =>
    staleReserves(ctx, args.olderThanMs ?? STALE_RESERVE_MS, args.limit ?? 50),
})

/** The same list for `app/ops/chain`. Null unless the user is in `OPS_USER_IDS`. */
export const getStaleReserves = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId || !opsUserIds().has(userId)) return null
    readChainEnv()
    return {
      olderThanMs: STALE_RESERVE_MS,
      rows: await staleReserves(ctx, STALE_RESERVE_MS, 50),
      required: await reconcileRequired(ctx, 50),
    }
  },
})

/** Accounts one `countAccountContracts` call reads at most. */
export const CONTRACT_COUNT_SCAN = 2000

/**
 * How many accounts of the current network and chain epoch are in
 * `TAB_CONTRACT_ID` and how many are in another contract (internal,
 * read-only). Numbers only: no address and no row leaves it. `truncated` is
 * 1 when more accounts exist than it read, else 0; it is a number because
 * `scripts/live-read.ts` shows numbers and withholds everything else.
 */
export const countAccountContracts = internalQuery({
  args: {},
  handler: async (ctx) => {
    const chain = readChainEnv()
    const rows = await ctx.db
      .query('tabAccounts')
      .withIndex('by_epoch_auto_due', (q) =>
        q.eq('network', chain.network).eq('chainEpoch', chain.chainEpoch)
      )
      .take(CONTRACT_COUNT_SCAN + 1)
    const read = rows.slice(0, CONTRACT_COUNT_SCAN)
    const tabContract = read.filter(
      (row) => row.tabContractId === chain.tabContractId
    ).length
    return {
      tabContract,
      otherContract: read.length - tabContract,
      truncated: rows.length > CONTRACT_COUNT_SCAN ? 1 : 0,
    }
  },
})
