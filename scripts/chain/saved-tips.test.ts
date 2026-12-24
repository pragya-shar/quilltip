/// <reference types="vite/client" />
/**
 * A newcomer's saved first tip (convex/savedTips.ts), from the offer to the
 * acceptance: signed while a first gift costs more than Quilltip pays for it,
 * sent once by the queue when it costs less, or ended unsent with a reason.
 * The network is a stand-in whose fees each test sets; the mutations, the
 * readiness check, the grant and the queue are the real ones. Each test names
 * the rule it proves.
 */
import { bindFixtureSession } from './fixtures/passkeySession'
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'

type Args = import('@stellar/stellar-sdk').xdr.ScVal[]

/** The network these tests stand on, and what was done on it. */
const net = vi.hoisted(() => ({
  /** What a first gift, and a new account, cost now (stroops). */
  giftFee: 1_300_000,
  deployFee: 900_000,
  /** The balance the practice treasury has. */
  balance: '',
  /** The Tab's own daily limit. */
  dailyCap: '',
  /** `success`, `failed`, or no answer yet. */
  result: 'success' as 'success' | 'failed' | 'not_found',
  /** The next sent gift is refused by the node, or the send gets no answer. */
  send: 'pending' as 'pending' | 'error',
  /** Whether the index sees a sent gift when it is asked to run. */
  indexes: true,
  /** Runs at each simulation of a first gift. */
  onSimulated: null as null | (() => Promise<void>),
  /** Runs once a gift was taken by the node. */
  afterSend: null as null | (() => Promise<void>),
  /** Runs once the network made an account. */
  onDeployed: null as null | (() => void),
  gifts: [] as { hash: string; reader: string; amount: bigint; key: string }[],
  /** Addresses an account was made for, and how often it was tried. */
  accounts: [] as string[],
  deployTries: 0,
  /** First gifts simulated for a named reader, not by the readiness check. */
  probes: [] as string[],
  reset() {
    this.giftFee = 1_300_000
    this.deployFee = 900_000
    this.balance = '30000000000'
    this.dailyCap = '26400000000'
    this.result = 'success'
    this.send = 'pending'
    this.indexes = true
    this.onSimulated = null
    this.afterSend = null
    this.onDeployed = null
    this.gifts = []
    this.accounts = []
    this.deployTries = 0
    this.probes = []
  },
}))

/** The account's deploy: claimed, priced and recorded as the real run does. */
vi.mock('../../convex/passkeyDeploy', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown>
  const { internal } = await import('../../convex/_generated/api')
  const { internalAction } = await import('../../convex/_generated/server')
  const { v } = await import('convex/values')
  const deployAccount = async (
    ctx: { runMutation: (f: unknown, a: unknown) => Promise<unknown> },
    rowId: string
  ) => {
    net.deployTries += 1
    const target = (await ctx.runMutation(
      internal.passkeyAccountStore.claimDeploy,
      { rowId }
    )) as { contractId: string; attempts: number } | null
    if (!target) return
    const over = net.deployFee > 1_500_000
    if (!over) {
      net.accounts.push(target.contractId)
      net.onDeployed?.()
    }
    await ctx.runMutation(internal.passkeyAccountStore.finishDeploy, {
      rowId,
      contractId: target.contractId,
      attempt: target.attempts,
      outcome: over
        ? { kind: 'failed', error: 'SPONSOR_FEE_OVER_CAP', retry: true }
        : {
            kind: 'deployed',
            txHash: 'de'.repeat(32),
            ledger: 7_000_000,
            birthWasmHash: '22'.repeat(32),
            birthConstructorArgsHash: '33'.repeat(32),
          },
      salt: '11'.repeat(32),
      deployer: null,
    })
  }
  return {
    ...m,
    deployAccount,
    // The scheduled run of it: a retry the reader asked for.
    deploy: internalAction({
      args: { rowId: v.id('passkeyCredentials') },
      handler: async (ctx, { rowId }) => deployAccount(ctx as never, rowId),
    }),
  }
})

/** One run of the index: it applies the gifts the network has. */
vi.mock('../../convex/chain/indexer', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown>
  const { internalAction } = await import('../../convex/_generated/server')
  const { internal } = await import('../../convex/_generated/api')
  return {
    ...m,
    pollEvents: internalAction({
      args: {},
      handler: async (ctx) => {
        if (!net.indexes) return null
        const kit = await import('./tab-kit')
        for (const g of net.gifts) {
          const o = { txHash: g.hash }
          await ctx.runMutation(internal.chain.indexer.ingestBackfill, {
            inChainOrder: true,
            events: [
              kit.ev.deposited(g.reader, g.amount, g.amount, o),
              kit.ev.keyRegistered(g.reader, 0, kit.VALID_UNTIL, g.amount, {
                publicKey: g.key,
                ...o,
              }),
              kit.tabEvent(
                'session_granted',
                [process.env.PRACTICE_TREASURY_PUBLIC_KEY!, g.reader],
                [
                  ['key_id', kit.u32(0)],
                  ['amount', kit.i128(g.amount)],
                  ['spend_limit', kit.i128(g.amount)],
                  ['gift_after', kit.i128(g.amount)],
                ],
                o
              ),
            ],
          })
        }
        net.gifts = []
        return null
      },
    }),
  }
})

/** Passkey registration is open in these tests. */
vi.mock('../../convex/passkeys', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  isRegistrationOpen: () => true,
}))

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const m = (await importOriginal()) as typeof import('@stellar/stellar-sdk')
  const LEDGER = 7_000_000
  const callOf = (tx: { operations: { func?: unknown }[] }) => {
    const func = tx.operations[0]?.func as
      | {
          type: string
          invokeContract: { functionName: unknown; args: Args }
        }
      | undefined
    return func?.type === 'hostFunctionTypeInvokeContract'
      ? {
          name: String(func.invokeContract.functionName),
          args: func.invokeContract.args,
        }
      : { name: 'other', args: [] as Args }
  }
  class Server {
    async getAccount(id: string) {
      return new m.Account(id, '1')
    }
    async getAccountEntry() {
      return { balance: net.balance }
    }
    async getHealth() {
      return { status: 'healthy', latestLedger: LEDGER }
    }
    async simulateTransaction(tx: { operations: { func?: unknown }[] }) {
      const { name, args } = callOf(tx)
      const map = (o: Record<string, bigint>) =>
        m.xdr.ScVal.scvMap(
          Object.entries(o).map(
            ([k, v]) =>
              new m.xdr.ScMapEntry({
                key: m.xdr.ScVal.scvSymbol(k),
                val: m.nativeToScVal(v, { type: 'i128' }),
              })
          )
        )
      const cap = BigInt('3300000000')
      const retval =
        name === 'grant_limits'
          ? map({
              daily_cap: BigInt(net.dailyCap),
              key_cap: cap,
              reader_cap: cap,
            })
          : name === 'config'
            ? map({ min_deposit: BigInt(10_000_000) })
            : name === 'has_role' || name === 'grant_session'
              ? m.nativeToScVal(0, { type: 'u32' })
              : m.xdr.ScVal.scvVoid()
      if (name === 'grant_session') {
        net.probes.push(m.Address.fromScVal(args[1]!).toString())
        await net.onSimulated?.()
      }
      const fee = name === 'grant_session' ? net.giftFee : 100_000
      return {
        _parsed: true,
        id: '1',
        latestLedger: LEDGER,
        events: [],
        minResourceFee: String(fee),
        transactionData: new m.SorobanDataBuilder().setResourceFee(BigInt(fee)),
        result: { auth: [], retval },
      }
    }
    async sendTransaction(tx: {
      hash(): Uint8Array
      operations: { func?: unknown }[]
    }) {
      const hash = Buffer.from(tx.hash()).toString('hex')
      const { name, args } = callOf(tx)
      if (net.send === 'error') return { status: 'ERROR', hash }
      if (name === 'grant_session' && net.result !== 'failed')
        net.gifts.push({
          hash,
          reader: m.Address.fromScVal(args[1]!).toString(),
          amount: BigInt(String(m.scValToNative(args[2]!))),
          key: Buffer.from(m.scValToNative(args[3]!) as Uint8Array).toString(
            'hex'
          ),
        })
      sentGifts.push(hash)
      const hook = net.afterSend
      if (hook) {
        net.afterSend = null
        await hook()
      }
      return { status: 'PENDING', hash }
    }
    async getTransaction() {
      if (net.result === 'not_found')
        return {
          status: 'NOT_FOUND',
          latestLedger: LEDGER,
          latestLedgerCloseTime: '0',
          oldestLedgerCloseTime: '0',
        }
      return {
        status: net.result === 'success' ? 'SUCCESS' : 'FAILED',
        ledger: LEDGER,
        resultXdr: { feeCharged: 1_300_100 },
        returnValue: m.nativeToScVal(0, { type: 'u32' }),
      }
    }
  }
  return { ...m, rpc: { ...m.rpc, Server } }
})
/** Every gift the node was sent, in order. */
const sentGifts = vi.hoisted(() => [] as string[])

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { TipToSave } from '../../convex/savedTips'
import {
  RETRY_MAX_MS,
  RETRY_MS,
  RUN_MS,
  SAVED_LIFE_MS,
  SAVES_PER_DAY,
  UNSIGNED_LIFE_MS,
  retryDelayMs,
} from '../../convex/lib/chain/savedTip'
import { CHECK_APART_MS, nextFeeWait } from '../../convex/lib/feeWait'
import { WAY_GRACE_MS } from '../../convex/lib/savedOffer'
import {
  moneyKeptForSaved,
  feesKeptForSaved,
  queueLimit,
} from '../../convex/lib/savedShare'
import {
  GRANT_FEE_CAP,
  GRANT_FEE_COMMIT,
} from '../../convex/lib/practiceConfig'
import { tokensFor } from '../../convex/lib/practiceTokens'
import { centsToStroops } from '../../convex/lib/chain/tabLedger'
import { signGate, callerKey } from '../../convex/lib/passkey/callerGate'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import {
  networkIdOf,
  receiptLeafHex,
  receiptsRootHex,
  voucherPayloadBytes,
} from '../../convex/lib/chain/voucher'
import { signEd25519 } from '../../lib/stellar/v2/tab/encoding'
import {
  createLocalLedger,
  createSessionKeyStore,
  signTabTip,
} from '../../lib/stellar/v2/tab'
import { articleId, articleRef } from '../../lib/stellar/v2/ids'
import {
  saveFirstTip,
  type SavedTipDeps,
} from '../../components/newcomer/live/savedTip'
import { freshDb } from '../tab/helpers'
import {
  ACCEPTOR_PUBLIC,
  EPOCH,
  HIGHLIGHT,
  HIGHLIGHT_PREFIX,
  LEDGER,
  OTHER_WRITER,
  PASSPHRASE,
  SETTLER,
  TAB,
  TOKEN,
  VECTOR_RECEIPTS,
  WRITER,
  errorCode,
  modules,
  withTabEnv,
  type T,
} from './tab-kit'

withTabEnv()

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Over the fee cap of a first gift, and of a new account. */
const HIGH = 40_000_000
/** Under the cap and above the calm mark (80 percent). */
const NEAR = 13_000_000
const PRICE = 0.116215
/** What a first gift is at `PRICE`: $5 and the margin. */
const GIFT = tokensFor(500, PRICE, 20)
const HANDLE = 'handle-of-the-newcomer'

type Reader = {
  id: Id<'users'>
  sessionId: Id<'authSessions'>
  seed: Uint8Array
  device: string
  address: string
}
type World = {
  t: T
  articleId: Id<'articles'>
  otherArticleId: Id<'articles'>
  writerId: Id<'users'>
}

function seedOf(n: number) {
  const seed = new Uint8Array(32).fill(n)
  return {
    seed,
    device: bytesToHex(
      Keypair.fromRawEd25519Seed(Buffer.from(seed)).rawPublicKey()
    ),
  }
}

const articleDoc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

/** The site as it is: practice money on, a writer with two articles. */
async function world(over: Record<string, string> = {}): Promise<World> {
  net.reset()
  sentGifts.length = 0
  const treasury = Keypair.fromRawEd25519Seed(
    Buffer.from(new Uint8Array(32).fill(71))
  )
  for (const [k, v] of Object.entries({
    STELLAR_RPC_URL: 'http://127.0.0.1:9',
    TAB_PRE_GRANT_WASM: '',
    FIRST_TIP_SAVED_ENABLED: 'true',
    PRACTICE_GRANTS_ENABLED: 'true',
    PRACTICE_TREASURY_PUBLIC_KEY: treasury.publicKey(),
    PRACTICE_TREASURY_SECRET: treasury.secret(),
    PRACTICE_DAILY_BUDGET_STROOPS: '26400000000',
    PRACTICE_TOTAL_BUDGET_STROOPS: '900000000000',
    PRACTICE_MAX_TREASURY_STROOPS: '900000000000',
    PRACTICE_INDEX_WAIT_MS: '0',
    SPONSOR_ENABLED: 'true',
    ...over,
  }))
    vi.stubEnv(k, v)
  const t = convexTest(schema, modules)
  const made = await t.run(async (ctx) => {
    const now = Date.now()
    const db = ctx.db
    const writerId = await db.insert('users', {
      username: 'writer',
      name: 'A Writer',
      email: 'writer@example.test',
      stellarAddress: WRITER,
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: now,
      updatedAt: now,
    })
    const ids: Id<'articles'>[] = []
    for (const [slug, key] of [
      ['on-writing-well', VECTOR_RECEIPTS[0]!.article_id],
      ['another-one', 'ef'.repeat(32)],
    ] as const) {
      const articleId = await db.insert('articles', {
        slug,
        title: `The title of ${slug}`,
        content: articleDoc(HIGHLIGHT_PREFIX + HIGHLIGHT.text),
        published: true,
        authorId: writerId,
        authorUsername: 'writer',
        createdAt: now,
        updatedAt: now,
      })
      ids.push(articleId)
      await db.insert('chainArticles', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleId,
        articleKey: key,
        authorAddress: WRITER,
        contentHash: VECTOR_RECEIPTS[0]!.content_hash,
        contentVersion: 1,
        splits: [],
        totals: {},
        status: 'REGISTERED',
        updatedAt: now,
      })
    }
    await db.insert('chainConfig', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: TAB,
      tokenContractId: TOKEN,
      minTip: '100000',
      feeBps: 250,
      tabAcceptorKeys: [ACCEPTOR_PUBLIC],
      tabSettlers: [SETTLER.publicKey()],
      tabStateReadAt: now,
      paused: { core: false, tab: false },
      refreshedAt: now,
    })
    await db.insert('chainCursor', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      lastLedger: LEDGER,
      lastLedgerCloseTime: Math.floor(now / 1000),
      latestLedger: LEDGER,
      oldestLedger: LEDGER - 100_000,
      lagLedgers: 0,
      status: 'OK',
      updatedAt: now,
    })
    await db.insert('xlmPriceCache', {
      priceUsd: PRICE,
      source: 'test',
      fetchedAt: now,
    })
    return { writerId, articleId: ids[0]!, otherArticleId: ids[1]! }
  })
  return { t, ...made }
}

let readers = 0
beforeEach(() => {
  readers = 0
})

/** A newcomer who made a passkey a moment ago; their account is not made. */
async function newcomer(w: World, n = ++readers): Promise<Reader> {
  const address = StrKey.encodeContract(Buffer.alloc(32, 100 + n))
  const { id, sessionId } = await w.t.run(async (ctx) => {
    const now = Date.now()
    const id = await ctx.db.insert('users', {
      username: `newcomer${n}`,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.insert('passkeyCredentials', {
      userId: id,
      credentialId: `cred-${n}`,
      publicKey: 'pk',
      publicKeyRaw: '04'.padEnd(130, '0'),
      userHandle: `${HANDLE}-${n}`,
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: address,
        salt: '11'.repeat(32),
        deployer: 'G',
        network: PASSPHRASE,
        stage: 'failed' as const,
        error: 'SPONSOR_FEE_OVER_CAP',
        attempts: 5,
        updatedAt: now,
      },
      createdAt: now,
      lastUsedAt: now,
    })
    await ctx.db.insert('authAccounts', {
      userId: id,
      provider: 'passkey',
      providerAccountId: `cred-${n}`,
    })
    const sessionId = await ctx.db.insert('authSessions', {
      userId: id,
      expirationTime: now + 30 * DAY,
    })
    await bindFixtureSession(ctx, sessionId)
    return { id, sessionId }
  })
  return { id, sessionId, address, ...seedOf(100 + n) }
}

/** This newcomer's account is on the network, as after a deploy. */
const accountMade = (w: World, r: Reader) =>
  w.t.run(async (ctx) => {
    await ctx.db.patch(r.id, {
      stellarAddress: r.address,
      stellarAddressVerifiedAt: Date.now(),
      stellarAddressVerifiedNetwork: PASSPHRASE,
    })
    const row = (await ctx.db.query('passkeyCredentials').collect()).find(
      (x) => x.userId === r.id
    )!
    await ctx.db.patch(row._id, {
      account: { ...row.account!, stage: 'deployed' as const },
    })
  })

const as = (w: World, r: Reader, sessionId = r.sessionId) =>
  w.t.withIdentity({ subject: `${r.id}|${sessionId}` })

/**
 * What the cron jobs keep current on the live site: the Tab's state, the
 * price, the index and both services' readiness, at the fees of now.
 */
async function checks(w: World, o: { price?: number } = {}) {
  await w.t.run(async (ctx) => {
    const now = Date.now()
    const config = (await ctx.db.query('chainConfig').first())!
    await ctx.db.patch(config._id, { tabStateReadAt: now, refreshedAt: now })
    const cursor = (await ctx.db.query('chainCursor').first())!
    await ctx.db.patch(cursor._id, {
      lastLedgerCloseTime: Math.floor(now / 1000),
      updatedAt: now,
    })
    const price = (await ctx.db.query('xlmPriceCache').first())!
    await ctx.db.patch(price._id, {
      fetchedAt: now,
      ...(o.price ? { priceUsd: o.price } : {}),
    })
  })
  await w.t.action(internal.practice.checkReadiness, {})
  await w.t.mutation(internal.sponsorStore.recordReadiness, {
    service: 'sponsor',
    ready: true,
    failed: [],
    warnings:
      net.deployFee > 1_500_000
        ? ['deploy_fee_over_cap']
        : net.deployFee > 1_200_000
          ? ['deploy_fee_near_cap']
          : [],
    fingerprint: 'sponsor',
  })
}

/** The network's fee rises over the caps, and the checks see it. */
async function feesHigh(w: World) {
  net.giftFee = HIGH
  net.deployFee = HIGH
  await checks(w)
}

/** The fee is well under the caps again, for the two checks that takes. */
async function feesLow(w: World) {
  net.giftFee = 1_300_000
  net.deployFee = 900_000
  for (let i = 0; i < 2; i++) {
    vi.advanceTimersByTime(10 * MINUTE)
    await checks(w)
  }
}

/** A world where a first gift costs too much, with one newcomer in it. */
async function highWorld(over: Record<string, string> = {}) {
  const w = await world(over)
  await feesHigh(w)
  return { w, r: await newcomer(w) }
}

let presses = 0
const nextPress = () => `press-${++presses}`

type SaveOptions = {
  requestId?: string
  articleId?: Id<'articles'>
  cents?: number
  device?: string
  extractable?: boolean
  highlight?: typeof HIGHLIGHT
  gate?: { caller: string; at: number; mac: string }
  sessionId?: Id<'authSessions'>
}

const save = (w: World, r: Reader, o: SaveOptions = {}): Promise<TipToSave> =>
  as(w, r, o.sessionId).mutation(api.savedTips.save, {
    ...(o.gate ? { gate: o.gate } : {}),
    devicePublicKey: o.device ?? r.device,
    extractable: o.extractable ?? false,
    requestId: o.requestId ?? nextPress(),
    articleId: o.articleId ?? w.articleId,
    amountCents: o.cents ?? 100,
    ...(o.highlight ? { highlight: o.highlight } : {}),
  })

/** The page's signature over exactly the receipt it was given. */
function signatureOf(s: TipToSave, key: Pick<Reader, 'seed' | 'device'>) {
  return bytesToHex(
    signEd25519(
      key.seed,
      voucherPayloadBytes({
        tab: s.tabContractId,
        networkId: networkIdOf(PASSPHRASE),
        reader: s.readerAddress,
        writer: s.writer,
        keyId: s.keyId,
        publicKey: hexToBytes(key.device),
        cumulative: BigInt(s.receipt.cumulativeAfter),
        receiptsRoot: hexToBytes(
          receiptsRootHex([...s.leafHashes, receiptLeafHex(s.receipt)])
        ),
      })
    )
  )
}

const sign = (
  w: World,
  r: Reader,
  s: TipToSave,
  o: {
    key?: Pick<Reader, 'seed' | 'device'>
    sessionId?: Id<'authSessions'>
  } = {}
) =>
  as(w, r, o.sessionId).mutation(api.savedTips.sign, {
    requestId: s.requestId,
    signature: signatureOf(s, o.key ?? r),
  })

/** Saved and signed: the page may be closed from here on. */
async function saved(w: World, r: Reader, o: SaveOptions = {}) {
  const s = await save(w, r, o)
  const answer = await sign(w, r, s, { sessionId: o.sessionId })
  expect(answer.status).toBe('saved')
  return s
}

const rowOf = (w: World, requestId: string) =>
  w.t.run(
    async (ctx) =>
      (await ctx.db.query('savedTips').collect()).find(
        (x) => x.requestId === requestId
      )!
  )

const mine = (w: World, r: Reader, sessionId = r.sessionId) =>
  as(w, r, sessionId).query(api.savedTips.mine, {})
/** What `mine` says once a tip ended unsent and the reader knows. */
const again = (r: Reader) => ({
  state: 'again',
  reader: r.id,
  credentialId: `cred-${r.seed[0]! - 100}`,
})
const offerFor = (w: World, r?: Reader) =>
  (r ? as(w, r) : w.t).query(api.practiceOffer.offer, {})

/** The real clock, from before a test stands its own in its place. */
const realTimeout = globalThis.setTimeout

/** Half a second passes, and what is under way outside the test's clock (a
 * hash of an article) gets its turn. */
async function moment() {
  await vi.advanceTimersByTimeAsync(500)
  await new Promise((done) => realTimeout(done, 0))
}

/** Time passes and every scheduled function runs at its own time. */
async function settle(w: World, ms = MINUTE) {
  for (let passed = 0; passed < ms; passed += 500) await moment()
  let over = false
  const end = w.t.finishInProgressScheduledFunctions().finally(() => {
    over = true
  })
  while (!over) await moment()
  await end
}

/** One pass of the queue and all it starts. */
async function pass(w: World, ms = MINUTE) {
  await w.t.mutation(internal.savedTips.pass, {})
  await settle(w, ms)
}

const all = (w: World) =>
  w.t.run(async (ctx) => ({
    saved: await ctx.db.query('savedTips').collect(),
    tips: [
      ...(await ctx.db.query('tips').collect()),
      ...(await ctx.db.query('highlightTips').collect()),
    ],
    receipts: await ctx.db.query('tabReceipts').collect(),
    grants: await ctx.db.query('practiceGrants').collect(),
    days: await ctx.db.query('practiceDays').collect(),
    cents: await ctx.db.query('practiceCents').collect(),
  }))

/** Nothing of the tip went anywhere: no gift, no account, no tip. */
async function nothingSent(w: World) {
  const rows = await all(w)
  expect(rows.tips).toEqual([])
  expect(rows.receipts).toEqual([])
  expect(sentGifts).toEqual([])
}

// ---------------------------------------------------------------------------

describe('when a first tip can be saved', () => {
  it('only while the switch is on: off, a high fee offers nothing and saves nothing', async () => {
    const { w, r } = await highWorld({ FIRST_TIP_SAVED_ENABLED: '' })
    expect(await offerFor(w)).toEqual({ mode: 'none', giftCents: null })
    expect(await errorCode(save(w, r))).toBe('FIRST_TIP_SAVED_OFF')
    const rows = await w.t.run((ctx) =>
      ctx.db.query('signerReadiness').collect()
    )
    for (const row of rows) {
      expect(row.feeCalm).toBeUndefined()
      expect(row.spendable).toBeUndefined()
      expect(row.warnings.some((x: string) => x.includes('near'))).toBe(false)
    }
    expect((await all(w)).saved).toEqual([])
  })

  it('never at a normal fee: the offer is the ordinary first tip', async () => {
    const w = await world()
    await checks(w)
    const r = await newcomer(w)
    expect(await offerFor(w)).toEqual({ mode: 'grant', giftCents: 500 })
    expect(await errorCode(save(w, r))).toBe('SAVED_TIP_CLOSED')
  })

  it.each([
    ['the gift', () => (net.giftFee = HIGH)],
    ['the account', () => (net.deployFee = HIGH)],
  ])(
    'at a fee over the cap of %s: $1, for at most 7 days',
    async (_, raise) => {
      const w = await world()
      raise()
      await checks(w)
      expect(await offerFor(w)).toEqual({
        mode: 'save',
        giftCents: 500,
        maxCents: 100,
        days: 7,
      })
    }
  )

  it('until two checks in a row find the fee at 80 percent of the cap or less', async () => {
    const w = await world()
    await feesHigh(w)
    const mode = async () => (await offerFor(w)).mode
    const next = async (gift: number) => {
      vi.advanceTimersByTime(10 * MINUTE)
      net.giftFee = gift
      net.deployFee = 900_000
      await checks(w)
      return mode()
    }
    expect(await next(NEAR)).toBe('save')
    expect(await next(1_300_000)).toBe('save')
    // Between the mark and the cap: the count starts again.
    expect(await next(NEAR)).toBe('save')
    expect(await next(1_300_000)).toBe('save')
    expect(await next(1_300_000)).toBe('grant')
    // Near the cap is no reason to begin.
    expect(await next(NEAR)).toBe('grant')
    expect(await next(HIGH)).toBe('save')
  })

  it('two checks in the same few minutes count once', async () => {
    const w = await world()
    await feesHigh(w)
    net.giftFee = 1_300_000
    net.deployFee = 900_000
    vi.advanceTimersByTime(10 * MINUTE)
    await checks(w)
    vi.advanceTimersByTime(CHECK_APART_MS - 1)
    await checks(w)
    expect((await offerFor(w)).mode).toBe('save')
    vi.advanceTimersByTime(CHECK_APART_MS)
    await checks(w)
    expect((await offerFor(w)).mode).toBe('grant')
  })

  it('a check with no answer from the network changes nothing', () => {
    const row = { feeCalm: 1, feeHighUntil: undefined, checkedAt: 0 }
    const at = 20 * MINUTE
    expect(nextFeeWait(row, { ready: false, warnings: [] }, at).feeCalm).toBe(1)
    expect(
      nextFeeWait(row, { ready: true, warnings: ['grant_not_simulated'] }, at)
        .feeCalm
    ).toBe(1)
    expect(nextFeeWait(row, { ready: true, warnings: [] }, at)).toEqual({
      feeCalm: undefined,
      feeHighUntil: at,
    })
    expect(
      nextFeeWait(null, { ready: true, warnings: [] }, at).feeCalm
    ).toBeUndefined()
  })

  it('a real refusal for the fee begins it, before the next check', async () => {
    for (const service of ['gift', 'account'] as const) {
      const w = await world()
      await checks(w)
      const r = await newcomer(w)
      expect((await offerFor(w)).mode).toBe('grant')
      if (service === 'gift') {
        net.giftFee = HIGH
        await accountMade(w, r)
        await as(w, r)
          .action(api.practice.grantFirst, {
            devicePublicKey: r.device,
            extractable: false,
          })
          .catch(() => {})
      } else {
        net.deployFee = HIGH
        const row = await w.t.run((ctx) =>
          ctx.db.query('passkeyCredentials').first()
        )
        const { deployAccount } = await import('../../convex/passkeyDeploy')
        await deployAccount(
          {
            runMutation: (f: never, a: never) =>
              w.t.mutation(f, ...([a] as never)),
          } as never,
          row!._id
        )
      }
      expect([service, (await offerFor(w)).mode]).toEqual([service, 'save'])
      expect(sentGifts).toEqual([])
    }
  })

  it('a press made just before the fee came down is still saved', async () => {
    const { w } = await highWorld()
    await feesLow(w)
    expect((await offerFor(w)).mode).toBe('grant')
    vi.advanceTimersByTime(WAY_GRACE_MS - MINUTE)
    await checks(w)
    expect((await save(w, await newcomer(w))).status).toBe('unsigned')
    vi.advanceTimersByTime(2 * MINUTE)
    await checks(w)
    expect(await errorCode(save(w, await newcomer(w)))).toBe('SAVED_TIP_CLOSED')
  })

  it.each([
    ['practice money is off', { PRACTICE_GRANTS_ENABLED: '' }],
    ['the sponsor is off', { SPONSOR_ENABLED: '' }],
    ['the settlement is off', { SETTLEMENT_ENABLED: '' }],
  ])('never while %s', async (_, over) => {
    const w = await world()
    await feesHigh(w)
    for (const [k, v] of Object.entries(over)) vi.stubEnv(k, v)
    expect((await offerFor(w)).mode).toBe('none')
  })

  it('never when something other than the fee is wrong', async () => {
    const w = await world()
    await feesHigh(w)
    await w.t.mutation(internal.sponsorStore.recordReadiness, {
      service: 'sponsor',
      ready: false,
      failed: ['below_min_balance'],
      warnings: ['deploy_fee_over_cap'],
      fingerprint: 'sponsor',
    })
    expect((await offerFor(w)).mode).toBe('none')
    expect(await errorCode(save(w, await newcomer(w)))).toBe('SAVED_TIP_CLOSED')
  })
})

describe('saving and signing', () => {
  it('one signature: the tip waits seven days, and is no tip to anyone yet', async () => {
    const { w, r } = await highWorld()
    const s = await save(w, r, { highlight: HIGHLIGHT })
    expect(s).toMatchObject({
      status: 'unsigned',
      keyId: 0,
      seq: 1,
      cumulativeBefore: '0',
      leafHashes: [],
      reason: null,
      signed: false,
      days: 7,
      existing: false,
      readerAddress: r.address,
      writer: WRITER,
    })
    expect(BigInt(s.amount)).toBe(centsToStroops(100, PRICE))
    expect(Math.abs(s.endsAt - Date.now() - UNSIGNED_LIFE_MS)).toBeLessThan(
      1_000
    )
    const answer = await sign(w, r, s)
    if (answer.status !== 'saved') throw new Error(answer.status)
    expect(answer.endsAt - answer.now).toBe(SAVED_LIFE_MS)
    expect(Math.abs(answer.now - Date.now())).toBeLessThan(1_000)
    expect(await mine(w, r)).toEqual({
      requestId: s.requestId,
      reader: r.id,
      state: 'saved',
      reason: null,
      articleId: w.articleId,
      path: '/writer/on-writing-well',
      title: 'The title of on-writing-well',
      writer: 'A Writer',
      highlight: HIGHLIGHT,
      amountCents: 100,
      amount: s.amount,
      savedAt: expect.any(Number),
      endsAt: answer.endsAt,
      sentAt: null,
      now: expect.any(Number),
      here: true,
    })
    // No tip, no count, no money, and nothing more to offer this reader.
    const rows = await all(w)
    expect([rows.tips, rows.receipts, rows.grants, rows.cents]).toEqual([
      [],
      [],
      [],
      [],
    ])
    const article = await w.t.run((ctx) => ctx.db.get(w.articleId))
    expect(article?.tipCount ?? 0).toBe(0)
    expect((await offerFor(w, r)).mode).toBe('none')
    expect((await offerFor(w)).mode).toBe('save')
  })

  it('the same press again is the same tip: a lost answer never makes a second', async () => {
    const { w, r } = await highWorld()
    const requestId = nextPress()
    const s = await save(w, r, { requestId })
    const again = await save(w, r, { requestId })
    expect(again).toEqual({ ...s, existing: true })
    const first = await sign(w, r, s)
    expect(await sign(w, r, s)).toEqual(first)
    expect((await save(w, r, { requestId })).status).toBe('saved')
    expect((await all(w)).saved).toHaveLength(1)
    // The same id for another tip, or another signature of it, is refused.
    expect(
      await errorCode(save(w, r, { requestId, articleId: w.otherArticleId }))
    ).toBe('SAVED_TIP_INVALID')
    expect(
      await errorCode(
        as(w, r).mutation(api.savedTips.sign, {
          requestId,
          signature: 'ab'.repeat(64),
        })
      )
    ).toBe('SAVED_TIP_SIGNED')
  })

  it('two tabs, two articles: one tip is saved, the other is told so', async () => {
    const { w, r } = await highWorld()
    const one = await save(w, r)
    const two = await save(w, r, { articleId: w.otherArticleId })
    // The second press took the unsigned first one's place.
    expect(await sign(w, r, one)).toEqual({
      status: 'ended',
      reason: 'dropped',
    })
    expect((await sign(w, r, two)).status).toBe('saved')
    const refused = await save(w, r).catch((e) => e)
    expect(refused.data).toMatchObject({
      code: 'SAVED_TIP_LIVE',
      requestId: two.requestId,
    })
    expect(
      (await all(w)).saved.filter((x) => x.signature !== undefined)
    ).toHaveLength(1)
  })

  it('two unsigned tips, signed in the same moment: only one is saved', async () => {
    const { w, r } = await highWorld()
    const one = await saved(w, r)
    // A second unsigned row, as a race could leave it.
    await w.t.run(async (ctx) => {
      const row = (await ctx.db.query('savedTips').first())!
      const { _id, _creationTime, signature, signedAt, ...rest } = row
      void [_id, _creationTime, signature, signedAt]
      await ctx.db.insert('savedTips', {
        ...rest,
        requestId: 'race',
        status: 'unsigned',
        createdAt: row.createdAt - 1,
        expiresAt: Date.now() + UNSIGNED_LIFE_MS,
      })
    })
    expect(
      await errorCode(
        as(w, r).mutation(api.savedTips.sign, {
          requestId: 'race',
          signature: signatureOf(one, r),
        })
      )
    ).toBe('SAVED_TIP_LIVE')
  })

  it('only this receipt, by this key, is taken', async () => {
    const { w, r } = await highWorld()
    const s = await save(w, r)
    expect(
      await errorCode(
        sign(w, r, s, { key: { ...seedOf(9), device: r.device } })
      )
    ).toBe('TAB_INVALID_SIGNATURE')
    expect(
      await errorCode(
        sign(w, r, { ...s, receipt: { ...s.receipt, amount: '1' } })
      )
    ).toBe('TAB_INVALID_SIGNATURE')
    expect((await rowOf(w, s.requestId)).status).toBe('unsigned')
  })

  it('any whole number of cents up to $1, and exactly that is sent', async () => {
    const { w, r } = await highWorld()
    for (const cents of [0, -100, 101, 200, 25.5])
      expect(await errorCode(save(w, r, { cents }))).toBe('SAVED_TIP_AMOUNT')
    const s = await saved(w, r, { cents: 25 })
    expect(BigInt(s.amount)).toBe(centsToStroops(25, PRICE))
    expect(await mine(w, r)).toMatchObject({ state: 'saved', amountCents: 25 })
    await feesLow(w)
    await pass(w)
    const rows = await all(w)
    expect(rows.receipts).toMatchObject([{ amount: s.amount }])
    expect(rows.tips).toMatchObject([{ amountCents: 25 }])
    expect(rows.cents).toMatchObject([{ grantedCents: 500, spentCents: 25 }])
  })

  it('never less than the least the Tab takes', async () => {
    const { w, r } = await highWorld()
    await w.t.run(async (ctx) => {
      const config = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(config._id, {
        minTip: (centsToStroops(25, PRICE) + BigInt(1)).toString(),
      })
    })
    expect(await errorCode(save(w, r, { cents: 25 }))).toBe('TAB_BELOW_MINIMUM')
    expect((await save(w, r, { cents: 26 })).status).toBe('unsigned')
  })

  it('only a protected key, only a passkey account, and none with a wallet', async () => {
    const { w, r } = await highWorld()
    expect(await errorCode(save(w, r, { extractable: true }))).toBe(
      'TAB_KEY_UNPROTECTED'
    )
    expect(await errorCode(save(w, r, { device: '00'.repeat(32) }))).toBe(
      'SAVED_TIP_INVALID'
    )
    const linked = await newcomer(w)
    await w.t.run((ctx) =>
      ctx.db.patch(linked.id, {
        stellarAddress: OTHER_WRITER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )
    expect(await errorCode(save(w, linked))).toBe('PRACTICE_NOT_PASSKEY')
    await w.t.run(async (ctx) => {
      await ctx.db.insert('authAccounts', {
        userId: r.id,
        provider: 'password',
        providerAccountId: 'newcomer@example.test',
      })
    })
    expect(await errorCode(save(w, r))).toBe('PRACTICE_NOT_PASSKEY')
  })

  it('needs the passkey used minutes ago, for the save and for the signature', async () => {
    const { w, r } = await highWorld()
    const s = await save(w, r)
    vi.advanceTimersByTime(11 * MINUTE)
    await checks(w)
    expect(await errorCode(save(w, r))).toBe('SIGN_IN_AGAIN')
    // Its ten minutes are over as well, and it says so.
    expect(await sign(w, r, s)).toEqual({ status: 'ended', reason: 'expired' })
    const other = await newcomer(w)
    const t = await save(w, other)
    await w.t.run(async (ctx) => {
      const row = (await ctx.db.query('savedTips').collect()).find(
        (x) => x.requestId === t.requestId
      )!
      await ctx.db.patch(row._id, { expiresAt: Date.now() + 60 * MINUTE })
    })
    vi.advanceTimersByTime(11 * MINUTE)
    await checks(w)
    expect(await errorCode(sign(w, other, t))).toBe('SIGN_IN_AGAIN')
  })

  it('not from another browser session of the same reader', async () => {
    const { w, r } = await highWorld()
    const s = await save(w, r)
    const phoneB = await otherSession(w, r)
    expect(await errorCode(sign(w, r, s, { sessionId: phoneB }))).toBe(
      'SIGN_IN_AGAIN'
    )
  })

  it('not when it is not a first tip', async () => {
    const { w, r } = await highWorld()
    await w.t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.insert('practiceGrants', {
        userId: r.id,
        reader: r.address,
        kind: 'session',
        amount: '1',
        cents: 500,
        devicePublicKey: r.device,
        expectedEvent: 'session_granted',
        day: '2026-12-01',
        status: 'sent',
        createdAt: now,
        updatedAt: now,
      })
    })
    expect(await errorCode(save(w, r))).toBe('SAVED_TIP_NOT_FIRST')
  })

  it('at most a few a day for one reader', async () => {
    const { w, r } = await highWorld()
    for (let i = 0; i < SAVES_PER_DAY; i++) await save(w, r)
    expect(await errorCode(save(w, r))).toBe('SAVED_TIP_LIMIT')
  })

  it('nobody else can sign, drop or read it', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const other = await newcomer(w)
    expect(
      await errorCode(
        as(w, other).mutation(api.savedTips.drop, { requestId: s.requestId })
      )
    ).toBe('SAVED_TIP_NOT_FOUND')
    expect(await errorCode(sign(w, other, s, { key: r }))).toBe(
      'SAVED_TIP_NOT_FOUND'
    )
    expect(await mine(w, other)).toBeNull()
    expect(await w.t.query(api.savedTips.mine, {})).toBeNull()
    expect((await rowOf(w, s.requestId)).status).toBe('saved')
  })
})

/** Another browser of the same reader, signed in with the same passkey. */
async function otherSession(w: World, r: Reader) {
  return w.t.run(async (ctx) => {
    const row = (await ctx.db.query('passkeyCredentials').collect()).find(
      (x) => x.userId === r.id
    )!
    await ctx.db.patch(row._id, { lastUsedAt: row.lastUsedAt + 1 })
    const sid = await ctx.db.insert('authSessions', {
      userId: r.id,
      expirationTime: Date.now() + 30 * DAY,
    })
    await bindFixtureSession(ctx, sid)
    return sid
  })
}

describe('sending', () => {
  it('nothing goes out while the fee is over the caps, for days', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    for (let day = 0; day < 6; day++) {
      vi.advanceTimersByTime(DAY)
      await checks(w)
      await pass(w)
      expect((await mine(w, r))?.state).toBe('saved')
    }
    await nothingSent(w)
    expect(net.deployTries).toBe(0)
    expect((await rowOf(w, s.requestId)).tries).toBe(0)
  })

  it('when the fee comes down: the account, the gift, then the tip, once each', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r, { highlight: HIGHLIGHT })
    const signature = (await rowOf(w, s.requestId)).signature!
    vi.advanceTimersByTime(2 * DAY)
    await feesLow(w)
    await pass(w)
    const rows = await all(w)
    expect(net.accounts).toEqual([r.address])
    expect(sentGifts).toHaveLength(1)
    expect(rows.grants).toMatchObject([
      { status: 'sent', amount: GIFT.toString(), kind: 'session' },
    ])
    // Exactly the receipt and the amount that were signed days ago.
    expect(rows.receipts).toMatchObject([
      {
        amount: s.amount,
        seq: 1,
        keyId: 0,
        voucherSignature: signature,
        clientRef: s.receipt.clientRef,
      },
    ])
    expect(rows.tips).toHaveLength(1)
    expect(rows.tips[0]).toMatchObject({ amountCents: 100 })
    const row = await rowOf(w, s.requestId)
    expect(row).toMatchObject({ status: 'sent', sentAt: expect.any(Number) })
    expect(row.signature).toBeUndefined()
    expect(rows.cents).toMatchObject([{ grantedCents: 500, spentCents: 100 }])
    expect(await mine(w, r)).toMatchObject({ state: 'sent', reason: null })
    await as(w, r).mutation(api.savedTips.seen, { requestId: s.requestId })
    expect(await mine(w, r)).toBeNull()
    // Later passes send nothing more.
    vi.advanceTimersByTime(10 * MINUTE)
    await checks(w)
    await pass(w)
    expect((await all(w)).receipts).toHaveLength(1)
    expect(sentGifts).toHaveLength(1)
  })

  it('a fee just under the caps is paid: the offer still says save', async () => {
    const { w, r } = await highWorld()
    await saved(w, r)
    net.giftFee = NEAR
    net.deployFee = NEAR / 10
    await checks(w)
    expect((await offerFor(w)).mode).toBe('save')
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
  })

  it('the gift is priced for this reader before the account is made', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    // Up again since the last check.
    net.giftFee = HIGH
    await pass(w)
    expect(net.probes).toContain(r.address)
    expect(net.deployTries).toBe(0)
    await nothingSent(w)
    const row = await rowOf(w, s.requestId)
    expect(row).toMatchObject({ status: 'saved', tries: 1, lastWait: 'fee' })
    expect(row.runningUntil).toBeUndefined()
    // Everyone waits from here on, not only this tip.
    expect((await offerFor(w)).mode).toBe('save')
  })

  it('a fee that rises between the account and the gift: the gift waits, and is given later', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.onDeployed = () => {
      net.giftFee = HIGH
    }
    await pass(w)
    // The account is there, the gift is not: it was priced again after it.
    expect(net.accounts).toEqual([r.address])
    await nothingSent(w)
    expect(await rowOf(w, s.requestId)).toMatchObject({
      status: 'saved',
      lastWait: 'fee',
    })
    net.onDeployed = null
    vi.advanceTimersByTime(15 * MINUTE)
    await feesLow(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
    expect(net.accounts).toHaveLength(1)
    expect(sentGifts).toHaveLength(1)
  })

  it('one run at a time: two passes in the same moment start one', async () => {
    const { w, r } = await highWorld()
    await saved(w, r)
    await saved(w, await newcomer(w))
    await feesLow(w)
    expect(
      (
        await Promise.all([
          w.t.mutation(internal.savedTips.startNext, {}),
          w.t.mutation(internal.savedTips.startNext, {}),
        ])
      ).filter(Boolean)
    ).toHaveLength(1)
    await settle(w)
    // The end of one starts the next: a day's share goes in one stretch.
    expect((await all(w)).receipts).toHaveLength(2)
    expect(sentGifts).toHaveLength(2)
  })

  it('two runs of the same tip: one account, one gift, one tip', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    const tipId = (await rowOf(w, s.requestId))._id
    const runs = Promise.all([
      w.t.action(internal.practice.sendSaved, { tipId }),
      w.t.action(internal.practice.sendSaved, { tipId }),
    ])
    await settle(w, 3 * MINUTE)
    await runs
    vi.advanceTimersByTime(3 * 60 * MINUTE)
    await checks(w)
    await pass(w)
    expect(net.accounts).toHaveLength(1)
    expect(sentGifts).toHaveLength(1)
    expect((await all(w)).receipts).toHaveLength(1)
    expect((await mine(w, r))?.state).toBe('sent')
  })

  it('a run that died is taken up by a later pass, not before its time', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    await w.t.run(async (ctx) => {
      const row = (await ctx.db.query('savedTips').first())!
      await ctx.db.patch(row._id, { runningUntil: Date.now() + RUN_MS })
    })
    await pass(w)
    expect((await rowOf(w, s.requestId)).status).toBe('saved')
    vi.advanceTimersByTime(RUN_MS)
    await checks(w)
    await pass(w)
    expect((await rowOf(w, s.requestId)).status).toBe('sent')
  })

  it('a gift not confirmed yet is waited for, never given twice', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.indexes = false
    await pass(w, 3 * MINUTE)
    expect(sentGifts).toHaveLength(1)
    const waiting = await rowOf(w, s.requestId)
    expect(waiting).toMatchObject({ status: 'saved', lastWait: 'index' })
    // The fee is high again: the money is with the reader, so the tip goes.
    net.indexes = true
    vi.advanceTimersByTime(15 * MINUTE)
    await feesHigh(w)
    await pass(w)
    expect(sentGifts).toHaveLength(1)
    expect((await mine(w, r))?.state).toBe('sent')
  })

  it('a gift the network refused is asked again later, and the day gets its money back', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.result = 'failed'
    await pass(w)
    const row = await rowOf(w, s.requestId)
    expect(row.status).toBe('saved')
    expect(row.grantId).toBeUndefined()
    expect((await all(w)).days[0]).toMatchObject({
      givenStroops: '0',
      savedStroops: '0',
    })
    net.result = 'success'
    vi.advanceTimersByTime(15 * MINUTE)
    await checks(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
    expect((await all(w)).receipts).toHaveLength(1)
  })

  it('no gift is started in the last minutes of the seven days', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    vi.advanceTimersByTime(SAVED_LIFE_MS - 22 * MINUTE)
    await feesLow(w)
    await pass(w)
    await nothingSent(w)
    vi.advanceTimersByTime(15 * MINUTE)
    await checks(w)
    await pass(w)
    expect(await mine(w, r)).toMatchObject({
      state: 'ended',
      reason: 'expired',
    })
    expect((await rowOf(w, s.requestId)).signature).toBeUndefined()
  })

  it('waits longer after each try, at most two hours, and lets the next one go first', async () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelayMs)).toEqual([
      RETRY_MS,
      2 * RETRY_MS,
      4 * RETRY_MS,
      8 * RETRY_MS,
      RETRY_MAX_MS,
      RETRY_MAX_MS,
    ])
    const { w, r } = await highWorld()
    const one = await saved(w, r)
    const other = await newcomer(w)
    await saved(w, other)
    await feesLow(w)
    const tipId = (await rowOf(w, one.requestId))._id
    await w.t.mutation(internal.savedTips.waitMore, { tipId, why: 'account' })
    await pass(w)
    expect((await mine(w, other))?.state).toBe('sent')
    expect((await mine(w, r))?.state).toBe('saved')
    vi.advanceTimersByTime(RETRY_MS)
    await checks(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
  })

  it('the next tip of that reader is an ordinary one', async () => {
    const { w, r } = await highWorld()
    await saved(w, r)
    await feesLow(w)
    await pass(w)
    const prepared = await as(w, r).mutation(api.tabs.prepareTip, {
      requestId: 'next',
      articleId: w.articleId,
      keyId: 0,
      amountCents: 50,
    })
    expect(prepared.receipt.seq).toBe(2)
  })
})

describe('what ends a saved tip unsent', () => {
  type End = [string, (w: World, r: Reader, s: TipToSave) => Promise<unknown>]
  const patchArticle = (w: World, o: Record<string, unknown>) =>
    w.t.run((ctx) =>
      ctx.db.patch(w.articleId, { ...o, updatedAt: Date.now() } as never)
    )
  const patchRow = (w: World, o: Record<string, unknown>) =>
    w.t.run(async (ctx) => {
      const row = (await ctx.db.query('chainArticles').first())!
      await ctx.db.patch(row._id, o as never)
    })
  const ends: End[] = [
    [
      'expired',
      async () => {
        vi.advanceTimersByTime(SAVED_LIFE_MS)
      },
    ],
    [
      'signed-out',
      (w, r) =>
        as(w, r).mutation(internal.auth.store, { args: { type: 'signOut' } }),
    ],
    [
      'dropped',
      (w, r, s) =>
        as(w, r).mutation(api.savedTips.drop, { requestId: s.requestId }),
    ],
    ['article-gone', (w) => patchArticle(w, { published: false })],
    ['article-gone', (w) => w.t.run((ctx) => ctx.db.delete(w.articleId))],
    [
      'text-changed',
      (w) => patchArticle(w, { content: articleDoc('Another text.') }),
    ],
    // The registered text covers the title too.
    ['text-changed', (w) => patchArticle(w, { title: 'A better title' })],
    ['text-changed', (w) => patchRow(w, { contentHash: 'ab'.repeat(32) })],
    [
      'payout-changed',
      (w) =>
        w.t.run((ctx) =>
          ctx.db.patch(w.writerId, { stellarAddress: OTHER_WRITER })
        ),
    ],
    ['payout-changed', (w) => patchRow(w, { authorAddress: OTHER_WRITER })],
    [
      'payout-changed',
      (w) =>
        patchRow(w, {
          splits: [
            { recipient: WRITER, bps: 5_000 },
            { recipient: OTHER_WRITER, bps: 5_000 },
          ],
        }),
    ],
    [
      'reset',
      async () => {
        vi.stubEnv('CHAIN_EPOCH', 'another-epoch')
      },
    ],
    [
      'reset',
      async () => {
        const other = StrKey.encodeContract(Buffer.alloc(32, 99))
        vi.stubEnv('TAB_CONTRACT_ID', other)
      },
    ],
    [
      'account',
      (w, r) =>
        w.t.run((ctx) =>
          ctx.db.patch(r.id, {
            stellarAddress: OTHER_WRITER,
            stellarAddressVerifiedAt: Date.now(),
            stellarAddressVerifiedNetwork: PASSPHRASE,
          })
        ),
    ],
    [
      'account',
      (w, r) =>
        w.t.run((ctx) =>
          ctx.db.insert('authAccounts', {
            userId: r.id,
            provider: 'password',
            providerAccountId: 'newcomer@example.test',
          })
        ),
    ],
    [
      'other',
      async () => {
        vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      },
    ],
  ]

  it.each(ends)(
    '%s: the signature is gone, the reader is told, and nothing is ever sent',
    async (reason, change) => {
      const { w, r } = await highWorld()
      const s = await saved(w, r)
      expect((await rowOf(w, s.requestId)).signature).toBeDefined()
      vi.advanceTimersByTime(DAY)
      await change(w, r, s)
      await feesLow(w)
      await pass(w)
      const row = await rowOf(w, s.requestId)
      expect(row).toMatchObject({ status: 'ended', reason })
      expect(row.signature).toBeUndefined()
      await nothingSent(w)
      expect(net.deployTries).toBe(0)
      // A run that had already started finds nothing to do either.
      await w.t.action(internal.practice.sendSaved, { tipId: row._id })
      await nothingSent(w)
      expect(net.deployTries).toBe(0)
      const reader =
        reason === 'signed-out' ? await otherSession(w, r) : r.sessionId
      // Who dropped it was told by the answer: no page says it again.
      if (reason !== 'dropped') {
        expect(await mine(w, r, reader)).toMatchObject({
          state: 'ended',
          reason,
        })
        await as(w, r, reader).mutation(api.savedTips.seen, {
          requestId: s.requestId,
        })
      }
      // From then on their first tip can start again, unless the account may
      // have none, or the switch is off.
      expect(await mine(w, r, reader)).toEqual(
        reason === 'account' || reason === 'other' ? null : again(r)
      )
    }
  )

  it('a new cover or summary ends nothing: the text is what was tipped', async () => {
    const { w, r } = await highWorld()
    await saved(w, r)
    await patchArticle(w, { excerpt: 'In short.', coverImage: 'cover.png' })
    await feesLow(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
  })

  it('a paused Tab or an article being registered again ends nothing: it waits', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const pauseTab = (tab: boolean) =>
      w.t.run(async (ctx) => {
        const config = (await ctx.db.query('chainConfig').first())!
        await ctx.db.patch(config._id, { paused: { core: false, tab } })
      })
    const waitsFor = async (why: string) => {
      vi.advanceTimersByTime(RETRY_MAX_MS)
      await checks(w)
      await pass(w)
      const row = await rowOf(w, s.requestId)
      expect(row).toMatchObject({ status: 'saved', lastWait: why })
      await nothingSent(w)
      expect(net.deployTries).toBe(0)
    }
    await feesLow(w)
    await patchRow(w, { status: 'SUBMITTED' })
    await waitsFor('article')
    await patchRow(w, { status: 'REGISTERED' })
    await pauseTab(true)
    await waitsFor('tab')
    await pauseTab(false)
    vi.advanceTimersByTime(RETRY_MAX_MS)
    await checks(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
  })
})

describe('the reader’s session', () => {
  const signOut = (w: World, r: Reader, sessionId = r.sessionId) =>
    as(w, r, sessionId).mutation(internal.auth.store, {
      args: { type: 'signOut' },
    })
  /** The passkey used again in the browser of `from` (null: signed out). */
  const usePasskey = async (
    w: World,
    r: Reader,
    from: Id<'authSessions'> | null
  ) => {
    vi.advanceTimersByTime(1_000)
    const rowId = await w.t.run(
      async (ctx) =>
        (await ctx.db.query('passkeyCredentials').collect()).find(
          (x) => x.userId === r.id
        )!._id
    )
    const caller = from ? as(w, r, from) : w.t
    return (
      await caller.mutation(internal.passkeys.recordSignIn, {
        rowId,
        counter: 0,
        backedUp: true,
        nonce: `nonce-${++presses}`,
        origin: 'http://localhost',
        rpId: 'localhost',
        expiresAt: Date.now() + MINUTE,
      })
    ).sessionId
  }

  it('signing out ends it, and signing in again within minutes does not bring it back', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await signOut(w, r)
    // Before any pass has run: the new session finds it ended.
    const back = await usePasskey(w, r, null)
    expect(await mine(w, r, back)).toMatchObject({
      state: 'ended',
      reason: 'signed-out',
      here: false,
    })
    await feesLow(w)
    await pass(w)
    expect(await rowOf(w, s.requestId)).toMatchObject({
      status: 'ended',
      reason: 'signed-out',
      sessionId: r.sessionId,
    })
    await nothingSent(w)
  })

  it('after the sign-out the reader can save another one, and the old one stays ended', async () => {
    const { w, r } = await highWorld()
    const old = await saved(w, r)
    await signOut(w, r)
    const back = await usePasskey(w, r, null)
    await saved(w, r, { sessionId: back })
    const row = await rowOf(w, old.requestId)
    expect(row).toMatchObject({ status: 'ended', reason: 'signed-out' })
    expect(row.signature).toBeUndefined()
    await feesLow(w)
    await pass(w)
    expect((await all(w)).receipts).toHaveLength(1)
  })

  it('the passkey used again in the same browser: the tip goes on in the new session', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const next = await usePasskey(w, r, r.sessionId)
    expect(next).not.toBe(r.sessionId)
    expect((await rowOf(w, s.requestId)).sessionId).toBe(next)
    expect(await mine(w, r, next)).toMatchObject({ state: 'saved', here: true })
    await feesLow(w)
    await pass(w)
    expect((await mine(w, r, next))?.state).toBe('sent')
  })

  it('another passkey, another account and another browser take nothing over', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    // Another account in this browser: this reader is signed out by it.
    const other = await newcomer(w)
    await usePasskey(w, other, null)
    expect((await rowOf(w, s.requestId)).sessionId).toBe(r.sessionId)
    const taken = await as(w, r)
      .mutation(internal.passkeys.recordSignIn, {
        rowId: await w.t.run(
          async (ctx) =>
            (await ctx.db.query('passkeyCredentials').collect()).find(
              (x) => x.userId === other.id
            )!._id
        ),
        counter: 0,
        backedUp: true,
        nonce: 'other-account',
        origin: 'http://localhost',
        rpId: 'localhost',
        expiresAt: Date.now() + MINUTE,
      })
      .then((x) => x.sessionId)
    const row = await rowOf(w, s.requestId)
    expect(row.sessionId).toBe(r.sessionId)
    expect(row.sessionId).not.toBe(taken)
    expect(await mine(w, r, await usePasskey(w, r, null))).toMatchObject({
      state: 'ended',
      reason: 'signed-out',
    })
  })

  it('the same reader on a second phone: the tip stays with the first, and is still sent', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const phoneB = await usePasskey(w, r, null)
    expect((await rowOf(w, s.requestId)).sessionId).toBe(r.sessionId)
    expect(await mine(w, r, phoneB)).toMatchObject({
      state: 'saved',
      here: false,
    })
    expect(await errorCode(save(w, r, { sessionId: phoneB }))).toBe(
      'SAVED_TIP_LIVE'
    )
    await feesLow(w)
    await pass(w)
    expect((await mine(w, r, phoneB))?.state).toBe('sent')
  })

  it('a passkey replaced in the account ends it, in the same browser too', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await w.t.run(async (ctx) => {
      const row = (await ctx.db.query('passkeyCredentials').collect()).find(
        (x) => x.userId === r.id
      )!
      await ctx.db.patch(row._id, { credentialId: 'another-passkey' })
      const login = (await ctx.db.query('authAccounts').collect()).find(
        (x) => x.userId === r.id
      )!
      await ctx.db.patch(login._id, { providerAccountId: 'another-passkey' })
    })
    await usePasskey(w, r, r.sessionId)
    expect((await rowOf(w, s.requestId)).sessionId).toBe(r.sessionId)
    await feesLow(w)
    await pass(w)
    expect((await rowOf(w, s.requestId)).status).toBe('ended')
    await nothingSent(w)
  })

  it('quick tips turned off for it from another device: it ends as stopped', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const phoneB = await usePasskey(w, r, null)
    const { endOtherUses } = await import('../../convex/lib/passkey/stopOthers')
    await w.t.run((ctx) =>
      endOtherUses(ctx, { userId: r.id, sessionId: phoneB })
    )
    expect(await mine(w, r)).toMatchObject({
      state: 'ended',
      reason: 'stopped',
    })
    // And the passkey used again there does not bring it back.
    const again = await usePasskey(w, r, r.sessionId)
    expect(await mine(w, r, again)).toMatchObject({ state: 'ended' })
    await feesLow(w)
    await pass(w)
    expect((await rowOf(w, s.requestId)).status).toBe('ended')
    await nothingSent(w)
  })
})

describe('taking it back while it is being sent', () => {
  const drop = (w: World, r: Reader, s: TipToSave) =>
    as(w, r).mutation(api.savedTips.drop, { requestId: s.requestId })

  it('before the gift is signed: no gift, and the day gets its money back', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.onSimulated = async () => {
      const reserved = (await all(w)).grants.some((g) => g.status === 'pending')
      if (reserved) await drop(w, r, s)
    }
    await pass(w)
    await nothingSent(w)
    const rows = await all(w)
    expect(rows.saved[0]).toMatchObject({ status: 'ended', reason: 'dropped' })
    expect(rows.grants).toMatchObject([{ status: 'failed' }])
    expect(rows.days[0]).toMatchObject({ givenStroops: '0', savedStroops: '0' })
    // The account that was made and got nothing starts as any other.
    expect((await offerFor(w, r)).mode).toBe('grant')
  })

  it('after the gift is sent: the practice money stays, the tip does not go', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.afterSend = async () => {
      expect(await drop(w, r, s)).toEqual({
        state: 'ended',
        reason: 'dropped',
      })
    }
    await pass(w)
    await settle(w, 2 * MINUTE)
    await w.t.action(internal.chain.indexer.pollEvents, {})
    const rows = await all(w)
    expect(sentGifts).toHaveLength(1)
    expect([rows.tips, rows.receipts]).toEqual([[], []])
    expect(rows.cents).toMatchObject([{ grantedCents: 500, spentCents: 0 }])
    // The money is there: no start is offered, their next tip is their first
    // one, chosen by them.
    expect(await mine(w, r)).toBeNull()
    const prepared = await as(w, r).mutation(api.tabs.prepareTip, {
      requestId: 'own-choice',
      articleId: w.otherArticleId,
      keyId: 0,
      amountCents: 50,
    })
    expect(prepared.receipt.seq).toBe(1)
  })

  it('once it is sent: the answer says sent, and it stays sent', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    await pass(w)
    const sentAt = (await rowOf(w, s.requestId)).sentAt
    expect(sentAt).toEqual(expect.any(Number))
    expect(await drop(w, r, s)).toEqual({ state: 'sent', sentAt })
    expect((await all(w)).receipts).toHaveLength(1)
    // Not read yet: what was sent is still said, once.
    expect(await mine(w, r)).toMatchObject({ state: 'sent', sentAt })
  })

  it('at the same moment as the acceptance: one of the two, never both', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.indexes = false
    await pass(w, 3 * MINUTE)
    net.indexes = true
    await w.t.action(internal.chain.indexer.pollEvents, {})
    await checks(w)
    const tipId = (await rowOf(w, s.requestId))._id
    const [accepted, dropped] = await Promise.all([
      w.t.mutation(internal.savedTips.accept, { tipId }),
      drop(w, r, s),
    ])
    expect(accepted.status).toBe(dropped.state)
    expect((await all(w)).receipts).toHaveLength(
      dropped.state === 'sent' ? 1 : 0
    )
  })

  it('an ordinary tip cannot take its place while its gift is on its way', async () => {
    const { w, r } = await highWorld()
    await saved(w, r)
    await feesLow(w)
    net.indexes = false
    await pass(w, 3 * MINUTE)
    net.indexes = true
    await w.t.action(internal.chain.indexer.pollEvents, {})
    await checks(w)
    expect(
      await errorCode(
        as(w, r).mutation(api.tabs.prepareTip, {
          requestId: 'another',
          articleId: w.otherArticleId,
          keyId: 0,
          amountCents: 50,
        })
      )
    ).toBe('TAB_FIRST_TIP_HELD')
  })

  it('no other first gift while it waits: the reader is told that it is saved', async () => {
    const { w, r } = await highWorld()
    await saved(w, r)
    await feesLow(w)
    expect((await offerFor(w)).mode).toBe('grant')
    expect((await offerFor(w, r)).mode).toBe('none')
    expect(
      await errorCode(
        as(w, r).action(api.practice.grantFirst, {
          devicePublicKey: r.device,
          extractable: false,
        })
      )
    ).toBe('PRACTICE_TIP_SAVED')
    expect(sentGifts).toEqual([])
  })
})

describe('the start, offered again after a tip that was not sent', () => {
  const drop = (w: World, r: Reader, s: TipToSave) =>
    as(w, r).mutation(api.savedTips.drop, { requestId: s.requestId })

  it('while the offer for this reader is one, whichever it is, and as it changes', async () => {
    const { w, r } = await highWorld()
    // Nothing was saved yet: nothing to start again.
    expect(await mine(w, r)).toBeNull()
    const s = await saved(w, r)
    await drop(w, r, s)
    expect((await offerFor(w, r)).mode).toBe('save')
    expect(await mine(w, r)).toEqual(again(r))
    // On another browser of theirs too, and to nobody else.
    expect(await mine(w, r, await otherSession(w, r))).toEqual(again(r))
    expect(await mine(w, await newcomer(w))).toBeNull()
    await feesLow(w)
    expect((await offerFor(w, r)).mode).toBe('grant')
    expect(await mine(w, r)).toEqual(again(r))
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', '')
    expect((await offerFor(w, r)).mode).toBe('none')
    expect(await mine(w, r)).toBeNull()
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
    expect(await mine(w, r)).toEqual(again(r))
    vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
    expect((await offerFor(w, r)).mode).toBe('grant')
    expect(await mine(w, r)).toBeNull()
  })

  it('not while another tip is being signed, waits or was sent', async () => {
    const { w, r } = await highWorld()
    await drop(w, r, await saved(w, r))
    const next = await save(w, r)
    expect(await mine(w, r)).toBeNull()
    await sign(w, r, next)
    expect(await mine(w, r)).toMatchObject({
      state: 'saved',
      requestId: next.requestId,
    })
    await feesLow(w)
    await pass(w)
    await as(w, r).mutation(api.savedTips.seen, { requestId: next.requestId })
    expect(await mine(w, r)).toBeNull()
  })

  it('for a tip that was never signed, once its minutes are over', async () => {
    const { w, r } = await highWorld()
    await save(w, r)
    expect(await mine(w, r)).toBeNull()
    vi.advanceTimersByTime(UNSIGNED_LIFE_MS)
    await checks(w)
    expect(await mine(w, r)).toEqual(again(r))
  })

  it('not from the moment a gift is reserved until it is known to have failed', async () => {
    const { w, r } = await highWorld()
    await drop(w, r, await saved(w, r))
    const grant = await w.t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: r.id,
        reader: r.address,
        kind: 'session',
        amount: GIFT.toString(),
        cents: 500,
        devicePublicKey: r.device,
        expectedEvent: 'session_granted',
        day: '2026-12-01',
        status: 'pending',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    for (const [status, expected] of [
      ['pending', null],
      ['sent', null],
      ['failed', again(r)],
    ] as const) {
      await w.t.run((ctx) => ctx.db.patch(grant, { status }))
      expect(await mine(w, r)).toEqual(expected)
    }
  })

  it('never for an account that has practice money, a tip or a wallet', async () => {
    const { w, r } = await highWorld()
    await drop(w, r, await saved(w, r))
    expect(await mine(w, r)).toEqual(again(r))
    const row = () =>
      w.t.run(
        async (ctx) =>
          (await ctx.db.query('passkeyCredentials').collect()).find(
            (x) => x.userId === r.id
          )!
      )
    const { account, _id } = await row()
    await w.t.run((ctx) =>
      ctx.db.patch(_id, { account: { ...account!, stage: 'conflict' } })
    )
    expect(await mine(w, r)).toBeNull()
    await w.t.run((ctx) => ctx.db.patch(_id, { account }))
    expect(await mine(w, r)).toEqual(again(r))
    // An account the Tab knows already.
    const tab = await w.t.run((ctx) =>
      ctx.db.insert('tabAccounts', {
        userId: r.id,
        readerAddress: r.address,
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: TAB,
        status: 'OPEN',
        confirmedBalance: '0',
        outstanding: '0',
        acceptedToday: '0',
        acceptedDay: new Date(Date.now()).toISOString().slice(0, 10),
        settledSinceBalance: [],
        pendingKeys: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    expect(await mine(w, r)).toBeNull()
    await w.t.run((ctx) => ctx.db.delete(tab))
    expect(await mine(w, r)).toEqual(again(r))
    await w.t.run((ctx) =>
      ctx.db.patch(r.id, {
        stellarAddress: OTHER_WRITER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )
    expect(await mine(w, r)).toBeNull()
  })
})

describe('the page’s own part, against these functions', () => {
  /** Runs `work` while the test's clock goes on: the browser's store and its
   * key answer on timers. */
  async function during<V>(work: Promise<V>): Promise<V> {
    let over = false
    const end = work.finally(() => {
      over = true
    })
    end.catch(() => {})
    while (!over) await moment()
    return end
  }

  /** A browser of this reader with its own store and key. */
  async function browser(w: World, r: Reader) {
    // The build this browser runs.
    vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
    const db = freshDb()
    const keys = createSessionKeyStore(db)
    const ledger = createLocalLedger(db)
    const scope = { tabContractId: TAB, readerAddress: r.address }
    const key = await during(keys.generate(scope))
    await w.t.run(async (ctx) => {
      const row = (await ctx.db.query('chainArticles').first())!
      await ctx.db.patch(row._id, {
        articleKey: bytesToHex(articleId(WRITER, articleRef(w.articleId))),
      })
    })
    const calls: string[] = []
    const tip = {
      requestId: nextPress(),
      articleId: w.articleId as string,
      amountCents: 100,
      highlight: HIGHLIGHT,
    }
    const deps: SavedTipDeps = {
      save: ({ tip: asked, ...args }) => {
        calls.push('save')
        return as(w, r).mutation(api.savedTips.save, {
          ...args,
          ...asked,
          articleId: asked.articleId as Id<'articles'>,
        })
      },
      sign: (args) => {
        calls.push('sign')
        return as(w, r).mutation(api.savedTips.sign, args)
      },
      drop: (args) => {
        calls.push('drop')
        return as(w, r).mutation(api.savedTips.drop, args)
      },
      scope: Promise.resolve(scope),
      networkPassphrase: PASSPHRASE,
      keys,
      ledger,
    }
    const press = (over: Partial<Parameters<typeof saveFirstTip>[1]> = {}) =>
      during(
        saveFirstTip(deps, {
          tip,
          devicePublicKey: key.info.publicKey,
          extractable: false,
          priceUsd: PRICE,
          payTo: WRITER,
          mine: () => true,
          ...over,
        })
      )
    return {
      calls,
      deps,
      key: key.info.publicKey,
      keys,
      ledger,
      press,
      scope,
      tip,
    }
  }

  it('the browser’s signature is taken, and the tip it signed is the one sent', async () => {
    const { w, r } = await highWorld()
    const b = await browser(w, r)
    const answer = await b.press()
    expect(answer).toMatchObject({ ok: true })
    const row = await rowOf(w, b.tip.requestId)
    expect(answer).toEqual({ ok: true, endsAt: row.expiresAt })
    expect(row).toMatchObject({ status: 'saved', devicePublicKey: b.key })
    // Asked again, as after a lost answer: the same tip, with no signature.
    expect(await b.press()).toEqual(answer)
    expect(b.calls).toEqual(['save', 'sign', 'save'])
    await feesLow(w)
    await pass(w)
    expect(await mine(w, r)).toMatchObject({ state: 'sent' })
    expect((await all(w)).receipts).toMatchObject([
      { voucherSignature: row.signature },
    ])
    // Days later this browser's own ledger knows the receipt it signed.
    const pair = await during(b.ledger.read(b.scope, 0, WRITER))
    expect(pair?.signed).toMatchObject([
      { seq: 1, prepareId: b.tip.requestId, signature: row.signature },
    ])
    expect(await b.press()).toEqual({ ok: 'over' })
  })

  it('a tip that ended unsent does not stand in the way of the next first tip to the same writer', async () => {
    const { w, r } = await highWorld()
    const b = await browser(w, r)
    expect(await b.press()).toMatchObject({ ok: true })
    await as(w, r).mutation(api.savedTips.drop, { requestId: b.tip.requestId })
    expect(await b.press()).toEqual({ ok: 'over', ended: 'dropped' })
    // The network is cheap: an ordinary first gift and tip, with that key.
    await feesLow(w)
    expect((await offerFor(w, r)).mode).toBe('grant')
    const gift = (session = r.sessionId) =>
      during(
        as(w, r, session).action(api.practice.grantFirst, {
          devicePublicKey: b.key,
          extractable: false,
        })
      )
    // The account's fee stopped it while the network was expensive. Asked
    // for again, it is waited for at once, not refused for that fee.
    expect(await errorCode(gift())).toBe('PRACTICE_ACCOUNT_FEE')
    expect(
      await as(w, r).mutation(api.passkeyAccountStore.retryMyAccount, {})
    ).toBe(true)
    expect(await errorCode(gift())).toBe('PRACTICE_ACCOUNT_WAITING')
    await settle(w, 2 * MINUTE)
    // Open now; the passkey was last used too long ago for a gift.
    expect(await errorCode(gift())).toBe('SIGN_IN_AGAIN')
    await w.t.run(async (ctx) => {
      const row = (await ctx.db.query('passkeyCredentials').collect()).find(
        (x) => x.userId === r.id
      )!
      await ctx.db.patch(row._id, { lastUsedAt: Date.now() })
    })
    const session = await otherSession(w, r)
    await gift(session)
    await settle(w, 2 * MINUTE)
    await w.t.action(internal.chain.indexer.pollEvents, {})
    const prepared = await as(w, r, session).mutation(api.tabs.prepareTip, {
      requestId: nextPress(),
      articleId: w.articleId,
      keyId: 0,
      amountCents: 50,
      highlight: HIGHLIGHT,
    })
    expect(prepared.receipt.seq).toBe(1)
    await during(b.keys.bindKeyIds(b.scope, [{ keyId: 0, publicKey: b.key }]))
    const signed = await during(
      signTabTip(prepared, {
        keys: b.keys,
        ledger: b.ledger,
        networkPassphrase: PASSPHRASE,
        tabContractId: TAB,
        readerAddress: r.address,
      })
    )
    if (signed.kind !== 'signed') throw new Error(JSON.stringify(signed))
    const accepted = await as(w, r, session).mutation(
      api.tabs.submitTip,
      signed.submit as never
    )
    expect(accepted.status).toBe('ACCEPTED')
    expect((await all(w)).tips).toMatchObject([{ amountCents: 50 }])
  })
})

describe('the price of XLM over seven days', () => {
  it.each([
    ['half as much', PRICE / 2],
    ['five times as much', PRICE * 5],
  ])('%s: exactly the signed amount goes', async (_, price) => {
    // One reader may have 132 XLM a day: a first gift at half the price fits.
    const { w, r } = await highWorld({
      PRACTICE_READER_DAILY_STROOPS: '1320000000',
    })
    const s = await saved(w, r)
    vi.advanceTimersByTime(6 * DAY)
    await checks(w, { price })
    await feesLow(w)
    await pass(w)
    const { receipts, grants } = await all(w)
    expect(receipts).toMatchObject([{ amount: s.amount }])
    expect(BigInt(grants[0]!.amount)).toBeGreaterThanOrEqual(BigInt(s.amount))
  })

  it('so little that a first gift is over one reader’s limit: it waits, and ends after its days', async () => {
    const { w, r } = await highWorld({
      PRACTICE_READER_DAILY_STROOPS: '1000000000',
    })
    const s = await saved(w, r)
    vi.advanceTimersByTime(6 * DAY)
    await checks(w, { price: PRICE / 2 })
    await feesLow(w)
    await pass(w)
    expect((await rowOf(w, s.requestId)).status).toBe('saved')
    await nothingSent(w)
    // No account is paid for either: the gift could not follow.
    expect(net.deployTries).toBe(0)
    vi.advanceTimersByTime(DAY)
    await checks(w)
    await pass(w)
    expect(await mine(w, r)).toMatchObject({
      state: 'ended',
      reason: 'expired',
    })
    await nothingSent(w)
  })

  it('so much more that the gift no longer covers the tip: it ends, nothing is spent', async () => {
    const { w, r } = await highWorld()
    await saved(w, r)
    vi.advanceTimersByTime(6 * DAY)
    await checks(w, { price: PRICE * 6.5 })
    await feesLow(w)
    await pass(w)
    expect(await mine(w, r)).toMatchObject({ state: 'ended', reason: 'price' })
    await nothingSent(w)
    expect(net.deployTries).toBe(0)
  })
})

describe('the money kept for saved tips and for everyone else', () => {
  const day = () => new Date(Date.now()).toISOString().slice(0, 10)
  const givenToday = (w: World, o: Record<string, string>) =>
    w.t.run(async (ctx) => {
      const row = (await ctx.db.query('practiceDays').collect()).find(
        (x) => x.day === day()
      )
      const doc = { givenStroops: '0', ...o }
      if (row) await ctx.db.patch(row._id, doc)
      else await ctx.db.insert('practiceDays', { day: day(), ...doc })
    })
  const kept = (w: World, daily: bigint) =>
    w.t.run(async (ctx) => ({
      money: await moneyKeptForSaved(ctx, {
        daily,
        gift: GIFT,
        day: day(),
        now: Date.now(),
      }),
      fees: await feesKeptForSaved(ctx, {
        feeBudget: BigInt(750_005_000),
        day: day(),
        now: Date.now(),
      }),
    }))

  it('saved tips use at most half of the day, and the rest of the queue goes the next day', async () => {
    // A day that has four gifts: two for saved tips.
    const daily = (GIFT * BigInt(4)).toString()
    const { w } = await highWorld({ PRACTICE_DAILY_BUDGET_STROOPS: daily })
    const people = [await newcomer(w), await newcomer(w), await newcomer(w)]
    for (const p of people) await saved(w, p)
    await feesLow(w)
    await pass(w, 2 * MINUTE)
    await pass(w, 2 * MINUTE)
    expect((await all(w)).receipts).toHaveLength(2)
    vi.advanceTimersByTime(DAY)
    await checks(w)
    await pass(w, 2 * MINUTE)
    expect((await all(w)).receipts).toHaveLength(3)
  })

  it('a day given out to others in the morning still has the saved tips’ half', async () => {
    const daily = GIFT * BigInt(4)
    const { w, r } = await highWorld({
      PRACTICE_DAILY_BUDGET_STROOPS: daily.toString(),
    })
    await saved(w, r)
    await feesLow(w)
    const other = await newcomer(w)
    await accountMade(w, other)
    // Three gifts are given to others; one waiting tip keeps the fourth.
    await givenToday(w, { givenStroops: (GIFT * BigInt(3)).toString() })
    expect(await kept(w, daily)).toEqual({
      money: GIFT,
      fees: GRANT_FEE_COMMIT,
    })
    expect((await offerFor(w)).mode).toBe('none')
    expect(
      await errorCode(
        as(w, other).action(api.practice.grantFirst, {
          devicePublicKey: other.device,
          extractable: false,
        })
      )
    ).toBe('PRACTICE_BUSY')
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
  })

  it('what the queue does not need is everyone’s: nothing is kept with no tip waiting', async () => {
    const { w, r } = await highWorld()
    const daily = BigInt('26400000000')
    expect(await kept(w, daily)).toEqual({ money: BigInt(0), fees: BigInt(0) })
    const s = await saved(w, r)
    expect(await kept(w, daily)).toEqual({
      money: GIFT,
      fees: GRANT_FEE_COMMIT,
    })
    await as(w, r).mutation(api.savedTips.drop, { requestId: s.requestId })
    expect(await kept(w, daily)).toEqual({ money: BigInt(0), fees: BigInt(0) })
    vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
    expect(await kept(w, daily)).toEqual({ money: BigInt(0), fees: BigInt(0) })
  })

  it('never keeps more than the half, whatever waits, and never rounds a gift away', async () => {
    const { w } = await highWorld()
    for (let i = 0; i < 4; i++) await saved(w, await newcomer(w))
    const half = async (daily: bigint) => (await kept(w, daily)).money
    expect(await half(GIFT * BigInt(100))).toBe(GIFT * BigInt(4))
    expect(await half(GIFT * BigInt(5))).toBe((GIFT * BigInt(5)) / BigInt(2))
    // A day with less than two gifts still has one for the queue.
    expect(await half(GIFT + BigInt(1))).toBe(GIFT)
    // What they had today counts.
    await givenToday(w, {
      givenStroops: GIFT.toString(),
      savedStroops: GIFT.toString(),
    })
    expect(await half(GIFT * BigInt(4))).toBe(GIFT)
  })

  it('the queue is as long as two days’ share, the fees, and half of what the treasury can pay', () => {
    const cfg = {
      dailyBudgetStroops: BigInt('26400000000'),
      dailyFeeBudgetStroops: BigInt(750_005_000),
      totalBudgetStroops: BigInt('900000000000'),
      readerDailyStroops: BigInt(1_000_000_000),
    }
    const grantLimits = {
      dailyCap: '26400000000',
      readerCap: '3300000000',
      keyCap: '3300000000',
    }
    const limit = (spendable: string | undefined, over = {}) =>
      queueLimit({ ...cfg, ...over }, GIFT, { spendable, grantLimits })
    // Plenty in the treasury: half of the day's fees decide, for two days.
    const fees = (stroops: number) =>
      limit('900000000000', { dailyFeeBudgetStroops: BigInt(stroops) })
    expect(fees(750_005_000)).toBe(2 * 25)
    expect(fees(750_000_000)).toBe(2 * 24)
    // 2,000 XLM above the floor: half of it, by gift and fee.
    expect(limit('20000000000')).toBe(18)
    expect(limit('0')).toBe(0)
    expect(limit(undefined)).toBe(0)
    expect(limit('900000000000', { dailyBudgetStroops: GIFT })).toBe(2)
    // The Tab's own daily limit counts when it is the smaller one.
    expect(
      queueLimit(cfg, GIFT, {
        spendable: '900000000000',
        grantLimits: {
          ...grantLimits,
          dailyCap: (GIFT * BigInt(4)).toString(),
        },
      })
    ).toBe(4)
  })

  it('a full queue saves nothing more, and says so in the offer', async () => {
    const daily = (GIFT * BigInt(2)).toString()
    const { w } = await highWorld({ PRACTICE_DAILY_BUDGET_STROOPS: daily })
    await saved(w, await newcomer(w))
    // One that is being signed counts too.
    await save(w, await newcomer(w))
    expect((await offerFor(w)).mode).toBe('none')
    expect(await errorCode(save(w, await newcomer(w)))).toBe('SAVED_TIP_CLOSED')
  })

  it('one connection saves a quarter of the queue a day, and keeps no trace on the tip', async () => {
    const secret = 'a test secret for the caller gate'
    const daily = (GIFT * BigInt(8)).toString()
    const { w } = await highWorld({
      PRACTICE_DAILY_BUDGET_STROOPS: daily,
      PASSKEY_GATE_SECRET: secret,
      CONVEX_CLOUD_URL: 'https://example.convex.cloud',
    })
    const gate = async (who: string) =>
      signGate(
        secret,
        await callerKey(secret, who),
        Date.now(),
        'practice-first'
      )
    // Two days of four gifts: a queue of eight, two for one connection.
    for (let i = 0; i < 2; i++)
      await save(w, await newcomer(w), { gate: await gate('one') })
    expect(
      await errorCode(save(w, await newcomer(w), { gate: await gate('one') }))
    ).toBe('SAVED_TIP_LIMIT')
    await save(w, await newcomer(w), { gate: await gate('two') })
    expect(await errorCode(save(w, await newcomer(w)))).toBe('SAVED_TIP_CLOSED')
    const caller = await callerKey(secret, 'one')
    expect(JSON.stringify((await all(w)).saved)).not.toContain(caller)
  })

  it('no cap moved: a first gift may still cost what it could before', () => {
    expect(GRANT_FEE_CAP).toBe(BigInt(15_000_000))
  })
})
