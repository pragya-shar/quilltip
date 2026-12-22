/// <reference types="vite/client" />
/**
 * A second balance contract that holds an issued asset (USDC on testnet,
 * here a local issued asset with 7 decimals), beside the XLM balance
 * contract, on a local standalone network.
 *
 * What runs for real:
 * - Both balance contracts from the same uploaded Tab Wasm. The issued-asset
 *   instance takes its constructor values from the token-Tab deployment plan
 *   (`scripts/contracts/token-tab/plan.ts`) with the registry's USDC limits.
 * - The settler run (`runSettlementCycle`) with the `localKey` submitter and
 *   the Convex ledger in convex-test, once per contract: each contract has
 *   its own Convex world whose settings name that contract, as a deployment
 *   of the settler on that contract would.
 * - The indexer (`ingestBackfill`) on the real events from `getEvents`.
 *
 * Not run here: voucher acceptance (`tabs.submitTip`), for the reason
 * `tab-settlement.test.ts` gives; accepted vouchers are written with the same
 * encoder and the standalone network id. Nothing in this file can reach
 * testnet: every transaction goes to the local RPC the harness guard checked.
 * Figures in `token-tab-measurements.json` are local network figures, not
 * testnet figures.
 *
 *   QUILLTIP_WASM_DIR=<dir> STELLAR_RPC_URL=http://localhost:8000/rpc \
 *     bunx vitest run --config scripts/integration/settlement.config.mts
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { Asset, Keypair, StrKey, rpc } from '@stellar/stellar-sdk'
import type { AssembledTransaction } from '@stellar/stellar-sdk/contract'
import { convexTest } from 'convex-test'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx } from '../../convex/_generated/server'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import { decodeRpcEvent } from '../../convex/lib/chain/events'
import { createRpcClient, type RpcFetch } from '../../convex/lib/chain/rpc'
import {
  parseSettlementEvents,
  runSettlementCycle,
  SETTLE_FEE_LAST,
  type SettleCandidate,
  type SettlementLedger,
  type SettlementOutcome,
  type SettleVoucher,
} from '../../convex/lib/chain/settler'
import { localKeySubmitter } from '../../convex/lib/chain/settlementSubmitter'
import {
  networkIdOf,
  receiptLeafHex,
  receiptsRootHex,
  voucherPayloadBytes,
  type StoredReceipt,
} from '../../convex/lib/chain/voucher'
import { convexSettlementLedger } from '../../convex/tabSettler'
import { Client as TabClient } from '../../lib/stellar/v2/bindings/tab'
import { publicKeyOf, signEd25519 } from '../../lib/stellar/v2/tab/encoding'
import { registryFor, type TokenEntry } from '../../lib/tokens/registry'
import { readLiveTabCode } from '../contracts/deploy-token-tab'
import type { DeployNetwork } from '../contracts/deploy-v2/network'
import type { DeployState } from '../contracts/deploy-v2/state'
import {
  checkLiveTabCode,
  configCheck,
  constructorArgs,
  planTokenTab,
  tokenContractChecks,
} from '../contracts/token-tab/plan'
import {
  Harness,
  LOCAL_PASSPHRASE,
  XLM,
  metrics,
  type TxMetrics,
} from './harness'

const modules = import.meta.glob('../../convex/**/*.ts')

function run<R>(
  t: { run: (fn: never) => Promise<unknown> },
  fn: (ctx: MutationCtx) => Promise<R>
): Promise<R> {
  return t.run(fn as never) as Promise<R>
}

const wasmDir = process.env.QUILLTIP_WASM_DIR ?? ''
const outDir = process.env.QUILLTIP_INTEGRATION_OUT ?? ''
const EPOCH = 'testnet-local-token-tab'
const TESTNET = 'Test SDF Network ; September 2015'
/** The platform share, 250 basis points, written here on purpose: not read from the contract. */
const fee = (x: bigint) => (x * BigInt(250)) / BigInt(10_000)
const net = (x: bigint) => x - fee(x)
/** One unit of either token: both have 7 decimals. */
const UNIT = XLM
/** The pause error of the contracts' pausable module. */
const ENFORCED_PAUSE = 1000
/** The asset contract's error for a G account without a trustline. */
const TRUSTLINE_MISSING = 13
const SKIP_STALE = 3
const SKIP_SHORTFALL = 4

const h = new Harness()
const localRpc = createRpcClient({
  url: h.net.rpcUrl,
  fetch: fetch as unknown as RpcFetch,
})
const server = new rpc.Server(h.net.rpcUrl, { allowHttp: true })
const acceptorSeed = crypto.getRandomValues(new Uint8Array(32))
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n))

let admin: Keypair, settler: Keypair, treasury: Keypair, issuer: Keypair
let wasmHash: string
let usdcEntry: TokenEntry
let usdcAsset: Asset
/** A contract address that stands in for a passkey (C) wallet: it holds no trustline. */
let cWriter: string
/** G readers. R1 holds both balances; R2 to R4 hold the issued asset only. */
let r1: Keypair, r2: Keypair, r3: Keypair, r4: Keypair
/** G writers: gWriter, then six more. */
let gWriter: Keypair
let more: Keypair[]

const measured: TxMetrics[] = []
const measure = (label: string, res: rpc.Api.GetTransactionResponse) => {
  expect(res.status).toBe(rpc.Api.GetTransactionStatus.SUCCESS)
  measured.push(metrics(label, res as rpc.Api.GetSuccessfulTransactionResponse))
}

/** Sends a binding call and returns its result and transaction. */
async function send<T>(
  label: string | null,
  txp: Promise<AssembledTransaction<T>>
): Promise<T> {
  const sent = await (await txp).signAndSend()
  const res = sent.getTransactionResponse
  if (!res || res.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${label ?? 'call'}: transaction did not succeed`)
  }
  if (label) measure(label, res)
  return sent.result
}

/** Expects `Error(Contract, #code)`, in simulation or on submission. */
async function expectContractError(
  txp: Promise<AssembledTransaction<unknown>>,
  code: number
) {
  let message = ''
  try {
    await (await txp).signAndSend()
  } catch (e) {
    message = e instanceof Error ? e.message : String(e)
  }
  expect(message).toContain(`Error(Contract, #${code})`)
}

/**
 * After a paid claim on the issued-asset contract: nothing is left to claim,
 * and a second claim, submitted anyway, returns 0 and moves no token.
 */
async function expectClaimSpent(recipient: string) {
  const claimable = async () =>
    (await usdcTabOf(admin).claimable({ owner: recipient })).result
  const balances = async () => [
    await h.tokenBalance(usdc.token, recipient, admin),
    await h.tokenBalance(usdc.token, usdcTab, admin),
  ]
  expect(await claimable()).toBe(BigInt(0))
  const before = await balances()
  const again = await (
    await usdcTabOf(admin).claim({ recipient })
  ).signAndSend({ force: true })
  expect(again.getTransactionResponse?.status).toBe(
    rpc.Api.GetTransactionStatus.SUCCESS
  )
  expect(again.result).toBe(BigInt(0))
  expect(await balances()).toEqual(before)
  expect(await claimable()).toBe(BigInt(0))
}

// ---------------------------------------------------------------------------
// One Convex world per balance contract

type Reader = { kp: Keypair; seed: Uint8Array; keyId: number }
type Pair = { receipts: StoredReceipt[]; voucherId: string | null }

type World = {
  name: 'xlm' | 'usdc'
  tabId: string
  token: string
  t: ReturnType<typeof convexTest>
  firstLedger: number
  userIds: Map<string, string>
  pairs: Map<string, Pair>
}

function enterWorld(w: World) {
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
    NETWORK_PASSPHRASE: TESTNET,
    STELLAR_RPC_URL: '',
    QUILLTIP_NETWORK_GUARD_OPT_IN: '',
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    TAB_CONTRACT_ID: w.tabId,
    TOKEN_CONTRACT_ID: w.token,
    SETTLEMENT_ENABLED: 'true',
  })) {
    vi.stubEnv(k, v)
  }
}

function newWorld(
  name: World['name'],
  tabId: string,
  token: string,
  firstLedger: number
): World {
  const w: World = {
    name,
    tabId,
    token,
    t: null as never,
    firstLedger,
    userIds: new Map(),
    pairs: new Map(),
  }
  enterWorld(w)
  w.t = convexTest(schema, modules)
  return w
}

async function addUsers(w: World, addresses: string[]) {
  const now = Date.now()
  await run(w.t, async (ctx) => {
    for (const address of addresses) {
      if (w.userIds.has(address)) continue
      const tag = address.slice(1, 9).toLowerCase()
      const id = await ctx.db.insert('users', {
        username: `u${tag}`,
        email: `${tag}@example.test`,
        stellarAddress: address,
        stellarAddressVerifiedAt: now,
        stellarAddressVerifiedNetwork: TESTNET,
        createdAt: now,
        updatedAt: now,
      })
      w.userIds.set(address, id)
    }
  })
}

/** Events of the given contracts since the world's first ledger, in chain order. */
async function chainEvents(from: number, contractIds: string[]) {
  const health = await localRpc.getHealth()
  const page = await localRpc.getEvents({
    startLedger: Math.max(from, health.oldestLedger),
    filters: [{ type: 'contract', contractIds }],
    pagination: { limit: 1000 },
  })
  return page.events
}

async function ingest(w: World, contractIds = [w.tabId]) {
  enterWorld(w)
  const events = await chainEvents(w.firstLedger, contractIds)
  return w.t.mutation(internal.chain.indexer.ingestBackfill, {
    inChainOrder: true,
    events,
  })
}

function findAccount(ctx: MutationCtx, reader: string, tabId: string) {
  return ctx.db
    .query('tabAccounts')
    .withIndex('by_reader_contract', (q) =>
      q
        .eq('readerAddress', reader)
        .eq('tabContractId', tabId)
        .eq('chainEpoch', EPOCH)
    )
    .unique()
}

function accountRow(w: World, reader: string, tabId = w.tabId) {
  return run(w.t, (ctx) => findAccount(ctx, reader, tabId))
}

/**
 * Accepted receipts for a pair, written as acceptance writes them: new
 * receipts, the pair's voucher re-signed over every leaf, and the pair put
 * in the ready queue hours past the due age.
 */
async function accept(
  w: World,
  reader: Reader,
  writer: string,
  amounts: bigint[]
): Promise<bigint> {
  enterWorld(w)
  const readerAddress = reader.kp.publicKey()
  const pairKey = `${readerAddress}|${reader.keyId}|${writer}`
  const pair = w.pairs.get(pairKey) ?? { receipts: [], voucherId: null }
  w.pairs.set(pairKey, pair)
  const now = Date.now()
  const past = now - 7 * 3600 * 1000
  let cumulative = BigInt(pair.receipts.at(-1)?.cumulativeAfter ?? '0')
  const added: StoredReceipt[] = amounts.map((amount) => {
    cumulative += amount
    return {
      amount: amount.toString(),
      articleId: 'aa'.repeat(32),
      clientRef: bytesToHex(rand(16)),
      contentHash: 'bb'.repeat(32),
      cumulativeAfter: cumulative.toString(),
      highlightId: null,
      seq: 0,
    }
  })
  added.forEach((r, i) => (r.seq = pair.receipts.length + 1 + i))
  pair.receipts.push(...added)
  const leafHashes = pair.receipts.map(receiptLeafHex)
  const root = receiptsRootHex(leafHashes)
  await run(w.t, async (ctx) => {
    const account = (await findAccount(ctx, readerAddress, w.tabId))!
    const key = (await ctx.db
      .query('tabSessionKeys')
      .withIndex('by_account_key', (q) =>
        q.eq('tabAccountId', account._id).eq('keyId', reader.keyId)
      )
      .first())!
    const signature = bytesToHex(
      signEd25519(
        reader.seed,
        voucherPayloadBytes({
          tab: w.tabId,
          networkId: networkIdOf(LOCAL_PASSPHRASE),
          reader: readerAddress,
          writer,
          keyId: reader.keyId,
          publicKey: hexToBytes(key.publicKey!),
          cumulative,
          receiptsRoot: hexToBytes(root),
        })
      )
    )
    const writerId = w.userIds.get(writer) as never
    const articleId = await ctx.db.insert('articles', {
      slug: `a-${added[0]!.clientRef}`,
      title: 'A',
      content: { type: 'doc', content: [] },
      published: true,
      authorId: writerId,
      authorUsername: 'w',
      createdAt: now,
      updatedAt: now,
    })
    for (const r of added) {
      const tipRowId = await ctx.db.insert('tips', {
        articleId,
        tipperId: w.userIds.get(readerAddress) as never,
        authorId: writerId,
        articleTitle: 'A',
        articleSlug: 'a',
        amountUsd: 0.1,
        amountCents: 10,
        status: 'ACCEPTED',
        contractVersion: 'v2',
        channel: 'tab',
        clientRef: r.clientRef,
        grossBaseUnits: r.amount,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.insert('tabReceipts', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabAccountId: account._id,
        keyId: reader.keyId,
        writerAddress: writer,
        authorId: writerId,
        articleId,
        articleKey: r.articleId,
        seq: r.seq,
        amount: r.amount,
        cumulativeAfter: r.cumulativeAfter,
        clientRef: r.clientRef,
        contentHash: r.contentHash,
        leafHash: receiptLeafHex(r),
        tipRowId,
        status: 'ACCEPTED',
        receiptsRoot: root,
        voucherSignature: signature,
        acceptorPublicKey: bytesToHex(publicKeyOf(acceptorSeed)),
        acceptanceSignature: '00'.repeat(64),
        acceptedAt: past,
        createdAt: now,
        updatedAt: now,
      })
    }
    const fields = {
      cumulative: cumulative.toString(),
      receiptsRoot: root,
      leafHashes,
      signature,
      seq: pair.receipts.length,
      unsettled: true,
      oldestUnsettledAt: past,
      settleQueue: 'ready' as const,
      acceptedAt: now,
      updatedAt: now,
    }
    if (pair.voucherId) {
      await ctx.db.patch(pair.voucherId as never, fields)
    } else {
      pair.voucherId = await ctx.db.insert('tabVouchers', {
        ...fields,
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabAccountId: account._id,
        tabContractId: w.tabId,
        tokenContractId: w.token,
        readerAddress,
        keyId: reader.keyId,
        writerAddress: writer,
        authorId: writerId,
        acceptance: {
          acceptor: bytesToHex(publicKeyOf(acceptorSeed)),
          signature: '00'.repeat(64),
        },
        paidOnChain: '0',
        settleBy: key.validUntilLedger + 7 * 17_280,
        state: 'ACTIVE',
        earnedNet: '0',
        pendingNet: '0',
      })
    }
    const total = added.reduce((s, r) => s + BigInt(r.amount), BigInt(0))
    await ctx.db.patch(account._id, {
      outstanding: (BigInt(account.outstanding) + total).toString(),
    })
  })
  return cumulative
}

function ledgerOf(w: World): SettlementLedger {
  return convexSettlementLedger({
    runQuery: (ref: unknown, args: unknown) =>
      (w.t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args),
    runMutation: (ref: unknown, args: unknown) =>
      (w.t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args),
  } as unknown as ActionCtx)
}

function submitterOf(w: World) {
  return localKeySubmitter({
    keypair: settler,
    passphrase: LOCAL_PASSPHRASE,
    tabContractId: w.tabId,
    server,
    rpcClient: localRpc,
  })
}

/** One real settler run on the world's contract; returns its result and log. */
async function settleCycle(w: World, ledger: SettlementLedger = ledgerOf(w)) {
  enterWorld(w)
  const logs: Array<Record<string, unknown>> = []
  const result = await runSettlementCycle({
    holder: `local-settler-${w.name}`,
    passphrase: LOCAL_PASSPHRASE,
    tabContractId: w.tabId,
    ledger,
    latestLedger: async () => {
      const health = await localRpc.getHealth()
      return {
        sequence: health.latestLedger,
        closeTime: health.latestLedgerCloseTime,
      }
    },
    submitter: submitterOf(w),
    now: () => Date.now(),
    log: (code, d) => logs.push({ code, ...d }),
    sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
    pollAttempts: 12,
  })
  return { result, logs }
}

/** The world's last settlement, measured under `label`. */
async function measureLastSettlement(w: World, label: string) {
  const rows = await run(w.t, async (ctx) =>
    ctx.db.query('tabSettlements').collect()
  )
  const last = rows.at(-1)!
  expect(last.status).toBe('CONFIRMED')
  measure(label, await server.getTransaction(last.txHash!))
  return last
}

// ---------------------------------------------------------------------------
// Setup: two balance contracts from one Wasm

let xlmTab: string, usdcTab: string
let xlm: World, usdc: World
const xlmTabOf = (kp: Keypair) => new TabClient(h.opts(xlmTab, kp))
const usdcTabOf = (kp: Keypair) => new TabClient(h.opts(usdcTab, kp))

async function openSession(
  tabOf: (kp: Keypair) => TabClient,
  kp: Keypair,
  deposit: bigint,
  spendLimit: bigint,
  label: string | null
): Promise<Reader> {
  const seed = rand(32)
  const latest = await h.latestLedger()
  const keyId = await send(
    label,
    tabOf(kp).open_session({
      reader: kp.publicKey(),
      amount: deposit,
      public_key: Buffer.from(publicKeyOf(seed)),
      valid_until: latest + 7 * 17_280,
      spend_limit: spendLimit,
    })
  )
  return { kp, seed, keyId }
}

beforeAll(async () => {
  expect(wasmDir, 'QUILLTIP_WASM_DIR').not.toBe('')
  await h.assertLocalNetwork()
  const accounts = await h.accounts(14)
  ;[admin, settler, treasury, issuer, r1, r2, r3, r4, gWriter] =
    accounts as Keypair[] as [
      Keypair,
      Keypair,
      Keypair,
      Keypair,
      Keypair,
      Keypair,
      Keypair,
      Keypair,
      Keypair,
    ]
  more = accounts.slice(9, 14).concat(await h.accounts(1))
  const nativeSac = h.ensureNativeSac(admin)
  wasmHash = h.uploadWasm(join(wasmDir, 'quilltip_tab.wasm'), admin)
  const acceptorHex = bytesToHex(publicKeyOf(acceptorSeed))
  xlmTab = h.deploy(wasmHash, admin, {
    admin: admin.publicKey(),
    pauser: admin.publicKey(),
    upgrader: admin.publicKey(),
    settler: settler.publicKey(),
    token: nativeSac,
    treasury: treasury.publicKey(),
    max_balance: (BigInt(1_000) * XLM).toString(),
    min_deposit: XLM.toString(),
    acceptor_key: acceptorHex,
  })

  // The issued asset: readers hold a trustline and are paid by the issuer.
  // Writers and the treasury hold none.
  const issued = await h.ensureIssuedSac(issuer, 'USDC', [r1, r2, r3, r4])
  usdcAsset = issued.asset
  for (const r of [r1, r2, r3, r4]) {
    await h.pay(issuer, r.publicKey(), usdcAsset, BigInt(50) * UNIT)
  }
  // A contract address with no trustline, as a passkey wallet has none.
  cWriter = (await h.ensureIssuedSac(issuer, 'CWAL')).sac

  // The token-Tab plan, on a local record of the first contract, with the
  // registry's USDC limits and the local issuer and asset contract.
  const testnetUsdc = registryFor('TESTNET').find((t) => t.id === 'usdc')!
  usdcEntry = {
    ...testnetUsdc,
    network: 'LOCAL',
    issuer: issuer.publicKey(),
    sac: issued.sac,
    homeDomain: null,
  }
  const state: DeployState = {
    version: 1,
    set: 'integration',
    network: 'LOCAL',
    passphrase: LOCAL_PASSPHRASE,
    // The deploy tool takes only a full commit hash; here it only feeds the salt.
    commit: '0'.repeat(40),
    keys: {
      admin: admin.publicKey(),
      pauser: admin.publicKey(),
      upgrader: admin.publicKey(),
      settler: settler.publicKey(),
      treasury: treasury.publicKey(),
      acceptor: StrKey.encodeEd25519PublicKey(
        Buffer.from(publicKeyOf(acceptorSeed))
      ),
    },
    nativeSac,
    uploads: { tab: { wasmHash, tx: null } },
    contracts: { tab: { id: xlmTab, salt: '', tx: null } },
  }
  const plan = planTokenTab({
    state,
    token: usdcEntry,
    wasmHash,
    liveTab: xlmTab,
  })
  expect(plan.first).toEqual({ contractId: xlmTab, tokenContract: nativeSac })
  // As the deploy tool does before any deploy: the named code is what the live
  // XLM balance contract runs, read from the network, and it lives long enough.
  const network: DeployNetwork = {
    network: 'LOCAL',
    passphrase: LOCAL_PASSPHRASE,
    rpcUrl: h.net.rpcUrl,
    explorer: null,
  }
  expect(
    checkLiveTabCode(plan, await readLiveTabCode(network, xlmTab))
  ).toHaveLength(3)
  expect(
    tokenContractChecks(usdcEntry, {
      decimals: await h.invokeRaw(issued.sac, 'decimals', [], admin),
      name: await h.invokeRaw(issued.sac, 'name', [], admin),
    }).filter((c) => !c.ok)
  ).toEqual([])
  usdcTab = h.deployWithArgs(
    plan.wasmHash,
    admin,
    plan.salt,
    constructorArgs(plan)
  )
  // The new contract's own instance runs that code, too.
  expect(await readLiveTabCode(network, usdcTab)).toMatchObject({
    ok: true,
    wasmHash: plan.wasmHash,
  })
  const config = (await usdcTabOf(admin).config()).result
  expect(
    configCheck(plan, {
      acceptor_keys: config.acceptor_keys.map((k) => bytesToHex(k)),
      max_balance: config.max_balance.toString(),
      min_deposit: config.min_deposit.toString(),
      token: config.token,
      treasury: config.treasury,
    }).ok
  ).toBe(true)

  const firstLedger = await h.latestLedger()
  xlm = newWorld('xlm', xlmTab, nativeSac, firstLedger)
  usdc = newWorld('usdc', usdcTab, issued.sac, firstLedger)
  const people = [r1, r2, r3, r4, gWriter, ...more].map((k) => k.publicKey())
  await addUsers(xlm, [...people, cWriter])
  await addUsers(usdc, [...people, cWriter])
}, 900_000)

// ---------------------------------------------------------------------------

let xR1: Reader, uR1: Reader, uR4: Reader
const xPaid = new Map<string, bigint>()
const uPaid = new Map<string, bigint>()
/** Amounts whose per-settlement fees floor lower than the fee of the total. */
const FIRST = BigInt(1_234_587)
const SECOND = BigInt(1_000_027)
let xlmTabBalanceBefore: bigint
let r1XlmRowBefore: Doc<'tabAccounts'>
let foreignPair: {
  candidate: SettleCandidate
  account: Doc<'tabAccounts'>
  voucher: Doc<'tabVouchers'>
}

/** One voucher, then eight in one batch: the same shape on either contract. */
async function settleOneThenEight(
  w: World,
  tabOf: (kp: Keypair) => TabClient,
  reader: Reader,
  paid: Map<string, bigint>
) {
  paid.set(
    gWriter.publicKey(),
    await accept(w, reader, gWriter.publicKey(), [FIRST])
  )
  const one = await settleCycle(w)
  expect(one.result).toMatchObject({
    status: 'confirmed',
    submitted: 1,
    rejected: 0,
  })
  await measureLastSettlement(w, `${w.name}.settle_1`)
  // The first settlement credits exactly, before any later one can make up for it.
  expect(
    (await tabOf(admin).claimable({ owner: gWriter.publicKey() })).result
  ).toBe(net(FIRST))
  expect(
    (await tabOf(admin).claimable({ owner: treasury.publicKey() })).result
  ).toBe(fee(FIRST))

  paid.set(
    gWriter.publicKey(),
    await accept(w, reader, gWriter.publicKey(), [SECOND])
  )
  paid.set(
    cWriter,
    await accept(w, reader, cWriter, [UNIT / BigInt(5), BigInt(1_000_013)])
  )
  for (const [i, wr] of more.entries()) {
    paid.set(
      wr.publicKey(),
      await accept(w, reader, wr.publicKey(), [
        UNIT / BigInt(4) + BigInt(17 * i + 3),
      ])
    )
  }
  const eight = await settleCycle(w)
  expect(eight.result).toMatchObject({
    status: 'confirmed',
    submitted: 8,
    rejected: 0,
  })
  const row = await measureLastSettlement(w, `${w.name}.settle_8`)
  expect([row.settled, row.skipped]).toEqual([8, 0])
  expect((await settleCycle(w)).result.status).toBe('nothing_due')
}

/** Claimable on chain: 97.5% of each pair's total to the writer, 2.5% to the treasury. */
async function expectExactSplit(
  tabOf: (kp: Keypair) => TabClient,
  paid: Map<string, bigint>,
  claimed: Map<string, bigint> = new Map()
) {
  for (const [writer, total] of paid) {
    const claimable = (await tabOf(admin).claimable({ owner: writer })).result
    expect(claimable + (claimed.get(writer) ?? BigInt(0))).toBe(net(total))
  }
  const fees = [...paid.values()].reduce((s, p) => s + fee(p), BigInt(0))
  const treasuryClaimable = (
    await tabOf(admin).claimable({ owner: treasury.publicKey() })
  ).result
  expect(treasuryClaimable + (claimed.get('treasury') ?? BigInt(0))).toBe(fees)
}

const xClaimed = new Map<string, bigint>()

describe('a balance contract that holds an issued asset', () => {
  it('runs from the same Wasm as the XLM balance contract, with the same roles, treasury and acceptor key', async () => {
    const [a, b] = await Promise.all([
      server.getContractWasmByContractId(xlmTab),
      server.getContractWasmByContractId(usdcTab),
    ])
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    const [cx, cu] = [
      (await xlmTabOf(admin).config()).result,
      (await usdcTabOf(admin).config()).result,
    ]
    expect(cu.treasury).toBe(cx.treasury)
    expect(cu.acceptor_keys.map((k) => bytesToHex(k))).toEqual(
      cx.acceptor_keys.map((k) => bytesToHex(k))
    )
    expect(cu.token).toBe(usdc.token)
    expect(cu.max_balance).toBe(BigInt(200) * UNIT)
    expect(cu.min_deposit).toBe(UNIT)
    for (const tabOf of [xlmTabOf, usdcTabOf]) {
      expect((await tabOf(admin).get_admin()).result).toBe(admin.publicKey())
    }
    for (const role of ['settler', 'pauser', 'upgrader']) {
      const holder = role === 'settler' ? settler : admin
      for (const tabOf of [xlmTabOf, usdcTabOf]) {
        const has = (
          await tabOf(admin).has_role({
            account: holder.publicKey(),
            role,
          })
        ).result
        expect(has, role).not.toBeNull()
      }
    }
  })

  it('XLM: settles one voucher, then eight, with the exact split', async () => {
    xR1 = await openSession(
      xlmTabOf,
      r1,
      BigInt(20) * XLM,
      BigInt(20) * XLM,
      'xlm.open_session_first'
    )
    await ingest(xlm)
    await settleOneThenEight(xlm, xlmTabOf, xR1, xPaid)
    await expectExactSplit(xlmTabOf, xPaid)
    // The cumulative rule: the writer's fee is the fee of the total, one
    // base unit more than the two settlements' fees floored apart.
    const g = xPaid.get(gWriter.publicKey())!
    expect(fee(g)).toBe(fee(FIRST) + fee(SECOND) + BigInt(1))

    // Claims on the XLM contract, for comparison with the issued asset.
    const gBefore = await h.balance(gWriter.publicKey())
    const gClaim = await send(
      'xlm.claim_g',
      xlmTabOf(gWriter).claim({
        recipient: gWriter.publicKey(),
      })
    )
    const claimTx = measured.at(-1)!
    expect(gClaim).toBe(net(g))
    expect(await h.balance(gWriter.publicKey())).toBe(
      gBefore + gClaim - claimTx.feeCharged
    )
    xClaimed.set(gWriter.publicKey(), gClaim)
    const cClaim = await send(
      'xlm.claim_c_first',
      xlmTabOf(admin).claim({ recipient: cWriter })
    )
    expect(cClaim).toBe(net(xPaid.get(cWriter)!))
    expect(await h.balance(cWriter)).toBe(cClaim)
    xClaimed.set(cWriter, cClaim)

    await ingest(xlm)
    r1XlmRowBefore = (await accountRow(xlm, r1.publicKey()))!
    expect(r1XlmRowBefore.tabContractId).toBe(xlmTab)
    xlmTabBalanceBefore = await h.balance(xlmTab)
  })

  it('USDC: a G reader with a trustline opens 5 units; the real settler pays G and C writers 97.5% and the treasury 2.5%, exactly', async () => {
    uR1 = await openSession(
      usdcTabOf,
      r1,
      BigInt(5) * UNIT,
      BigInt(5) * UNIT,
      'usdc.open_session_first'
    )
    await openSession(usdcTabOf, r3, UNIT, UNIT, null)
    uR4 = await openSession(usdcTabOf, r4, UNIT, BigInt(2) * UNIT, null)
    expect(await h.tokenBalance(usdc.token, usdcTab, admin)).toBe(
      BigInt(7) * UNIT
    )
    expect(await h.tokenBalance(usdc.token, r1.publicKey(), admin)).toBe(
      BigInt(45) * UNIT
    )
    await ingest(usdc)
    const row = (await accountRow(usdc, r1.publicKey()))!
    expect(row).toMatchObject({
      tabContractId: usdcTab,
      confirmedBalance: (BigInt(5) * UNIT).toString(),
    })

    await settleOneThenEight(usdc, usdcTabOf, uR1, uPaid)
    await expectExactSplit(usdcTabOf, uPaid)
    const g = uPaid.get(gWriter.publicKey())!
    expect(fee(g)).toBe(fee(FIRST) + fee(SECOND) + BigInt(1))
    const spent = [...uPaid.values()].reduce((s, p) => s + p, BigInt(0))
    const onChain = (await usdcTabOf(r1).account({ reader: r1.publicKey() }))
      .result!
    expect(onChain.balance).toBe(BigInt(5) * UNIT - spent)

    // The indexer books the same figures, keyed by the issued asset's contract.
    await ingest(usdc)
    expect((await accountRow(usdc, r1.publicKey()))!).toMatchObject({
      confirmedBalance: onChain.balance.toString(),
      outstanding: '0',
    })
    for (const writer of [gWriter.publicKey(), cWriter]) {
      const earnings = await run(usdc.t, async (ctx) =>
        ctx.db
          .query('authorEarnings')
          .withIndex('by_user', (q) =>
            q.eq('userId', usdc.userIds.get(writer) as never)
          )
          .first()
      )
      expect(earnings!.earnedBaseUnits![usdc.token]).toBe(
        net(uPaid.get(writer)!).toString()
      )
      expect(earnings!.earnedBaseUnits![xlm.token]).toBeUndefined()
    }

    // A voucher of this contract, for the XLM run below.
    await accept(usdc, uR1, more[0]!.publicKey(), [BigInt(100_000)])
    enterWorld(usdc)
    const pending = await usdc.t.query(
      internal.tabSettlement.selectCandidates,
      { ledger: await h.latestLedger(), now: Date.now() }
    )
    expect(pending.candidates).toHaveLength(1)
    // Keep the pair before the later USDC run pays the last 100,000.
    const candidate = pending.candidates[0]!
    foreignPair = await run(usdc.t, async ({ db }) => {
      const voucher = (await db.get(candidate.voucherId as Id<'tabVouchers'>))!
      const account = (await db.get(voucher.tabAccountId))!
      return { candidate, account, voucher }
    })
    expect(candidate.voucher.tabContractId).toBe(usdcTab)
    expect(candidate.unsettledAmount).toBe('100000')
    expect(foreignPair.account).toMatchObject({
      tabContractId: usdcTab,
      readerAddress: r1.publicKey(),
      outstanding: '100000',
    })
    expect(foreignPair.voucher.paidOnChain).toBe(
      uPaid.get(more[0]!.publicKey())!.toString()
    )
  })

  it('USDC: a claim to a G writer without a trustline fails and the credit stays; after a trustline it pays exactly; a C writer needs none', async () => {
    const owed = net(uPaid.get(gWriter.publicKey())!)
    await expectContractError(
      usdcTabOf(gWriter).claim({ recipient: gWriter.publicKey() }),
      TRUSTLINE_MISSING
    )
    expect(
      (await usdcTabOf(admin).claimable({ owner: gWriter.publicKey() })).result
    ).toBe(owed)

    await h.changeTrust(gWriter, usdcAsset)
    const paid = await send(
      'usdc.claim_g_trustline',
      usdcTabOf(gWriter).claim({ recipient: gWriter.publicKey() })
    )
    expect(paid).toBe(owed)
    expect(await h.tokenBalance(usdc.token, gWriter.publicKey(), admin)).toBe(
      owed
    )
    await expectClaimSpent(gWriter.publicKey())

    const cOwed = net(uPaid.get(cWriter)!)
    const cPaid = await send(
      'usdc.claim_c_first',
      usdcTabOf(admin).claim({ recipient: cWriter })
    )
    expect(cPaid).toBe(cOwed)
    expect(await h.tokenBalance(usdc.token, cWriter, admin)).toBe(cOwed)
    await expectClaimSpent(cWriter)
  })

  it('USDC: the treasury credit grows without a trustline; its claim fails until one exists', async () => {
    const fees = [...uPaid.values()].reduce((s, p) => s + fee(p), BigInt(0))
    expect(
      (await usdcTabOf(admin).claimable({ owner: treasury.publicKey() })).result
    ).toBe(fees)
    await expectContractError(
      usdcTabOf(treasury).claim({ recipient: treasury.publicKey() }),
      TRUSTLINE_MISSING
    )
    expect(
      (await usdcTabOf(admin).claimable({ owner: treasury.publicKey() })).result
    ).toBe(fees)
    await h.changeTrust(treasury, usdcAsset)
    expect(
      await send(
        null,
        usdcTabOf(treasury).claim({ recipient: treasury.publicKey() })
      )
    ).toBe(fees)
    expect(await h.tokenBalance(usdc.token, treasury.publicKey(), admin)).toBe(
      fees
    )
    await expectClaimSpent(treasury.publicKey())
  })

  it('USDC paused: deposit, open_session and register_key are refused; settle, claim and withdraw_start work', async () => {
    await send(null, usdcTabOf(admin).pause({ caller: admin.publicKey() }))
    expect((await usdcTabOf(admin).paused()).result).toBe(true)
    // The XLM contract is not paused.
    expect((await xlmTabOf(admin).paused()).result).toBe(false)

    await expectContractError(
      usdcTabOf(r1).deposit({ reader: r1.publicKey(), amount: UNIT }),
      ENFORCED_PAUSE
    )
    const latest = await h.latestLedger()
    await expectContractError(
      usdcTabOf(r2).open_session({
        reader: r2.publicKey(),
        amount: UNIT,
        public_key: Buffer.from(publicKeyOf(rand(32))),
        valid_until: latest + 17_280,
        spend_limit: UNIT,
      }),
      ENFORCED_PAUSE
    )
    await expectContractError(
      usdcTabOf(r1).register_key({
        reader: r1.publicKey(),
        public_key: Buffer.from(publicKeyOf(rand(32))),
        valid_until: latest + 17_280,
        spend_limit: UNIT,
      }),
      ENFORCED_PAUSE
    )

    // Settle: the real settler run, with the voucher kept for the XLM run
    // and one more tip to the G writer.
    const before = uPaid.get(gWriter.publicKey())!
    uPaid.set(
      gWriter.publicKey(),
      await accept(usdc, uR1, gWriter.publicKey(), [BigInt(1_000_039)])
    )
    uPaid.set(
      more[0]!.publicKey(),
      uPaid.get(more[0]!.publicKey())! + BigInt(100_000)
    )
    const paused = await settleCycle(usdc)
    expect(paused.result).toMatchObject({
      status: 'confirmed',
      submitted: 2,
      rejected: 0,
    })
    const after = uPaid.get(gWriter.publicKey())!
    const credit = net(after) - net(before)
    expect(
      (await usdcTabOf(admin).claimable({ owner: gWriter.publicKey() })).result
    ).toBe(credit)
    expect(
      await send(
        null,
        usdcTabOf(gWriter).claim({ recipient: gWriter.publicKey() })
      )
    ).toBe(credit)
    expect(await h.tokenBalance(usdc.token, gWriter.publicKey(), admin)).toBe(
      net(after)
    )

    await send(null, usdcTabOf(r3).withdraw_start({ reader: r3.publicKey() }))
    const r3Account = (await usdcTabOf(r3).account({ reader: r3.publicKey() }))
      .result!
    expect(r3Account.withdraw_unlock).toBeGreaterThan(0)

    await send(null, usdcTabOf(admin).unpause({ caller: admin.publicKey() }))
    expect((await usdcTabOf(admin).paused()).result).toBe(false)
  })

  it('USDC: a replayed voucher is skipped as stale; a short balance pays in part, then skips as shortfall', async () => {
    const submitter = submitterOf(usdc)
    const voucher = (writer: string, cumulative: bigint): SettleVoucher => {
      const root = rand(32)
      return {
        reader: r4.publicKey(),
        writer,
        keyId: uR4.keyId,
        cumulative,
        receiptsRoot: root,
        signature: signEd25519(
          uR4.seed,
          voucherPayloadBytes({
            tab: usdcTab,
            networkId: networkIdOf(LOCAL_PASSPHRASE),
            reader: r4.publicKey(),
            writer,
            keyId: uR4.keyId,
            publicKey: publicKeyOf(uR4.seed),
            cumulative,
            receiptsRoot: root,
          })
        ),
      }
    }
    async function settleDirect(
      vouchers: SettleVoucher[]
    ): Promise<SettlementOutcome[]> {
      const prepared = await submitter.prepare(
        vouchers,
        Math.floor(Date.now() / 1000) + 300,
        SETTLE_FEE_LAST
      )
      expect((await submitter.send(prepared)).status).toBe('sent')
      for (let i = 0; i < 30; i++) {
        const found = await submitter.lookup(prepared)
        if (found.status === 'success') {
          return parseSettlementEvents(found.contractEventsXdr, usdcTab)
        }
        expect(found.status).toBe('not_found')
        await new Promise((r) => setTimeout(r, 1_000))
      }
      throw new Error('settlement not found')
    }
    const [w3, w4, w5] = more.slice(1, 4).map((k) => k.publicKey()) as [
      string,
      string,
      string,
    ]
    const claimable = async (owner: string) =>
      (await usdcTabOf(admin).claimable({ owner })).result
    const before = await Promise.all([w3, w4, w5].map(claimable))
    const treasuryBefore = await claimable(treasury.publicKey())

    // R4 holds 1 unit: 0.6 pays in full, 0.7 pays 0.4, 0.1 finds nothing.
    const first = voucher(w3, BigInt(6_000_000))
    const out = await settleDirect([
      first,
      voucher(w4, BigInt(7_000_000)),
      voucher(w5, BigInt(1_000_000)),
    ])
    expect(out.map((o) => [o.kind, o.writer])).toEqual([
      ['settled', w3],
      ['settled', w4],
      ['skipped', w5],
    ])
    expect(out[0]).toMatchObject({ gross: '6000000', fee: '150000' })
    expect(out[1]).toMatchObject({
      gross: '4000000',
      fee: '100000',
      paidAfter: '4000000',
    })
    expect(out[2]).toMatchObject({ kind: 'skipped', reason: SKIP_SHORTFALL })
    const after = await Promise.all([w3, w4, w5].map(claimable))
    expect(after.map((a, i) => a - before[i]!)).toEqual([
      BigInt(5_850_000),
      BigInt(3_900_000),
      BigInt(0),
    ])
    expect((await claimable(treasury.publicKey())) - treasuryBefore).toBe(
      BigInt(250_000)
    )
    expect(
      (await usdcTabOf(r4).account({ reader: r4.publicKey() })).result!.balance
    ).toBe(BigInt(0))

    // The same voucher again: nothing moves.
    const watermark = async () =>
      (
        await usdcTabOf(admin).paid({
          reader: r4.publicKey(),
          key_id: uR4.keyId,
          writer: w3,
        })
      ).result
    expect(await watermark()).toBe(BigInt(6_000_000))
    const treasuryBeforeReplay = await claimable(treasury.publicKey())
    const replay = await settleDirect([first])
    expect(replay).toEqual([
      expect.objectContaining({ kind: 'skipped', reason: SKIP_STALE }),
    ])
    expect(await claimable(w3)).toBe(after[0])
    expect(await claimable(treasury.publicKey())).toBe(treasuryBeforeReplay)
    expect(await watermark()).toBe(BigInt(6_000_000))
  })

  it("today's indexer ignores the USDC contract: after a deposit there, the reader's XLM row is unchanged", async () => {
    const deposit = await (
      await usdcTabOf(r1).deposit({ reader: r1.publicKey(), amount: UNIT })
    ).signAndSend()
    const depositTx = deposit.getTransactionResponse!
    measure('usdc.deposit', depositTx)
    const usdcEvents = await chainEvents(xlm.firstLedger, [usdcTab])
    // The positive control is this deposit's own event, not an earlier one.
    const own = usdcEvents
      .filter((e) => e.txHash === depositTx.txHash)
      .map((e) => decodeRpcEvent(e))
    expect(own).toEqual([
      expect.objectContaining({
        contractId: usdcTab,
        name: 'deposited',
        topics: ['deposited', r1.publicKey()],
        data: expect.objectContaining({ amount: UNIT }),
      }),
    ])
    const result = await ingest(xlm, [xlmTab, usdcTab])
    expect(result.byResult.error ?? 0).toBe(0)
    expect(result.skipped).toBe(usdcEvents.length)
    const row = (await accountRow(xlm, r1.publicKey()))!
    expect(row).toEqual(r1XlmRowBefore)
    const stored = await run(xlm.t, async (ctx) =>
      (await ctx.db.query('chainEvents').collect()).filter(
        (e) => e.contractId === usdcTab
      )
    )
    expect(stored).toHaveLength(0)
  })

  it('XLM afterwards: the contract is untouched, settles exactly, and a run offered a USDC voucher rejects it as another contract', async () => {
    expect(await h.balance(xlmTab)).toBe(xlmTabBalanceBefore)
    xPaid.set(
      gWriter.publicKey(),
      await accept(xlm, xR1, gWriter.publicKey(), [BigInt(1_000_039)])
    )

    // Put both balances in the same database. Each voucher belongs to its
    // own account. Only the offer to the XLM settler below is artificial.
    const account = (await accountRow(xlm, r1.publicKey()))!
    expect(account.outstanding).toBe('1000039')
    const foreignId = await run(xlm.t, async ({ db }) => {
      const { _id, _creationTime, ...balance } = foreignPair.account
      const tabAccountId = await db.insert('tabAccounts', {
        ...balance,
        userId: account.userId,
      })
      const {
        _id: id,
        _creationTime: created,
        ...voucher
      } = foreignPair.voucher
      return db.insert('tabVouchers', {
        ...voucher,
        tabAccountId,
        authorId: xlm.userIds.get(voucher.writerAddress) as Id<'users'>,
      })
    })
    enterWorld(xlm)
    const own = await xlm.t.query(internal.tabSettlement.selectCandidates, {
      ledger: await h.latestLedger(),
      now: Date.now(),
    })
    expect(own.candidates.map((c) => c.voucherId)).not.toContain(foreignId)
    expect(own.candidates).toHaveLength(1)

    const real = ledgerOf(xlm)
    const offered: SettlementLedger = {
      ...real,
      select: async (args) => {
        const s = await real.select(args)
        return {
          ...s,
          candidates: [
            ...s.candidates,
            { ...foreignPair.candidate, voucherId: foreignId },
          ],
        }
      },
      reject: async (items) => {
        await real.reject(items)
        expect((await accountRow(xlm, r1.publicKey()))!.outstanding).toBe(
          '1000039'
        )
        expect(
          (await accountRow(xlm, r1.publicKey(), usdcTab))!.outstanding
        ).toBe('0')
      },
    }
    const errors = vi.spyOn(console, 'error')
    try {
      const cycle = await settleCycle(xlm, offered)
      expect(cycle.result).toMatchObject({
        status: 'confirmed',
        submitted: 1,
        rejected: 1,
      })
      expect((await accountRow(xlm, r1.publicKey()))!.outstanding).toBe('0')
      expect(errors.mock.calls.flat().join('\n')).not.toContain(
        'CHAIN_TAB_LEDGER_NEGATIVE'
      )
    } finally {
      errors.mockRestore()
    }
    const foreign = await run(xlm.t, async (ctx) => ctx.db.get(foreignId))
    expect(foreign).toMatchObject({
      paidOnChain: foreignPair.candidate.paidOnChain,
      state: 'REJECTED',
      rejectedReason: 'precheck:tab_contract',
    })
    await expectExactSplit(xlmTabOf, xPaid, xClaimed)
    const g = xPaid.get(gWriter.publicKey())!
    expect(
      (await xlmTabOf(admin).claimable({ owner: gWriter.publicKey() })).result
    ).toBe(net(g) - xClaimed.get(gWriter.publicKey())!)
  })

  it('writes the measurements (local network, not testnet)', () => {
    const required = [
      'xlm.open_session_first',
      'usdc.open_session_first',
      'xlm.settle_1',
      'xlm.settle_8',
      'usdc.settle_1',
      'usdc.settle_8',
      'usdc.claim_g_trustline',
      'usdc.claim_c_first',
    ]
    const labels = measured.map((m) => m.label)
    for (const label of required) {
      expect(labels).toContain(label)
    }
    const doc = {
      network: 'local network, not testnet',
      measured,
    }
    console.log(
      JSON.stringify(
        measured.map((m) => ({
          label: m.label,
          feeCharged: m.feeCharged.toString(),
          instructions: m.instructions,
        }))
      )
    )
    // The runner names the folder the summary reads; a direct run writes to
    // a temporary one, so the file is checked either way.
    const dir = outDir || mkdtempSync(join(tmpdir(), 'token-tab-out-'))
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'token-tab-measurements.json')
    writeFileSync(
      file,
      JSON.stringify(
        doc,
        (_k, x) => (typeof x === 'bigint' ? x.toString() : x),
        2
      )
    )
    const written = JSON.parse(readFileSync(file, 'utf8')) as {
      network: string
      measured: { label: string; feeCharged: string; instructions: number }[]
    }
    expect(written.network).toBe('local network, not testnet')
    expect(written.measured.map((m) => m.label)).toEqual(labels)
    for (const label of required) {
      const row = written.measured.find((m) => m.label === label)!
      expect(BigInt(row.feeCharged), label).toBeGreaterThan(BigInt(0))
      expect(row.instructions, label).toBeGreaterThan(0)
    }
    vi.unstubAllEnvs()
  })
})
