/// <reference types="vite/client" />
/**
 * The automatic collectible: the feeds, the sum of settled tips, the mint
 * worker, the indexed mint event and the figures the writer's desk reads.
 *
 * No network: RPC is a fake that applies `mint_eligible`'s own checks in the
 * contract's order (contracts/article-nft/src/contract.rs). Keys are generated
 * for each run of this file.
 */
import { testReader } from './fixtures/liveCaller'
import {
  Account,
  Address,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { getFunctionName } from 'convex/server'
import { convexTest } from 'convex-test'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import crons from '../../convex/crons'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import {
  CHECK_PAGE,
  FEED_PAGE,
  FEED_START,
  FEED_SWEEP_DELAY_MS,
  MAX_MINT_ENVELOPES,
  MINTER_FLOOR,
  MINTER_LEASE_TTL_MS,
  MINT_ENVELOPE_CEILING,
  MINT_ENVELOPE_SECONDS,
  MINT_EVENT_WAIT_MS,
  MINT_INCLUSION_FEE,
  MINT_RETRY_MS,
  MINT_SEND_MARGIN_SECONDS,
  MINT_TRIES,
  SLOW_CHECKS,
  autoMintConfig,
} from '../../convex/lib/chain/mintPolicy'
import {
  SUM_ROW_LIMIT,
  reachesThreshold,
  settledTabTotal,
} from '../../convex/lib/chain/mintTotals'
import {
  mintWorker,
  refusal,
  type MintSubmitter,
} from '../../convex/lib/chain/mintWorker'
import {
  createBackendRpcClient,
  createRpcClient,
} from '../../convex/lib/chain/rpc'
import { MAX_DOCUMENT_JSON_BYTES } from '../../convex/lib/write/document'
import { syncDeskRow } from '../../convex/lib/write/deskRow'
import { minterKeypair, run as runAction } from '../../convex/nftAutoMint'
import schema from '../../convex/schema'
import { rpcEventId } from './coreEvents'
import { CORE, OTHER_TOKEN, TOKEN, seedAddress } from './fixtures'

vi.mock('../../convex/lib/chain/rpc', { spy: true })
vi.mock('../../convex/lib/chain/mintWorker', { spy: true })
const modules = import.meta.glob('../../convex/**/*.ts')

const contract = (fill: number) =>
  StrKey.encodeContract(new Uint8Array(32).fill(fill))
const TAB = contract(61)
const USDC_TAB = contract(62)
const NFT = contract(63)
const EPOCH = 'testnet-auto-mint'
const OTHER_EPOCH = 'testnet-before'
const AUTHOR = seedAddress(64)
const READER = seedAddress(65)
const SETTLER = seedAddress(66)
const MINTER = Keypair.random()

const XLM = BigInt(10_000_000)
const THRESHOLD = BigInt(50) * XLM
const ZERO = BigInt(0)
const ONE = BigInt(1)
const NOW = Date.UTC(2026, 11, 13, 12)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const LEDGER = 7_000_000
const KEY = 'a1'.repeat(32)
const OTHER_KEY = 'b2'.repeat(32)

const pendingKey = {
  publicKey: 'cd'.repeat(32),
  extractable: false,
  declaredAt: NOW,
}

type Receipt = Doc<'tabReceipts'>
type BalanceAccount = Doc<'tabAccounts'>

/** A stored time of `ms`: each transaction has its own, later millisecond. */
const at = (ms: number) =>
  expect.toSatisfy((time: number) => time >= ms && time < ms + 1_000)
/** Past a wait of `ms` that began within the last second. */
const past = (ms: number) => ms + 1_000

// ---------------------------------------------------------------------------
// The database
// ---------------------------------------------------------------------------

function accountFields(
  userId: Id<'users'>,
  fields: Partial<BalanceAccount> = {}
): Omit<BalanceAccount, '_id' | '_creationTime'> {
  return {
    network: 'TESTNET',
    chainEpoch: EPOCH,
    tabContractId: TAB,
    userId,
    readerAddress: READER,
    status: 'OPEN',
    confirmedBalance: '0',
    outstanding: '0',
    acceptedToday: '0',
    acceptedDay: '2026-12-13',
    settledSinceBalance: [],
    pendingKeys: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...fields,
  }
}

/** `limits`: transactions end at the documented Convex limits. */
async function world({ limits = false } = {}) {
  const t = convexTest({ schema, modules, transactionLimits: limits })
  const ids = await t.run(async (ctx) => {
    const user = (username: string, stellarAddress: string) =>
      ctx.db.insert('users', {
        username,
        stellarAddress,
        createdAt: NOW,
        updatedAt: NOW,
      })
    const authorId = await user('writer', AUTHOR)
    const readerId = await user('reader', READER)
    await ctx.db.insert('chainConfig', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      coreContractId: CORE,
      tabContractId: TAB,
      nftContractId: NFT,
      tokenContractId: TOKEN,
      nftThreshold: THRESHOLD.toString(),
      nftThresholdToken: TOKEN,
      tabSettlers: [SETTLER],
      tabTokenContractId: TOKEN,
      paused: {},
      refreshedAt: NOW,
    })
    const account = (tabContractId: string) =>
      ctx.db.insert('tabAccounts', accountFields(readerId, { tabContractId }))
    return {
      authorId,
      readerId,
      xlmAccount: await account(TAB),
      usdcAccount: await account(USDC_TAB),
    }
  })

  async function article(
    articleKey = KEY,
    opts: {
      core?: bigint
      published?: boolean
      content?: unknown
      deskRow?: boolean
    } = {}
  ) {
    return t.run(async (ctx) => {
      const articleId = await ctx.db.insert('articles', {
        slug: `words-${articleKey.slice(0, 8)}`,
        title: 'Words',
        excerpt: 'About words.',
        content: opts.content ?? { type: 'doc', content: [] },
        published: opts.published ?? true,
        authorId: ids.authorId,
        authorUsername: 'writer',
        createdAt: NOW,
        updatedAt: NOW,
      })
      if (opts.deskRow !== false) await syncDeskRow(ctx, articleId)
      await ctx.db.insert('chainArticles', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleId,
        articleKey,
        authorAddress: AUTHOR,
        contentHash: '12'.repeat(32),
        contentVersion: 1,
        splits: [],
        totals: opts.core ? { [TOKEN]: opts.core.toString() } : {},
        status: 'REGISTERED',
        updatedAt: NOW,
      })
      return articleId
    })
  }

  /** Publishes or unpublishes an article, with its desk row. */
  const publish = (articleId: Id<'articles'>, published: boolean) =>
    t.run(async (ctx) => {
      await ctx.db.patch(articleId, { published })
      await syncDeskRow(ctx, articleId)
    })

  /** Adds the balance account of another reader. */
  const account = (fields: Partial<BalanceAccount>) =>
    t.run((ctx) =>
      ctx.db.insert('tabAccounts', accountFields(ids.readerId, fields))
    )

  const articleIds = new Map<string, Id<'articles'>>()
  let tipRowId: Id<'tips'> | undefined
  let seq = 0

  /** Inserts `count` receipts of one article, settled unless told otherwise. */
  async function receipts(
    amount: bigint,
    fields: Partial<Receipt> = {},
    count = 1
  ) {
    const articleKey = fields.articleKey ?? KEY
    await t.run(async (ctx) => {
      const known = await ctx.db
        .query('chainArticles')
        .withIndex('by_article_key', (q) => q.eq('articleKey', articleKey))
        .first()
      const articleId =
        known?.articleId ??
        articleIds.get(articleKey) ??
        (await ctx.db.query('articles').first())!._id
      tipRowId ??= await ctx.db.insert('tips', {
        articleId,
        tipperId: ids.readerId,
        authorId: ids.authorId,
        articleTitle: 'Words',
        articleSlug: 'words',
        amountUsd: 1,
        amountCents: 100,
        status: 'SETTLED',
        createdAt: NOW,
        updatedAt: NOW,
      })
      for (let i = 0; i < count; i++) {
        seq++
        await ctx.db.insert('tabReceipts', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tabAccountId: ids.xlmAccount,
          keyId: 0,
          writerAddress: AUTHOR,
          authorId: ids.authorId,
          articleId,
          articleKey,
          seq,
          amount: amount.toString(),
          cumulativeAfter: amount.toString(),
          clientRef: '',
          contentHash: '',
          leafHash: '',
          tipRowId,
          status: 'SETTLED',
          receiptsRoot: '',
          voucherSignature: '',
          acceptorPublicKey: '',
          acceptanceSignature: '',
          acceptedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
          ...fields,
        })
      }
    })
  }

  /** A stored `tipped` event, as the indexer keeps it. */
  async function tipped(articleKey = KEY, fields = {}, count = 1) {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        seq++
        await ctx.db.insert('chainEvents', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          eventId: rpcEventId(LEDGER, 1, 0, seq),
          contractId: CORE,
          ledger: LEDGER,
          ledgerCloseTime: NOW / 1000,
          txHash: 'ee'.repeat(32),
          type: 'tipped',
          topics: ['tipped', articleKey, AUTHOR],
          data: {},
          handled: 'done',
          ...fields,
        })
      }
    })
  }

  /** Registers an article again, in another chain epoch. */
  const register = (articleId: Id<'articles'>, chainEpoch: string) =>
    t.run(async (ctx) => {
      const known = (await ctx.db
        .query('chainArticles')
        .withIndex('by_article', (q) => q.eq('articleId', articleId))
        .first())!
      const { _id, _creationTime, ...fields } = known
      await ctx.db.insert('chainArticles', { ...fields, chainEpoch })
    })

  const jobs = () => t.run((ctx) => ctx.db.query('nftAutoMints').collect())
  const config = (patch: Partial<Doc<'chainConfig'>>) =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(row._id, patch)
    })
  return {
    t,
    ...ids,
    article,
    publish,
    account,
    receipts,
    tipped,
    register,
    jobs,
    config,
    job: async (articleKey = KEY) =>
      (await jobs()).find((row) => row.articleKey === articleKey)!,
    setCore: (total: bigint, articleKey = KEY) =>
      t.run(async (ctx) => {
        const row = (await ctx.db
          .query('chainArticles')
          .withIndex('by_article_key', (q) => q.eq('articleKey', articleKey))
          .first())!
        await ctx.db.patch(row._id, { totals: { [TOKEN]: total.toString() } })
      }),
    /** Stores the time from which balance tips count, before any run. */
    countFrom: (countFrom: number) =>
      t.run((ctx) =>
        ctx.db.insert('nftAutoMintRuns', {
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tab: { head: FEED_START, sweep: FEED_START },
          core: FEED_START,
          articles: 0,
          countFrom,
          updatedAt: NOW,
        })
      ),
    run: () => t.action(internal.nftAutoMint.run, {}),
    desk: (articleId: Id<'articles'>, userId = ids.authorId) =>
      testReader(t, userId).query(api.nftAutoMintStore.deskStatus, {
        articleId,
      }),
  }
}
type World = Awaited<ReturnType<typeof world>>

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Call = {
  contractId: string
  method: string
  args: unknown[]
}

function callOf(tx: Transaction): Call {
  const op = tx.operations[0]
  if (
    op?.type !== 'invokeHostFunction' ||
    op.func.type !== 'hostFunctionTypeInvokeContract'
  ) {
    throw new Error('Unexpected operation')
  }
  const invoke = op.func.invokeContract
  return {
    contractId: Address.fromScAddress(invoke.contractAddress).toString(),
    method: String(invoke.functionName),
    args: invoke.args.map((arg) => scValToNative(arg) as unknown),
  }
}

type Sent = { hash: string; envelope: string; maxTime: number; call: Call }

/** The NFT contract and RPC. `core` is the contract's own read of Core. */
function chain(w: World, initial: { core?: bigint } = {}) {
  const state = {
    core: initial.core ?? ZERO,
    threshold: THRESHOLD,
    token: TOKEN,
    attester: MINTER.publicKey(),
    paused: false,
    restore: false,
    balance: (BigInt(100) * XLM) as bigint | null,
    resourceFee: BigInt(60_000),
    ledger: LEDGER,
    oldestLedger: LEDGER - 1_000,
    closeTime: NOW / 1000,
    minted: new Set<string>(),
    /** RPC methods whose answer does not name a close time. */
    noCloseTime: [] as string[],
    onSimulate: undefined as (() => Promise<unknown>) | undefined,
    onLedger: undefined as (() => void) | undefined,
    /** Acts once, after the next answer to `getLatestLedger` is fixed. */
    afterLedger: undefined as (() => Promise<unknown>) | undefined,
  }
  const calls: Call[] = []
  const sends: Sent[] = []
  const signed = vi.spyOn(Keypair.prototype, 'signDecorated')
  let rpcCalls = 0
  const landed = new Map<string, 'SUCCESS' | 'FAILED'>()

  /** The contract's checks, in its order. */
  function refusedWith(call: Call): number | null {
    const [attester, articleId, token, tabTotal] = call.args as [
      string,
      Uint8Array,
      string,
      bigint,
    ]
    if (attester !== state.attester) return 2000
    if (state.paused) return 1000
    if (token !== state.token) return 77
    if (tabTotal < ZERO) return 78
    if (state.minted.has(bytesToHex(articleId))) return 71
    return state.core + tabTotal < state.threshold ? 70 : null
  }

  /** RPC's own JSON, in the raw shapes of the installed SDK and no more. */
  function answer(method: string, hash: string) {
    if (method === 'getLatestLedger') {
      state.onLedger?.()
      return {
        id: 'ab'.repeat(32),
        sequence: state.ledger,
        protocolVersion: '27',
        closeTime: String(state.closeTime),
        headerXdr: '',
        metadataXdr: '',
      } satisfies rpc.Api.RawGetLatestLedgerResponse
    }
    if (method === 'getTransaction') {
      const status = landed.get(hash)
      return {
        status: rpc.Api.GetTransactionStatus[status ?? 'NOT_FOUND'],
        txHash: hash,
        latestLedger: state.ledger,
        latestLedgerCloseTime: state.closeTime,
        oldestLedger: state.oldestLedger,
        oldestLedgerCloseTime: state.closeTime - 5_000,
        ...(status
          ? {
              ledger: state.ledger,
              createdAt: state.closeTime,
              applicationOrder: 1,
              feeBump: false,
              envelopeXdr: '',
              resultXdr: '',
              resultMetaXdr: '',
              events: { contractEventsXdr: [], transactionEventsXdr: [] },
            }
          : {}),
      } satisfies rpc.Api.RawGetTransactionResponse
    }
    throw new Error(`Unexpected RPC method ${method}`)
  }
  vi.mocked(createBackendRpcClient).mockReturnValue(
    createRpcClient({
      url: 'https://auto-mint.invalid',
      fetch: async (_url, init) => {
        rpcCalls++
        const { method, params } = JSON.parse(init.body) as {
          method: string
          params?: { hash: string }
        }
        const result: Record<string, unknown> = {
          ...answer(method, params?.hash ?? ''),
        }
        if (state.noCloseTime.includes(method)) {
          delete result.closeTime
          delete result.latestLedgerCloseTime
        }
        if (method === 'getLatestLedger') {
          const hook = state.afterLedger
          state.afterLedger = undefined
          await hook?.()
        }
        return { ok: true, status: 200, json: async () => ({ result }) }
      },
    })
  )
  vi.spyOn(rpc.Server.prototype, 'getAccount').mockImplementation(
    async (source) => {
      rpcCalls++
      return new Account(source, '42')
    }
  )
  vi.spyOn(rpc.Server.prototype, 'getAccountEntry').mockImplementation(
    async () => {
      rpcCalls++
      if (state.balance === null) throw new Error('Account not found')
      return { balance: state.balance } as Awaited<
        ReturnType<rpc.Server['getAccountEntry']>
      >
    }
  )
  vi.spyOn(rpc.Server.prototype, 'simulateTransaction').mockImplementation(
    async (tx) => {
      rpcCalls++
      const call = callOf(tx as Transaction)
      calls.push(call)
      const hook = state.onSimulate
      state.onSimulate = undefined
      await hook?.()
      const code = refusedWith(call)
      const base = { id: '1', latestLedger: state.ledger, _parsed: true }
      if (code !== null) {
        return {
          ...base,
          events: [],
          error: `HostError: Error(Contract, #${code})\n\nEvent log`,
        } as rpc.Api.SimulateTransactionErrorResponse
      }
      const data = () => new SorobanDataBuilder().setResourceFee(1)
      return {
        ...base,
        events: [],
        transactionData: data().setResourceFee(state.resourceFee),
        minResourceFee: state.resourceFee.toString(),
        result: { retval: nativeToScVal(7, { type: 'u32' }), auth: [] },
        ...(state.restore
          ? {
              restorePreamble: {
                minResourceFee: '1',
                transactionData: data(),
              },
            }
          : {}),
      } as rpc.Api.SimulateTransactionSuccessResponse
    }
  )
  const submitted = vi.spyOn(rpc.Server.prototype, 'sendTransaction')
  submitted.mockImplementation(async (tx) => {
    rpcCalls++
    const hash = Buffer.from(tx.hash()).toString('hex')
    const envelope = tx.toXDR()
    const stored = (await w.jobs()).find((job) => job.txHash === hash)
    if (!stored?.dispatched || stored.envelopeXdr !== envelope) {
      throw new Error('The envelope was not stored before the send')
    }
    sends.push({
      hash,
      envelope,
      maxTime: Number((tx as Transaction).timeBounds?.maxTime),
      call: callOf(tx as Transaction),
    })
    return {
      status: 'PENDING',
      hash,
      latestLedger: state.ledger,
      latestLedgerCloseTime: state.closeTime,
    } as rpc.Api.SendTransactionResponse
  })

  return {
    state,
    calls,
    sends,
    rpcCalls: () => rpcCalls,
    signatures: () => signed.mock.calls.length,
    /** Every send that was tried, also one that this RPC refused. */
    submitted: () => submitted.mock.calls.length,
    /** Moves both clocks, the chain's and the backend's. */
    pass: (ms: number) => {
      state.closeTime += Math.floor(ms / 1000)
      state.ledger += Math.max(1, Math.floor(ms / 5_000))
      vi.setSystemTime(Date.now() + ms)
    },
    /** Puts the last sent transaction in a ledger. */
    land: (status: 'SUCCESS' | 'FAILED' = 'SUCCESS') => {
      const sent = sends[sends.length - 1]!
      landed.set(sent.hash, status)
      if (status === 'SUCCESS') {
        state.minted.add(bytesToHex(sent.call.args[1] as Uint8Array))
      }
      return sent
    },
  }
}

type Advance = Parameters<typeof mintWorker>[0]['advance']

/** Wraps the store steps of the next run. */
async function onNextRun(wrap: (advance: Advance) => Advance) {
  const actual = await vi.importActual<{ mintWorker: typeof mintWorker }>(
    '../../convex/lib/chain/mintWorker'
  )
  vi.mocked(mintWorker).mockImplementationOnce((deps) =>
    actual.mintWorker({ ...deps, advance: wrap(deps.advance) })
  )
}

/** Acts in the next run, between the authorization of a send and the send. */
const onceAuthorized = (act: () => unknown) =>
  onNextRun((advance) => async (jobId, change) => {
    const job = await advance(jobId, change)
    if (change.kind === 'authorize') {
      expect(job).toMatchObject({ dispatched: true })
      await act()
    }
    return job
  })

/** Ingests `article_nft_minted`. Without `tabTotal` it has the old shape. */
async function indexMint(
  w: World,
  args: {
    txHash: string
    coreTotal: bigint
    tabTotal?: bigint
    articleKey?: string
    tokenId?: number
  }
) {
  const symbol = (name: string) => nativeToScVal(name, { type: 'symbol' })
  const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
  const data = xdr.ScVal.scvMap(
    [
      ['token_id', nativeToScVal(args.tokenId ?? 7, { type: 'u32' })] as const,
      ['total_at_mint', i128(args.coreTotal)] as const,
      ...(args.tabTotal === undefined
        ? []
        : [['tab_total', i128(args.tabTotal)] as const]),
    ].map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val }))
  )
  const ledger = LEDGER + 100 + (args.tokenId ?? 7)
  await w.t.mutation(internal.chain.indexer.ingestBackfill, {
    inChainOrder: true,
    events: [
      {
        type: 'contract',
        ledger,
        ledgerClosedAt: new Date(Date.now()).toISOString(),
        contractId: NFT,
        id: rpcEventId(ledger, 1, 0, 0),
        txHash: args.txHash,
        topic: [
          symbol('article_nft_minted'),
          nativeToScVal(hexToBytes(args.articleKey ?? KEY)),
          nativeToScVal(AUTHOR, { type: 'address' }),
        ].map((topic) => topic.toXDR('base64')),
        value: data.toXDR('base64'),
        inSuccessfulContractCall: true,
      },
    ],
  })
}

const nftRows = (w: World) =>
  w.t.run((ctx) => ctx.db.query('articleNFTs').collect())

let logged: string[] = []
const alerts = (code: string) => logged.filter((line) => line.includes(code))

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  for (const [key, value] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    NETWORK_PASSPHRASE: Networks.TESTNET,
    STELLAR_RPC_URL: 'https://auto-mint.invalid',
    CHAIN_EPOCH: EPOCH,
    CORE_CONTRACT_ID: CORE,
    TAB_CONTRACT_ID: TAB,
    NFT_CONTRACT_ID: NFT,
    TOKEN_CONTRACT_ID: TOKEN,
    NFT_AUTO_MINT_ENABLED: 'true',
    NFT_MINTER_SECRET: MINTER.secret(),
  })) {
    vi.stubEnv(key, value)
  }
  vi.stubGlobal('fetch', async () => {
    throw new Error('Unexpected network call')
  })
  logged = []
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      logged.push(args.map(String).join(' '))
    })
  }
})

afterEach(() => {
  const secret = MINTER.secret()
  expect(logged.filter((line) => line.includes(secret))).toEqual([])
  vi.mocked(createBackendRpcClient).mockReset()
  vi.mocked(mintWorker).mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------

describe('the automatic collectible', () => {
  it('mints once the settled tips reach the threshold, and ends with the indexed event', async () => {
    const w = await world()
    const articleId = await w.article(KEY, { core: BigInt(20) * XLM })
    const c = chain(w, { core: BigInt(20) * XLM })
    await w.receipts(BigInt(20) * XLM)

    expect(await w.run()).toMatchObject({ status: 'ran', mint: 'idle' })
    expect(await w.desk(articleId)).toMatchObject({
      state: 'counting',
      counted: (BigInt(40) * XLM).toString(),
      coreTotal: (BigInt(20) * XLM).toString(),
      tabTotal: (BigInt(20) * XLM).toString(),
      threshold: THRESHOLD.toString(),
      token: TOKEN,
      checkedAt: at(NOW),
    })
    expect(c.calls).toEqual([])

    c.pass(MINUTE)
    await w.receipts(BigInt(10) * XLM, { updatedAt: NOW + MINUTE })
    expect(await w.run()).toMatchObject({ mint: 'sent' })
    expect(c.sends).toHaveLength(1)
    expect(c.sends[0]!.call).toEqual({
      contractId: NFT,
      method: 'mint_eligible',
      args: [MINTER.publicKey(), expect.anything(), TOKEN, BigInt(30) * XLM],
    })
    expect(bytesToHex(c.sends[0]!.call.args[1] as Uint8Array)).toBe(KEY)
    expect(c.sends[0]!.maxTime).toBe(
      (NOW + MINUTE) / 1000 + MINT_ENVELOPE_SECONDS
    )
    expect(await w.job()).toMatchObject({
      state: 'prepared',
      attempts: 1,
      tabTotalSent: (BigInt(30) * XLM).toString(),
      source: MINTER.publicKey(),
      firstPossibleLedger: c.state.ledger + 1,
    })
    expect(await w.desk(articleId)).toMatchObject({ state: 'creating' })

    const { hash } = c.land()
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'confirmed',
      sequenceOpen: false,
    })
    expect(await w.desk(articleId)).toMatchObject({ state: 'creating' })

    await indexMint(w, {
      txHash: hash,
      coreTotal: BigInt(20) * XLM,
      tabTotal: BigInt(30) * XLM,
    })
    expect(await w.job()).toMatchObject({ state: 'created', tokenId: 7 })
    expect(await w.desk(articleId)).toMatchObject({
      state: 'created',
      tokenId: 7,
      link: '/api/nft/7',
    })
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(await w.jobs()).toHaveLength(1)
  })

  it('runs within the minute for a tip, a check, an open envelope or a queued job, and else every half hour', async () => {
    expect(crons.crons['mint eligible collectibles']!.schedule).toEqual({
      type: 'interval',
      minutes: 30,
    })
    const looked = (w: World) =>
      w.t
        .mutation(internal.idleLook.look, {})
        .then((started) => started.includes('mint eligible collectibles'))
    const w = await world()
    await w.article()
    chain(w)
    // No run yet.
    expect(await looked(w)).toBe(true)
    await w.run()
    expect(await looked(w)).toBe(false)
    // A settled tip the feeds have not read.
    await w.receipts(ONE)
    expect(await looked(w)).toBe(true)
    await w.run()
    expect(await looked(w)).toBe(false)
    // Over the threshold: a run signs and sends, and the next one follows.
    await w.receipts(THRESHOLD)
    expect(await looked(w)).toBe(true)
    await w.run()
    expect(await looked(w)).toBe(true)
    vi.stubEnv('NFT_AUTO_MINT_ENABLED', '')
    expect(await looked(w)).toBe(false)
  })
})

describe('the sum', () => {
  it('leaves a settled receipt of a second balance contract out of the attested and the desk total', async () => {
    const w = await world()
    const articleId = await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD - ONE)
    await w.receipts(BigInt(900) * XLM, { tabAccountId: w.usdcAccount })
    await w.run()
    expect(c.calls).toEqual([])
    expect(await w.desk(articleId)).toMatchObject({
      state: 'counting',
      tabTotal: (THRESHOLD - ONE).toString(),
      counted: (THRESHOLD - ONE).toString(),
    })

    await w.receipts(ONE)
    await w.run()
    expect(c.sends.map((s) => s.call.args[3])).toEqual([THRESHOLD])
  })

  it('counts only settled receipts of this chain epoch', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(BigInt(3) * XLM)
    for (const status of [
      'ACCEPTED',
      'SHORTFALL',
      'UNPAID',
      'REJECTED',
      'VOID_RESET',
    ] as const) {
      await w.receipts(THRESHOLD, { status })
    }
    await w.receipts(THRESHOLD, { chainEpoch: OTHER_EPOCH })
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'counting',
      tabTotal: (BigInt(3) * XLM).toString(),
    })
    expect(c.calls).toEqual([])
  })

  it.each([
    ['Core tips alone', THRESHOLD - ONE, ZERO, false],
    ['Core tips alone', THRESHOLD, ZERO, true],
    ['balance tips alone', ZERO, THRESHOLD - ONE, false],
    ['balance tips alone', ZERO, THRESHOLD, true],
    ['both together', BigInt(20) * XLM, BigInt(30) * XLM - ONE, false],
    ['both together', BigInt(20) * XLM, BigInt(30) * XLM, true],
  ])('%s: %s and %s stroops, mints: %s', async (_name, core, tab, mints) => {
    expect(reachesThreshold(core, tab, THRESHOLD)).toBe(mints)
    const w = await world()
    await w.article(KEY, { core })
    const c = chain(w, { core })
    if (core > ZERO) await w.tipped()
    if (tab > ZERO) await w.receipts(tab)
    await w.run()
    expect((await w.job()).state).toBe(mints ? 'prepared' : 'counting')
    expect(c.sends.map((s) => s.call.args[3])).toEqual(mints ? [tab] : [])
    expect(c.calls).toHaveLength(mints ? 1 : 0)
  })

  it('stops reading at the threshold', async () => {
    const w = await world()
    await w.article()
    chain(w)
    await w.receipts(BigInt(5) * XLM, {}, 30)
    const sum = await w.t.run((ctx) =>
      settledTabTotal(ctx, {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleKey: KEY,
        tabContractId: TAB,
        need: THRESHOLD,
      })
    )
    expect(sum).toEqual({
      total: THRESHOLD,
      rows: 10,
      bounded: false,
    })
    await w.run()
    expect(await w.job()).toMatchObject({
      tabTotalSent: THRESHOLD.toString(),
    })
  })

  it('holds an article that is short of the threshold after 2,000 receipts, with one line', async () => {
    const w = await world()
    const articleId = await w.article()
    const c = chain(w)
    const small = BigInt(100_000)
    await w.receipts(small, {}, SUM_ROW_LIMIT + 1)
    await w.run()
    const total = small * BigInt(SUM_ROW_LIMIT)
    expect(SUM_ROW_LIMIT).toBe(2_000)
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'sum_bound',
      retryAt: 0,
      tabTotal: total.toString(),
    })
    expect(await w.desk(articleId)).toMatchObject({
      state: 'held',
      heldReason: 'sum_bound',
    })
    c.pass(MINUTE)
    await w.run()
    expect(alerts('NFT_AUTO_MINT_HELD')).toHaveLength(1)
    expect(c.calls).toEqual([])

    // A Core total that closes the gap releases it, also without its event.
    await w.setCore(THRESHOLD - total)
    c.state.core = THRESHOLD - total
    c.pass(MINUTE)
    await w.run()
    expect(c.sends).toHaveLength(1)
  }, 60_000)

  it('counts every settled tip of the epoch, however old', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD - XLM, { updatedAt: NOW - 400 * DAY })
    await w.receipts(XLM)
    await w.run()
    expect(c.sends.map((s) => s.call.args[3])).toEqual([THRESHOLD])
  })

  it('counts a receipt only when its network, epoch, contract, status and time all match', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.countFrom(NOW)
    const others: Array<Partial<Receipt>> = [
      { updatedAt: NOW - 1 },
      { chainEpoch: OTHER_EPOCH },
      { network: 'MAINNET' },
      { tabAccountId: w.usdcAccount },
      { status: 'SHORTFALL' },
    ]
    for (const fields of others) await w.receipts(THRESHOLD, fields)
    await w.receipts(THRESHOLD - ONE)
    await w.run()
    expect(c.signatures()).toBe(0)
    expect((await w.job()).tabTotal).toBe((THRESHOLD - ONE).toString())
    await w.receipts(ONE)
    c.pass(MINUTE)
    await w.run()
    expect(c.sends.map((s) => s.call.args[3])).toEqual([THRESHOLD])
  })

  it('counts from a stored time when one is set, on every run', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.countFrom(NOW - DAY)
    await w.receipts(BigInt(5) * XLM, { updatedAt: NOW - DAY - 1 })
    await w.receipts(BigInt(7) * XLM, { updatedAt: NOW - DAY })
    for (let i = 0; i < 2; i++) {
      await w.run()
      expect((await w.job()).tabTotal).toBe((BigInt(7) * XLM).toString())
      c.pass(MINUTE)
    }
  })

  it('mints for a tip from the stored time on, behind 2,000 tips before it', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.countFrom(NOW)
    await w.receipts(ONE, { updatedAt: NOW - DAY }, SUM_ROW_LIMIT)
    await w.receipts(THRESHOLD, { updatedAt: NOW })
    await w.run()
    expect(c.sends.map((s) => s.call.args[3])).toEqual([THRESHOLD])
    expect(await w.job()).toMatchObject({ state: 'prepared' })
  }, 60_000)

  it('creates nothing while the balance contract holds another token than the threshold', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.config({ tabTokenContractId: OTHER_TOKEN })
    expect(await w.run()).toMatchObject({
      feed: 'token_mismatch',
      checked: 0,
      mint: 'idle',
    })
    expect(await w.jobs()).toEqual([])
    expect(c.calls).toEqual([])
    // One line for as long as it lasts, and one more when it comes back.
    for (let i = 0; i < 3; i++) {
      c.pass(MINUTE)
      await w.run()
    }
    expect(alerts('NFT_AUTO_MINT_TOKEN_MISMATCH')).toHaveLength(1)
    // No feed moved: the article is found once the settings agree.
    await w.config({ tabTokenContractId: TOKEN })
    await w.run()
    expect(c.sends).toHaveLength(1)
    await w.config({ tabTokenContractId: OTHER_TOKEN })
    await w.run()
    await w.run()
    expect(alerts('NFT_AUTO_MINT_TOKEN_MISMATCH')).toHaveLength(2)
  })
})

describe('finding articles', () => {
  it('finds articles that were over the threshold before the first run, across pages', async () => {
    const w = await world()
    await w.article()
    await w.article(OTHER_KEY)
    const c = chain(w)
    // One settlement settles many receipts with one time: the page boundary
    // falls between rows that differ only in their creation time.
    const long = NOW - 30 * DAY
    await w.receipts(ONE, { articleKey: OTHER_KEY, updatedAt: long }, FEED_PAGE)
    await w.receipts(ONE, { articleKey: OTHER_KEY, updatedAt: long }, 5)
    await w.receipts(THRESHOLD, { updatedAt: long })
    await w.run()
    expect((await w.jobs()).map((j) => j.articleKey)).toEqual([OTHER_KEY])
    c.pass(MINUTE)
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(await w.job()).toMatchObject({ state: 'prepared' })
  })

  it('finds an article from stored Core tips, across pages and past other contracts and epochs', async () => {
    const w = await world()
    await w.article()
    await w.article(OTHER_KEY)
    const c = chain(w, { core: THRESHOLD })
    await w.tipped(OTHER_KEY, { contractId: contract(99) }, 100)
    await w.tipped(OTHER_KEY, { chainEpoch: OTHER_EPOCH }, 100)
    await w.tipped()
    await w.run()
    expect(await w.jobs()).toEqual([])
    c.pass(MINUTE)
    await w.run()
    expect((await w.jobs()).map((j) => j.articleKey)).toEqual([KEY])
    await w.setCore(THRESHOLD)
    c.pass(MINUTE)
    await w.run()
    expect(c.sends.map((s) => s.call.args[3])).toEqual([ZERO])
  })

  it('finds an article whose Core tip was stored after newer ones, behind full pages', async () => {
    const w = await world()
    await w.article()
    const c = chain(w, { core: THRESHOLD })
    const unknown = 'ff'.repeat(32)
    const hourAgo = NOW / 1000 - 3_600
    const older = { ledger: LEDGER, ledgerCloseTime: hourAgo }
    await w.tipped(unknown, older, FEED_PAGE)
    await w.run()
    for (let n = 1; n <= 3; n++) {
      c.pass(MINUTE)
      const time = { ledger: LEDGER + n, ledgerCloseTime: hourAgo + n * 5 }
      await w.tipped(unknown, time, FEED_PAGE)
      await w.run()
    }
    expect(await w.jobs()).toEqual([])
    await w.tipped(KEY, { ledger: LEDGER - 1, ledgerCloseTime: hourAgo - 5 })
    await w.setCore(THRESHOLD)
    c.pass(MINUTE)
    await w.run()
    expect(await w.jobs()).toHaveLength(1)
    expect(c.sends).toHaveLength(1)
  })

  it('finds an article whose Core tip was stored long before its registration', async () => {
    const w = await world()
    const articleId = await w.article(KEY, { core: THRESHOLD })
    const c = chain(w, { core: THRESHOLD })
    const status = (value: 'SUBMITTED' | 'REGISTERED') =>
      w.t.run(async (ctx) => {
        const row = await ctx.db
          .query('chainArticles')
          .withIndex('by_article', (q) => q.eq('articleId', articleId))
          .unique()
        await ctx.db.patch(row!._id, { status: value })
      })
    await status('SUBMITTED')
    await w.tipped()
    for (let i = 0; i < 2; i++) {
      await w.run()
      c.pass(past(FEED_SWEEP_DELAY_MS))
    }
    expect(await w.jobs()).toEqual([])
    await status('REGISTERED')
    await w.run()
    expect(c.sends).toHaveLength(1)
  })

  it('checks an article again when its Core total rises without an event, past the slow path', async () => {
    const w = await world()
    const c = chain(w)
    for (let i = 0; i < SLOW_CHECKS; i++) {
      const articleKey = (i + 0x1000).toString(16).padStart(64, '0')
      await w.article(articleKey)
      await w.receipts(ONE, { articleKey })
    }
    await w.article()
    await w.receipts(ONE)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting', coreTotal: '0' })
    await w.setCore(THRESHOLD)
    c.state.core = THRESHOLD
    c.pass(MINUTE)
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(await w.job()).toMatchObject({ state: 'prepared' })
  })

  it('reads the registered articles page by page, and then from the first one again', async () => {
    const w = await world()
    await w.article()
    const c = chain(w, { core: THRESHOLD })
    for (let i = 0; i < FEED_PAGE; i++) {
      await w.article((i + 0x1000).toString(16).padStart(64, '0'))
    }
    await w.article(OTHER_KEY, { core: THRESHOLD })
    await w.run()
    expect(await w.jobs()).toEqual([])
    // The first article crosses the threshold behind the place of the cycle.
    await w.setCore(THRESHOLD)
    c.pass(MINUTE)
    await w.run()
    expect((await w.jobs()).map((j) => j.articleKey)).toEqual([OTHER_KEY])
    c.pass(MINUTE)
    await w.run()
    expect((await w.jobs()).map((j) => j.articleKey)).toEqual([OTHER_KEY, KEY])
  })

  it('finds a receipt committed behind a newer one that was read', async () => {
    const w = await world()
    await w.article()
    await w.article(OTHER_KEY)
    const c = chain(w)
    expect(FEED_SWEEP_DELAY_MS).toBe(15 * MINUTE)
    await w.receipts(ONE, { articleKey: OTHER_KEY })
    await w.run()
    await w.receipts(THRESHOLD, { updatedAt: NOW - 1 })
    c.pass(past(FEED_SWEEP_DELAY_MS))
    await w.run()
    expect(c.sends).toHaveLength(1)
  })

  it('finds a late receipt while every page is full', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    // Receipts of an article this site does not know fill every page.
    const fill = (minutes: number) =>
      w.receipts(
        ONE,
        { articleKey: 'ff'.repeat(32), updatedAt: NOW + minutes * MINUTE },
        FEED_PAGE
      )
    await fill(0)
    await w.run()
    await w.receipts(THRESHOLD, { updatedAt: NOW - 1 })
    for (let minutes = 5; minutes <= 15; minutes += 5) {
      expect(await w.jobs()).toEqual([])
      await fill(minutes)
      c.pass(5 * MINUTE)
      await w.run()
    }
    expect(c.sends).toHaveLength(1)
    expect(await w.job()).toMatchObject({ state: 'prepared' })
  })

  it('still mints for a settled receipt far behind the position, through the slow path', async () => {
    const w = await world()
    await w.article()
    await w.article(OTHER_KEY)
    const c = chain(w)
    await w.receipts(ONE, { updatedAt: NOW - 20 * DAY })
    await w.receipts(ONE, { articleKey: OTHER_KEY })
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting' })
    await w.receipts(THRESHOLD, { updatedAt: NOW - 10 * DAY })
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared' })
    expect(c.sends).toHaveLength(1)
  })

  it('checks again the 20 counting articles checked longest ago on each run', async () => {
    const w = await world()
    const c = chain(w)
    const keys = Array.from({ length: SLOW_CHECKS + 5 }, (_, i) =>
      (i + 16).toString(16).repeat(32)
    )
    for (const articleKey of keys) {
      await w.article(articleKey)
      await w.receipts(ONE, { articleKey, updatedAt: NOW - 20 * DAY })
    }
    // The newest receipt is of an article this site does not know.
    await w.receipts(ONE, { articleKey: 'ff'.repeat(32) })
    expect(await w.run()).toMatchObject({ checked: keys.length })
    const firstCheckOnly = async () =>
      (await w.jobs()).filter((job) => job.checkedAt < NOW + MINUTE).length
    expect(SLOW_CHECKS).toBe(20)
    c.pass(MINUTE)
    expect(await w.run()).toMatchObject({ checked: SLOW_CHECKS })
    expect(await firstCheckOnly()).toBe(5)
    c.pass(MINUTE)
    await w.run()
    expect(await firstCheckOnly()).toBe(0)
  })

  it('waits while the article is unpublished and mints after it is published again', async () => {
    const w = await world()
    const articleId = await w.article(KEY, { published: false })
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting' })
    expect(c.calls).toEqual([])
    await w.publish(articleId, true)
    c.pass(MINUTE)
    await w.run()
    expect(c.sends).toHaveLength(1)
  })

  it.each([true, false])(
    'without a desk row the article itself decides, published: %s',
    async (published) => {
      const w = await world()
      await w.article(KEY, { published, deskRow: false })
      const c = chain(w)
      await w.receipts(THRESHOLD)
      await w.run()
      expect(c.sends).toHaveLength(published ? 1 : 0)
      if (published) return
      expect(await w.job()).toMatchObject({
        state: 'counting',
        retryAt: at(NOW + MINT_RETRY_MS),
      })
      expect(c.rpcCalls()).toBe(0)
    }
  )
})

describe('a check and its limits', () => {
  /** A document as large as a save accepts. */
  const largest = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'w'.repeat(MAX_DOCUMENT_JSON_BYTES - 200) },
        ],
      },
    ],
  }
  const keyOf = (i: number) => (i + 0x1000).toString(16).padStart(64, '0')

  it('checks a full page of the longest articles in one run', async () => {
    const w = await world({ limits: true })
    const c = chain(w)
    for (let i = 0; i < CHECK_PAGE; i++) {
      await w.article(keyOf(i), { core: THRESHOLD, content: largest })
      await w.tipped(keyOf(i))
    }
    c.state.core = THRESHOLD
    expect(await w.run()).toMatchObject({ checked: CHECK_PAGE, mint: 'sent' })
    const states = (await w.jobs()).map((job) => job.state)
    expect(states.filter((state) => state === 'queued')).toHaveLength(
      CHECK_PAGE - 1
    )
  }, 60_000)

  it('reads every feed in one run, each with a full page of other articles', async () => {
    const w = await world({ limits: true })
    chain(w)
    const keys = Array.from({ length: 4 * FEED_PAGE }, (_, i) => keyOf(i))
    const page = (n: number) => keys.slice(n * FEED_PAGE, (n + 1) * FEED_PAGE)
    // The cycle reads the oldest rows, so its page is inserted first.
    for (const key of page(0)) await w.article(key, { core: ONE })
    for (const key of [...page(1), ...page(2), ...page(3)]) await w.article(key)
    for (const articleKey of page(1)) {
      await w.receipts(ONE, { articleKey, updatedAt: NOW - DAY })
    }
    for (const articleKey of page(2)) await w.receipts(ONE, { articleKey })
    for (const articleKey of page(3)) await w.tipped(articleKey)
    await w.t.run((ctx) =>
      ctx.db.insert('nftAutoMintRuns', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tab: { head: { at: NOW - MINUTE, tie: 0 }, sweep: FEED_START },
        core: FEED_START,
        articles: 0,
        updatedAt: NOW,
      })
    )
    await w.run()
    expect((await w.jobs()).map((job) => job.articleKey).sort()).toEqual(keys)
  }, 60_000)

  /**
   * `count` settled tips of one article, each from its own reader and with
   * every text field at its longest; then one article over the threshold. The
   * first tip is the oldest row, so the large article is checked first.
   */
  async function largeThenSmall(
    count: number,
    amount: bigint,
    keysPerReader: number
  ) {
    const w = await world({ limits: true })
    await w.article(KEY, { content: largest })
    await w.article(OTHER_KEY)
    const c = chain(w)
    const hex = 'ab'.repeat(32)
    for (let i = 0; i < count; i++) {
      await w.receipts(amount, {
        tabAccountId: await w.account({
          pendingKeys: Array(keysPerReader).fill(pendingKey),
        }),
        highlightId: hex,
        clientRef: hex,
        contentHash: hex,
        leafHash: hex,
        receiptsRoot: hex,
        voucherSignature: hex + hex,
        acceptorPublicKey: hex,
        acceptanceSignature: hex + hex,
        requestId: hex,
        updatedAt: NOW - (i === 0 ? 3 : 1) * DAY,
      })
    }
    await w.receipts(THRESHOLD, {
      articleKey: OTHER_KEY,
      updatedAt: NOW - 2 * DAY,
    })
    return { w, c }
  }

  it('sums 2,000 tips of 2,000 readers, and then checks the next article', async () => {
    const { w, c } = await largeThenSmall(
      SUM_ROW_LIMIT,
      THRESHOLD / BigInt(SUM_ROW_LIMIT),
      5
    )
    expect(await w.run()).toMatchObject({ checked: 2, mint: 'sent' })
    expect(c.sends.map((s) => s.call.args[3])).toEqual([THRESHOLD])
    expect(await w.job()).toMatchObject({ state: 'prepared' })
    expect(await w.job(OTHER_KEY)).toMatchObject({ state: 'queued' })
  }, 120_000)

  it('stops a sum at its byte limit, and then checks the next article', async () => {
    const { w } = await largeThenSmall(200, ONE, 800)
    expect(await w.run()).toMatchObject({ checked: 2, mint: 'sent' })
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'sum_bound',
    })
    expect(Number((await w.job()).tabTotal)).toBeLessThan(200)
    expect(await w.job(OTHER_KEY)).toMatchObject({ state: 'prepared' })
  }, 60_000)

  it('passes over an article whose check throws, with one line', async () => {
    const w = await world()
    await w.article()
    await w.article(OTHER_KEY)
    const c = chain(w)
    await w.receipts(THRESHOLD)
    const broken = await w.t.run(async (ctx) => {
      const row = (await ctx.db.query('tabReceipts').first())!
      await ctx.db.patch(row._id, { amount: 'not a number' })
      return row._id
    })
    await w.receipts(THRESHOLD, { articleKey: OTHER_KEY })
    expect(await w.run()).toMatchObject({ checked: 1, mint: 'sent' })
    expect(await w.job(OTHER_KEY)).toMatchObject({ state: 'prepared' })
    expect(await w.job()).toMatchObject({
      state: 'counting',
      checkDue: false,
      lastError: 'check_failed',
    })
    c.pass(MINUTE)
    await w.run()
    expect(alerts('NFT_AUTO_MINT_CHECK_FAILED')).toHaveLength(1)

    await w.t.run((ctx) =>
      ctx.db.patch(broken, { amount: THRESHOLD.toString() })
    )
    c.land()
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared' })
    expect((await w.job()).lastError).toBeUndefined()
  })
})

describe('a run', () => {
  it('checks a job that is listed again only once, and again in the next run', async () => {
    const w = await world()
    const id = await w.article()
    let checks = 0
    let lists = 0
    const answers: Record<string, () => unknown> = {
      begin: () => 'acquired',
      feed: () => 'read',
      work: () => ({ open: null, ready: [] }),
      dueChecks: () => (++lists <= 3 ? [id] : []),
      check: () => ++checks > 0,
      end: () => undefined,
    }
    const call = async (ref: Parameters<typeof getFunctionName>[0]) =>
      answers[getFunctionName(ref).split(':')[1]!]!()
    const { _handler } = runAction as unknown as {
      _handler: (ctx: object, args: object) => Promise<unknown>
    }
    for (let n = 1; n <= 2; n++) {
      lists = 0
      await _handler({ runMutation: call, runQuery: call }, {})
      expect(checks).toBe(n)
    }
  })
})

describe('one mint for one article', () => {
  it('sends a queued article back to the count when it is unpublished', async () => {
    const w = await world()
    const articleId = await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.config({ paused: { nft: true } })
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'queued' })
    await w.config({ paused: {} })
    await w.publish(articleId, false)
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting' })
    expect(c.rpcCalls()).toBe(0)
  })

  it('keeps one row and one envelope for two triggers and two runs at once', async () => {
    const w = await world()
    await w.article(KEY, { core: THRESHOLD })
    const c = chain(w, { core: THRESHOLD })
    await w.tipped()
    await w.receipts(XLM)
    const runs = await Promise.all([w.run(), w.run()])
    expect(runs).toContainEqual({ status: 'skipped', reason: 'busy' })
    expect(await w.jobs()).toHaveLength(1)
    expect(c.sends).toHaveLength(1)
    c.pass(10_000)
    await w.run()
    // The same envelope again, while it can still land.
    expect(new Set(c.sends.map((s) => s.hash)).size).toBe(1)
    expect(await w.job()).toMatchObject({ attempts: 1 })
  })

  it('signs and sends nothing after its lease lapsed', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    c.state.onSimulate = async () => c.pass(past(MINTER_LEASE_TTL_MS))
    await w.run()
    expect(c.calls).toHaveLength(1)
    expect(c.signatures()).toBe(0)
    expect(c.sends).toEqual([])
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(c.signatures()).toBe(1)
  })

  it('sends nothing when its lease lapses after the send was authorized', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onceAuthorized(() => c.pass(past(MINTER_LEASE_TTL_MS)))
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared', dispatched: true })
    expect(c.sends).toEqual([])
  })

  it('sends nothing when another mint is indexed after the send was authorized', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onceAuthorized(() =>
      indexMint(w, { txHash: 'dd'.repeat(32), coreTotal: THRESHOLD })
    )
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'created', tokenId: 7 })
    expect(c.sends).toEqual([])
  })

  it('leaves the mint to the run that took the lapsed lease', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    c.state.onSimulate = async () => {
      c.pass(past(MINTER_LEASE_TTL_MS))
      expect(await w.run()).toMatchObject({ mint: 'sent' })
    }
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(c.signatures()).toBe(1)
    expect(await w.job()).toMatchObject({ attempts: 1 })
  })

  it('signs and sends nothing while another run holds the lease', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    c.state.onSimulate = async () => {
      c.pass(past(MINTER_LEASE_TTL_MS))
      const begun = await w.t.mutation(internal.nftAutoMintStore.begin, {
        holder: 'another run',
        source: MINTER.publicKey(),
      })
      expect(begun).toBe('acquired')
    }
    await w.run()
    expect(c.signatures()).toBe(0)
    expect(c.sends).toEqual([])
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
    // It did not release the other run's lease either.
    expect(await w.run()).toEqual({ status: 'skipped', reason: 'busy' })
  })

  it.each(['during the simulation', 'after the envelope is stored'])(
    'sends no sum of an earlier balance contract, when the contract changes %s',
    async (moment) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      const change = async () => {
        vi.stubEnv('TAB_CONTRACT_ID', USDC_TAB)
        await w.config({ tabContractId: USDC_TAB })
      }
      const early = moment === 'during the simulation'
      if (early) c.state.onSimulate = change
      else {
        await onNextRun((advance) => async (jobId, step) => {
          const job = await advance(jobId, step)
          if (step.kind === 'prepare') await change()
          return job
        })
      }
      await w.run()
      expect(c.signatures()).toBe(early ? 0 : 1)
      c.state.onSimulate = undefined
      // The new contract holds no settled tip of this article.
      for (let i = 0; i < 3; i++) {
        c.pass(past(MINT_RETRY_MS))
        await w.run()
      }
      expect(c.signatures()).toBe(early ? 0 : 1)
      expect(c.sends).toEqual([])
      expect(await w.job()).toMatchObject({
        state: 'counting',
        tabContractId: USDC_TAB,
        tabTotal: '0',
        attempts: 0,
      })
    }
  )

  it('sends nothing when the balance contract changes after the send was authorized', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onceAuthorized(async () => {
      vi.stubEnv('TAB_CONTRACT_ID', USDC_TAB)
      await w.config({ tabContractId: USDC_TAB })
    })
    await w.run()
    c.pass(10_000)
    await w.run()
    expect(c.sends).toEqual([])
  })

  it.each([
    ['the epoch, the NFT contract and the minter', true],
    ['the epoch and the NFT contract', false],
  ])(
    'signs nothing for a new set while an earlier envelope can still land, after a change of %s',
    async (_name, newMinter) => {
      const w = await world()
      const articleId = await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      await w.run()
      const [first] = c.sends
      const nextNft = contract(67)
      vi.stubEnv('CHAIN_EPOCH', OTHER_EPOCH)
      vi.stubEnv('NFT_CONTRACT_ID', nextNft)
      if (newMinter) {
        const minter = Keypair.random()
        vi.stubEnv('NFT_MINTER_SECRET', minter.secret())
        c.state.attester = minter.publicKey()
      }
      await w.config({ chainEpoch: OTHER_EPOCH, nftContractId: nextNft })
      await w.register(articleId, OTHER_EPOCH)
      await w.receipts(THRESHOLD, { chainEpoch: OTHER_EPOCH })
      for (const seconds of [5, 50]) {
        c.pass(seconds * 1000)
        expect(Date.now() / 1000).toBeLessThan(first!.maxTime)
        expect(await w.run()).toMatchObject({ mint: 'waiting' })
        expect(c.signatures()).toBe(1)
        expect(c.sends).toHaveLength(1)
      }
      // Its time bound has passed, and no ledger has it.
      c.pass(10_000)
      expect(await w.run()).toMatchObject({ mint: 'sent' })
      expect(c.sends).toHaveLength(2)
      const open = (await w.jobs()).filter((job) => job.sequenceOpen)
      expect(open.map((job) => job.chainEpoch)).toEqual([OTHER_EPOCH])
    }
  )

  it('opens one envelope at a time for the minter key', async () => {
    const w = await world()
    await w.article()
    await w.article(OTHER_KEY)
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.receipts(THRESHOLD, { articleKey: OTHER_KEY })
    await w.run()
    c.pass(10_000)
    expect(await w.run()).toMatchObject({ mint: 'waiting' })
    expect(new Set(c.sends.map((s) => s.hash)).size).toBe(1)
    c.land()
    c.pass(10_000)
    expect(await w.run()).toMatchObject({ mint: 'sent' })
    const states = (await w.jobs()).map((job) => job.state)
    expect(states.sort()).toEqual(['confirmed', 'prepared'])
  })
})

describe('a run that stops after the send', () => {
  async function sent() {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    expect(c.sends).toHaveLength(1)
    return { w, c }
  }

  it('finds the success by the stored hash', async () => {
    const { w, c } = await sent()
    c.land()
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'confirmed', attempts: 1 })
    expect(c.sends).toHaveLength(1)
  })

  it('sends the same envelope again before its time bound', async () => {
    const { w, c } = await sent()
    c.pass(20_000)
    await w.run()
    expect(c.sends).toHaveLength(2)
    expect(c.sends[1]).toEqual(c.sends[0])
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 1 })
  })

  it('signs a second envelope only after the first is proved absent', async () => {
    const { w, c } = await sent()
    // At the time bound the first one can still be in the next ledger.
    c.pass(MINT_ENVELOPE_SECONDS * 1000)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 1 })
    expect(c.sends).toHaveLength(1)
    c.pass(5_000)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 2 })
    expect(c.sends).toHaveLength(2)
    expect(c.sends[1]!.hash).not.toBe(c.sends[0]!.hash)
  })

  it('holds without that proof, and the indexed mint still closes the job', async () => {
    const { w, c } = await sent()
    c.pass(2 * MINUTE)
    c.state.oldestLedger = LEDGER + 2
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'unconfirmed',
      sequenceOpen: false,
      retryAt: 0,
    })
    expect(alerts('NFT_AUTO_MINT_HELD')).toHaveLength(1)
    c.pass(DAY)
    await w.run()
    expect(c.sends).toHaveLength(1)
    await indexMint(w, {
      txHash: c.sends[0]!.hash,
      coreTotal: ZERO,
      tabTotal: THRESHOLD,
    })
    expect(await w.job()).toMatchObject({ state: 'created', tokenId: 7 })
    expect((await w.job()).heldReason).toBeUndefined()
  })

  it('stops after three authorized envelopes, with one line', async () => {
    const { w, c } = await sent()
    expect(MAX_MINT_ENVELOPES).toBe(3)
    for (let i = 0; i < 5; i++) {
      c.pass(2 * MINUTE)
      await w.run()
    }
    expect(new Set(c.sends.map((s) => s.hash)).size).toBe(3)
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'attempts_exhausted',
      attempts: 3,
      sequenceOpen: false,
    })
    expect(alerts('attempts_exhausted')).toHaveLength(1)
  })

  it('waits ten minutes after a transaction that failed on the ledger, and then checks and simulates again', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(BigInt(10) * XLM, {}, 5)
    await w.run()
    expect(c.sends.map((s) => s.call.args[3])).toEqual([THRESHOLD])
    const { hash } = c.land('FAILED')
    for (let i = 0; i < 2; i++) {
      c.pass(MINUTE)
      await w.run()
      expect(await w.job()).toMatchObject({
        state: 'counting',
        sequenceOpen: false,
        attempts: 1,
        retryAt: at(NOW + MINUTE + MINT_RETRY_MS),
      })
    }
    expect(c.calls).toHaveLength(1)
    expect(c.signatures()).toBe(1)
    expect(
      alerts('NFT_AUTO_MINT_TRANSACTION_FAILED').map((line) => JSON.parse(line))
    ).toEqual([
      {
        code: 'NFT_AUTO_MINT_TRANSACTION_FAILED',
        articleId: (await w.job()).articleId,
        txHash: hash,
        attempt: 1,
      },
    ])

    // Core tips arrive during the wait, so the new sum needs fewer balance tips.
    await w.setCore(BigInt(20) * XLM)
    c.state.core = BigInt(20) * XLM
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(c.calls).toHaveLength(2)
    expect(c.sends.map((s) => s.call.args[3])).toEqual([
      THRESHOLD,
      BigInt(30) * XLM,
    ])
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 2 })
  })

  it('keeps that wait through a sum that stops at its limit', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    const setThreshold = async (value: bigint) => {
      c.state.threshold = value
      await w.config({ nftThreshold: value.toString() })
    }
    await w.receipts(THRESHOLD / BigInt(SUM_ROW_LIMIT), {}, SUM_ROW_LIMIT)
    await w.run()
    c.land('FAILED')
    c.pass(5_000)
    await setThreshold(THRESHOLD + ONE)
    await w.run()
    const failedAt = Date.now()
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'sum_bound',
    })
    await setThreshold(THRESHOLD)
    for (let i = 0; i < 3; i++) {
      // A new tip asks for another check each time.
      await w.receipts(ONE, { updatedAt: Date.now() })
      c.pass(3 * MINUTE)
      await w.run()
      expect(await w.job()).toMatchObject({ state: 'counting', attempts: 1 })
      expect(c.signatures()).toBe(1)
    }
    c.pass(past(failedAt + MINT_RETRY_MS - Date.now()))
    await w.run()
    expect(c.signatures()).toBe(2)
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 2 })
  }, 60_000)

  it('keeps the whole wait, to the last moment', async () => {
    const { w, c } = await sent()
    c.land('FAILED')
    c.pass(5_000)
    await w.run()
    const { failedUntil } = await w.job()
    expect(failedUntil).toEqual(at(NOW + 5_000 + MINT_RETRY_MS))
    c.pass(failedUntil! - Date.now() - 50)
    await w.run()
    expect(c.signatures()).toBe(1)
    c.pass(100)
    await w.run()
    expect(c.signatures()).toBe(2)
  })

  it('checks the article right after the wait, however many others are counting', async () => {
    const w = await world()
    for (let i = 0; i < 2 * SLOW_CHECKS; i++) {
      const articleKey = (i + 16).toString(16).repeat(32)
      await w.article(articleKey)
      await w.receipts(ONE, { articleKey, updatedAt: NOW - DAY })
    }
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    c.land('FAILED')
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting', attempts: 1 })
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 2 })
  })

  it('signs nothing after a failed transaction when the article is unpublished during the wait', async () => {
    const { w, c } = await sent()
    c.land('FAILED')
    c.pass(MINUTE)
    await w.run()
    await w.publish((await w.job()).articleId, false)
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting', attempts: 1 })
    expect(c.signatures()).toBe(1)
  })

  it('counts failed transactions in the limit of three, with one line each', async () => {
    const { w, c } = await sent()
    for (let i = 0; i < 5; i++) {
      c.land('FAILED')
      c.pass(past(MINT_RETRY_MS))
      await w.run()
      c.pass(past(MINT_RETRY_MS))
      await w.run()
    }
    const hashes = new Set(c.sends.map((s) => s.hash))
    expect(hashes.size).toBe(MAX_MINT_ENVELOPES)
    expect(
      alerts('NFT_AUTO_MINT_TRANSACTION_FAILED').map(
        (line) => JSON.parse(line).txHash
      )
    ).toEqual([...hashes])
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'attempts_exhausted',
      attempts: 3,
    })
    expect(alerts('NFT_AUTO_MINT_HELD')).toHaveLength(1)
    for (const { envelope } of c.sends) {
      const { fee } = TransactionBuilder.fromXDR(envelope, Networks.TESTNET)
      expect(BigInt(fee)).toBeLessThanOrEqual(MINT_ENVELOPE_CEILING)
    }
  })

  it('does not count an envelope that was never authorized for sending', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    for (let i = 0; i < MAX_MINT_ENVELOPES + 1; i++) {
      await onNextRun((advance) => async (jobId, change) => {
        if (change.kind === 'authorize')
          await w.config({ paused: { nft: true } })
        return advance(jobId, change)
      })
      await w.run()
      expect(c.signatures()).toBe(i + 1)
      expect(await w.job()).toMatchObject({
        state: 'prepared',
        dispatched: false,
        attempts: 0,
      })
      c.pass(2 * MINUTE)
      await w.config({ paused: {} })
    }
    expect(c.sends).toEqual([])
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 1 })
  })

  it('cannot send a signature that the store did not keep, and does not count it', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    const dropped = new Set<string>()
    for (let i = 0; i < MAX_MINT_ENVELOPES + 1; i++) {
      await onNextRun((advance) => async (jobId, change) => {
        if (change.kind !== 'prepare') return advance(jobId, change)
        dropped.add(change.txHash)
        throw new Error('The store did not answer')
      })
      await expect(w.run()).rejects.toThrow('The store did not answer')
      c.pass(MINUTE)
    }
    expect(dropped.size).toBe(MAX_MINT_ENVELOPES + 1)
    expect(c.sends).toEqual([])
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(dropped).not.toContain(c.sends[0]!.hash)
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 1 })
  })

  it('does not resolve its envelope with the result of another transaction', async () => {
    const { w, c } = await sent()
    const client = vi.mocked(createBackendRpcClient)()
    vi.mocked(createBackendRpcClient).mockReturnValue({
      ...client,
      getTransaction: async (hash, options) => ({
        ...(await client.getTransaction(hash, options)),
        txHash: 'ff'.repeat(32),
        status: 'FAILED',
      }),
    })
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'prepared',
      sequenceOpen: true,
      attempts: 1,
    })
    expect(c.signatures()).toBe(1)
  })

  it('resolves the envelope of an earlier minter key without sending it again', async () => {
    const { w, c } = await sent()
    vi.stubEnv('NFT_MINTER_SECRET', Keypair.random().secret())
    c.pass(10_000)
    expect(await w.run()).toMatchObject({ mint: 'waiting' })
    expect(c.sends).toHaveLength(1)
    c.land()
    c.pass(10_000)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'confirmed' })
  })

  it('frees the sequence of its own envelope when another transaction minted', async () => {
    const { w, c } = await sent()
    await indexMint(w, {
      txHash: 'dd'.repeat(32),
      coreTotal: THRESHOLD,
      tabTotal: ZERO,
    })
    expect(await w.job()).toMatchObject({
      state: 'created',
      sequenceOpen: true,
    })
    c.pass(10_000)
    expect(await w.run()).toMatchObject({ mint: 'waiting' })
    expect(c.sends).toHaveLength(1)
    c.pass(2 * MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'created',
      sequenceOpen: false,
      attempts: 1,
    })
  })
})

describe('the switch', () => {
  it.each(['', 'false', '1', 'TRUE', ' true', 'true ', 'true\n'])(
    'set to %j: no lease, no row, no feed position and no RPC call',
    async (value) => {
      const w = await world()
      const articleId = await w.article(KEY, { core: THRESHOLD })
      const c = chain(w, { core: THRESHOLD })
      await w.tipped()
      await w.receipts(THRESHOLD)
      vi.stubEnv('NFT_AUTO_MINT_ENABLED', value)
      const desk = await w.desk(articleId)
      // No other setting is read: wrong ones do not throw.
      vi.stubEnv('NFT_MINTER_SECRET', 'not a seed')
      vi.stubEnv('TAB_SETTLER_SECRET', 'not a seed')
      vi.stubEnv('CORE_CONTRACT_ID', 'not a contract')
      vi.stubEnv('STELLAR_NETWORK', 'PUBLIC')
      expect(await w.run()).toEqual({
        status: 'disabled',
        reason: 'NFT_AUTO_MINT_ENABLED is not true',
      })
      expect(
        await w.t.run(async (ctx) => [
          ...(await ctx.db.query('nftAutoMints').collect()),
          ...(await ctx.db.query('nftAutoMintRuns').collect()),
          ...(await ctx.db.query('chainLeases').collect()),
        ])
      ).toEqual([])
      expect(c.rpcCalls()).toBe(0)
      expect(desk).toMatchObject({ state: 'off', counted: null })
    }
  )

  it('removed while an envelope is stored: the envelope is never sent', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onNextRun((advance) => async (jobId, change) => {
      const job = await advance(jobId, change)
      if (change.kind === 'prepare') vi.stubEnv('NFT_AUTO_MINT_ENABLED', '')
      return job
    })
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'prepared',
      dispatched: false,
      attempts: 0,
    })
    expect(c.sends).toEqual([])
    const before = [await w.jobs(), c.rpcCalls()]
    c.pass(MINUTE / 2)
    expect(await w.run()).toMatchObject({ status: 'disabled' })
    expect([await w.jobs(), c.rpcCalls()]).toEqual(before)
    expect(c.sends).toEqual([])

    // Set again later: that envelope expired unsent, and a new one goes out.
    const unsent = (await w.job()).txHash
    c.pass(DAY)
    vi.stubEnv('NFT_AUTO_MINT_ENABLED', 'true')
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(c.sends[0]!.hash).not.toBe(unsent)
  })

  it('removed during the simulation: nothing is signed', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    c.state.onSimulate = async () => vi.stubEnv('NFT_AUTO_MINT_ENABLED', '')
    await w.run()
    expect(c.calls).toHaveLength(1)
    expect(c.signatures()).toBe(0)
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
  })

  it('removed after the last check before the signature: nothing is stored or sent', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    let checks = 0
    await onNextRun((advance) => async (jobId, change) => {
      const job = await advance(jobId, change)
      if (change.kind === 'validate' && ++checks === 2) {
        expect(job).not.toBeNull()
        vi.stubEnv('NFT_AUTO_MINT_ENABLED', 'true ')
      }
      return job
    })
    await w.run()
    expect(checks).toBe(2)
    expect(c.sends).toEqual([])
    const job = await w.job()
    expect(job).toMatchObject({ state: 'queued', attempts: 0 })
    expect([job.envelopeXdr, job.txHash]).toEqual([undefined, undefined])
  })

  it('removed after the send was authorized: nothing is sent', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onceAuthorized(() => vi.stubEnv('NFT_AUTO_MINT_ENABLED', ''))
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared', dispatched: true })
    expect(c.sends).toEqual([])

    // On again within the time bound: the stored envelope goes out, no new one.
    vi.stubEnv('NFT_AUTO_MINT_ENABLED', 'true')
    c.pass(10_000)
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(c.signatures()).toBe(1)
  })

  it('does not stop the indexer from closing a job', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    vi.stubEnv('NFT_AUTO_MINT_ENABLED', '')
    await indexMint(w, {
      txHash: c.sends[0]!.hash,
      coreTotal: ZERO,
      tabTotal: THRESHOLD,
    })
    expect(await w.job()).toMatchObject({
      state: 'created',
      sequenceOpen: false,
    })
  })
})

describe('refusals', () => {
  type State = ReturnType<typeof chain>['state']
  /** `wait`: how long `retryAt` is ahead, or 0 when it is not set. */
  type Expected = Partial<Doc<'nftAutoMints'>> & { wait: number }
  const refusals: Array<[string, (state: State) => void, Expected, number]> = [
    [
      'below the threshold (70)',
      (s) => (s.threshold = THRESHOLD * BigInt(2)),
      { state: 'counting', wait: MINT_RETRY_MS },
      0,
    ],
    [
      'already minted (71)',
      (s) => s.minted.add(KEY),
      { state: 'confirmed', wait: MINT_EVENT_WAIT_MS },
      0,
    ],
    [
      'another threshold token (77)',
      (s) => (s.token = OTHER_TOKEN),
      { state: 'held', heldReason: 'wrong_token', wait: 0 },
      1,
    ],
    [
      'the attester role is missing (2000)',
      (s) => (s.attester = SETTLER),
      { state: 'held', heldReason: 'attester_missing', wait: 0 },
      1,
    ],
    [
      'the contract is paused (1000)',
      (s) => (s.paused = true),
      {
        state: 'held',
        heldReason: 'paused',
        wait: MINT_RETRY_MS,
      },
      0,
    ],
    [
      'an archived entry needs a restore',
      (s) => (s.restore = true),
      {
        state: 'held',
        heldReason: 'restore_required',
        wait: MINT_RETRY_MS,
      },
      1,
    ],
    [
      'the fee is over the ceiling',
      (s) => (s.resourceFee = BigInt(5_000_000)),
      {
        state: 'held',
        heldReason: 'fee_ceiling',
        wait: MINT_RETRY_MS,
      },
      1,
    ],
    [
      'no transaction can carry the fee',
      (s) => (s.resourceFee = BigInt(4_605_604_383)),
      {
        state: 'held',
        heldReason: 'fee_ceiling',
        wait: MINT_RETRY_MS,
      },
      1,
    ],
  ]

  it.each(refusals)(
    'at simulation, %s: no envelope is signed',
    async (_name, set, { wait, ...expected }, lines) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      set(c.state)
      await w.receipts(THRESHOLD)
      await w.run()
      expect(await w.job()).toMatchObject({
        ...expected,
        retryAt: wait ? at(NOW + wait) : 0,
        attempts: 0,
      })
      expect(c.calls).toHaveLength(1)
      // Nothing is tried again before the wait is over.
      c.pass(MINUTE)
      await w.run()
      expect(c.calls).toHaveLength(1)
      expect(c.sends).toEqual([])
      expect(alerts('NFT_AUTO_MINT_HELD')).toHaveLength(lines)
    }
  )

  it.each(refusals)(
    'after a failed transaction, %s: the next simulation names the reason',
    async (_name, set, { wait, ...expected }, lines) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      await w.run()
      set(c.state)
      c.land('FAILED')
      c.pass(MINUTE)
      await w.run()
      c.pass(past(MINT_RETRY_MS))
      await w.run()
      expect(await w.job()).toMatchObject({
        ...expected,
        retryAt: wait ? at(NOW + MINUTE + past(MINT_RETRY_MS) + wait) : 0,
        attempts: 1,
        sequenceOpen: false,
      })
      expect(c.sends).toHaveLength(1)
      expect(alerts('NFT_AUTO_MINT_HELD')).toHaveLength(lines)
    }
  )

  it('maps each contract code, and tries an unknown refusal again later', () => {
    const of = (code: number) => refusal(`HostError: Error(Contract, #${code})`)
    expect(of(70)).toEqual({ kind: 'refused', code: 70 })
    expect(of(71)).toEqual({ kind: 'refused', code: 71 })
    expect(of(77)).toEqual({ kind: 'hold', reason: 'wrong_token' })
    expect(of(78)).toEqual({ kind: 'hold', reason: 'invalid_tab_total' })
    expect(of(1000)).toEqual({ kind: 'hold', reason: 'paused' })
    expect(of(2000)).toEqual({ kind: 'hold', reason: 'attester_missing' })
    expect(of(4)).toMatchObject({ kind: 'retry' })
    expect(refusal('HostError: Error(Budget, ExceededLimit)')).toMatchObject({
      kind: 'retry',
    })
  })

  it('signs nothing for a fee one stroop over the ceiling', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    c.state.resourceFee =
      MINT_ENVELOPE_CEILING - BigInt(MINT_INCLUSION_FEE) + ONE
    await w.receipts(THRESHOLD)
    await w.run()
    expect(c.signatures()).toBe(0)
    expect(await w.job()).toMatchObject({ heldReason: 'fee_ceiling' })
    c.state.resourceFee -= ONE
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(c.sends).toHaveLength(1)
  })

  it('holds an invalid tab total for an operator (78)', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    vi.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
      error: 'HostError: Error(Contract, #78)',
    } as rpc.Api.SimulateTransactionErrorResponse)
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'invalid_tab_total',
      retryAt: 0,
    })
    expect(c.sends).toEqual([])
  })

  it('tries a pause again after ten minutes and then mints', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    c.state.paused = true
    await w.receipts(THRESHOLD)
    await w.run()
    c.state.paused = false
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect((await w.job()).heldReason).toBeUndefined()
  })

  it('does not simulate while the cached settings say paused', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.config({ paused: { nft: true } })
    expect(await w.run()).toMatchObject({ mint: 'idle' })
    expect(await w.job()).toMatchObject({ state: 'queued' })
    expect(c.rpcCalls()).toBe(0)
  })

  it('writes nothing when RPC does not answer for the minter account, and mints on the next run', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    vi.mocked(rpc.Server.prototype.getAccount).mockRejectedValueOnce(
      new Error('timeout')
    )
    expect(await w.run()).toMatchObject({ mint: 'waiting' })
    expect(await w.job()).toMatchObject({ state: 'queued', retryAt: 0 })
    c.pass(MINUTE)
    await w.run()
    expect(c.sends).toHaveLength(1)
  })

  it.each(['does not answer', 'answers with a result that cannot be used'])(
    'goes on to the next article when the simulation %s',
    async (how) => {
      const w = await world()
      await w.article()
      await w.article(OTHER_KEY)
      const c = chain(w)
      await w.receipts(THRESHOLD)
      await w.receipts(THRESHOLD, { articleKey: OTHER_KEY })
      const simulate = vi.mocked(rpc.Server.prototype.simulateTransaction)
      if (how === 'does not answer') {
        simulate.mockRejectedValueOnce(new Error('timeout'))
      } else {
        simulate.mockResolvedValueOnce({
          id: '1',
          latestLedger: LEDGER,
          _parsed: true,
          transactionData: 'unusable',
          minResourceFee: 'unusable',
          result: {},
        } as unknown as rpc.Api.SimulateTransactionSuccessResponse)
      }
      expect(await w.run()).toMatchObject({ mint: 'sent' })
      expect(await w.job()).toMatchObject({
        state: 'queued',
        attempts: 0,
        retryAt: at(NOW + MINT_RETRY_MS),
      })
      expect(await w.job(OTHER_KEY)).toMatchObject({ state: 'prepared' })
      c.land()
      c.pass(past(MINT_RETRY_MS))
      await w.run()
      expect(await w.job()).toMatchObject({ state: 'prepared' })
    }
  )

  it('gives a hold whose wait is over its turn before new queued articles', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    c.state.restore = true
    await w.receipts(THRESHOLD)
    await w.run()
    expect(await w.job()).toMatchObject({ heldReason: 'restore_required' })
    c.state.restore = false
    c.pass(past(MINT_RETRY_MS))
    await w.article(OTHER_KEY)
    await w.receipts(THRESHOLD, { articleKey: OTHER_KEY })
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared' })
    expect(await w.job(OTHER_KEY)).toMatchObject({ state: 'queued' })
  })

  it('leaves a turn to queued articles when many holds are due', async () => {
    const w = await world()
    const c = chain(w)
    c.state.restore = true
    const keys = Array.from({ length: MINT_TRIES * 2 }, (_, i) =>
      (i + 16).toString(16).repeat(32)
    )
    for (const articleKey of keys) {
      await w.article(articleKey)
      await w.receipts(THRESHOLD, { articleKey })
    }
    await w.run()
    await w.run()
    expect((await w.jobs()).map((job) => job.state)).toEqual(
      keys.map(() => 'held')
    )
    c.pass(past(MINT_RETRY_MS))
    await w.article()
    await w.receipts(THRESHOLD)
    // The old holds still need a restore, and the new article does not.
    c.state.onSimulate = async () => {
      c.state.onSimulate = async () => {
        c.state.onSimulate = async () => {
          c.state.restore = false
        }
      }
    }
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared' })
  })

  it('goes on to the next article after a refusal', async () => {
    const w = await world()
    await w.article()
    await w.article(OTHER_KEY)
    const c = chain(w)
    c.state.minted.add(KEY)
    await w.receipts(THRESHOLD)
    await w.receipts(THRESHOLD, { articleKey: OTHER_KEY })
    expect(await w.run()).toMatchObject({ mint: 'sent' })
    expect(await w.job()).toMatchObject({ state: 'confirmed' })
    expect(await w.job(OTHER_KEY)).toMatchObject({ state: 'prepared' })
  })
})

describe('the ledger clock', () => {
  it('takes the ledger and its close time from one answer', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    // The chain moves on after each answer.
    const answers: Array<[number, number]> = []
    c.state.onLedger = () => {
      c.state.ledger += 1
      c.state.closeTime += 5
      answers.push([c.state.ledger, c.state.closeTime])
    }
    await w.run()
    const [ledger, closeTime] = answers[0]!
    expect(await w.job()).toMatchObject({
      firstPossibleLedger: ledger + 1,
      maxTime: closeTime + MINT_ENVELOPE_SECONDS,
    })
    expect(c.sends).toHaveLength(1)
  })

  it('signs nothing while RPC does not name the close time', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    c.state.noCloseTime = ['getLatestLedger']
    await w.receipts(THRESHOLD)
    expect(await w.run()).toMatchObject({ mint: 'waiting' })
    expect(c.calls).toHaveLength(1)
    expect(c.signatures()).toBe(0)
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
    c.state.noCloseTime = []
    await w.run()
    expect(c.sends).toHaveLength(1)
  })

  it('signs nothing while RPC is too far behind to send in time, and mints once it has caught up', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    const leavesMargin = MINT_ENVELOPE_SECONDS - MINT_SEND_MARGIN_SECONDS
    expect(MINT_SEND_MARGIN_SECONDS).toBe(5)
    await w.receipts(THRESHOLD)
    for (const lag of [leavesMargin, 58, 60, 3_600]) {
      c.state.closeTime = Date.now() / 1000 - lag
      expect(await w.run()).toMatchObject({ mint: 'waiting' })
      c.pass(MINUTE)
    }
    expect(c.signatures()).toBe(0)
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
    c.state.closeTime = Math.floor(Date.now() / 1000)
    expect(await w.run()).toMatchObject({ mint: 'sent' })
    expect(c.sends).toHaveLength(1)
  })

  it('authorizes no send too late by the clock of RPC, while this clock is behind', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onNextRun((advance) => async (jobId, change) => {
      const job = await advance(jobId, change)
      if (change.kind === 'prepare') {
        c.state.closeTime += MINT_ENVELOPE_SECONDS - MINT_SEND_MARGIN_SECONDS
      }
      return job
    })
    await w.run()
    expect(c.signatures()).toBe(1)
    expect(c.sends).toEqual([])
    expect(await w.job()).toMatchObject({ dispatched: false, attempts: 0 })
  })

  it('signs nothing when the last check before the signature takes too long', async () => {
    // The answer itself comes late. The store refuses a late question.
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    c.state.closeTime -= 50
    let checks = 0
    await onNextRun((advance) => async (jobId, change) => {
      const job = await advance(jobId, change)
      if (change.kind === 'validate' && ++checks === 2) {
        expect(job).not.toBeNull()
        vi.setSystemTime(Date.now() + 6_000)
      }
      return job
    })
    expect(await w.run()).toMatchObject({ mint: 'waiting' })
    expect(checks).toBe(2)
    expect(c.signatures()).toBe(0)
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
  })

  it('authorizes no send too late by this clock, while the clock of RPC is behind', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    for (let i = 0; i < MAX_MINT_ENVELOPES + 1; i++) {
      c.state.closeTime = Math.floor(Date.now() / 1000) - 50
      await onNextRun((advance) => async (jobId, change) => {
        const job = await advance(jobId, change)
        if (change.kind === 'prepare') vi.setSystemTime(Date.now() + 6_000)
        return job
      })
      await w.run()
      expect(await w.job()).toMatchObject({ dispatched: false, attempts: 0 })
      c.pass(2 * MINUTE)
    }
    expect(c.sends).toEqual([])
    c.state.closeTime = Math.floor(Date.now() / 1000)
    await w.run()
    expect(c.sends).toHaveLength(1)
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 1 })
  })

  it.each([
    ['any answer', ['getTransaction', 'getLatestLedger']],
    ['the answer to the lookup', ['getTransaction']],
  ])(
    'does nothing with a stored envelope while %s names no close time',
    async (_name, methods) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      await w.run()
      const before = await w.job()
      c.state.noCloseTime = methods
      for (const ms of [10_000, 2 * MINUTE]) {
        c.pass(ms)
        expect(await w.run()).toMatchObject({ mint: 'waiting' })
      }
      expect(await w.job()).toEqual(before)
      expect(c.sends).toHaveLength(1)
    }
  )
})

describe('the minter key', () => {
  it('signs nothing below its floor, with one line until it is funded', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    c.state.balance = MINTER_FLOOR - ONE
    await w.receipts(THRESHOLD)
    await w.run()
    expect(MINTER_FLOOR).toBe(BigInt(15_000_000))
    expect(await w.job()).toMatchObject({
      state: 'held',
      heldReason: 'minter_low',
      retryAt: at(NOW + MINT_RETRY_MS),
      attempts: 0,
    })
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(c.calls).toEqual([])
    expect(alerts('NFT_MINTER_LOW').map((line) => JSON.parse(line))).toEqual([
      {
        code: 'NFT_MINTER_LOW',
        balance: (MINTER_FLOOR - ONE).toString(),
        floor: MINTER_FLOOR.toString(),
      },
    ])
    c.state.balance = MINTER_FLOOR
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(c.sends).toHaveLength(1)
  })

  it('names an account that cannot be read in the same line', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    c.state.balance = null
    await w.receipts(THRESHOLD)
    await w.run()
    expect(alerts('NFT_MINTER_LOW')[0]).toContain('"balance":"unreadable"')
    expect(c.sends).toEqual([])
  })

  const minterHex = bytesToHex(MINTER.rawPublicKey())
  const refused = { status: 'skipped', reason: 'minter_key_shared' }
  /** Every setting of another signing key, with a value of the minter's key. */
  const signers: Array<[string, string]> = [
    ['TAB_SETTLER_SECRET', ` ${MINTER.secret()} `],
    ['TAB_ACCEPTOR_SECRET', MINTER.secret()],
    ['TAB_ACCEPTOR_SECRET', bytesToHex(MINTER.rawSecretKey())],
    ['SPONSOR_SECRET', MINTER.secret()],
    ['SPONSOR_PUBLIC_KEY', MINTER.publicKey()],
    ['PRACTICE_TREASURY_SECRET', MINTER.secret()],
    ['PRACTICE_TREASURY_PUBLIC_KEY', MINTER.publicKey()],
  ]
  const named = signers.map(
    ([setting, value], i) => [i, setting, value] as const
  )

  it.each([
    ['settler', { tabSettlers: [SETTLER, MINTER.publicKey()] }],
    ['acceptor', { tabAcceptorKeys: ['ab'.repeat(32), minterHex] }],
  ])('is refused while it also has the %s role', async (_role, roles) => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.config(roles)
    expect(await w.run()).toEqual(refused)
    c.pass(MINUTE)
    await w.run()
    expect(await w.jobs()).toEqual([])
    expect(c.rpcCalls()).toBe(0)
    expect(alerts('NFT_MINTER_KEY_SHARED')).toHaveLength(1)
    // Not known is not safe: the run waits for the settings.
    await w.config({ tabSettlers: undefined, tabAcceptorKeys: undefined })
    expect(await w.run()).toEqual({
      status: 'skipped',
      reason: 'config_unavailable',
    })
  })

  it.each(named)(
    'is refused when this deployment also signs with it (%i, %s), whatever the cached roles say',
    async (_i, setting, value) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      vi.stubEnv(setting, value)
      const results = []
      for (const tabSettlers of [[SETTLER], [], undefined]) {
        await w.config({ tabSettlers })
        results.push(await w.run())
      }
      expect(results).toEqual([refused, refused, refused])
      expect(c.rpcCalls()).toBe(0)
      expect(c.signatures()).toBe(0)
      expect(await w.jobs()).toEqual([])
      expect(alerts('NFT_MINTER_KEY_SHARED')).toHaveLength(1)
      // Neither the key nor its address is in a log line, a row or a result.
      const rows = await w.t.run(async (ctx) => [
        ...(await ctx.db.query('nftAutoMintRuns').collect()),
        ...(await ctx.db.query('chainLeases').collect()),
      ])
      const seen = JSON.stringify([results, rows, logged])
      for (const secret of [value.trim(), MINTER.publicKey(), minterHex]) {
        expect(seen).not.toContain(secret)
      }

      await w.config({ tabSettlers: [SETTLER] })
      const other = Keypair.random()
      vi.stubEnv(
        setting,
        setting.endsWith('PUBLIC_KEY') ? other.publicKey() : other.secret()
      )
      expect(await w.run()).toMatchObject({ mint: 'sent' })
    }
  )

  it.each([...new Set(signers.map(([setting]) => setting))])(
    'stops the run, without the value, when %s cannot be compared',
    async (setting) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      const broken = `${Keypair.random().secret().slice(0, -1)}!`
      vi.stubEnv(setting, broken)
      const error = await w.run().then(
        () => null,
        (thrown: Error & { data?: unknown }) => thrown
      )
      expect(error?.message).toContain(`${setting} is not a valid key`)
      expect(
        JSON.stringify([error!.message, error!.stack, error!.data, logged])
      ).not.toContain(broken)
      expect(c.rpcCalls()).toBe(0)
    }
  )

  it.each(named)(
    'signs nothing when another signing key changes to it during the simulation (%i, %s)',
    async (_i, setting, value) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      vi.stubEnv('TAB_SETTLER_SECRET', Keypair.random().secret())
      c.state.onSimulate = async () => vi.stubEnv(setting, value)
      await w.run()
      expect(c.calls).toHaveLength(1)
      expect(c.signatures()).toBe(0)
      expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
    }
  )

  it('sends nothing when the settlement key changes to it after the send was authorized', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onceAuthorized(() =>
      vi.stubEnv('TAB_SETTLER_SECRET', MINTER.secret())
    )
    await w.run()
    expect(c.signatures()).toBe(1)
    expect(c.sends).toEqual([])
  })

  it('signs nothing when it becomes a settler during the simulation', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    c.state.onSimulate = () =>
      w.config({ tabSettlers: [SETTLER, MINTER.publicKey()] })
    await w.run()
    expect(c.calls).toHaveLength(1)
    expect(c.signatures()).toBe(0)
    expect(await w.job()).toMatchObject({ state: 'queued', attempts: 0 })
  })

  it('is read last: after the switch, the testnet guard and the contract IDs', async () => {
    const env: Record<string, string | undefined> = {
      STELLAR_NETWORK: 'TESTNET',
      CHAIN_EPOCH: EPOCH,
      CORE_CONTRACT_ID: CORE,
      TAB_CONTRACT_ID: TAB,
      NFT_CONTRACT_ID: NFT,
      NFT_AUTO_MINT_ENABLED: 'true',
      NFT_MINTER_SECRET: MINTER.secret(),
    }
    const read: string[] = []
    const watched = (target: typeof env) =>
      new Proxy(target, {
        get: (values, key: string) => {
          read.push(key)
          return values[key]
        },
      })
    expect(
      autoMintConfig(watched({ ...env, NFT_AUTO_MINT_ENABLED: undefined }))
    ).toMatchObject({ enabled: false })
    expect(read).toEqual(['NFT_AUTO_MINT_ENABLED'])
    read.length = 0
    expect(autoMintConfig(watched(env))).toMatchObject({ enabled: true })
    expect(read[0]).toBe('NFT_AUTO_MINT_ENABLED')
    expect(read).toContain('STELLAR_NETWORK')
    expect(read).not.toContain('NFT_MINTER_SECRET')
    expect(() =>
      autoMintConfig({ ...env, STELLAR_NETWORK: 'PUBLIC' })
    ).toThrow()
    for (const name of [
      'CORE_CONTRACT_ID',
      'TAB_CONTRACT_ID',
      'NFT_CONTRACT_ID',
    ]) {
      expect(autoMintConfig({ ...env, [name]: '' })).toEqual({
        enabled: false,
        reason: 'A contract ID is not set',
      })
    }
    const w = await world()
    vi.stubEnv('NFT_MINTER_SECRET', 'not a seed')
    vi.stubEnv('NFT_CONTRACT_ID', '')
    expect(await w.run()).toMatchObject({ status: 'disabled' })
    vi.stubEnv('NFT_CONTRACT_ID', NFT)
    await expect(w.run()).rejects.toThrow('not a valid Stellar secret')
  })

  it('never reaches an error, a log line or a stored row', async () => {
    const broken = `${MINTER.secret().slice(0, -1)}!`
    const error = (() => {
      try {
        minterKeypair({ NFT_MINTER_SECRET: broken })
        return null
      } catch (thrown) {
        return thrown as Error & { data: unknown }
      }
    })()
    expect(error).not.toBeNull()
    expect(
      JSON.stringify([error!.message, error!.stack, error!.data])
    ).not.toContain(broken)

    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    const result = await w.run()
    expect(c.sends).toHaveLength(1)
    const rows = await w.t.run(async (ctx) => [
      ...(await ctx.db.query('nftAutoMints').collect()),
      ...(await ctx.db.query('nftAutoMintRuns').collect()),
      ...(await ctx.db.query('chainLeases').collect()),
    ])
    expect(rows.length).toBeGreaterThan(2)
    expect(JSON.stringify([rows, result, logged])).not.toContain(
      MINTER.secret()
    )
  })

  it('cannot build a settlement: the worker gets only send and balance', async () => {
    expectTypeOf<keyof MintSubmitter>().toEqualTypeOf<'send' | 'balance'>()
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    const { submitter } = vi.mocked(mintWorker).mock.calls[0]![0]
    expect(Object.keys(submitter).sort()).toEqual(['balance', 'send'])
    expect(c.sends).toHaveLength(1)
    expect([...c.calls, ...c.sends.map((s) => s.call)]).toEqual(
      Array(2).fill(
        expect.objectContaining({ contractId: NFT, method: 'mint_eligible' })
      )
    )
    const signed = TransactionBuilder.fromXDR(
      c.sends[0]!.envelope,
      Networks.TESTNET
    ) as Transaction
    expect(signed.source).toBe(MINTER.publicKey())
    expect(signed.signatures).toHaveLength(1)
  })
})

describe('the indexed mint event', () => {
  it('without a tab total stores the Core total alone', async () => {
    const w = await world()
    await w.article()
    await indexMint(w, { txHash: 'dd'.repeat(32), coreTotal: THRESHOLD })
    const [row] = await nftRows(w)
    expect(row).toMatchObject({ totalAtMintBaseUnits: THRESHOLD.toString() })
    expect(row).not.toHaveProperty('tabTotalAtMintBaseUnits')
  })

  it('with a tab total stores both, and the total at mint stays the Core total', async () => {
    const w = await world()
    await w.article()
    await indexMint(w, {
      txHash: 'dd'.repeat(32),
      coreTotal: BigInt(20) * XLM,
      tabTotal: BigInt(30) * XLM,
    })
    expect((await nftRows(w))[0]).toMatchObject({
      totalAtMintBaseUnits: (BigInt(20) * XLM).toString(),
      tabTotalAtMintBaseUnits: (BigInt(30) * XLM).toString(),
    })
    // No job exists for a mint the worker did not send.
    expect(await w.jobs()).toEqual([])
  })

  it('closes the count of an article its writer minted', async () => {
    const w = await world()
    const articleId = await w.article()
    const c = chain(w)
    await w.receipts(XLM)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting' })
    await indexMint(w, { txHash: 'dd'.repeat(32), coreTotal: THRESHOLD })
    expect(await w.job()).toMatchObject({ state: 'created' })
    await w.receipts(THRESHOLD)
    await w.run()
    expect(c.calls).toEqual([])
    expect(await w.desk(articleId)).toMatchObject({ state: 'created' })
  })
})

describe('a condition that changes on the way to the send', () => {
  type Chain = ReturnType<typeof chain>
  type Change = (w: World, c: Chain) => unknown

  const MOMENTS = [
    'before the signature',
    'after the last check before the signature',
    'after the envelope is stored',
    'after the send is authorized',
    'after the send',
    'after the repeated send is authorized',
  ] as const
  type Moment = (typeof MOMENTS)[number]
  const STORED = MOMENTS.slice(2)
  const NOT_STORED = MOMENTS.slice(0, 2)
  const IN_A_RUN = MOMENTS.filter((moment) => moment !== 'after the send')

  const env = (name: string, value: string | undefined) => () =>
    vi.stubEnv(name, value)
  const cached = (patch: Partial<Doc<'chainConfig'>>) => (w: World) =>
    w.config(patch)
  /** Another contract or epoch, in the settings and in the cached views. */
  const moved =
    (name: string, value: string, patch: Partial<Doc<'chainConfig'>>) =>
    (w: World) => {
      vi.stubEnv(name, value)
      return w.config(patch)
    }
  const onJob = (patch: Partial<Doc<'nftAutoMints'>>) => (w: World) =>
    w.t.run(async (ctx) => {
      const job = (await ctx.db.query('nftAutoMints').first())!
      await ctx.db.patch(job._id, patch)
    })
  const lease =
    (fields: { holder?: string; expiresAt?: number }) => (w: World) =>
      w.t.run(async (ctx) => {
        const row = await ctx.db
          .query('chainLeases')
          .withIndex('by_name', (q) => q.eq('name', 'minter'))
          .unique()
        await ctx.db.patch(row!._id, {
          expiresAt: Date.now() + MINTER_LEASE_TTL_MS,
          ...fields,
        })
      })
  /** The time after which exactly the send margin is left. */
  const untilMargin = MINT_ENVELOPE_SECONDS - MINT_SEND_MARGIN_SECONDS
  const another = contract(68)

  const CHANGES: Array<[string, Change, (readonly Moment[])?]> = [
    ['the switch is not exactly on', env('NFT_AUTO_MINT_ENABLED', 'true ')],
    ['the switch is gone', env('NFT_AUTO_MINT_ENABLED', undefined)],
    ['the network is not testnet', env('STELLAR_NETWORK', 'PUBLIC')],
    ['the Core contract is not set', env('CORE_CONTRACT_ID', undefined)],
    ['the balance contract is not set', env('TAB_CONTRACT_ID', undefined)],
    ['the NFT contract is not set', env('NFT_CONTRACT_ID', undefined)],
    ['a contract ID is no address', env('TAB_CONTRACT_ID', 'C123')],
    ['the minter setting is gone', env('NFT_MINTER_SECRET', undefined)],
    ['the minter setting is no secret', env('NFT_MINTER_SECRET', 'S123')],
    [
      'the minter setting is only the address',
      env('NFT_MINTER_SECRET', MINTER.publicKey()),
    ],
    [
      'the minter setting is another key',
      () => vi.stubEnv('NFT_MINTER_SECRET', Keypair.random().secret()),
    ],
    [
      'the Core contract is another one',
      moved('CORE_CONTRACT_ID', another, { coreContractId: another }),
    ],
    [
      'the balance contract is another one',
      moved('TAB_CONTRACT_ID', another, { tabContractId: another }),
    ],
    [
      'the NFT contract is another one',
      moved('NFT_CONTRACT_ID', another, { nftContractId: another }),
    ],
    [
      'the chain epoch is another one',
      moved('CHAIN_EPOCH', OTHER_EPOCH, { chainEpoch: OTHER_EPOCH }),
    ],
    [
      'the cached views are of another set',
      cached({ chainEpoch: OTHER_EPOCH }),
    ],
    ['the threshold is not known', cached({ nftThreshold: undefined })],
    [
      'the threshold is one unit higher',
      cached({ nftThreshold: (THRESHOLD + ONE).toString() }),
    ],
    [
      'the threshold counts another token',
      cached({ nftThresholdToken: another, tabTokenContractId: another }),
    ],
    [
      'the balance contract holds another token',
      cached({ tabTokenContractId: another }),
    ],
    ['the NFT contract is paused', cached({ paused: { nft: true } })],
    ...[
      'TAB_SETTLER_SECRET',
      'TAB_ACCEPTOR_SECRET',
      'SPONSOR_SECRET',
      'SPONSOR_PUBLIC_KEY',
      'PRACTICE_TREASURY_SECRET',
      'PRACTICE_TREASURY_PUBLIC_KEY',
    ].flatMap(
      (name): Array<[string, Change]> => [
        [
          `${name} is the minter too`,
          env(
            name,
            name.endsWith('PUBLIC_KEY') ? MINTER.publicKey() : MINTER.secret()
          ),
        ],
        [`${name} is no key`, env(name, 'S123')],
      ]
    ),
    ['the minter settles tips', cached({ tabSettlers: [MINTER.publicKey()] })],
    [
      'the minter signs acceptances',
      cached({ tabAcceptorKeys: [bytesToHex(MINTER.rawPublicKey())] }),
    ],
    ['the settlers are not known', cached({ tabSettlers: undefined })],
    [
      'only the margin is left by this clock',
      () => vi.setSystemTime(Date.now() + untilMargin * 1000),
    ],
    [
      'only the margin is left by the clock of RPC',
      (_w, c) => (c.state.closeTime += untilMargin),
    ],
    ['another run has the lease', lease({ holder: 'another run' }), IN_A_RUN],
    ['the lease has lapsed', lease({ expiresAt: 0 }), IN_A_RUN],
    [
      'another envelope is open',
      (w) =>
        w.t.run(async (ctx) => {
          const { _id, _creationTime, ...job } = (await ctx.db
            .query('nftAutoMints')
            .first())!
          await ctx.db.insert('nftAutoMints', {
            ...job,
            articleKey: OTHER_KEY,
            state: 'prepared',
            sequenceOpen: true,
            txHash: 'cc'.repeat(32),
          })
        }),
    ],
    ['the job has another hash', onJob({ txHash: 'cc'.repeat(32) }), STORED],
    ['the job has another signer', onJob({ source: SETTLER }), STORED],
    [
      'the job waits after a failed mint',
      onJob({ failedUntil: NOW + DAY }),
      NOT_STORED,
    ],
    [
      'the article is not published',
      async (w) => w.publish((await w.job()).articleId, false),
    ],
    [
      'the article is gone',
      (w) =>
        w.t.run(async (ctx) => {
          const job = (await ctx.db.query('nftAutoMints').first())!
          await ctx.db.delete(job.articleId)
        }),
    ],
    [
      'the mint of another account is indexed',
      (w) => indexMint(w, { txHash: 'dd'.repeat(32), coreTotal: THRESHOLD }),
    ],
  ]

  /** Runs up to `moment`, makes the change there, and ends that run. */
  async function changed(moment: Moment, change: Change) {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    const seen = async () => ({
      signatures: c.signatures(),
      submitted: c.submitted(),
      stored: (await w.jobs()).flatMap((job) =>
        job.envelopeXdr ? [job.txHash] : []
      ),
    })
    let atChange: Awaited<ReturnType<typeof seen>> | undefined
    const act = async () => {
      await change(w, c)
      atChange = await seen()
    }
    /** Makes the change when the store has answered the given step. */
    const after = (kind: string, count = 1) =>
      onNextRun((advance) => async (jobId, step) => {
        const job = await advance(jobId, step)
        if (step.kind === kind && --count === 0) {
          expect(job).not.toBeNull()
          await act()
        }
        return job
      })
    const again = async () => {
      await w.run()
      expect(c.submitted()).toBe(1)
      c.pass(1_000)
    }
    switch (moment) {
      case 'before the signature':
        // The envelope's time bound is taken from this answer.
        c.state.afterLedger = act
        break
      case 'after the last check before the signature':
        await after('validate', 2)
        break
      case 'after the envelope is stored':
        await after('prepare')
        break
      case 'after the send is authorized':
        await after('authorize')
        break
      case 'after the send':
        await again()
        await act()
        break
      case 'after the repeated send is authorized':
        await again()
        await after('authorize')
        break
    }
    // Some settings stop the run with an error.
    await w.run().catch(() => undefined)
    return { atChange: atChange!, end: await seen() }
  }

  it.each(MOMENTS)('sends when nothing changes: %s', async (moment) => {
    const { atChange, end } = await changed(moment, () => undefined)
    const repeated = moment.includes('repeated') || moment === 'after the send'
    expect(end).toEqual({
      signatures: 1,
      submitted: repeated ? 2 : 1,
      stored: [expect.any(String)],
    })
    expect(atChange.submitted).toBe(end.submitted - 1)
    expect(atChange.stored).toHaveLength(
      NOT_STORED.some((early) => early === moment) ? 0 : 1
    )
  })

  describe.each(MOMENTS)('%s', (moment) => {
    it.each(
      CHANGES.filter(([, , moments = MOMENTS]) => moments.includes(moment))
    )('stores and sends nothing more: %s', async (_name, change) => {
      const { atChange, end } = await changed(moment, change)
      expect(end.stored).toEqual(atChange.stored)
      expect(end.submitted).toBe(atChange.submitted)
      // A key in memory can still sign right after the last check.
      const inMemory = moment === 'after the last check before the signature'
      expect(end.signatures - atChange.signatures).toBeLessThanOrEqual(
        inMemory ? 1 : 0
      )
    })
  })

  it('a repeated send is not made while another run has the lease', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    c.pass(1_000)
    await w.t.mutation(internal.nftAutoMintStore.begin, {
      holder: 'another run',
      source: MINTER.publicKey(),
    })
    expect(await w.run()).toEqual({ status: 'skipped', reason: 'busy' })
    expect(c.submitted()).toBe(1)
  })

  it('does not let an envelope go that was never authorized', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    const answers: boolean[] = []
    await onNextRun((advance) => async (jobId, change) => {
      if (change.kind !== 'authorize') return advance(jobId, change)
      const [lease] = await w.t.run((ctx) =>
        ctx.db.query('chainLeases').collect()
      )
      const ask = () =>
        w.t.mutation(internal.nftAutoMintStore.maySend, {
          jobId,
          holder: lease!.holder,
          source: MINTER.publicKey(),
          txHash: change.txHash,
          ledgerCloseTime: change.ledgerCloseTime,
        })
      answers.push(await ask())
      const job = await advance(jobId, change)
      answers.push(await ask())
      return job
    })
    await w.run()
    expect(answers).toEqual([false, true])
    expect(c.sends).toHaveLength(1)
  })

  it('does not repeat a send whose authorization was refused, when the cause is gone right after', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    expect(c.submitted()).toBe(1)
    c.pass(5_000)
    const answers: unknown[] = []
    await onNextRun((advance) => async (jobId, change) => {
      await w.config({ paused: { nft: true } })
      const job = await advance(jobId, change)
      await w.config({ paused: {} })
      answers.push([change.kind, job])
      return job
    })
    await w.run()
    expect(answers).toEqual([['authorize', null]])
    expect(c.submitted()).toBe(1)
    // The next run asks again, and sends the same envelope.
    c.pass(5_000)
    await w.run()
    expect(c.submitted()).toBe(2)
    expect(c.signatures()).toBe(1)
  })

  it('goes back to the count under a higher threshold, and mints when the tips reach that', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    const raise = async () => {
      c.state.threshold = THRESHOLD + ONE
      await w.config({ nftThreshold: c.state.threshold.toString() })
    }
    // After the simulation, so that only the store can see it.
    c.state.afterLedger = raise
    await w.run()
    expect(c.signatures()).toBe(0)
    expect(await w.job()).toMatchObject({ state: 'counting', attempts: 0 })
    c.pass(past(MINT_RETRY_MS))
    await w.run()
    expect(await w.job()).toMatchObject({
      state: 'counting',
      threshold: (THRESHOLD + ONE).toString(),
    })
    expect(c.calls).toHaveLength(1)
    await w.receipts(ONE)
    c.pass(MINUTE)
    await w.run()
    expect(c.sends.map((s) => s.call.args[3])).toEqual([THRESHOLD + ONE])
  })

  it('goes back to the count under a higher threshold, once the stored envelope has expired unsent', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await onNextRun((advance) => async (jobId, change) => {
      const job = await advance(jobId, change)
      if (change.kind === 'prepare') {
        c.state.threshold = THRESHOLD + ONE
        await w.config({ nftThreshold: c.state.threshold.toString() })
      }
      return job
    })
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'prepared', attempts: 0 })
    c.pass(past(MINUTE))
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'counting', attempts: 0 })
    expect(c.signatures()).toBe(1)
    expect(c.submitted()).toBe(0)
  })
})

describe('a confirmed mint without its event', () => {
  it.each([
    ['its own transaction', false],
    ['another transaction', true],
  ])(
    'is reported once after an hour, and signs nothing more: %s',
    async (_name, foreign) => {
      const w = await world()
      await w.article()
      const c = chain(w)
      await w.receipts(THRESHOLD)
      if (foreign) c.state.minted.add(KEY)
      await w.run()
      if (!foreign) c.land()
      c.pass(MINUTE)
      await w.run()
      expect(await w.job()).toMatchObject({ state: 'confirmed' })
      expect(MINT_EVENT_WAIT_MS).toBe(60 * MINUTE)
      c.pass(58 * MINUTE)
      await w.run()
      expect(alerts('NFT_AUTO_MINT_EVENT_MISSING')).toEqual([])
      for (const ms of [2 * MINUTE, MINUTE, 4 * DAY]) {
        c.pass(past(ms))
        await w.run()
      }
      const job = await w.job()
      expect(
        alerts('NFT_AUTO_MINT_EVENT_MISSING').map((line) => JSON.parse(line))
      ).toEqual([
        {
          code: 'NFT_AUTO_MINT_EVENT_MISSING',
          articleId: job.articleId,
          txHash: foreign ? null : c.sends[0]!.hash,
        },
      ])
      expect(job).toMatchObject({ state: 'confirmed' })
      expect(c.signatures()).toBe(foreign ? 0 : 1)
      await indexMint(w, {
        txHash: foreign ? 'dd'.repeat(32) : c.sends[0]!.hash,
        coreTotal: ZERO,
        tabTotal: THRESHOLD,
      })
      expect(await w.job()).toMatchObject({ state: 'created', tokenId: 7 })
    }
  )

  it('is reported once after a change of the chain epoch too', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    const { hash } = c.land()
    c.pass(MINUTE)
    await w.run()
    expect(await w.job()).toMatchObject({ state: 'confirmed' })
    vi.stubEnv('CHAIN_EPOCH', OTHER_EPOCH)
    await w.config({ chainEpoch: OTHER_EPOCH })
    c.pass(58 * MINUTE)
    await w.run()
    expect(alerts('NFT_AUTO_MINT_EVENT_MISSING')).toEqual([])
    for (let i = 0; i < 3; i++) {
      c.pass(past(2 * MINUTE))
      await w.run()
    }
    expect(
      alerts('NFT_AUTO_MINT_EVENT_MISSING').map((line) => JSON.parse(line))
    ).toEqual([expect.objectContaining({ txHash: hash })])
    expect(c.signatures()).toBe(1)
  })

  it('is reported for at most 20 jobs in a run, of every epoch, the oldest first', async () => {
    const w = await world()
    const articleId = await w.article()
    const c = chain(w)
    await w.run()
    const total = SLOW_CHECKS + 5
    await w.t.run(async (ctx) => {
      for (let i = 0; i < total; i++) {
        await ctx.db.insert('nftAutoMints', {
          network: 'TESTNET',
          chainEpoch: i % 2 ? EPOCH : OTHER_EPOCH,
          articleKey: (i + 0x1000).toString(16).padStart(64, '0'),
          articleId,
          nftContractId: NFT,
          coreContractId: CORE,
          tabContractId: TAB,
          token: TOKEN,
          coreTotal: '0',
          tabTotal: THRESHOLD.toString(),
          threshold: THRESHOLD.toString(),
          state: 'confirmed',
          retryAt: NOW + i + 1,
          sequenceOpen: false,
          dispatched: true,
          txHash: i.toString(16).padStart(64, '0'),
          attempts: 1,
          checkedAt: NOW,
          checkDue: false,
          updatedAt: NOW,
        })
      }
    })
    const hashes = () =>
      alerts('NFT_AUTO_MINT_EVENT_MISSING').map((line) =>
        parseInt(JSON.parse(line).txHash, 16)
      )
    const all = Array.from({ length: total }, (_, i) => i)
    for (const count of [SLOW_CHECKS, total, total]) {
      c.pass(MINUTE)
      await w.run()
      expect(hashes()).toEqual(all.slice(0, count))
    }
  })

  it('does not name a failed envelope of its own as the mint', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    c.land('FAILED')
    c.pass(MINUTE)
    await w.run()
    c.state.minted.add(KEY)
    for (const ms of [MINT_RETRY_MS, MINT_EVENT_WAIT_MS, MINUTE]) {
      c.pass(past(ms))
      await w.run()
    }
    expect(await w.job()).toMatchObject({ state: 'confirmed' })
    expect(
      alerts('NFT_AUTO_MINT_EVENT_MISSING').map((line) => JSON.parse(line))
    ).toEqual([expect.objectContaining({ txHash: null })])
    expect(c.signatures()).toBe(1)
  })

  it('is not reported when the event arrives in time', async () => {
    const w = await world()
    await w.article()
    const c = chain(w)
    await w.receipts(THRESHOLD)
    await w.run()
    c.land()
    c.pass(MINUTE)
    await w.run()
    await indexMint(w, {
      txHash: c.sends[0]!.hash,
      coreTotal: ZERO,
      tabTotal: THRESHOLD,
    })
    c.pass(DAY)
    await w.run()
    expect(alerts('NFT_AUTO_MINT_EVENT_MISSING')).toEqual([])
  })
})

describe('the desk', () => {
  it('answers the author only', async () => {
    const w = await world()
    const articleId = await w.article()
    chain(w)
    await w.receipts(XLM)
    await w.run()
    expect(await w.desk(articleId)).toMatchObject({
      tabTotal: XLM.toString(),
    })
    expect(await w.desk(articleId, w.readerId)).toBeNull()
    expect(
      await w.t.query(api.nftAutoMintStore.deskStatus, { articleId })
    ).toBeNull()
  })

  it('shows the Core total alone before the first check', async () => {
    const w = await world()
    const articleId = await w.article(KEY, { core: BigInt(4) * XLM })
    expect(await w.desk(articleId)).toEqual({
      state: 'counting',
      counted: (BigInt(4) * XLM).toString(),
      coreTotal: (BigInt(4) * XLM).toString(),
      tabTotal: null,
      threshold: THRESHOLD.toString(),
      token: TOKEN,
      heldReason: null,
      tokenId: null,
      link: null,
      checkedAt: null,
    })
  })
})
