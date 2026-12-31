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
import { testReader } from './fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Doc, Id, TableNames } from '../../convex/_generated/dataModel'

type Args = import('@stellar/stellar-sdk').xdr.ScVal[]

/** The network these tests stand on, and what was done on it. */
const net = vi.hoisted(() => ({
  /** What a first gift, and a new account, cost now (stroops). */
  giftFee: 1_300_000,
  deployFee: 900_000,
  /** The balance the practice treasury has. */
  balance: '',
  /** What the sponsor has: it pays for each new account. */
  sponsorBalance: BigInt(0),
  /** The Tab's own daily limit. */
  dailyCap: '',
  readerCap: '',
  keyCap: '',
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
    this.sponsorBalance = BigInt('30000000000')
    this.dailyCap = '26400000000'
    this.readerCap = '3300000000'
    this.keyCap = '3300000000'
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
    if (net.deployTries > 50) throw new Error('An account tried without end')
    const target = (await ctx.runMutation(
      internal.passkeyAccountStore.claimDeploy,
      { rowId }
    )) as { contractId: string; attempts: number } | null
    if (!target) return
    const poor = net.sponsorBalance < BigInt(1_000_000_000)
    const over = net.deployFee > 1_500_000
    if (!over && !poor) {
      net.sponsorBalance -= BigInt(net.deployFee)
      net.accounts.push(target.contractId)
      net.onDeployed?.()
    }
    await ctx.runMutation(internal.passkeyAccountStore.finishDeploy, {
      rowId,
      contractId: target.contractId,
      attempt: target.attempts,
      outcome:
        over || poor
          ? {
              kind: 'failed',
              error: poor ? 'SPONSOR_LOW_BALANCE' : 'SPONSOR_FEE_OVER_CAP',
              retry: true,
            }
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
    async getAccountEntry(id: string) {
      const sponsor = id === process.env.SPONSOR_PUBLIC_KEY
      return { balance: sponsor ? String(net.sponsorBalance) : net.balance }
    }
    async getLedgerEntries() {
      return { entries: [{}], latestLedger: LEDGER }
    }
    async getHealth() {
      return { status: 'healthy', latestLedger: LEDGER }
    }
    async simulateTransaction(tx: { operations: { func?: unknown }[] }) {
      const { name, args } = callOf(tx)
      const map = (o: Record<string, bigint | string>) =>
        m.xdr.ScVal.scvMap(
          Object.entries(o).map(
            ([k, v]) =>
              new m.xdr.ScMapEntry({
                key: m.xdr.ScVal.scvSymbol(k),
                val: m.nativeToScVal(v, {
                  type: typeof v === 'string' ? 'address' : 'i128',
                }),
              })
          )
        )
      const retval =
        name === 'grant_limits'
          ? map({
              daily_cap: BigInt(net.dailyCap),
              key_cap: BigInt(net.keyCap),
              reader_cap: BigInt(net.readerCap),
            })
          : name === 'config'
            ? map({
                min_deposit: BigInt(10_000_000),
                token: process.env.TOKEN_CONTRACT_ID!,
              })
            : name === 'has_role' || name === 'grant_session'
              ? m.nativeToScVal(0, { type: 'u32' })
              : m.xdr.ScVal.scvVoid()
      if (name === 'grant_session') {
        net.probes.push(m.Address.fromScVal(args[1]!).toString())
        await net.onSimulated?.()
      }
      const fee =
        name === 'grant_session'
          ? net.giftFee
          : name === 'other'
            ? net.deployFee
            : 100_000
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
  LAST_START_MS,
  RETRY_MAX_MS,
  RETRY_MS,
  RUN_MS,
  SAVED_LIFE_MS,
  SAVES_PER_DAY,
  UNSIGNED_LIFE_MS,
  retryDelayMs,
} from '../../convex/lib/chain/savedTip'
import { START_TEXT, renewRevisions } from '../../convex/lib/chain/tipRevision'
import { readerEnded, savedTipToMove } from '../../convex/lib/chain/savedReader'
import { SETTLE_REQUEST_LEASE } from '../../convex/lib/chain/settleSchedule'
import {
  CHECK_APART_MS,
  firstTipWay,
  nextFeeWait,
} from '../../convex/lib/feeWait'
import { WAY_GRACE_MS, savedOffer } from '../../convex/lib/savedOffer'
import {
  moneyKeptForSaved,
  feesKeptForSaved,
  queueLimit,
  saveRoom,
  savedGiftHasRoom,
  savedShareAllows,
} from '../../convex/lib/savedShare'
import {
  GRANT_FEE_CAP,
  GRANT_FEE_COMMIT,
  practiceConfig,
} from '../../convex/lib/practiceConfig'
import { tokensFor } from '../../convex/lib/practiceTokens'
import { commitStroops } from '../../convex/lib/sponsor/policy'
import {
  MOST_OF_ONE_PRESS,
  applyPairSettlement,
  centsToStroops,
  prepareTabTip,
} from '../../convex/lib/chain/tabLedger'
import {
  DEPLOY_LEASE_MS,
  RETRY_LOST_MS,
} from '../../convex/passkeyAccountStore'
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
import {
  firstPress,
  savePress,
  underNumber,
} from '../../components/newcomer/firstPress'
import { crossed, type OtherTips } from '../../lib/payments/crossedPress'
import { leftOfFirst, leftTips } from '../../lib/payments/leftTips'
import { createPressRule } from '../../lib/payments/pressRule'
import { tipNumber } from '../../lib/payments/tipNumber'
import { savedWords } from '../../shell/savedTipWords'
import { addMoneyWay, dockAddMoney } from '../../lib/pocket/addMoneyWay'
import { balanceViewOf } from '../../lib/payments/views'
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
  ev,
  i128,
  ingest,
  modules,
  tabEvent,
  toSign,
  u32,
  withTabEnv,
  type ScEntry,
  type T,
} from './tab-kit'
import { pageOf } from './fixtures/pageCaller'
import { notTheCaller, wholeStore } from './fixtures/wholeStore'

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
/** 66 XLM: a first gift is over it once XLM is 22 percent cheaper. */
const LIMIT = '660000000'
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
async function world(
  over: Record<string, string> = {},
  transactionLimits = false
): Promise<World> {
  net.reset()
  sentGifts.length = 0
  const [treasury, sponsor] = [71, 72].map((n) =>
    Keypair.fromRawEd25519Seed(Buffer.from(new Uint8Array(32).fill(n)))
  ) as [Keypair, Keypair]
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
    SPONSOR_PUBLIC_KEY: sponsor.publicKey(),
    SPONSOR_SECRET: sponsor.secret(),
    SPONSOR_ACCOUNT_WASM_HASH: '44'.repeat(32),
    SPONSOR_ACCOUNT_VERIFIER: TAB,
    ...over,
  }))
    vi.stubEnv(k, v)
  const t = convexTest({ schema, modules, transactionLimits })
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
  pageOf(w.t, `${r.id}|${sessionId}`)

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
  await w.t.action(internal.sponsor.checkReadiness, {})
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
async function highWorld(
  over: Record<string, string> = {},
  transactionLimits = false
) {
  const w = await world(over, transactionLimits)
  await feesHigh(w)
  return { w, r: await newcomer(w) }
}

/** As the page makes it: a press's request id is a random UUID. */
const nextPress = () => crypto.randomUUID()
/** A text that a page may have before that UUID, with a hyphen: the one of a
 * renewal that this database never had. */
const LATER = 'k3v9q0c7x2m8b1zt'

type SaveOptions = {
  requestId?: string
  articleId?: Id<'articles'>
  cents?: number
  device?: string
  extractable?: boolean
  highlight?: typeof HIGHLIGHT
  gate?: { caller: string; at: number; mac: string }
  sessionId?: Id<'authSessions'>
  pressId?: string
  /** The first press of the tip that the press goes on with. */
  first?: string
  replaces?: string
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
    ...(o.pressId ? { pressId: o.pressId } : {}),
    ...(o.first ? { firstPressId: o.first } : {}),
    ...(o.replaces === undefined ? {} : { replacesRequestId: o.replaces }),
  })

/** The page's signature over exactly the receipt it was given. */
function signatureOf(
  s: Pick<
    TipToSave,
    | 'tabContractId'
    | 'readerAddress'
    | 'writer'
    | 'keyId'
    | 'receipt'
    | 'leafHashes'
  >,
  key: Pick<Reader, 'seed' | 'device'>
) {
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
const offerFor = (w: World, r?: Reader, sessionId?: Id<'authSessions'>) =>
  (r ? as(w, r, sessionId) : w.t).query(api.practiceOffer.offer, {})

/** The real clock, from before a test stands its own in its place. */
const realTimeout = globalThis.setTimeout

/** Half a second passes, and what is under way outside the test's clock (a
 * hash of an article) gets its turn. */
async function moment() {
  await vi.advanceTimersByTimeAsync(500)
  await new Promise((done) => realTimeout(done, 0))
}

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

  it.each([
    ['true', { savesTips: true }],
    ['', {}],
  ])(
    'the fee rises after the offer, with the switch "%s": the refused gift says whether a tip can be saved',
    async (on, told) => {
      const w = await world({ FIRST_TIP_SAVED_ENABLED: on })
      await checks(w)
      const refused = async (r: Reader) => {
        expect(await offerFor(w, r)).toEqual({ mode: 'grant', giftCents: 500 })
        const gift = as(w, r).action(api.practice.grantFirst, {
          devicePublicKey: r.device,
          extractable: false,
        })
        const error = await during(gift.catch((e: { data: unknown }) => e.data))
        return typeof error === 'string' ? JSON.parse(error) : error
      }
      const message = expect.any(String)
      // The account's own fee stopped it.
      expect(await refused(await newcomer(w))).toEqual({
        code: 'PRACTICE_ACCOUNT_FEE',
        message,
        ...told,
      })
      // The account is there, and the gift's fee is over its cap by now.
      const r = await newcomer(w)
      await accountMade(w, r)
      net.giftFee = HIGH
      expect(await refused(r)).toEqual({
        code: 'SPONSOR_FEE_OVER_CAP',
        message,
        ...told,
      })
      await nothingSent(w)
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

  it('on a text Quilltip put up itself, Quilltip is who is paid, to the end', async () => {
    const { w, r } = await highWorld()
    const other = await newcomer(w)
    await w.t.run((ctx) =>
      ctx.db.insert('articleCredits', {
        kind: 'library',
        author: 'Joseph Conrad',
        work: 'Landfalls and Departures',
        book: 'The Mirror of the Sea',
        year: 1906,
        shortened: true,
        sourceName: 'Wikisource',
        sourceUrl: 'https://en.wikisource.org/wiki/The_Mirror_of_the_Sea',
        articleId: w.articleId,
      })
    )
    const credited = await saved(w, r)
    const ordinary = await saved(w, other, { articleId: w.otherArticleId })
    // The money goes where it went: only the name is another.
    expect([credited.writer, ordinary.writer]).toEqual([WRITER, WRITER])
    const told = async () => [await mine(w, r), await mine(w, other)]
    expect(await told()).toMatchObject([
      { state: 'saved', writer: 'Quilltip' },
      { state: 'saved', writer: 'A Writer' },
    ])
    expect((await rowOf(w, credited.requestId)).writerName).toBe('Quilltip')
    expect((await rowOf(w, ordinary.requestId)).writerName).toBe('A Writer')

    await feesLow(w)
    for (let i = 0; i < 2; i++) {
      await pass(w)
      vi.advanceTimersByTime(10 * MINUTE)
      await checks(w)
    }
    expect(await told()).toMatchObject([
      { state: 'sent', writer: 'Quilltip' },
      { state: 'sent', writer: 'A Writer' },
    ])
    // With the article gone, the same: from the credit, and from the row.
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.articleId, { published: false })
      await ctx.db.patch(w.otherArticleId, { published: false })
    })
    expect(await told()).toMatchObject([
      { path: null, writer: 'Quilltip' },
      { path: null, writer: 'A Writer' },
    ])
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

  it('a tip for another account than the one signed in is refused with nothing written; with its own name it is saved', async () => {
    const { w, r } = await highWorld()
    const other = await newcomer(w)
    const args = {
      devicePublicKey: r.device,
      extractable: false,
      requestId: nextPress(),
      articleId: w.articleId,
      amountCents: 100,
    }
    const store = await wholeStore(w.t)
    const probes = [...net.probes]
    for (const [what, forAccount] of notTheCaller(other.id))
      // The name is looked at first: nothing else of the tip is judged.
      for (const extractable of [false, true])
        expect([
          what,
          await errorCode(
            as(w, r).mutation(api.savedTips.save, {
              ...args,
              extractable,
              forAccount,
            })
          ),
        ]).toEqual([what, 'WRONG_ACCOUNT'])
    expect(await wholeStore(w.t)).toEqual(store)
    expect(net.probes).toEqual(probes)
    // Both readers can still save theirs, each on their own session.
    for (const reader of [r, other]) await saved(w, reader)
    expect((await all(w)).saved.map((x) => x.userId)).toEqual([r.id, other.id])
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
    // The waiting tip's id ends it: no refusal carries it.
    expect(refused.data).toEqual({
      code: 'SAVED_TIP_LIVE',
      message: 'Your first tip is saved already.',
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

  it('only under a random UUID, as the page makes them', async () => {
    const { w, r } = await highWorld()
    const id = nextPress()
    for (const requestId of [
      '',
      'press-1',
      id.toUpperCase(),
      ` ${id}`,
      `${id}\n`,
      id.replaceAll('-', ''),
      // A UUID with a time in it is no secret.
      '6fa459ea-ee8a-11eb-9a03-0242ac130003',
    ])
      expect(await errorCode(save(w, r, { requestId }))).toBe(
        'SAVED_TIP_INVALID'
      )
    expect((await all(w)).saved).toEqual([])
    expect((await save(w, r, { requestId: id })).status).toBe('unsigned')
  })

  it('under an id of this release: the present text, or this very press', async () => {
    const press = nextPress()
    for (const [requestId, pressId] of [
      [`${START_TEXT}-${nextPress()}`, press],
      [`none-${press}`, press],
    ] as const) {
      const { w, r } = await highWorld()
      const s = await saved(w, r, { requestId, pressId })
      expect(s.requestId).toBe(requestId)
      await feesLow(w)
      await pass(w)
      expect((await all(w)).tips).toMatchObject([{ requestId }])
      expect((await rowOf(w, requestId)).status).toBe('sent')
    }
  })

  it('not under an old id: the refusal brings what the next one begins with', async () => {
    const { w, r } = await highWorld()
    const press = nextPress()
    const refused = async (requestId: string, pressId?: string) =>
      expect(
        await save(w, r, { requestId, pressId }).then(
          () => 'saved',
          (error) => error.data
        )
      ).toMatchObject(
        pressId
          ? {
              code: 'TAB_OLD_ID',
              tipRevision: expect.stringMatching(/^[0-9a-z]{16}:/),
            }
          : { code: 'TAB_CONTRACT_MISMATCH', reason: 'page_old' }
      )
    await refused(`${LATER}-${nextPress()}`)
    await refused(`${LATER}-${nextPress()}`, press)
    // Without a press only the plain id of an earlier release makes a tip.
    await refused(`${START_TEXT}-${nextPress()}`)
    // `none` belongs to one press, and says which.
    await refused(`none-${press}`)
    await refused(`none-${nextPress()}`, press)
    // A page that names its press always writes a text before the UUID.
    await refused(press, press)
    // The plain UUID of an earlier release goes until the first renewal.
    await w.t.run((ctx) =>
      renewRevisions(ctx, { now: Date.now(), restored: false })
    )
    await refused(nextPress())
    await refused(`${START_TEXT}-${nextPress()}`, press)
    expect((await all(w)).saved).toEqual([])
    const present = await as(w, r).query(api.balance.tipRevision, {})
    if (!present) throw new Error('nobody is signed in')
    const requestId = `${present.revision.split(':')[0]}-${nextPress()}`
    expect((await save(w, r, { requestId, pressId: press })).status).toBe(
      'unsigned'
    )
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

  it.each([
    ['gifts are closed', 'SAVED_TIP_CLOSED'],
    ['the day’s saves are used', 'SAVED_TIP_LIMIT'],
  ])(
    'a first tip that went out is named, also when %s',
    async (why, without) => {
      const { w, r } = await highWorld()
      const others = why === 'gifts are closed' ? 0 : SAVES_PER_DAY - 1
      for (let i = 0; i < others; i++) await save(w, r)
      await saved(w, r)
      await feesLow(w)
      await pass(w)
      expect((await all(w)).receipts).toHaveLength(1)
      await feesHigh(w)
      const next = await newcomer(w)
      if (others) for (let i = 0; i < SAVES_PER_DAY; i++) await save(w, next)
      else vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
      // A reader with no first tip hears why nothing is saved now.
      expect(await errorCode(save(w, next))).toBe(without)
      const sessionId = await signedInAgain(w, r)
      const before = await wholeStore(w.t)
      expect(await errorCode(save(w, r, { sessionId }))).toBe(
        'SAVED_TIP_NOT_FIRST'
      )
      expect(await wholeStore(w.t)).toEqual(before)
    }
  )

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

/** The same with the passkey used just now, as a later save needs it. */
async function signedInAgain(w: World, r: Reader) {
  await w.t.run(async (ctx) => {
    const row = (await ctx.db.query('passkeyCredentials').collect()).find(
      (x) => x.userId === r.id
    )!
    await ctx.db.patch(row._id, { lastUsedAt: Date.now() })
  })
  return otherSession(w, r)
}

describe('new tips are held back', () => {
  beforeEach(() => vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true'))
  const over = () => vi.stubEnv('TAB_NEW_TIPS_PAUSED', '')

  it('no first tip is saved, nothing is written, and it can be once that is over', async () => {
    const { w, r } = await highWorld()
    const before = await wholeStore(w.t)
    expect(await errorCode(save(w, r))).toBe('SAVED_TIP_CLOSED')
    expect(await wholeStore(w.t)).toEqual(before)
    over()
    expect((await saved(w, r)).status).toBe('unsigned')
    expect((await mine(w, r))?.state).toBe('saved')
  })

  it('one that was begun before is answered again, signed and kept', async () => {
    over()
    const { w, r } = await highWorld()
    const s = await save(w, r)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    const same = await save(w, r, { requestId: s.requestId })
    expect(same).toMatchObject({ requestId: s.requestId, existing: true })
    expect((await sign(w, r, s)).status).toBe('saved')
    expect((await mine(w, r))?.state).toBe('saved')
  })

  /** Another press, as from a second tab, with nothing written by it. */
  const other = async (w: World, r: Reader, o: SaveOptions = {}) => {
    const before = await wholeStore(w.t)
    const code = await errorCode(save(w, r, o))
    expect(await wholeStore(w.t)).toEqual(before)
    return code
  }

  it('another press beside a tip that waits hears of that one, and it waits on', async () => {
    over()
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    expect(await other(w, r)).toBe('SAVED_TIP_LIVE')
    expect((await rowOf(w, s.requestId)).status).toBe('saved')
    await feesLow(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
    expect((await all(w)).receipts).toHaveLength(1)
  })

  it('one that an older page saved is sent after the numbers were renewed, and those still stand', async () => {
    over()
    const { w, r } = await highWorld()
    await saved(w, r)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    const renew = () =>
      w.t.mutation(internal.tabs.renewNumbers, { apply: true })
    expect(await renew()).toMatchObject({ complete: true, renewed: true })
    await feesLow(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
    expect((await all(w)).receipts).toHaveLength(1)
    const before = await wholeStore(w.t)
    expect(await renew()).toMatchObject({ complete: true, renewed: false })
    expect(await wholeStore(w.t)).toEqual(before)
  })

  it('another press beside a tip that is held for its gift hears of that one', async () => {
    over()
    const w = await world({ FIRST_TIP_HOLD_ENABLED: 'true' })
    const r = await newcomer(w)
    await as(w, r).mutation(api.firstTips.hold, {
      ...{ devicePublicKey: r.device, extractable: false },
      ...{ requestId: nextPress(), articleId: w.articleId, amountCents: 100 },
    })
    await feesHigh(w)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    expect(await other(w, r)).toBe('TAB_FIRST_TIP_HELD')
  })

  it('another press after a first tip was accepted hears that it is not the first', async () => {
    over()
    const { w, r } = await highWorld()
    await saved(w, r)
    await feesLow(w)
    await pass(w)
    expect((await all(w)).receipts).toHaveLength(1)
    await feesHigh(w)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    const sessionId = await signedInAgain(w, r)
    expect(await other(w, r, { sessionId })).toBe('SAVED_TIP_NOT_FIRST')
  })

  it('a waiting tip that the reader ended is not closed by a refused press', async () => {
    over()
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await w.t.run((ctx) => ctx.db.delete(r.sessionId))
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    const sessionId = await otherSession(w, r)
    expect(await other(w, r, { sessionId })).toBe('SAVED_TIP_CLOSED')
    // It ends by itself, unsent, and stands in the way of no later one.
    expect((await rowOf(w, s.requestId)).status).toBe('saved')
    await feesLow(w)
    await pass(w)
    expect(await rowOf(w, s.requestId)).toMatchObject({
      status: 'ended',
      reason: 'signed-out',
    })
    expect((await all(w)).receipts).toEqual([])
    await feesHigh(w)
    over()
    const later = await signedInAgain(w, r)
    expect((await saved(w, r, { sessionId: later })).status).toBe('unsigned')
  })

  it('a tip that another page has not signed yet is named while it can be, and is not dropped', async () => {
    over()
    const { w, r } = await highWorld()
    const s = await save(w, r)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    expect(await other(w, r)).toBe('SAVED_TIP_LIVE')
    expect((await sign(w, r, s)).status).toBe('saved')
    expect(await other(w, r)).toBe('SAVED_TIP_LIVE')
  })

  it('once its time is over it is named no more: it can never be sent', async () => {
    over()
    const { w, r } = await highWorld()
    const s = await save(w, r)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    const { _id } = await rowOf(w, s.requestId)
    const ends = (expiresAt: number) =>
      w.t.run((ctx) => ctx.db.patch(_id, { expiresAt }))
    await ends(Date.now() + 1_000)
    expect(await other(w, r)).toBe('SAVED_TIP_LIVE')
    await ends(Date.now())
    expect(await other(w, r)).toBe('SAVED_TIP_CLOSED')
    expect((await rowOf(w, s.requestId)).status).toBe('unsigned')
    expect((await sign(w, r, s)).status).toBe('ended')
    await feesLow(w)
    await pass(w)
    expect((await all(w)).receipts).toEqual([])
  })
})

describe('pages of an earlier release make no new tip any more', () => {
  const ended = (w: World) =>
    w.t.mutation(internal.tabs.endOldPages, { ended: true })

  it.each(['before', 'after'])(
    'one that such a page saves is kept and sent once: saved %s that',
    async (when) => {
      const { w, r } = await highWorld()
      if (when === 'after') await ended(w)
      const s = await save(w, r)
      if (when === 'before') await ended(w)
      expect((await sign(w, r, s)).status).toBe('saved')
      await feesLow(w)
      await pass(w)
      await pass(w)
      expect((await mine(w, r))?.state).toBe('sent')
      expect((await all(w)).receipts).toHaveLength(1)
    }
  )

  const renewed = (w: World) =>
    w.t.run((ctx) => renewRevisions(ctx, { now: Date.now(), restored: false }))
  /** What such a page hears, and that nothing is written by it. */
  const hears = async (w: World, ask: () => Promise<unknown>) => {
    const before = await wholeStore(w.t)
    const code = await errorCode(ask())
    expect(await wholeStore(w.t)).toEqual(before)
    return code
  }

  it.each([
    ['their tips were ended', ended],
    ['the numbers were renewed', renewed],
  ])(
    'a saved tip is named to a press for the same wish, on the article and on a line: %s',
    async (_, begins) => {
      for (const line of [null, HIGHLIGHT]) {
        const { w, r } = await highWorld()
        const s = await saved(w, r, line ? { highlight: line } : {})
        await begins(w)
        const tip = (amountCents: number, highlight: typeof line) =>
          hears(w, () =>
            as(w, r).mutation(api.tabs.prepareTip, {
              ...{ articleId: w.articleId, amountCents, highlight, keyId: 0 },
              requestId: nextPress(),
            })
          )
        expect(await tip(100, line)).toBe('TAB_FIRST_TIP_HELD')
        // For another wish nothing was charged, and nothing will be.
        expect(await tip(50, line)).toBe('TAB_CONTRACT_MISMATCH')
        expect(await tip(100, line ? null : HIGHLIGHT)).toBe(
          'TAB_CONTRACT_MISMATCH'
        )
        await as(w, r).mutation(api.savedTips.drop, { requestId: s.requestId })
        expect(await tip(100, line)).toBe('TAB_CONTRACT_MISMATCH')
      }
    }
  )

  it('a save under an old id hears first of the first tip that there is', async () => {
    const { w, r } = await highWorld()
    const s = await save(w, r)
    await renewed(w)
    const other = (o: SaveOptions = {}) => hears(w, () => save(w, r, o))
    // One that another page has not signed yet, and one that waits.
    expect(await other()).toBe('SAVED_TIP_LIVE')
    // A press that names itself hears that its id is old, as ever.
    const named = () => ({ requestId: nextPress(), pressId: nextPress() })
    expect(await other(named())).toBe('TAB_OLD_ID')
    expect((await sign(w, r, s)).status).toBe('saved')
    expect(await other()).toBe('SAVED_TIP_LIVE')
    await feesLow(w)
    await pass(w)
    expect((await all(w)).receipts).toHaveLength(1)
    await feesHigh(w)
    const sessionId = await signedInAgain(w, r)
    expect(await other({ sessionId })).toBe('SAVED_TIP_NOT_FIRST')
    expect(await other({ sessionId, ...named() })).toBe('TAB_OLD_ID')
    // Without one it hears that its page is old, also during a pause.
    for (const paused of ['', 'true']) {
      vi.stubEnv('TAB_NEW_TIPS_PAUSED', paused)
      const next = await newcomer(w)
      expect(await hears(w, () => save(w, next))).toBe('TAB_CONTRACT_MISMATCH')
    }
  })
})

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

  for (const line of [true, false])
    it(`the writer of a saved tip on ${line ? 'a line' : 'an article'}, once paid, is not told who sent it`, async () => {
      const { w, r } = await highWorld()
      const s = await saved(w, r, line ? { highlight: HIGHLIGHT } : {})
      await w.t.run((ctx) => ctx.db.patch(r.id, { name: 'Grace Hopper' }))
      await feesLow(w)
      await pass(w)
      expect((await mine(w, r))?.state).toBe('sent')
      const writer = testReader(w.t, w.writerId)
      const page = { paginationOpts: { numItems: 10, cursor: null } }
      const received = async () =>
        line
          ? [
              await writer.query(api.highlightTips.getByAuthor, {}),
              (await writer.query(api.highlightTips.listMyReceived, page)).page,
            ]
          : [
              await writer.query(api.tips.getUserReceivedTips, {}),
              (await writer.query(api.tips.listMyReceivedTips, page)).page,
            ]
      // Accepted, and not paid yet: not a received tip.
      expect(await received()).toEqual([[], []])
      await w.t.run(async (ctx) => {
        const pair = (await ctx.db.query('tabVouchers').first())!
        const paid = BigInt(s.amount)
        await applyPairSettlement(ctx, {
          voucherId: pair._id,
          paidAfter: paid,
          cumulative: paid,
          now: Date.now(),
        })
      })
      vi.advanceTimersByTime(61 * MINUTE)
      const rows = await all(w)
      const answer = await received()
      for (const list of answer)
        expect(list).toMatchObject([
          {
            status: 'SETTLED',
            channel: 'tab',
            amountCents: 100,
            fromSelf: false,
          },
        ])
      const told = JSON.stringify(answer)
      for (const word of [
        r.id,
        r.address,
        'Grace Hopper',
        'newcomer',
        s.requestId,
        s.receipt.clientRef,
        rows.receipts[0]!._id,
      ])
        expect(told).not.toContain(word)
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

  it('a withdrawal of the reader’s own money, asked for and cancelled while it waits, ends nothing: the tip is sent once', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.indexes = false
    await pass(w, 3 * MINUTE)
    expect(await rowOf(w, s.requestId)).toMatchObject({ lastWait: 'index' })
    // The gift is there, then the reader's own deposit and their withdrawal,
    // all of it after the tip was signed.
    net.indexes = true
    await w.t.action(internal.chain.indexer.pollEvents, {})
    const own = BigInt(50_000_000)
    const balance: ScEntry = ['balance', i128(GIFT + own)]
    const closed = Math.floor(Date.now() / 1000)
    const read = (...events: ReturnType<typeof tabEvent>[]) =>
      ingest(
        w.t,
        ...events.map((event) => ({
          ...event,
          ledgerClosedAt: new Date(closed * 1000).toISOString(),
        }))
      )
    const start = { ledger: LEDGER + 1 }
    await read(
      ev.deposited(r.address, own, GIFT + own, start),
      tabEvent(
        'withdraw_started',
        [r.address],
        [balance, ['unlock_ledger', u32(LEDGER + 60_000)]],
        start
      )
    )
    await checks(w)
    await pass(w)
    expect((await all(w)).receipts).toEqual([])
    await read(
      tabEvent('withdraw_cancelled', [r.address], [balance], {
        ledger: LEDGER + 2,
      })
    )
    expect(
      await w.t.run(({ db }) => db.query('tabClosings').collect())
    ).toMatchObject([{ ledgerCloseTime: closed }])
    vi.advanceTimersByTime(3 * 60 * MINUTE)
    await checks(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
    expect((await all(w)).receipts).toHaveLength(1)
    expect(sentGifts).toHaveLength(1)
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
    expect(toSign(prepared).receipt.seq).toBe(2)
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
        nonce: `nonce-${crypto.randomUUID()}`,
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

  describe('a save still on its way as the reader signs out', () => {
    /** The network is cheap again, for days: is anything ever sent? */
    const neverSent = async (w: World) => {
      await feesLow(w)
      for (let i = 0; i < 3; i++) {
        await pass(w)
        vi.advanceTimersByTime(DAY)
        await checks(w)
      }
      await nothingSent(w)
      expect(net.deployTries).toBe(0)
      const { saved: rows } = await all(w)
      for (const row of rows) {
        expect(row.status).toBe('ended')
        expect(row.signature).toBeUndefined()
      }
      return rows
    }

    it('its first request arrives after the sign-out: refused, and nothing is kept', async () => {
      const { w, r } = await highWorld()
      await signOut(w, r)
      expect(await errorCode(save(w, r))).toBe('SESSION_RETIRED')
      expect(await neverSent(w)).toEqual([])
    })

    it('its signature arrives after the sign-out: refused, and the tip was never saved', async () => {
      const { w, r } = await highWorld()
      const s = await save(w, r)
      await signOut(w, r)
      expect(await errorCode(sign(w, r, s))).toBe('SESSION_RETIRED')
      const row = await rowOf(w, s.requestId)
      expect(row.status).toBe('unsigned')
      expect(row.signature).toBeUndefined()
      // Asked once more, as after a lost answer: the retired session is refused.
      expect(await errorCode(save(w, r, { requestId: s.requestId }))).toBe(
        'SESSION_RETIRED'
      )
      expect(await errorCode(sign(w, r, s))).toBe('SESSION_RETIRED')
      expect(await neverSent(w)).toHaveLength(1)
    })

    it('its signature arrives just before the sign-out, its answer never: dropped with the sign-out', async () => {
      const { w, r } = await highWorld()
      const s = await saved(w, r)
      await signOut(w, r)
      // The page that had no answer asks again under its retired session: refused, and a dead tip stays dead.
      expect(await errorCode(sign(w, r, s))).toBe('SESSION_RETIRED')
      expect(await neverSent(w)).toMatchObject([{ reason: 'signed-out' }])
    })

    it('the reader is signed in again by then: a late request of the old session is still refused', async () => {
      const { w, r } = await highWorld()
      const s = await save(w, r)
      await signOut(w, r)
      const back = await usePasskey(w, r, null)
      expect(await errorCode(sign(w, r, s))).toBe('SESSION_RETIRED')
      expect(await errorCode(save(w, r))).toBe('SESSION_RETIRED')
      expect(await mine(w, r, back)).not.toMatchObject({ state: 'saved' })
      expect(await neverSent(w)).toHaveLength(1)
    })
  })

  it('new tips are held back: a saved tip still goes out, once, and none is made beside it or after it', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    vi.advanceTimersByTime(2 * DAY)
    await feesLow(w)
    await pass(w)
    expect((await mine(w, r))?.state).toBe('sent')
    expect(sentGifts).toHaveLength(1)
    const only = async () => {
      const { receipts, tips } = await all(w)
      expect(receipts).toMatchObject([{ clientRef: s.receipt.clientRef }])
      expect(tips).toHaveLength(1)
    }
    await only()
    // The same tip pressed again, with and without a word of the saved one.
    const press = (o: object = {}) =>
      errorCode(
        as(w, r).mutation(api.tabs.prepareTip, {
          ...{ requestId: nextPress(), articleId: w.articleId },
          ...{ keyId: 0, amountCents: 100, ...o },
        })
      )
    expect(await press()).toBe('TAB_TIP_PENDING')
    expect(await press({ replacesRequestId: s.requestId })).toBe(
      'TAB_TIP_PENDING'
    )
    // Signed out, the reader starts as a newcomer again, with their passkey.
    await signOut(w, r)
    await feesHigh(w)
    const sessionId = await usePasskey(w, r, null)
    const again = () => errorCode(save(w, r, { sessionId }))
    expect(await again()).toBe('SAVED_TIP_NOT_FIRST')
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'false')
    expect(await again()).toBe('SAVED_TIP_NOT_FIRST')
    await feesLow(w)
    await pass(w)
    await only()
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

  it('a sign-out the server hears of only after the reader is back ends the old tip, never the new one', async () => {
    const { w, r } = await highWorld()
    const old = await saved(w, r)
    const late = () =>
      w.t.mutation(api.savedTips.signedOut, { requestId: old.requestId })
    expect(await late()).toBe('ended')
    const back = await usePasskey(w, r, null)
    const next = await saved(w, r, { sessionId: back })
    // Asked once more, after a lost answer.
    expect(await late()).toBe('ended')
    expect((await rowOf(w, next.requestId)).status).toBe('saved')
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
    expect(toSign(prepared).receipt.seq).toBe(1)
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
    const refused = await during(
      as(w, r)
        .action(api.practice.grantFirst, {
          devicePublicKey: r.device,
          extractable: false,
        })
        .catch((e: { data: unknown }) => e.data)
    )
    // Not for its fee: nothing says that another offer can be read.
    expect(typeof refused === 'string' ? JSON.parse(refused) : refused).toEqual(
      { code: 'PRACTICE_TIP_SAVED', message: expect.any(String) }
    )
    expect(sentGifts).toEqual([])
  })
})

describe('a sign-out that never reached the server', () => {
  /** What the browser asks later, with nobody signed in. */
  const signedOut = (w: World, requestId: string) =>
    w.t.mutation(api.savedTips.signedOut, { requestId })

  it('the tip still waits with its session alive, until the browser says so', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await pass(w)
    expect((await rowOf(w, s.requestId)).status).toBe('saved')
    expect(await signedOut(w, s.requestId)).toBe('ended')
    const row = await rowOf(w, s.requestId)
    expect(row).toMatchObject({ status: 'ended', reason: 'signed-out' })
    expect(row.signature).toBeUndefined()
    await feesLow(w)
    await pass(w)
    await nothingSent(w)
    // A lost answer: asked again, it is the same.
    expect(await signedOut(w, s.requestId)).toBe('ended')
    expect(await rowOf(w, s.requestId)).toEqual(row)
    // The reader, back here, is told why once, as after any sign-out.
    expect(await mine(w, r)).toMatchObject({
      state: 'ended',
      reason: 'signed-out',
    })
  })

  it('with the switch off too: stopping a tip never depends on it', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
    expect(await signedOut(w, s.requestId)).toBe('ended')
    expect((await rowOf(w, s.requestId)).reason).toBe('signed-out')
  })

  it('while the tip is being saved: the signature that comes later is not taken', async () => {
    const { w, r } = await highWorld()
    const s = await save(w, r)
    expect(await signedOut(w, s.requestId)).toBe('ended')
    expect(await sign(w, r, s)).toEqual({
      status: 'ended',
      reason: 'signed-out',
    })
    expect((await rowOf(w, s.requestId)).signature).toBeUndefined()
  })

  it('ends that one tip and touches nothing else', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const other = await newcomer(w)
    const theirs = await saved(w, other)
    const before = await all(w)
    expect(await signedOut(w, s.requestId)).toBe('ended')
    const after = await all(w)
    const rest = (rows: typeof before) => ({
      ...rows,
      saved: rows.saved.filter((x) => x.requestId !== s.requestId),
    })
    expect(rest(after)).toEqual(rest(before))
    await feesLow(w)
    await pass(w)
    expect((await rowOf(w, theirs.requestId)).status).toBe('sent')
    expect((await rowOf(w, s.requestId)).status).toBe('ended')
  })

  it('an id of no tip, and one that is no UUID, change nothing', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const before = await all(w)
    for (const id of [
      nextPress(),
      '',
      s.requestId.toUpperCase(),
      s.requestId.slice(0, 35),
      `${s.requestId}0`,
      'x'.repeat(5000),
    ])
      expect(await signedOut(w, id)).toBe('none')
    expect(await all(w)).toEqual(before)
  })

  it('an id that is no UUID is never looked up, not even where a tip has it', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const { _id } = await rowOf(w, s.requestId)
    for (const id of ['1', 'a-guess', s.requestId.toUpperCase()]) {
      await w.t.run((ctx) => ctx.db.patch(_id, { requestId: id }))
      const before = await all(w)
      expect(await signedOut(w, id)).toBe('none')
      expect(await all(w)).toEqual(before)
      expect((await rowOf(w, id)).status).toBe('saved')
    }
  })

  it.each(['none-', `${LATER}-`])(
    'a tip saved under "%s" and its UUID: ended, and not sent',
    async (before) => {
      const { w, r } = await highWorld()
      const s = await saved(w, r)
      const { _id } = await rowOf(w, s.requestId)
      const id = before + s.requestId
      await w.t.run((ctx) => ctx.db.patch(_id, { requestId: id }))
      expect(await signedOut(w, id)).toBe('ended')
      expect((await rowOf(w, id)).reason).toBe('signed-out')
      await feesLow(w)
      await pass(w)
      await nothingSent(w)
    }
  )

  it('no other text before the UUID is looked up, not even where a tip has it', async () => {
    const { w, r } = await highWorld()
    const { requestId: uuid } = await saved(w, r)
    const { _id } = await rowOf(w, uuid)
    for (const id of [
      `-${uuid}`,
      `non-${uuid}`,
      `NONE-${uuid}`,
      `none${uuid}`,
      `none_${uuid}`,
      `none-none-${uuid}`,
      `none-${uuid}0`,
      `none-${uuid}\n`,
      `none-${uuid.toUpperCase()}`,
      'none-6fa459ea-ee8a-11eb-9a03-0242ac130003',
      `${LATER}${uuid}`,
      `${LATER.slice(1)}-${uuid}`,
      `${LATER}0-${uuid}`,
      `${LATER.toUpperCase()}-${uuid}`,
      `${LATER.slice(1)}_-${uuid}`,
      `${LATER}-none-${uuid}`,
      `${uuid}-${uuid}`,
      LATER,
      'none-',
    ]) {
      await w.t.run((ctx) => ctx.db.patch(_id, { requestId: id }))
      expect([id, await signedOut(w, id)]).toEqual([id, 'none'])
      expect((await rowOf(w, id)).status).toBe('saved')
    }
  })

  it('before the gift is signed: no gift, and the day gets its money back', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    let answer = ''
    net.onSimulated = async () => {
      if ((await all(w)).grants.some((g) => g.status === 'pending'))
        answer = await signedOut(w, s.requestId)
    }
    await pass(w)
    expect(answer).toBe('ended')
    await nothingSent(w)
    const rows = await all(w)
    expect(rows.grants).toMatchObject([{ status: 'failed' }])
    expect(rows.days[0]).toMatchObject({ givenStroops: '0', savedStroops: '0' })
  })

  it('after the gift is sent: the practice money stays, the tip does not go', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.afterSend = async () => {
      expect(await signedOut(w, s.requestId)).toBe('ended')
    }
    await pass(w)
    await settle(w, 2 * MINUTE)
    await w.t.action(internal.chain.indexer.pollEvents, {})
    const rows = await all(w)
    expect(sentGifts).toHaveLength(1)
    expect([rows.tips, rows.receipts]).toEqual([[], []])
    expect(rows.cents).toMatchObject([{ grantedCents: 500, spentCents: 0 }])
  })

  it('at the same moment as the acceptance: one of the two, and the answer says which', async () => {
    for (const first of ['accept', 'signedOut']) {
      const { w, r } = await highWorld()
      const s = await saved(w, r)
      await feesLow(w)
      net.indexes = false
      await pass(w, 3 * MINUTE)
      net.indexes = true
      await w.t.action(internal.chain.indexer.pollEvents, {})
      await checks(w)
      const tipId = (await rowOf(w, s.requestId))._id
      const accept = () => w.t.mutation(internal.savedTips.accept, { tipId })
      const end = () => signedOut(w, s.requestId)
      const [accepted, answer] =
        first === 'accept'
          ? await Promise.all([accept(), end()])
          : await Promise.all([end(), accept()]).then(
              ([a, b]) => [b, a] as const
            )
      expect(accepted.status).toBe(answer)
      expect((await all(w)).receipts).toHaveLength(answer === 'sent' ? 1 : 0)
      expect(answer).toBe(first === 'accept' ? 'sent' : 'ended')
    }
  })

  it('a withdrawal that ended in the same second ends no saved tip', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    net.indexes = false
    await pass(w, 3 * MINUTE)
    net.indexes = true
    await w.t.action(internal.chain.indexer.pollEvents, {})
    await checks(w)
    await w.t.run(async ({ db }) => {
      const account = (await db.query('tabAccounts').collect()).find(
        (a) => a.readerAddress === r.address
      )!
      await db.insert('tabClosings', {
        tabAccountId: account._id,
        ledgerCloseTime: Math.floor(Date.now() / 1000),
      })
    })
    const tipId = (await rowOf(w, s.requestId))._id
    expect(
      await w.t.mutation(internal.savedTips.accept, { tipId })
    ).toMatchObject({ status: 'sent' })
    expect((await all(w)).receipts).toHaveLength(1)
  })

  it('a sent tip is told as sent until its days are over, and then as nothing', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    await feesLow(w)
    await pass(w)
    const row = await rowOf(w, s.requestId)
    expect(row.status).toBe('sent')
    vi.setSystemTime(row.expiresAt - 1)
    expect(await signedOut(w, s.requestId)).toBe('sent')
    vi.setSystemTime(row.expiresAt)
    expect(await signedOut(w, s.requestId)).toBe('none')
    expect(await rowOf(w, s.requestId)).toEqual(row)
  })

  it('a tip whose days are over ends as that, and later its id tells nothing', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    vi.advanceTimersByTime(SAVED_LIFE_MS)
    expect(await signedOut(w, s.requestId)).toBe('ended')
    expect((await rowOf(w, s.requestId)).reason).toBe('expired')
    expect(await signedOut(w, s.requestId)).toBe('none')
  })

  it('the waiting tip’s id is in no refusal and in no log line', async () => {
    const lines: unknown[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...a) => void lines.push(a))
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const other = await newcomer(w)
    const refusals = await during(
      Promise.all(
        [
          save(w, r),
          save(w, other, { requestId: s.requestId }),
          sign(w, other, s),
          as(w, r).mutation(api.savedTips.sign, {
            requestId: s.requestId,
            signature: 'ab'.repeat(64),
          }),
          as(w, other).mutation(api.savedTips.drop, { requestId: s.requestId }),
          as(w, other).mutation(api.savedTips.seen, { requestId: s.requestId }),
          w.t.mutation(api.savedTips.drop, { requestId: s.requestId }),
          as(w, r).mutation(api.tabs.prepareTip, {
            requestId: s.requestId,
            articleId: w.articleId,
            keyId: 0,
            amountCents: 50,
          }),
          as(w, r).action(api.practice.grantFirst, {
            devicePublicKey: r.device,
            extractable: false,
          }),
        ].map((call) =>
          Promise.resolve(call).then(
            () => {
              throw new Error('not refused')
            },
            (e: Error & { data?: unknown }) => [
              e.message,
              String(e.stack),
              e.data,
            ]
          )
        )
      )
    )
    expect(refusals).toHaveLength(9)
    // The run, its end by the signed-out browser, and an ask that is refused.
    await feesLow(w)
    net.onSimulated = async () => {
      await signedOut(w, s.requestId)
    }
    await pass(w)
    expect((await rowOf(w, s.requestId)).status).toBe('ended')
    expect(JSON.stringify([refusals, lines])).not.toContain(s.requestId)
  })
})

describe('what is told of a saved tip while its receipt may be missing', () => {
  const renew = (w: World, restored: boolean) =>
    w.t.run((ctx) => renewRevisions(ctx, { now: Date.now(), restored }))
  type Kind = 'unsigned' | 'waits' | 'ended' | 'sent' | 'seen'
  async function told(kind: Kind) {
    const { w, r } = await highWorld()
    const { requestId } =
      kind === 'unsigned' ? await save(w, r) : await saved(w, r)
    const ask = {
      mine: async () => {
        const m = await mine(w, r)
        return m && m.state
      },
      release: () => as(w, r).mutation(api.savedTips.release, { requestId }),
      drop: () => as(w, r).mutation(api.savedTips.drop, { requestId }),
      signedOut: () => w.t.mutation(api.savedTips.signedOut, { requestId }),
    }
    if (kind === 'sent') {
      await feesLow(w)
      await pass(w)
    }
    if (kind === 'ended') expect(await ask.signedOut()).toBe('ended')
    if (kind === 'seen')
      expect(await ask.drop()).toEqual({ state: 'ended', reason: 'dropped' })
    vi.advanceTimersByTime(1000)
    return { w, r, ask, row: () => rowOf(w, requestId) }
  }
  type Told = Awaited<ReturnType<typeof told>>
  type Ask = keyof Told['ask']

  const OFF = 'not-yet'
  const LOST = 'not-here'
  /** While tips are off, and after the database was put back to a copy. */
  const ANSWERS: [Kind, Ask, unknown, unknown][] = [
    ['unsigned', 'release', OFF, LOST],
    ['unsigned', 'drop', { state: OFF }, { state: LOST }],
    ['unsigned', 'signedOut', 'none', 'none'],
    // One that waits is as it was, also while tips are off.
    ['waits', 'mine', 'saved', null],
    ['waits', 'release', 'signed', LOST],
    ['waits', 'drop', { state: OFF }, { state: LOST }],
    ['waits', 'signedOut', 'none', 'none'],
    ['ended', 'mine', null, null],
    ['ended', 'release', OFF, LOST],
    ['ended', 'drop', { state: OFF }, { state: LOST }],
    ['ended', 'signedOut', 'none', 'none'],
    ['seen', 'release', 'told', 'told'],
    // An accepted tip is told as it always was.
    ['sent', 'mine', 'sent', 'sent'],
    ['sent', 'release', 'signed', 'signed'],
    ['sent', 'signedOut', 'sent', 'sent'],
  ]
  it.each(ANSWERS)('%s, %s', async (kind, ask, off, lost) => {
    for (const restored of [false, true]) {
      const { w, ask: asks, row } = await told(kind)
      if (restored) await renew(w, true)
      else vi.stubEnv('SETTLEMENT_ENABLED', 'false')
      expect(await asks[ask]()).toEqual(restored ? lost : off)
      const { status } = await row()
      const ends = ask !== 'mine' && !(kind === 'waits' && ask === 'release')
      expect(status).toBe(
        kind === 'sent' ? 'sent' : kind === 'waits' && !ends ? 'saved' : 'ended'
      )
      // The reader heard no end, so no page may think it was read.
      if (ask === 'drop') expect((await row()).seenAt).toBeUndefined()
      vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    }
  })

  it('a sent tip taken back too late says when it went, in both cases', async () => {
    const { w, ask } = await told('sent')
    await renew(w, true)
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await ask.drop()).toMatchObject({ state: 'sent' })
  })

  it('after a pause alone the end is told as it was', async () => {
    const { w, ask } = await told('waits')
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await ask.drop()).toEqual({ state: OFF })
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    expect(await ask.mine()).toBe('ended')
    // An older release for a while loses nothing either.
    await renew(w, false)
    expect(await ask.mine()).toBe('ended')
    expect(await ask.drop()).toEqual({ state: 'ended', reason: 'dropped' })
  })

  it('an id with no tip: "none" only where none can be missing', async () => {
    const { w, r } = await told('unsigned')
    const { text } = await renew(w, true)
    const release = (requestId: string) =>
      as(w, r).mutation(api.savedTips.release, { requestId })
    expect(await release(`${text}-${nextPress()}`)).toBe('none')
    for (const id of [
      `${START_TEXT}-${nextPress()}`,
      `none-${nextPress()}`,
      nextPress(),
    ])
      expect(await release(id)).toBe(LOST)
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await release(`${text}-${nextPress()}`)).toBe(OFF)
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

describe('a first tip that can start, and is only saved for now', () => {
  /** The word of `balance.session`: the passkey the start signs in with. */
  const word = async (w: World, r: Reader) =>
    (await as(w, r).query(api.balance.session))?.practice.first
  const drop = (w: World, r: Reader, s: TipToSave) =>
    as(w, r).mutation(api.savedTips.drop, { requestId: s.requestId })
  const accountIs = (w: World, r: Reader, account: Record<string, unknown>) =>
    w.t.run(async (ctx) => {
      const row = (await ctx.db.query('passkeyCredentials').collect()).find(
        (x) => x.userId === r.id
      )!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, ...account } as never,
      })
    })

  it('an account that never had a tip or a gift gets the word, until its tip is saved', async () => {
    const { w, r } = await highWorld()
    expect((await offerFor(w, r)).mode).toBe('save')
    expect(await word(w, r)).toBe(again(r).credentialId)
    // Asked for and never signed: nothing waits.
    const s = await save(w, r)
    expect(await word(w, r)).toBe(again(r).credentialId)
    await sign(w, r, s)
    expect(await word(w, r)).toBeUndefined()
    await drop(w, r, s)
    expect(await word(w, r)).toBe(again(r).credentialId)
  })

  it.each([
    ['is still tried', { stage: 'failed', retrying: true }],
    ['waits for its first try', { stage: 'pending', attempts: 0 }],
    ['is being opened', { stage: 'deploying', attempts: 1 }],
  ])('an account that %s: a tip that is saved needs none', async (_, how) => {
    const { w, r } = await highWorld()
    await accountIs(w, r, { ...how, updatedAt: Date.now() })
    expect(await word(w, r)).toBe(again(r).credentialId)
    expect((await saved(w, r)).status).toBe('unsigned')
    // A gift would need the account: no word while it is tried.
    const other = await newcomer(w)
    await feesLow(w)
    await accountIs(w, other, { ...how, updatedAt: Date.now() })
    expect((await offerFor(w, other)).mode).toBe('grant')
    expect(await word(w, other)).toBeUndefined()
  })

  it('an account that waits with its saved tip is said to wait, never to have failed, in every browser of the reader', async () => {
    const { w, r } = await highWorld()
    const opening = async (session = r.sessionId) =>
      (await as(w, r, session).query(api.balance.session))?.practice.opening
    expect(await opening()).toBe('ended')
    const s = await saved(w, r)
    const other = await otherSession(w, r)
    const everywhere = async () => [await opening(), await opening(other)]
    expect(await everywhere()).toEqual(['waits', 'waits'])
    // Saving is turned off: no tip carries the account any more.
    vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
    expect(await everywhere()).toEqual(['ended', 'ended'])
    vi.stubEnv('FIRST_TIP_SAVED_ENABLED', 'true')
    expect(await everywhere()).toEqual(['waits', 'waits'])
    // Tried by itself meanwhile, or its gift was sent: it still waits.
    await accountIs(w, r, { retrying: true, updatedAt: Date.now() })
    expect(await everywhere()).toEqual(['waits', 'waits'])
    await accountIs(w, r, { retrying: undefined, updatedAt: Date.now() })
    // Its tip ended unsent: the account is said as it stands again.
    await drop(w, r, s)
    expect(await everywhere()).toEqual(['ended', 'ended'])
    await accountIs(w, r, { retrying: true, updatedAt: Date.now() })
    expect(await everywhere()).toEqual(['soon', 'soon'])
  })

  it('the word ends with the tip, in the same answer: its time is over, Quilltip ended it, or its browser signed out', async () => {
    const { w, r } = await highWorld()
    const s = await saved(w, r)
    const other = await otherSession(w, r)
    const opening = async () =>
      (await as(w, r, other).query(api.balance.session))?.practice.opening
    const put = (fields: Record<string, unknown>) =>
      w.t.run(async (ctx) => {
        const row = (await ctx.db.query('savedTips').collect()).find(
          (x) => x.requestId === s.requestId
        )!
        await ctx.db.patch(row._id, fields as never)
        return row
      })
    expect(await opening()).toBe('waits')
    // No job has met it yet: its time alone ends it.
    const { expiresAt } = await put({ expiresAt: Date.now() })
    expect(await opening()).toBe('ended')
    await put({ expiresAt })
    expect(await opening()).toBe('waits')
    await put({ status: 'ended', reason: 'price' })
    expect(await opening()).toBe('ended')
    await put({ status: 'saved', reason: undefined })
    expect(await opening()).toBe('waits')
    await w.t.run((ctx) => ctx.db.delete(r.sessionId))
    expect(await opening()).toBe('ended')
  })

  it('no wallet’s money is offered to an account that is not open, whatever its first tip does', async () => {
    const { w, r } = await highWorld()
    /** What the Pocket and the tip bar of a browser that has not heard of a
     * saved tip make of the server's answers. */
    const offered = async (session: Id<'authSessions'>) => {
      const page = as(w, r, session)
      const view = balanceViewOf({
        authLoading: false,
        signedIn: true,
        session: await page.query(api.balance.session),
        outbox: [],
        device: 'needs-setup',
        online: true,
        now: Date.now(),
      })
      const { passkeyAccount } = (await page.query(api.users.getCurrentUser))!
      return [
        addMoneyWay(view, passkeyAccount),
        dockAddMoney(view, passkeyAccount),
      ]
    }
    const never = async (session = r.sessionId) => {
      for (const stage of ['pending', 'deploying', 'failed'] as const) {
        await accountIs(w, r, { stage, updatedAt: Date.now() })
        const now = await offered(session)
        expect([stage, ...now]).not.toContain('add')
        expect([stage, ...now]).not.toContain(null)
      }
    }
    await never()
    const s = await saved(w, r)
    const other = await otherSession(w, r)
    await never(other)
    expect(await offered(other)).toEqual([
      'not-open',
      { line: 'Your account opens when Quilltip sends your saved tip.' },
    ])
    await drop(w, r, s)
    await never(other)
  })

  it('not for an account that is somebody else’s, nor for a wallet', async () => {
    const { w, r } = await highWorld()
    await accountIs(w, r, { stage: 'conflict' })
    expect(await word(w, r)).toBeUndefined()
    const other = await newcomer(w)
    await w.t.run((ctx) =>
      ctx.db.patch(other.id, {
        stellarAddress: OTHER_WRITER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    )
    expect(await word(w, other)).toBeUndefined()
  })

  it('not while nothing can be saved, and with saving off only for a gift', async () => {
    const { w, r } = await highWorld()
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', '')
    expect(await word(w, r)).toBeUndefined()
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
    vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
    expect((await offerFor(w, r)).mode).toBe('none')
    expect(await word(w, r)).toBeUndefined()
    await feesLow(w)
    expect(await word(w, r)).toBe(again(r).credentialId)
  })

  describe('a save whose page was reloaded, and the press after it', () => {
    /** The gift and the tip that came of it all, once the fee is low. */
    const comes = async (w: World, r: Reader) => {
      await feesLow(w)
      await pass(w)
      const { receipts, saved: rows } = await all(w)
      expect(receipts).toHaveLength(1)
      expect(rows.filter((x) => x.status === 'sent')).toHaveLength(1)
      expect(await word(w, r)).toBeUndefined()
      const gifts = await w.t.run((ctx) =>
        ctx.db.query('practiceGrants').collect()
      )
      expect(gifts.filter((g) => g.status !== 'failed')).toHaveLength(1)
      return rows.find((x) => x.status === 'sent')!.requestId
    }

    it('its signature lands before the press: the press is told of the one tip', async () => {
      const { w, r } = await highWorld()
      const late = await save(w, r)
      expect(await word(w, r)).toBe(again(r).credentialId)
      expect((await sign(w, r, late)).status).toBe('saved')
      expect(await errorCode(save(w, r))).toBe('SAVED_TIP_LIVE')
      expect(await mine(w, r)).toMatchObject({ requestId: late.requestId })
      expect(await comes(w, r)).toBe(late.requestId)
    })

    it('its signature lands after the press: it is no tip any more', async () => {
      const { w, r } = await highWorld()
      const late = await save(w, r)
      const next = await save(w, r)
      expect(await sign(w, r, late)).toEqual({
        status: 'ended',
        reason: 'dropped',
      })
      expect((await sign(w, r, next)).status).toBe('saved')
      expect(await sign(w, r, late)).toMatchObject({ status: 'ended' })
      expect(await comes(w, r)).toBe(next.requestId)
    })

    it('the ask itself lands after the press’s tip was saved: refused', async () => {
      const { w, r } = await highWorld()
      const next = await saved(w, r)
      expect(await errorCode(save(w, r))).toBe('SAVED_TIP_LIVE')
      expect(await comes(w, r)).toBe(next.requestId)
    })

    it('the ask lands between the press’s two steps: at most one is saved, and that press is told', async () => {
      const { w, r } = await highWorld()
      const next = await save(w, r)
      await save(w, r)
      expect(await sign(w, r, next)).toEqual({
        status: 'ended',
        reason: 'dropped',
      })
      expect(await mine(w, r)).toBeNull()
      expect(await word(w, r)).toBe(again(r).credentialId)
      const last = await saved(w, r)
      expect(await comes(w, r)).toBe(last.requestId)
    })

    describe('the next page has the server close it first', () => {
      const release = (
        w: World,
        r: Reader,
        requestId: string,
        sessionId = r.sessionId
      ) => as(w, r, sessionId).mutation(api.savedTips.release, { requestId })

      it('a signature that lands after that is refused, and the press after it is the one tip with the one gift', async () => {
        const { w, r } = await highWorld()
        const late = await save(w, r)
        expect(await release(w, r, late.requestId)).toBe('none')
        expect(await sign(w, r, late)).toEqual({
          status: 'ended',
          reason: 'dropped',
        })
        const row = await rowOf(w, late.requestId)
        expect(row).toMatchObject({ status: 'ended', reason: 'dropped' })
        expect(row.signature).toBeUndefined()
        expect(row.signedAt).toBeUndefined()
        // Nothing is told of a tip that was never saved.
        expect(await mine(w, r)).toEqual(again(r))
        expect(await word(w, r)).toBe(again(r).credentialId)
        const next = await saved(w, r)
        expect(await sign(w, r, late)).toMatchObject({ status: 'ended' })
        expect(await comes(w, r)).toBe(next.requestId)
      })

      it('a signature that landed before: it is saved, and nothing of it changes', async () => {
        const { w, r } = await highWorld()
        const s = await saved(w, r)
        const row = await rowOf(w, s.requestId)
        expect(await release(w, r, s.requestId)).toBe('signed')
        expect(await rowOf(w, s.requestId)).toEqual(row)
        expect(await mine(w, r)).toMatchObject({
          state: 'saved',
          requestId: s.requestId,
        })
        expect(await comes(w, r)).toBe(s.requestId)
      })

      it('both at once: the answer is what the tip is', async () => {
        const { w, r } = await highWorld()
        const s = await save(w, r)
        const [signed, released] = await Promise.all([
          sign(w, r, s),
          release(w, r, s.requestId),
        ])
        expect(released).toBe(signed.status === 'saved' ? 'signed' : 'none')
        expect((await rowOf(w, s.requestId)).status).toBe(signed.status)
      })

      it('its first request lands after that: a row nobody signs, never sent and in no one’s way', async () => {
        for (const cheap of [false, true]) {
          const { w, r } = await highWorld()
          const requestId = nextPress()
          expect(await release(w, r, requestId)).toBe('none')
          expect((await all(w)).saved).toEqual([])
          await save(w, r, { requestId })
          expect(await word(w, r)).toBe(again(r).credentialId)
          if (cheap) {
            // The press after it finds the network cheap: a gift of its own,
            // even while that row is still open.
            await accountMade(w, r)
            await feesLow(w)
            await w.t.run(async (ctx) => {
              const row = (await ctx.db.query('savedTips').first())!
              const expiresAt = Date.now() + 10 * MINUTE
              await ctx.db.patch(row._id, {
                status: 'unsigned',
                reason: undefined,
                endedAt: undefined,
                expiresAt,
                nextTryAt: expiresAt,
              })
              const key = (
                await ctx.db.query('passkeyCredentials').collect()
              ).find((x) => x.userId === r.id)!
              await ctx.db.patch(key._id, { lastUsedAt: Date.now() })
            })
            expect((await offerFor(w, r)).mode).toBe('grant')
            await during(
              as(w, r, await otherSession(w, r)).action(
                api.practice.grantFirst,
                { devicePublicKey: r.device, extractable: false }
              )
            )
            expect((await rowOf(w, requestId)).status).toBe('unsigned')
            vi.advanceTimersByTime(10 * MINUTE)
            await pass(w)
            const { grants, receipts } = await all(w)
            expect(grants.filter((g) => g.status !== 'failed')).toHaveLength(1)
            expect(receipts).toEqual([])
          } else {
            const next = await saved(w, r)
            expect(await comes(w, r)).toBe(next.requestId)
          }
          const row = await rowOf(w, requestId)
          expect(row.status).toBe('ended')
          expect(row.signedAt).toBeUndefined()
        }
      })

      it('asked again after a lost answer: the same answer, and nothing else changes', async () => {
        const { w, r } = await highWorld()
        const s = await save(w, r)
        expect(await release(w, r, s.requestId)).toBe('none')
        const row = await rowOf(w, s.requestId)
        vi.advanceTimersByTime(3_000)
        expect(await release(w, r, s.requestId)).toBe('none')
        expect(await rowOf(w, s.requestId)).toEqual(row)
        const next = await saved(w, r)
        const after = await rowOf(w, next.requestId)
        expect(await release(w, r, s.requestId)).toBe('none')
        expect(await rowOf(w, next.requestId)).toEqual(after)
      })

      it('never signed and out of time: it is not saved', async () => {
        const { w, r } = await highWorld()
        const s = await save(w, r)
        vi.advanceTimersByTime(11 * MINUTE)
        expect(await release(w, r, s.requestId)).toBe('none')
        expect(await rowOf(w, s.requestId)).toMatchObject({
          status: 'ended',
          reason: 'expired',
        })
      })

      it('past its signature the answer is never that it is not saved: sent, ended or out of time, until its reader was told', async () => {
        const seen = (w: World, r: Reader, requestId: string) =>
          as(w, r).mutation(api.savedTips.seen, { requestId })
        const ends: [string, (w: World, r: Reader, s: TipToSave) => unknown][] =
          [
            ['sent', (w, r) => comes(w, r)],
            [
              'ended',
              (w, _r, s) =>
                w.t.mutation(api.savedTips.signedOut, {
                  requestId: s.requestId,
                }),
            ],
            ['ended', () => vi.advanceTimersByTime(8 * DAY)],
          ]
        for (const [state, end] of ends) {
          const { w, r } = await highWorld()
          const s = await saved(w, r)
          await end(w, r, s)
          expect(await mine(w, r)).toMatchObject({ state })
          const row = await rowOf(w, s.requestId)
          expect(await release(w, r, s.requestId)).toBe('signed')
          expect(await rowOf(w, s.requestId)).toEqual(row)
          await seen(w, r, s.requestId)
          const told = await rowOf(w, s.requestId)
          expect(await release(w, r, s.requestId)).toBe('told')
          expect(await rowOf(w, s.requestId)).toEqual(told)
        }
        // Dropped by the reader, who read of its end with that answer.
        const { w, r } = await highWorld()
        const s = await saved(w, r)
        await drop(w, r, s)
        expect(await release(w, r, s.requestId)).toBe('told')
      })

      it('with saving off by then: the page gets its answer all the same', async () => {
        const { w, r } = await highWorld()
        const s = await save(w, r)
        const other = await newcomer(w)
        const kept = await saved(w, other)
        vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
        expect(await release(w, r, s.requestId)).toBe('none')
        expect((await rowOf(w, s.requestId)).status).toBe('ended')
        expect(await release(w, r, nextPress())).toBe('none')
        expect(await release(w, other, kept.requestId)).toBe('signed')
      })

      it('is for the reader’s own tip only, by its request: anyone else gets no answer, and nothing changes', async () => {
        const { w, r } = await highWorld()
        const s = await save(w, r)
        const before = await all(w)
        const other = await newcomer(w)
        expect(await errorCode(release(w, other, s.requestId))).toBe(
          'SAVED_TIP_NOT_FOUND'
        )
        expect(
          await errorCode(
            w.t.mutation(api.savedTips.release, { requestId: s.requestId })
          )
        ).toBe('UNAUTHENTICATED')
        // Another request of the same reader closes no other tip of theirs.
        expect(await release(w, r, nextPress())).toBe('none')
        expect((await all(w)).saved).toEqual(before.saved)
        expect((await sign(w, r, s)).status).toBe('saved')
      })
    })
  })
})

describe('the page’s own part, against these functions', () => {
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
          pressedAt: Date.now(),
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

  describe('with the press that it names', () => {
    const choice = (w: World) => ({
      articleId: w.articleId as string,
      amountCents: 100,
      highlight: HIGHLIGHT,
    })
    /** The finger goes down now. The page's clock moves in the kit alone. */
    const down = () => {
      vi.advanceTimersByTime(5)
      return { steady: performance.now(), wall: Date.now() }
    }
    const pairOf = (r: Reader) => `${r.id}|${r.sessionId}`
    /** The page reads the reader's number. */
    const reads = async (w: World, r: Reader) => {
      const seen = await as(w, r).query(api.balance.tipRevision, {})
      tipNumber.took(pairOf(r), seen!.revision)
    }
    /** An operator renews every number. */
    const renewed = async (w: World) => {
      vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
      expect(
        await w.t.mutation(internal.tabs.renewNumbers, { apply: true })
      ).toMatchObject({ complete: true, renewed: true })
      vi.stubEnv('TAB_NEW_TIPS_PAUSED', '')
    }
    /** The first press that each saved tip stands for, and the ids that lead
     * to it. */
    const known = (w: World) =>
      w.t.run(async ({ db }) => ({
        saved: (await db.query('savedTipPresses').collect()).map(
          (row) => row.firstPressId
        ),
        joined: (await db.query('joinedPresses').collect()).map((row) => [
          row.firstPressId,
          row.otherPressId,
        ]),
      }))
    /** Everything that was saved goes out, once. */
    const oneTip = async (w: World, requestId: string) => {
      await feesLow(w)
      await pass(w)
      const { receipts, tips, saved } = await all(w)
      expect([receipts.length, tips.length]).toEqual([1, 1])
      expect(saved.filter((row) => row.status === 'sent')).toMatchObject([
        { requestId },
      ])
    }
    const clear = () => {
      leftTips.clear()
      tipNumber.keepOnly(null)
    }
    beforeEach(() => {
      clear()
      return clear
    })

    it('on a page that knows no number: saved, and one tip goes out', async () => {
      const { w, r } = await highWorld()
      const b = await browser(w, r)
      const tip = savePress(pairOf(r), choice(w), down())
      expect(tip.requestId).toBe(`none-${tip.press.id}`)
      expect(await b.press({ tip })).toMatchObject({ ok: true })
      expect(await b.press({ tip })).toMatchObject({ ok: true })
      await oneTip(w, tip.requestId)
    })

    it('its number was renewed since: the server says the present one, and the same press is saved under it', async () => {
      const { w, r } = await highWorld()
      const b = await browser(w, r)
      await reads(w, r)
      const old = savePress(pairOf(r), choice(w), down())
      vi.advanceTimersByTime(1_000)
      await renewed(w)
      const answer = await b.press({ tip: old })
      if (answer.ok !== 'old-id') throw new Error(JSON.stringify(answer))
      // Nothing is saved, so nothing can go out for it.
      expect(await mine(w, r)).toBeNull()
      const tip = underNumber(pairOf(r), old, answer.tipRevision)
      expect(await b.press({ tip })).toMatchObject({ ok: true })
      expect(b.calls).toEqual(['save', 'save', 'sign'])
      await oneTip(w, tip.requestId)
    })

    it('its minutes went by unsigned: the next one names it, and only that one is saved', async () => {
      const { w, r } = await highWorld()
      const b = await browser(w, r)
      const one = savePress(pairOf(r), choice(w), down())
      // Fixed by the server, and the page got no further.
      await as(w, r).mutation(api.savedTips.save, {
        ...{ devicePublicKey: b.key, extractable: false },
        ...{ requestId: one.requestId, pressId: one.press.id },
        ...{ ...choice(w), articleId: w.articleId },
      })
      vi.advanceTimersByTime(11 * MINUTE)
      await checks(w)
      expect(await b.press({ tip: one })).toEqual({ ok: 'lapsed' })
      // The reader confirms once more, as the sheet asks for by then.
      r.sessionId = await signedInAgain(w, r)
      const two = savePress(pairOf(r), choice(w), down(), one)
      expect(await b.press({ tip: two })).toMatchObject({ ok: true })
      const first = one.press.id
      expect((await known(w)).saved).toEqual([first, first])
      await oneTip(w, two.requestId)
    })

    it('beside a gift ask that never landed: saved under an id of its own, and joined to that press', async () => {
      const { w, r } = await highWorld()
      const b = await browser(w, r)
      await reads(w, r)
      const asked = firstPress(pairOf(r), choice(w), down())
      leftTips.leave(pairOf(r), leftOfFirst(asked))
      const tip = savePress(pairOf(r), choice(w), down())
      expect(tip.requestId).not.toBe(asked.requestId)
      expect(await b.press({ tip })).toMatchObject({ ok: true })
      const first = asked.press.id
      expect(await known(w)).toEqual({
        saved: [first],
        joined: [
          [first, asked.requestId],
          [first, tip.requestId],
        ],
      })
      await oneTip(w, tip.requestId)
    })
  })

  it('new tips are held back: one ask, not saved, and the first practice money still comes', async () => {
    const { w, r } = await highWorld()
    const b = await browser(w, r)
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    expect(await b.press()).toEqual({ ok: false, reason: 'save-closed' })
    expect(b.calls).toEqual(['save'])
    expect(await mine(w, r)).toBeNull()
    await feesLow(w)
    await accountMade(w, r)
    await pass(w)
    expect((await offerFor(w, r)).mode).toBe('grant')
    const sessionId = await signedInAgain(w, r)
    const gift = await during(
      as(w, r, sessionId).action(api.practice.grantFirst, {
        devicePublicKey: b.key,
        extractable: false,
        tip: { ...b.tip, requestId: nextPress() } as never,
      })
    )
    // The money is there, and no tip comes with it.
    expect(gift).toMatchObject({ ready: true, keyId: 0 })
    expect(gift).not.toHaveProperty('prepared')
    expect(sentGifts).toHaveLength(1)
    await w.t.action(internal.chain.indexer.pollEvents, {})
    await checks(w)
    const next = () =>
      as(w, r, sessionId).mutation(api.tabs.prepareTip, {
        ...{ requestId: nextPress(), articleId: w.articleId },
        ...{ keyId: 0, amountCents: 100, highlight: HIGHLIGHT },
      })
    expect(await errorCode(next())).toBe('TAB_NOT_READY')
    const rows = await all(w)
    expect(rows.grants).toHaveLength(1)
    expect([rows.saved, rows.tips, rows.receipts]).toEqual([[], [], []])
    // Once that is over, the money is there to tip with.
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'false')
    expect(await next()).toMatchObject({ receipt: { seq: 1 } })
  })

  it('new tips are held back: a second tab hears of the first tip that waits, is held or went out, and only without one that nothing was sent', async () => {
    /** A second tab of the same reader, with a key of its own. */
    const heard = async (w: World, r: Reader) => {
      const b = await browser(w, r)
      vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
      const answer = await b.press()
      expect(b.calls).toEqual(['save'])
      vi.stubEnv('TAB_NEW_TIPS_PAUSED', '')
      if (answer.ok !== false) throw new Error('it was saved')
      return (savedWords.refused as Record<string, string>)[answer.reason]
    }
    const waits =
      'Your account has a saved tip already, and only one is kept at a time. Nothing more was saved.'
    const { w, r } = await highWorld()
    expect(await heard(w, r)).toBe(
      'Quilltip cannot save a tip right now. Nothing was sent.'
    )
    expect(await (await browser(w, r)).press()).toMatchObject({ ok: true })
    expect(await heard(w, r)).toBe(waits)
    await feesLow(w)
    await pass(w)
    expect((await all(w)).receipts).toHaveLength(1)
    await feesHigh(w)
    const next = { ...r, sessionId: await signedInAgain(w, r) }
    expect(await heard(w, next)).toBe(
      'Only a first tip can be saved, and your account has had one. Nothing was sent.'
    )

    const h = await world({ FIRST_TIP_HOLD_ENABLED: 'true' })
    const n = await newcomer(h)
    await as(h, n).mutation(api.firstTips.hold, {
      ...{ devicePublicKey: n.device, extractable: false },
      ...{ requestId: nextPress(), articleId: h.articleId, amountCents: 100 },
    })
    await feesHigh(h)
    expect(await heard(h, n)).toBe(waits)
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
    const prepared = toSign(
      await as(w, r, session).mutation(api.tabs.prepareTip, {
        requestId: nextPress(),
        articleId: w.articleId,
        keyId: 0,
        amountCents: 50,
        highlight: HIGHLIGHT,
      })
    )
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
    const { w, r } = await highWorld({ PRACTICE_READER_DAILY_STROOPS: LIMIT })
    const s = await saved(w, r)
    vi.advanceTimersByTime(6 * DAY)
    await checks(w, { price: PRICE * 0.77 })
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

  it.each([
    [
      'the setting, for a reader',
      () => vi.stubEnv('PRACTICE_READER_DAILY_STROOPS', LIMIT),
    ],
    [
      'the setting, for a day',
      () => vi.stubEnv('PRACTICE_DAILY_BUDGET_STROOPS', LIMIT),
    ],
    ['the Tab, for a reader', (): void => void (net.readerCap = LIMIT)],
    ['the Tab, for a key', (): void => void (net.keyCap = LIMIT)],
    ['the Tab, for a day', (): void => void (net.dailyCap = LIMIT)],
  ])(
    'a first gift over a limit (%s): no new tip is saved, before the next check too',
    async (_, limit) => {
      const { w, r } = await highWorld()
      limit()
      await checks(w)
      const fall = (by: number) =>
        w.t.run(async (ctx) => {
          const price = (await ctx.db.query('xlmPriceCache').first())!
          await ctx.db.patch(price._id, { priceUsd: PRICE * by })
        })
      await fall(0.79)
      expect((await offerFor(w)).mode).toBe('save')
      await fall(0.77)
      expect((await offerFor(w)).mode).toBe('none')
      expect(await errorCode(save(w, r))).toBe('SAVED_TIP_CLOSED')
      await checks(w)
      expect((await offerFor(w)).mode).toBe('none')
    }
  )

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

  it('the queue is as long as two days’ share, the fees, and half of what the treasury and the sponsor can pay', () => {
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
    const PLENTY = { spendable: '900000000000' }
    const limit = (spendable: string | undefined, over = {}) =>
      queueLimit({ ...cfg, ...over }, GIFT, { spendable, grantLimits }, PLENTY)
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
      queueLimit(
        cfg,
        GIFT,
        {
          ...PLENTY,
          grantLimits: {
            ...grantLimits,
            dailyCap: (GIFT * BigInt(4)).toString(),
          },
        },
        PLENTY
      )
    ).toBe(4)
    // The sponsor pays for each new account: half of what it can.
    const sponsored = (spendable: string | undefined) =>
      queueLimit(cfg, GIFT, { ...PLENTY, grantLimits }, { spendable })
    expect(sponsored('900000000000')).toBe(50)
    expect(sponsored('15001000')).toBe(5)
    expect(sponsored('15000999')).toBe(4)
    expect(sponsored('3000199')).toBe(0)
    expect(sponsored('0')).toBe(0)
    expect(sponsored(undefined)).toBe(0)
    expect(queueLimit(cfg, GIFT, { ...PLENTY, grantLimits }, null)).toBe(0)
  })

  describe('what the sponsor can pay', () => {
    const FLOOR = BigInt(1_000_000_000)
    /** The most one new account may cost it. */
    const ACCOUNT = commitStroops('deploy')
    const sponsorRow = (w: World) =>
      w.t.run(
        async (ctx) =>
          (await ctx.db.query('signerReadiness').collect()).find(
            (x) => x.service === 'sponsor'
          )!
      )
    /** The row as a check from before this number left it. */
    const unread = (w: World) =>
      w.t.run(async (ctx) => {
        const row = (await ctx.db.query('signerReadiness').collect()).find(
          (x) => x.service === 'sponsor'
        )!
        await ctx.db.patch(row._id, { spendable: undefined })
      })

    it('no more tips wait than half of the accounts it can pay: the next reader has no offer', async () => {
      const { w } = await highWorld()
      net.sponsorBalance = FLOOR + ACCOUNT * BigInt(3)
      await checks(w)
      const [one, two, three] = [
        await newcomer(w),
        await newcomer(w),
        await newcomer(w),
      ]
      expect((await offerFor(w, one)).mode).toBe('save')
      await saved(w, one)
      for (const next of [two, three]) {
        expect((await offerFor(w, next)).mode).toBe('none')
        expect(await errorCode(save(w, next))).toBe('SAVED_TIP_CLOSED')
      }
      await feesLow(w)
      for (let i = 0; i < 3; i++) await pass(w)
      expect((await mine(w, one))?.state).toBe('sent')
      expect((await all(w)).receipts).toHaveLength(1)
      expect(net.accounts).toEqual([one.address])
      expect((await sponsorRow(w)).ready).toBe(true)
    })

    it('each check reads it: above the floor, and never less than nothing', async () => {
      const w = await world()
      const after = async (balance: bigint) => {
        net.sponsorBalance = balance
        await checks(w)
        const { ready, failed, spendable } = await sponsorRow(w)
        return { ready, failed, spendable }
      }
      expect(await after(FLOOR + ACCOUNT)).toEqual({
        ready: true,
        failed: [],
        spendable: ACCOUNT.toString(),
      })
      expect(await after(FLOOR)).toEqual({
        ready: true,
        failed: [],
        spendable: '0',
      })
      expect(await after(FLOOR - BigInt(1))).toEqual({
        ready: false,
        failed: ['below_floor'],
        spendable: '0',
      })
    })

    it('not read yet: no new tip is saved, and one that waits stays, and is sent', async () => {
      const { w, r } = await highWorld()
      await saved(w, r)
      await unread(w)
      const other = await newcomer(w)
      expect((await offerFor(w, other)).mode).toBe('none')
      expect(await errorCode(save(w, other))).toBe('SAVED_TIP_CLOSED')
      await pass(w)
      expect((await mine(w, r))?.state).toBe('saved')
      await feesLow(w)
      await unread(w)
      await pass(w)
      expect((await mine(w, r))?.state).toBe('sent')
      expect((await all(w)).receipts).toHaveLength(1)
    })

    it('less than before: every tip that waits stays, and is sent once it is paid again', async () => {
      const { w, r } = await highWorld()
      const other = await newcomer(w)
      await saved(w, r)
      await saved(w, other)
      net.sponsorBalance = FLOOR - BigInt(1)
      await feesLow(w)
      await pass(w)
      expect((await mine(w, r))?.state).toBe('saved')
      expect((await mine(w, other))?.state).toBe('saved')
      await nothingSent(w)
      net.sponsorBalance = FLOOR + ACCOUNT * BigInt(2)
      await checks(w)
      for (let i = 0; i < 3; i++) await pass(w)
      expect((await mine(w, r))?.state).toBe('sent')
      expect((await mine(w, other))?.state).toBe('sent')
      expect((await all(w)).receipts).toHaveLength(2)
    })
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

/**
 * The tests above go through the whole of a tip's life, where one rule often
 * stands in front of another. Here each step is asked by itself, with one fact
 * changed at a time, and each one goes on once that fact is right again.
 */
describe('each step asked by itself', () => {
  type Fields = Record<string, unknown>
  type Part = { w: World; r: Reader; s: TipToSave; tipId: Id<'savedTips'> }
  const day = () => new Date(Date.now()).toISOString().slice(0, 10)
  const set = (w: World, id: string, fields: Fields) =>
    w.t.run((ctx) => ctx.db.patch(id as never, fields as never))
  const one = <N extends TableNames>(w: World, table: N) =>
    w.t.run(async (ctx) => (await ctx.db.query(table).first()) as Doc<N>)
  const passkeyOf = (w: World, r: Reader) =>
    w.t.run(
      async (ctx) =>
        (await ctx.db.query('passkeyCredentials').collect()).find(
          (x) => x.userId === r.id
        )!
    )
  const setAccount = async (w: World, r: Reader, fields: Fields) => {
    const row = await passkeyOf(w, r)
    await set(w, row._id, { account: { ...row.account!, ...fields } })
  }
  const service = (w: World, name: 'sponsor' | 'practice') =>
    w.t.run(
      async (ctx) =>
        (await ctx.db.query('signerReadiness').collect()).find(
          (x) => x.service === name
        )!
    )
  const today = (w: World, fields: Record<string, string>) =>
    w.t.run(async (ctx) => {
      const row = (await ctx.db.query('practiceDays').collect()).find(
        (x) => x.day === day()
      )
      if (row) await ctx.db.patch(row._id, fields)
      else
        await ctx.db.insert('practiceDays', {
          day: day(),
          givenStroops: '0',
          ...fields,
        })
    })
  const plus = (a: bigint | string, n: number) =>
    (BigInt(a) + BigInt(n)).toString()
  /** A practice gift nobody has a record of: an open alert. */
  const alert = (w: World) =>
    w.t.run((ctx) =>
      ctx.db.insert('practiceUnexplained', {
        eventId: 'an-event',
        txHash: 'ab'.repeat(32),
        event: 'gift_granted',
        funder: OTHER_WRITER,
        reader: OTHER_WRITER,
        amount: '1',
        ledger: 1,
        reason: 'no_record',
        seenAt: Date.now(),
      })
    )
  /** The clock of a function may be some moments ahead of the test's. */
  const SECOND = 1_000
  const elsewhere = StrKey.encodeContract(Buffer.alloc(32, 98))

  /** A signed tip whose gift could be given now. */
  async function ready(
    over: Record<string, string> = {},
    o: SaveOptions = {},
    before?: (w: World, r: Reader) => Promise<unknown>
  ): Promise<Part> {
    const { w, r } = await highWorld(over)
    await before?.(w, r)
    const s = await saved(w, r, o)
    await feesLow(w)
    return { w, r, s, tipId: (await rowOf(w, s.requestId))._id }
  }
  /** The same, its account made and its gift there: only not accepted yet. */
  async function funded(...how: Parameters<typeof ready>) {
    const x = await ready(...how)
    net.indexes = false
    await pass(x.w, 3 * MINUTE)
    net.indexes = true
    await x.w.t.action(internal.chain.indexer.pollEvents, {})
    await checks(x.w)
    return { ...x, gift: (await all(x.w)).grants[0]! }
  }
  /** The same, sent. */
  async function sent(over: Record<string, string> = {}) {
    const x = await ready(over)
    await pass(x.w)
    const row = await rowOf(x.w, x.s.requestId)
    expect(row.status).toBe('sent')
    return { ...x, row }
  }
  const drop = (x: Part) =>
    as(x.w, x.r).mutation(api.savedTips.drop, { requestId: x.s.requestId })
  const row = (x: Part) => rowOf(x.w, x.s.requestId)

  describe('the save', () => {
    it('a request id is one press: another reader, key, amount or passage is refused', async () => {
      const { w, r } = await highWorld()
      const other = await newcomer(w)
      const requestId = nextPress()
      await save(w, r, { requestId, highlight: HIGHLIGHT })
      const same = { requestId, highlight: HIGHLIGHT }
      const others: [Reader, SaveOptions][] = [
        [other, { ...same, device: r.device }],
        [r, { ...same, device: other.device }],
        [r, { ...same, cents: 50 }],
        [r, { requestId }],
        [r, { requestId, highlight: { ...HIGHLIGHT, text: 'Other words' } }],
      ]
      for (const [by, o] of others)
        expect(await errorCode(save(w, by, o))).toBe('SAVED_TIP_INVALID')
      expect(await save(w, r, same)).toMatchObject({ existing: true })
      expect((await all(w)).saved).toHaveLength(1)
    })

    it.each(['', 'two words', 'x'.repeat(101)])(
      'a request id has a form (%j)',
      async (requestId) => {
        const { w, r } = await highWorld()
        expect(await errorCode(save(w, r, { requestId }))).toBe(
          'SAVED_TIP_INVALID'
        )
      }
    )

    it('the passkey used again before the signature: the tip stands for that session, and a signed one does not', async () => {
      const { w, r } = await highWorld()
      const s = await save(w, r)
      const next = await otherSession(w, r)
      const { requestId } = s
      await save(w, r, { requestId, sessionId: next })
      expect((await rowOf(w, requestId)).sessionId).toBe(next)
      expect((await sign(w, r, s, { sessionId: next })).status).toBe('saved')
      const third = await otherSession(w, r)
      expect(await save(w, r, { requestId, sessionId: third })).toMatchObject({
        status: 'saved',
        existing: true,
      })
      expect((await rowOf(w, requestId)).sessionId).toBe(next)
    })

    it('never with the request id of a tip that was sent, at the save and at the signature', async () => {
      const { w, s, row: old } = await sent()
      await feesHigh(w)
      const r = await newcomer(w)
      const own = await save(w, r)
      await w.t.run((ctx) => ctx.db.delete(old._id))
      expect(
        await errorCode(save(w, await newcomer(w), { requestId: s.requestId }))
      ).toBe('SAVED_TIP_INVALID')
      await set(w, old.tipRowId!, { requestId: own.requestId })
      expect(await errorCode(sign(w, r, own))).toBe('SAVED_TIP_NOT_FIRST')
    })

    it('not while a first tip is held for its gift', async () => {
      const { w, r } = await highWorld()
      const now = Date.now()
      const hold = await w.t.run((ctx) =>
        ctx.db.insert('firstTipHolds', {
          userId: r.id,
          requestId: 'a-hold',
          status: 'held',
          devicePublicKey: r.device,
          reader: r.address,
          network: 'TESTNET',
          chainEpoch: EPOCH,
          tabContractId: TAB,
          articleId: w.articleId,
          writerAddress: WRITER,
          amountCents: 100,
          amount: '1',
          priceUsd: PRICE,
          priceSource: 'test',
          priceFetchedAt: now,
          clientRef: 'ab'.repeat(16),
          contentHash: 'ab'.repeat(32),
          articleKey: 'ab'.repeat(32),
          highlightId: null,
          day: day(),
          expiresAt: now + MINUTE,
          createdAt: now,
          updatedAt: now,
        })
      )
      expect(await errorCode(save(w, r))).toBe('TAB_FIRST_TIP_HELD')
      await set(w, hold, { status: 'failed' })
      expect((await save(w, r)).status).toBe('unsigned')
    })

    it('not while the state of the Tab was not read for long', async () => {
      const { w, r } = await highWorld()
      const config = await one(w, 'chainConfig')
      await set(w, config._id, { tabStateReadAt: 0 })
      expect(await errorCode(save(w, r))).toBe('SAVED_TIP_CLOSED')
      await checks(w)
      expect((await save(w, r)).status).toBe('unsigned')
    })

    it('never more than the most one tip may be', async () => {
      const { w, r } = await highWorld()
      vi.stubEnv('TAB_TIP_MAX', '1000000')
      expect(await errorCode(save(w, r))).toBe('TAB_ABOVE_TIP_MAX')
      vi.stubEnv('TAB_TIP_MAX', '')
      expect((await save(w, r)).status).toBe('unsigned')
    })

    it('never by a reader who tipped before from another address', async () => {
      const { w } = await sent()
      await feesHigh(w)
      const r = await newcomer(w)
      const tab = await one(w, 'tabAccounts')
      await set(w, tab._id, { userId: r.id })
      expect(await errorCode(save(w, r))).toBe('SAVED_TIP_NOT_FIRST')
      await set(w, tab._id, { userId: tab.userId })
      expect((await save(w, r)).status).toBe('unsigned')
    })

    it('keeps the first press of a page that names its press, and nothing for another page', async () => {
      const { w, r } = await highWorld()
      const other = await newcomer(w)
      const third = await newcomer(w)
      const [pressId, first] = [nextPress(), nextPress()]
      const newId = () => `${START_TEXT}-${nextPress()}`
      await save(w, r)
      expect(await one(w, 'savedTipPresses')).toBeNull()
      const kept = async (by: Reader, o: SaveOptions) => {
        const { requestId } = await save(w, by, o)
        const savedTipId = (await rowOf(w, requestId))._id
        // Asked again: the same tip, and nothing more is kept.
        await save(w, by, { ...o, requestId })
        const rows = await w.t.run((ctx) =>
          ctx.db.query('savedTipPresses').collect()
        )
        return rows.filter((x) => x.savedTipId === savedTipId)
      }
      expect(await kept(other, { requestId: newId(), pressId })).toMatchObject([
        { userId: other.id, firstPressId: pressId },
      ])
      expect(
        await kept(third, { requestId: newId(), pressId, first })
      ).toMatchObject([{ userId: third.id, firstPressId: first }])
    })

    it('never where a tip of that first press is known already', async () => {
      const { w } = await sent()
      await feesHigh(w)
      const r = await newcomer(w)
      const [pressId, first] = [nextPress(), nextPress()]
      const requestId = `${START_TEXT}-${nextPress()}`
      // Set by hand: who has a tip has an account, and that alone refuses.
      const { _id, _creationTime, tabReceiptId, ...tip } = await one(w, 'tips')
      const press = await one(w, 'tipPresses')
      const prepareId = await w.t.run((ctx) =>
        ctx.db.insert('tips', {
          ...tip,
          tipperId: r.id,
          requestId: nextPress(),
          clientRef: 'ab'.repeat(16),
        })
      )
      await w.t.run((ctx) => {
        const { _id: id, _creationTime: at, ...row } = press
        return ctx.db.insert('tipPresses', {
          ...{ ...row, prepareId, userId: r.id, firstPressId: first },
        })
      })
      const o = { requestId, pressId }
      expect(await errorCode(save(w, r, { ...o, first }))).toBe(
        'SAVED_TIP_NOT_FIRST'
      )
      expect((await save(w, r, o)).status).toBe('unsigned')
    })
  })

  describe('the signature', () => {
    const answer = (x: Part, signature: string) =>
      as(x.w, x.r).mutation(api.savedTips.sign, {
        requestId: x.s.requestId,
        signature,
      })

    it('has a form, whatever became of the tip', async () => {
      const x = await ready()
      const good = signatureOf(x.s, x.r)
      await drop(x)
      expect(await errorCode(answer(x, 'no-signature'))).toBe(
        'TAB_INVALID_SIGNATURE'
      )
      expect(await answer(x, good)).toEqual({
        status: 'ended',
        reason: 'dropped',
      })
    })

    it('of a tip that was sent is answered to its own key only', async () => {
      const x = await sent()
      const sentAt = x.row.sentAt
      expect(await answer(x, signatureOf(x.s, x.r))).toEqual({
        status: 'sent',
        sentAt,
      })
      expect(await errorCode(answer(x, signatureOf(x.s, seedOf(9))))).toBe(
        'SAVED_TIP_SIGNED'
      )
    })

    it('sent again after the seven days: the tip has ended', async () => {
      const x = await ready()
      vi.advanceTimersByTime(SAVED_LIFE_MS)
      expect(await answer(x, signatureOf(x.s, x.r))).toEqual({
        status: 'ended',
        reason: 'expired',
      })
      expect((await row(x)).signature).toBeUndefined()
    })

    it('is not taken while the switch is off, nor for an article that is gone', async () => {
      const { w, r } = await highWorld()
      const s = await save(w, r)
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      expect(await errorCode(sign(w, r, s))).toBe('FIRST_TIP_SAVED_OFF')
      expect((await rowOf(w, s.requestId)).status).toBe('unsigned')
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', 'true')
      await set(w, w.articleId, { published: false })
      expect(await sign(w, r, s)).toEqual({
        status: 'ended',
        reason: 'article-gone',
      })
      expect(await rowOf(w, s.requestId)).toMatchObject({
        status: 'ended',
        reason: 'article-gone',
      })
      expect((await rowOf(w, s.requestId)).signedAt).toBeUndefined()
    })
  })

  describe('what the reader is told', () => {
    it('that the seven days are over, before any pass has written it', async () => {
      const x = await ready()
      vi.advanceTimersByTime(SAVED_LIFE_MS)
      expect(await mine(x.w, x.r)).toMatchObject({
        state: 'ended',
        reason: 'expired',
      })
      expect((await row(x)).status).toBe('saved')
    })

    it('of a changed account once the full check has written it', async () => {
      const x = await ready()
      await setAccount(x.w, x.r, { stage: 'conflict' })
      expect((await mine(x.w, x.r))?.state).toBe('saved')
      await x.w.t.mutation(internal.savedTips.checkOne, { tipId: x.tipId })
      expect(await mine(x.w, x.r)).toMatchObject({
        state: 'ended',
        reason: 'account',
      })
    })

    it('never as sent once it was closed unpaid', async () => {
      const x = await sent()
      expect((await mine(x.w, x.r))?.state).toBe('sent')
      const receipt = await one(x.w, 'tabReceipts')
      const pair = await one(x.w, 'tabVouchers')
      await set(x.w, receipt._id, { status: 'UNPAID' })
      await set(x.w, receipt.tipRowId, { status: 'UNPAID' })
      await set(x.w, pair._id, { state: 'UNPAID' })
      const told = { state: 'ended', reason: 'other' }
      expect(await mine(x.w, x.r)).toMatchObject(told)
      // The same to who presses in that moment, and to a repeated signature.
      expect(await drop(x)).toEqual(told)
      expect(await sign(x.w, x.r, x.s)).toEqual({
        status: 'ended',
        reason: 'other',
      })
    })

    it('a tip taken back twice is told the same twice', async () => {
      const x = await ready()
      const told = { state: 'ended', reason: 'dropped' }
      expect(await drop(x)).toEqual(told)
      const before = await row(x)
      vi.advanceTimersByTime(MINUTE)
      expect(await drop(x)).toEqual(told)
      expect(await row(x)).toEqual(before)
    })

    it('an article taken down has no link, and keeps the title it was saved with', async () => {
      const x = await ready()
      expect((await mine(x.w, x.r)) as { path?: string }).toMatchObject({
        path: '/writer/on-writing-well',
      })
      await set(x.w, x.w.articleId, { published: false, title: 'Changed' })
      expect(await mine(x.w, x.r)).toMatchObject({
        path: null,
        title: 'The title of on-writing-well',
        writer: 'A Writer',
      })
    })

    it('what was read is written as ended, and a tip that waits was not read', async () => {
      const x = await ready()
      const next = await otherSession(x.w, x.r)
      const seen = () =>
        as(x.w, x.r, next).mutation(api.savedTips.seen, {
          requestId: x.s.requestId,
        })
      await seen()
      expect(await row(x)).toMatchObject({ status: 'saved' })
      expect((await row(x)).seenAt).toBeUndefined()
      await x.w.t.run((ctx) => ctx.db.delete(x.r.sessionId))
      await seen()
      expect(await row(x)).toMatchObject({
        status: 'ended',
        reason: 'signed-out',
        seenAt: expect.any(Number),
      })
      expect((await row(x)).signature).toBeUndefined()
    })

    it('no new start for an account in conflict, its address recorded or not', async () => {
      const x = await ready()
      await accountMade(x.w, x.r)
      await drop(x)
      expect(await mine(x.w, x.r)).toEqual(again(x.r))
      await setAccount(x.w, x.r, { stage: 'conflict' })
      expect(await mine(x.w, x.r)).toBeNull()
    })

    it('a tip the reader ended does not close the offer, before any pass', async () => {
      const x = await ready()
      await feesHigh(x.w)
      expect((await offerFor(x.w, x.r)).mode).toBe('none')
      const next = await otherSession(x.w, x.r)
      await x.w.t.run((ctx) => ctx.db.delete(x.r.sessionId))
      expect((await offerFor(x.w, x.r, next)).mode).toBe('save')
    })
  })

  describe('an ordinary tip once it was sent', () => {
    type Press = {
      id: string
      press: string
      seen: string | null
      waited: boolean
      at: number
    }
    /** A press of the reader now. `ready`: it did not wait. `known`: its page
     * knows the reader's number. */
    const down = async (
      x: Part,
      { ready = false, known = true } = {}
    ): Promise<Press> => {
      const now = await as(x.w, x.r).query(api.balance.tipRevision, {})
      return {
        id: `${now!.revision.split(':')[0]}-${nextPress()}`,
        press: nextPress(),
        seen: known ? now!.revision : null,
        waited: !ready,
        at: Date.now(),
      }
    }
    /** The server's answer to its prepare, and whether it is a tip by the
     * page's own rule. */
    const ask = async (
      x: Part,
      p: Press,
      o: {
        cents?: number
        replaces?: string
        highlight?: typeof HIGHLIGHT
        left?: string[]
      } = {}
    ) => {
      const answer = await as(x.w, x.r).mutation(api.tabs.prepareTip, {
        requestId: p.id,
        articleId: x.w.articleId,
        keyId: 0,
        amountCents: o.cents ?? 10,
        ...(o.highlight ? { highlight: o.highlight } : {}),
        ...(o.replaces ? { replacesRequestId: o.replaces } : {}),
        pressId: p.press,
        seenRevision: p.seen,
        leftPressId: o.left ?? [],
        ...(o.left?.length ? { firstPressId: o.left.at(-1)! } : {}),
      })
      const prepared = toSign(answer) as ReturnType<typeof toSign> & OtherTips
      const { seen, waited, at } = p
      const clocks = (wall: number) => ({ steady: null, wall })
      return {
        prepared,
        others: prepared.otherOpen,
        isTip: !crossed(
          { seen, waited, down: clocks(at), step: null },
          prepared,
          clocks(Date.now())
        ),
      }
    }
    /** The page lets go of a press that is no tip. */
    const release = async (x: Part, p: Press) =>
      expect(
        await as(x.w, x.r).mutation(api.tabs.releasePrepare, {
          ...{ requestId: p.id, pressId: p.press, leftPressId: [] },
        })
      ).toBe(true)
    /** A minute passes, and a press goes out. */
    const next = async (x: Part, o: Parameters<typeof down>[1] = {}) => {
      vi.advanceTimersByTime(MINUTE)
      await checks(x.w)
      const p = await down(x, o)
      const answer = await ask(x, p)
      if (!answer.isTip) await release(x, p)
      return { ...answer, p }
    }
    const told = (x: Part) =>
      as(x.w, x.r).mutation(api.savedTips.seen, { requestId: x.s.requestId })
    const WAITED = [
      ['that waited', {}],
      ['that waited, on a page that knows no number', { known: false }],
      ['on a page that knows no number', { ready: true, known: false }],
    ] as const

    it.each(WAITED)(
      'a press %s is none until the reader was told, and then the next one is',
      async (_, how) => {
        const x = await sent()
        expect(await next(x, how)).toMatchObject({
          others: [x.s.requestId],
          isTip: false,
        })
        await told(x)
        expect(await next(x, how)).toMatchObject({ others: [], isTip: true })
      }
    )

    it.each(['article', 'passage'] as const)(
      'a ready press on a second browser for the same saved %s tip cannot sign again before the result',
      async (kind) => {
        const highlight = kind === 'passage' ? HIGHLIGHT : undefined
        const x = await ready({}, highlight ? { highlight } : {})
        await pass(x.w)
        const first = await row(x)
        expect(first.status).toBe('sent')
        expect(first.seenAt).toBeUndefined()
        // This session has the latest balance number but no local note.
        const second = {
          ...x,
          r: { ...x.r, sessionId: await otherSession(x.w, x.r) },
        }
        vi.advanceTimersByTime(MINUTE)
        await checks(x.w)
        const p = await down(second, { ready: true })
        const choice = {
          cents: first.amountCents,
          ...(highlight ? { highlight } : {}),
        }
        expect(p.seen).not.toBeNull()
        const stopped = await ask(second, p, choice)
        expect(stopped.isTip).toBe(false)
        expect(stopped.others).toContain(x.s.requestId)
        expect(stopped.prepared.sameSavedTip).toBe(x.s.requestId)
        // The ready button of an earlier release refuses to sign
        // when the answer has no revision.
        expect(stopped.prepared).not.toHaveProperty('revision')
        expect(stopped.prepared.stoppedRevision?.from).toBe(p.seen)
        // The gift can answer for the same prepare. A page that cannot
        // cache a stopped answer will ask tabs.prepareTip again below.
        const gift = await as(second.w, second.r).mutation(
          internal.practiceStore.prepareFirstTip,
          {
            userId: second.r.id,
            keyId: 0,
            requestId: p.id,
            articleId: second.w.articleId,
            amountCents: choice.cents,
            ...(highlight ? { highlight } : {}),
            pressId: p.press,
            seenRevision: p.seen,
          }
        )
        expect(gift).not.toHaveProperty('revision')
        expect(gift).toMatchObject({
          sameSavedTip: x.s.requestId,
          stoppedRevision: stopped.prepared.stoppedRevision,
        })
        expect((await all(x.w)).receipts).toHaveLength(1)

        // The first prepare answer is lost. A different browser hears
        // the outcome in between. Retrying the same press is still unsafe.
        vi.advanceTimersByTime(100)
        await told(x)
        vi.advanceTimersByTime(100)
        const again = await ask(second, p, choice)
        expect(again.isTip).toBe(false)
        expect(again.prepared.sameSavedTip).toBe(x.s.requestId)
        expect(again.prepared).not.toHaveProperty('revision')
        expect(again.prepared.stoppedRevision).toEqual(
          stopped.prepared.stoppedRevision
        )
        await release(second, p)

        // A fresh, deliberate press for those very words is allowed.
        const fresh = await down(second, { ready: true })
        const next = await ask(second, fresh, choice)
        expect(next.isTip).toBe(true)
        expect(next.others).not.toContain(x.s.requestId)
        expect(next.prepared).not.toHaveProperty('stoppedRevision')
        expect(next.prepared.revision?.from).toBe(fresh.seen)
        const accepted = await as(second.w, second.r).mutation(
          api.tabs.submitTip,
          {
            prepareId: next.prepared.prepareId,
            receipt: next.prepared.receipt,
            signature: signatureOf(next.prepared, second.r),
            pressId: fresh.press,
          }
        )
        expect(accepted.status).toBe('ACCEPTED')
        const { receipts, tips } = await all(x.w)
        expect(receipts).toHaveLength(2)
        expect(
          tips.filter((t) => t.tabReceiptId).map((t) => t.amountCents)
        ).toEqual([first.amountCents, first.amountCents])
      }
    )

    it.each(['article', 'passage'] as const)(
      'lost release of a repeat %s tip allows a new press under its id only after the result',
      async (kind) => {
        const line = kind === 'passage' ? { highlight: HIGHLIGHT } : {}
        const x = await ready({}, line)
        await pass(x.w)
        const page = {
          ...x,
          r: { ...x.r, sessionId: await otherSession(x.w, x.r) },
        }
        vi.advanceTimersByTime(MINUTE)
        await checks(x.w)
        const choice = { cents: 100, ...line }
        const first = await down(page, { ready: true })
        const blocked = await ask(page, first, choice)
        expect(blocked.isTip).toBe(false)
        expect(blocked.prepared.sameSavedTip).toBe(x.s.requestId)

        // Neither release reaches the server. Another tap in the meantime
        // takes over the prepare, but a refusal is not the saved tip's result.
        const take = async () => ({
          ...(await down(page, { ready: true })),
          id: first.id,
        })
        vi.advanceTimersByTime(100)
        const rapid = await take()
        const second = await ask(page, rapid, {
          ...choice,
          left: [first.press],
        })
        expect(second.isTip).toBe(false)
        expect(second.prepared.sameSavedTip).toBe(x.s.requestId)
        expect(second.prepared.prepareId).toBe(blocked.prepared.prepareId)
        expect((await all(x.w)).receipts).toHaveLength(1)

        vi.advanceTimersByTime(100)
        await told(page)
        const seenAt = (await row(x)).seenAt
        expect(seenAt).toBeDefined()
        vi.advanceTimersByTime(100)
        const fresh = await take()
        const { prepared, isTip } = await ask(page, fresh, {
          ...choice,
          left: [rapid.press, first.press],
        })
        expect(isTip).toBe(true)
        expect(prepared.sameSavedTip).toBeUndefined()
        expect(prepared.prepareId).toBe(blocked.prepared.prepareId)
        const step = await x.w.t.run(async (ctx) =>
          (await ctx.db.query('tipPresses').collect()).find(
            (p) => p.pressId === fresh.press
          )
        )
        expect(step?.steppedAt).toBeGreaterThan(seenAt!)
        const accepted = await as(page.w, page.r).mutation(api.tabs.submitTip, {
          prepareId: prepared.prepareId,
          receipt: prepared.receipt,
          signature: signatureOf(prepared, page.r),
          pressId: fresh.press,
        })
        expect(accepted.status).toBe('ACCEPTED')
        expect((await all(x.w)).receipts).toHaveLength(2)
      }
    )

    it.each(['article', 'passage'] as const)(
      'a ready press for the same amount but a different target from a saved %s tip stays available',
      async (kind) => {
        const x = await ready(
          {},
          kind === 'passage' ? { highlight: HIGHLIGHT } : {}
        )
        await pass(x.w)
        expect((await row(x)).status).toBe('sent')
        vi.advanceTimersByTime(MINUTE)
        await checks(x.w)
        const choice = {
          cents: 100,
          ...(kind === 'article' ? { highlight: HIGHLIGHT } : {}),
        }
        const p = await down(x, { ready: true })
        const answer = await ask(x, p, choice)
        expect(answer.others).toEqual([x.s.requestId])
        expect(answer.isTip).toBe(true)
        expect(answer.prepared).not.toHaveProperty('sameSavedTip')
        await release(x, p)
      }
    )

    it('a reader who waits each time and is never told gets through with the first press that is ready', async () => {
      const x = await sent()
      for (const [, how] of WAITED)
        expect((await next(x, how)).isTip).toBe(false)
      const { isTip, others, prepared, p } = await next(x, { ready: true })
      expect(isTip).toBe(true)
      expect(others).toEqual([x.s.requestId])
      const accepted = await as(x.w, x.r).mutation(api.tabs.submitTip, {
        prepareId: prepared.prepareId,
        receipt: prepared.receipt,
        signature: signatureOf(prepared, x.r),
        pressId: p.press,
      })
      expect(accepted.status).toBe('ACCEPTED')
      const { receipts, tips } = await all(x.w)
      expect(receipts).toHaveLength(2)
      expect(
        tips.filter((t) => t.tabReceiptId).map((t) => t.amountCents)
      ).toEqual([100, 10])
    })

    it('a stopped press keeps its step under a new request id after the result', async () => {
      const x = await sent()
      const choice = { cents: x.row.amountCents }
      vi.advanceTimersByTime(MINUTE)
      await checks(x.w)
      const p = await down(x, { ready: true })
      const original = await ask(x, p, choice)
      expect(original.isTip).toBe(false)
      expect(original.prepared.stoppedRevision).toBeDefined()
      vi.advanceTimersByTime(MINUTE)
      await told(x)
      vi.advanceTimersByTime(MINUTE)
      await checks(x.w)
      const renewed = { ...p, id: (await down(x)).id }
      const retry = await ask(x, renewed, { ...choice, replaces: p.id })
      expect(retry.isTip).toBe(false)
      expect(retry.prepared.sameSavedTip).toBe(x.s.requestId)
      expect(retry.prepared).not.toHaveProperty('revision')
      expect(retry.prepared.stoppedRevision).toEqual(
        original.prepared.stoppedRevision
      )
      expect((await all(x.w)).receipts).toHaveLength(1)
    })

    it('a page that names no press receives no step for a different choice', async () => {
      const x = await sent()
      vi.advanceTimersByTime(MINUTE)
      await checks(x.w)
      const answer = await as(x.w, x.r).mutation(api.tabs.prepareTip, {
        requestId: nextPress(),
        articleId: x.w.articleId,
        keyId: 0,
        amountCents: 10,
      })
      expect(answer).toHaveProperty('prepareId')
      expect(answer).not.toHaveProperty('revision')
      expect(answer).not.toHaveProperty('stoppedRevision')
      expect(answer).not.toHaveProperty('sameSavedTip')
      expect((await all(x.w)).receipts).toHaveLength(1)
    })

    it('the same press again hears what its first answer said, whatever was told since', async () => {
      const x = await sent()
      vi.advanceTimersByTime(MINUTE)
      await checks(x.w)
      // Both answers are lost: one from before the reader was told, one after.
      const before = await down(x)
      await ask(x, before)
      vi.advanceTimersByTime(MINUTE)
      await told(x)
      vi.advanceTimersByTime(MINUTE)
      await checks(x.w)
      const after = await down(x)
      await ask(x, after, { cents: 11 })
      const named = { others: [x.s.requestId], isTip: false }
      expect(await ask(x, before)).toMatchObject(named)
      // Also under a new id.
      const renewed = { ...before, id: (await down(x)).id }
      expect(await ask(x, renewed, { replaces: before.id })).toMatchObject(
        named
      )
      expect((await ask(x, after, { cents: 11 })).others).not.toContain(
        x.s.requestId
      )
    })

    it('one that was prepared before it was sent does not hear of it', async () => {
      const x = await sent()
      const p = await down(x)
      await ask(x, p)
      await set(x.w, x.row._id, { sentAt: Date.now() + SECOND })
      expect((await ask(x, p)).others).toEqual([])
    })

    it('one that was sent, or told, in the very moment of its step is named', async () => {
      const x = await sent()
      const p = await down(x)
      await ask(x, p)
      const { steppedAt } = await x.w.t.run(
        async (ctx) =>
          (await ctx.db.query('tipPresses').collect()).find(
            (row) => row.pressId === p.press
          )!
      )
      const named = [x.s.requestId]
      const edges: [Fields, string[]][] = [
        [{ sentAt: steppedAt }, named],
        [{ sentAt: steppedAt + 1 }, []],
        [{ sentAt: steppedAt, seenAt: steppedAt }, named],
        [{ seenAt: steppedAt + 1 }, named],
        [{ seenAt: steppedAt - 1 }, []],
      ]
      for (const [fields, others] of edges) {
        await set(x.w, x.row._id, fields)
        expect([fields, (await ask(x, p)).others]).toEqual([fields, others])
      }
    })

    it('a browser that left it closes nothing: the press is none until the reader was told', async () => {
      const x = await sent()
      const pair = `${x.r.id}|${x.r.sessionId}`
      const clocks = () => ({ steady: null, wall: Date.now() })
      const rule = createPressRule({ pair, comparesTips: () => true })
      leftTips.leave(pair, {
        ...{ articleId: x.w.articleId, amountCents: 100, highlight: null },
        ...{ requestId: x.s.requestId, madeAt: clocks() },
        ...{ names: [nextPress()], first: nextPress() },
      })
      const closed: unknown[] = []
      const isTip = async () => {
        const { p, prepared } = await next(x)
        const { press: id, seen, waited, at } = p
        const pressed = { steady: null, wall: at }
        return rule.isTip(
          { id, seen, waited, down: pressed, names: [], madeAt: pressed },
          prepared,
          clocks(),
          async (args) => {
            const answer = await as(x.w, x.r).mutation(
              api.tabs.releasePrepare,
              args
            )
            closed.push([args.requestId, answer])
            return answer
          }
        )
      }
      expect(await isTip()).toBe(false)
      expect(closed).toEqual([[x.s.requestId, false]])
      await told(x)
      expect(await isTip()).toBe(true)
      expect(closed).toHaveLength(1)
      leftTips.clear()
    })

    it('goes by the one that the reader is told of', async () => {
      const x = await sent()
      const { _id, _creationTime, ...copy } = x.row
      const add = (fields: Fields) =>
        x.w.t.run((ctx) =>
          ctx.db.insert('savedTips', {
            ...copy,
            requestId: nextPress(),
            createdAt: Date.now(),
            ...fields,
          })
        )
      // Nothing was ever signed of this one, so it is told to nobody.
      await add({ status: 'ended', reason: 'expired', signedAt: undefined })
      expect((await mine(x.w, x.r))?.state).toBe('sent')
      expect((await next(x)).others).toEqual([x.s.requestId])
      // From here on only the newer one is told: the older one never is.
      const newer = await add({ status: 'ended', reason: 'dropped' })
      expect((await mine(x.w, x.r))?.state).toBe('ended')
      expect(await next(x)).toMatchObject({ others: [], isTip: true })
      await set(x.w, newer, { seenAt: Date.now() })
      expect((await mine(x.w, x.r))?.state).not.toBe('sent')
    })

    it('one that was closed unpaid stops nothing: it is not told as sent', async () => {
      const x = await sent()
      const receipt = await one(x.w, 'tabReceipts')
      const pair = await one(x.w, 'tabVouchers')
      await set(x.w, receipt._id, { status: 'UNPAID' })
      await set(x.w, receipt.tipRowId, { status: 'UNPAID' })
      await set(x.w, pair._id, { state: 'UNPAID' })
      expect((await mine(x.w, x.r))?.state).toBe('ended')
      // That writer is not paid by this reader any more: a tip to another one.
      const articleId = await x.w.t.run(async (ctx) => {
        const [writer, article, anchor] = [
          (await ctx.db.get(x.w.writerId))!,
          (await ctx.db.get(x.w.articleId))!,
          (await ctx.db.query('chainArticles').first())!,
        ].map(({ _id, _creationTime, ...row }) => row)
        const authorId = await ctx.db.insert('users', {
          ...(writer as Doc<'users'>),
          ...{ username: 'another', email: 'another@example.test' },
          stellarAddress: OTHER_WRITER,
        })
        const id = await ctx.db.insert('articles', {
          ...(article as Doc<'articles'>),
          ...{ authorId, authorUsername: 'another' },
        })
        await ctx.db.insert('chainArticles', {
          ...(anchor as Doc<'chainArticles'>),
          ...{ articleId: id, articleKey: 'cd'.repeat(32) },
          authorAddress: OTHER_WRITER,
        })
        return id
      })
      const other = { ...x, w: { ...x.w, articleId } }
      expect(await next(other)).toMatchObject({ others: [], isTip: true })
    })

    it('all that is read for a press stays within one transaction, with the most saved and prepared', async () => {
      const { w, r } = await highWorld({}, true)
      const s = await saved(w, r)
      await feesLow(w)
      await pass(w)
      const { _id, _creationTime, ...copy } = await rowOf(w, s.requestId)
      expect(copy.status).toBe('sent')
      await w.t.run(async (ctx) => {
        for (let i = 1; i < 2 * SAVES_PER_DAY; i++)
          await ctx.db.insert('savedTips', {
            ...copy,
            ...{ requestId: nextPress(), createdAt: Date.now() + i },
            ...{ status: 'ended', reason: 'expired', signedAt: undefined },
          })
      })
      const x = { w, r, s, tipId: _id }
      for (let cents = 1; cents < 99; cents++)
        await ask(x, await down(x, { ready: true }), { cents })
      const { others } = await ask(x, await down(x), { cents: 99 })
      expect(others).toContain(s.requestId)
      expect(others!.length).toBeGreaterThan(98)
    })
  })

  describe('whether it may still be sent', () => {
    const chainArticle = (w: World) => one(w, 'chainArticles')
    type Change = (x: Part) => Promise<unknown>
    const rows: [string, string, Change][] = [
      [
        'its days are over, and the switch is off',
        'expired',
        async () => {
          vi.advanceTimersByTime(SAVED_LIFE_MS)
          vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
        },
      ],
      [
        'it was saved on another network',
        'reset',
        (x) => set(x.w, x.tipId, { network: 'MAINNET' }),
      ],
      [
        'it was saved before the contracts were reset',
        'reset',
        (x) => set(x.w, x.tipId, { chainEpoch: 'an-earlier-epoch' }),
      ],
      [
        'the article is not registered any more',
        'reset',
        async (x) => {
          const { _id } = await chainArticle(x.w)
          await x.w.t.run((ctx) => ctx.db.delete(_id))
        },
      ],
      [
        'the article is registered under another key',
        'text-changed',
        async (x) =>
          set(x.w, (await chainArticle(x.w))._id, {
            articleKey: 'cd'.repeat(32),
          }),
      ],
      [
        'the payout has two parts, both of this writer',
        'payout-changed',
        async (x) =>
          set(x.w, (await chainArticle(x.w))._id, {
            splits: [
              { recipient: WRITER, bps: 5_000 },
              { recipient: WRITER, bps: 5_000 },
            ],
          }),
      ],
      [
        'the whole payout goes to someone else',
        'payout-changed',
        async (x) =>
          set(x.w, (await chainArticle(x.w))._id, {
            splits: [{ recipient: OTHER_WRITER, bps: 10_000 }],
          }),
      ],
      [
        'the contract at the address is not the one Quilltip made',
        'account',
        (x) => setAccount(x.w, x.r, { error: 'NOT_OUR_CREATION' }),
      ],
      [
        'another first gift was asked for the same key',
        'account',
        (x) =>
          x.w.t.run(async (ctx) => {
            const now = Date.now()
            await ctx.db.insert('practiceGrants', {
              userId: x.r.id,
              reader: x.r.address,
              kind: 'session',
              amount: '1',
              cents: 500,
              devicePublicKey: x.r.device,
              expectedEvent: 'session_granted',
              day: day(),
              status: 'pending',
              createdAt: now,
              updatedAt: now,
            })
          }),
      ],
      [
        'the account has a balance its gift did not open',
        'account',
        (x) =>
          x.w.t.run(async (ctx) => {
            const now = Date.now()
            await ctx.db.insert('tabAccounts', {
              userId: x.r.id,
              readerAddress: x.r.address,
              network: 'TESTNET',
              chainEpoch: EPOCH,
              tabContractId: TAB,
              status: 'OPEN',
              confirmedBalance: '0',
              outstanding: '0',
              acceptedToday: '0',
              acceptedDay: day(),
              settledSinceBalance: [],
              pendingKeys: [],
              createdAt: now,
              updatedAt: now,
            })
          }),
      ],
    ]

    it.each(rows)('no more when %s (%s)', async (_, reason, change) => {
      const { w, r } = await highWorld()
      const s = await saved(w, r)
      const x = { w, r, s, tipId: (await rowOf(w, s.requestId))._id }
      const check = () =>
        w.t.mutation(internal.savedTips.checkOne, { tipId: x.tipId })
      expect(await check()).toBeNull()
      await change(x)
      expect(await check()).toBe(reason)
      expect(await row(x)).toMatchObject({ status: 'ended', reason })
      expect((await row(x)).signature).toBeUndefined()
    })

    it('no more when the reader has a tip under another address', async () => {
      const first = await sent()
      const { w } = first
      await feesHigh(w)
      const r = await newcomer(w)
      const s = await saved(w, r)
      const { _id: tipId } = await rowOf(w, s.requestId)
      const check = () => w.t.mutation(internal.savedTips.checkOne, { tipId })
      expect(await check()).toBeNull()
      const tab = await one(w, 'tabAccounts')
      await set(w, tab._id, { userId: r.id })
      expect(await check()).toBe('account')
    })

    it('the reader’s part: each thing that was there at the signature', async () => {
      const x = await ready()
      const { w, r, tipId } = x
      const asked = async (now = Date.now()) =>
        w.t.run(async (ctx) =>
          readerEnded(ctx, (await ctx.db.get(tipId))!, now)
        )
      const other = await newcomer(w)
      const passkey = await passkeyOf(w, r)
      const session = await w.t.run((ctx) => ctx.db.get(r.sessionId))
      const binding = await w.t.run(
        async (ctx) =>
          (await ctx.db.query('passkeySessionBindings').collect()).find(
            (b) => b.sessionId === r.sessionId
          )!
      )
      const login = await w.t.run(
        async (ctx) =>
          (await ctx.db.query('authAccounts').collect()).find(
            (a) => a.userId === r.id
          )!
      )
      expect(await asked()).toBeNull()
      const end = (await row(x)).expiresAt
      expect([await asked(end - 1), await asked(end)]).toEqual([
        null,
        'expired',
      ])
      const { account } = passkey
      const facts: [string, string, Fields, Fields][] = [
        [r.sessionId, 'signed-out', { userId: other.id }, { userId: r.id }],
        [
          r.sessionId,
          'signed-out',
          { expirationTime: Date.now() },
          { expirationTime: session!.expirationTime },
        ],
        [
          passkey._id,
          'account',
          { account: { ...account!, contractId: elsewhere } },
          { account },
        ],
        [
          passkey._id,
          'account',
          { account: { ...account!, stage: 'conflict' } },
          { account },
        ],
        [
          tipId,
          'account',
          { credentialId: 'another-passkey' },
          { credentialId: passkey.credentialId },
        ],
        [binding._id, 'account', { generation: 1 }, { generation: 0 }],
        [login._id, 'account', { userId: other.id }, { userId: r.id }],
      ]
      for (const [id, reason, change, back] of facts) {
        await set(w, id, change)
        expect([change, await asked()]).toEqual([change, reason])
        await set(w, id, back)
        expect(await asked()).toBeNull()
      }
      await w.t.run((ctx) => ctx.db.delete(r.id))
      expect(await asked()).toBe('account')
    })

    it('it moves to a new session of the same passkey only', async () => {
      const { w, r, tipId } = await ready()
      const move = (credentialId: string, previous: string | null) =>
        w.t.run(async (ctx) => {
          const now = Date.now()
          const o = { userId: r.id, previous, credentialId, now }
          return (await savedTipToMove(ctx, o))?._id ?? null
        })
      const { credentialId } = await passkeyOf(w, r)
      expect(await move(credentialId, r.sessionId)).toBe(tipId)
      expect(await move('another-passkey', r.sessionId)).toBeNull()
      expect(await move(credentialId, null)).toBeNull()
    })
  })

  describe('the queue', () => {
    it('ends a tip that was never signed when its minutes are over, and no other', async () => {
      const { w, r } = await highWorld()
      const old = await save(w, r)
      vi.advanceTimersByTime(MINUTE)
      const late = await save(w, await newcomer(w))
      vi.advanceTimersByTime(UNSIGNED_LIFE_MS - MINUTE + SECOND)
      await w.t.mutation(internal.savedTips.pass, {})
      expect(await rowOf(w, old.requestId)).toMatchObject({
        status: 'ended',
        reason: 'expired',
      })
      expect((await rowOf(w, late.requestId)).status).toBe('unsigned')
    })

    it('a refusal ends a signed tip only', async () => {
      const { w, r } = await highWorld()
      const s = await save(w, r)
      const { _id: tipId } = await rowOf(w, s.requestId)
      const end = () =>
        w.t.mutation(internal.savedTips.endOne, {
          tipId,
          reason: 'PRACTICE_GIFT_TOO_SMALL',
        })
      await end()
      expect((await rowOf(w, s.requestId)).status).toBe('unsigned')
      await sign(w, r, s)
      await end()
      expect(await rowOf(w, s.requestId)).toMatchObject({
        status: 'ended',
        reason: 'price',
      })
    })

    it('starts nothing with the switch off, near the end of a tip, or with an open alert', async () => {
      const x = await ready()
      const start = () => x.w.t.mutation(internal.savedTips.startNext, {})
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      expect(await start()).toBeNull()
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', 'true')
      const { expiresAt } = await row(x)
      await set(x.w, x.tipId, { expiresAt: Date.now() + LAST_START_MS })
      expect(await start()).toBeNull()
      await set(x.w, x.tipId, { expiresAt })
      const open = await alert(x.w)
      expect(await start()).toBeNull()
      expect((await row(x)).runningUntil).toBeUndefined()
      await set(x.w, open, { acknowledgedAt: Date.now() })
      await set(x.w, x.tipId, {
        expiresAt: Date.now() + LAST_START_MS + SECOND,
      })
      expect(await start()).toBe(x.tipId)
    })
  })

  describe('the next step', () => {
    const step = (x: Part) =>
      x.w.t.mutation(internal.savedTips.step, { tipId: x.tipId })

    it('none when a check ends the tip, and its end is written', async () => {
      const x = await ready()
      expect((await step(x)).do).toBe('deploy')
      await set(x.w, x.w.articleId, { published: false })
      expect(await step(x)).toEqual({ do: 'stop' })
      expect(await row(x)).toMatchObject({
        status: 'ended',
        reason: 'article-gone',
      })
    })

    it.each([
      ['about to be made', { stage: 'pending' }, DEPLOY_LEASE_MS, 'look'],
      ['being made', { stage: 'deploying' }, DEPLOY_LEASE_MS, 'look'],
      [
        'tried again soon',
        { stage: 'failed', retrying: true },
        RETRY_LOST_MS,
        'wait',
      ],
    ])(
      'an account that is %s is left alone for its time',
      async (_, change, ms, answer) => {
        const x = await ready()
        await setAccount(x.w, x.r, {
          ...change,
          updatedAt: Date.now() - ms + SECOND,
        })
        expect(await step(x)).toEqual({ do: answer, why: 'account' })
        await setAccount(x.w, x.r, {
          updatedAt: Date.now() - ms - SECOND,
        })
        expect((await step(x)).do).toBe('deploy')
      }
    )

    it('no account and no gift is started near the end of the tip', async () => {
      const x = await ready()
      await set(x.w, x.tipId, { expiresAt: Date.now() + LAST_START_MS })
      expect(await step(x)).toEqual({ do: 'wait', why: 'late' })
      await set(x.w, x.tipId, {
        expiresAt: Date.now() + LAST_START_MS + SECOND,
      })
      expect((await step(x)).do).toBe('deploy')
    })

    it('the gift only once the account’s address is recorded for the reader', async () => {
      const x = await ready()
      await setAccount(x.w, x.r, { stage: 'deployed' })
      expect(await step(x)).toEqual({ do: 'wait', why: 'account' })
      await accountMade(x.w, x.r)
      expect((await step(x)).do).toBe('gift')
    })

    it('a gift on its way is looked for, and accepted only once it is there', async () => {
      const x = await funded()
      const { status, indexedAt } = x.gift
      await set(x.w, x.gift._id, { status: 'pending' })
      expect(await step(x)).toEqual({ do: 'look', why: 'gift' })
      await set(x.w, x.gift._id, { status, indexedAt: undefined })
      expect(await step(x)).toEqual({ do: 'look', why: 'index' })
      await set(x.w, x.gift._id, { indexedAt })
      expect(await step(x)).toEqual({ do: 'accept' })
    })

    const amountOf = async (x: Part) => (await row(x)).amount
    const misfits: [string, (x: Part, by: number) => Promise<unknown>][] = [
      [
        'the Tab takes no tip so small',
        async (x, by) =>
          set(x.w, (await one(x.w, 'chainConfig'))._id, {
            minTip: plus(await amountOf(x), by),
          }),
      ],
      [
        'the Tab takes no tip so large',
        async (x, by) =>
          vi.stubEnv('TAB_TIP_MAX', plus(await amountOf(x), -by)),
      ],
    ]
    it.each(misfits)(
      'ends for the price when %s, and goes on at its very amount',
      async (_, make) => {
        const x = await ready()
        await make(x, 0)
        expect((await step(x)).do).toBe('deploy')
        await make(x, 1)
        expect(await step(x)).toEqual({ do: 'stop' })
        expect(await row(x)).toMatchObject({
          status: 'ended',
          reason: 'price',
        })
      }
    )

    it('ends for the price when a gift is less than the tip in cents, whatever XLM costs', async () => {
      const x = await ready()
      const price = await one(x.w, 'xlmPriceCache')
      await set(x.w, price._id, { priceUsd: PRICE * 0.4 })
      vi.stubEnv('PRACTICE_GIFT_CENTS', '100')
      expect((await step(x)).do).toBe('deploy')
      vi.stubEnv('PRACTICE_GIFT_CENTS', '99')
      expect(await step(x)).toEqual({ do: 'stop' })
      expect((await row(x)).reason).toBe('price')
    })
  })

  describe('the acceptance', () => {
    const accept = (x: Part) =>
      x.w.t.mutation(internal.savedTips.accept, { tipId: x.tipId })

    it.each<[string, Fields]>([
      ['not sent yet', { status: 'pending' }],
      ['not seen on the network yet', { indexedAt: undefined }],
      ['for another account', { reader: elsewhere }],
      ['for no saved tip', { savedTipId: undefined }],
    ])('waits while its gift is %s', async (_, change) => {
      const x = await funded()
      const was = Object.fromEntries(
        Object.keys(change).map((k) => [k, (x.gift as Fields)[k]])
      )
      await set(x.w, x.gift._id, change)
      expect(await accept(x)).toEqual({ status: 'wait', why: 'gift' })
      expect((await all(x.w)).receipts).toEqual([])
      await set(x.w, x.gift._id, was)
      expect((await accept(x)).status).toBe('sent')
    })

    it('waits while the account’s address is not recorded for the reader', async () => {
      const x = await funded()
      const { stellarAddressVerifiedAt } = (await x.w.t.run((ctx) =>
        ctx.db.get(x.r.id)
      ))!
      await set(x.w, x.r.id, { stellarAddressVerifiedAt: undefined })
      expect(await accept(x)).toEqual({ status: 'wait', why: 'account' })
      await set(x.w, x.r.id, { stellarAddressVerifiedAt })
      expect((await accept(x)).status).toBe('sent')
    })

    it('ends a tip that a check ends, with its reason', async () => {
      const x = await funded()
      await set(x.w, x.w.articleId, { published: false })
      expect(await accept(x)).toEqual({
        status: 'ended',
        reason: 'article-gone',
      })
      expect((await row(x)).signature).toBeUndefined()
      expect((await all(x.w)).receipts).toEqual([])
    })

    it('once: asked again, it says what became of the tip', async () => {
      const x = await funded()
      const first = await accept(x)
      vi.advanceTimersByTime(MINUTE)
      expect(await accept(x)).toEqual(first)
      expect((await all(x.w)).receipts).toHaveLength(1)
      const y = await funded()
      await drop(y)
      expect(await accept(y)).toEqual({ status: 'ended', reason: 'dropped' })
      expect((await all(y.w)).receipts).toEqual([])
    })

    it('asks for the payment to the writer, as every accepted tip does', async () => {
      const x = await funded({ TAB_SETTLE_AFTER_ACCEPT_MS: '' })
      const asked = () =>
        x.w.t.run(async (ctx) =>
          (await ctx.db.query('chainLeases').collect()).some(
            (l) => l.name === SETTLE_REQUEST_LEASE
          )
        )
      expect(await asked()).toBe(false)
      await accept(x)
      expect(await asked()).toBe(true)
    })

    describe('beside the other tips of its first press', () => {
      /** A saved tip of the press `first`, its gift there. */
      const offered = async (
        o: SaveOptions = {},
        before?: Parameters<typeof ready>[2]
      ) => {
        const first = nextPress()
        const requestId = `${START_TEXT}-${nextPress()}`
        const x = await funded({}, { requestId, pressId: first, ...o }, before)
        return { ...x, first }
      }
      type Offered = Awaited<ReturnType<typeof offered>>
      /** The same tip, asked by a page. */
      const ask = (
        x: Offered,
        o: { press?: string; first?: string; id?: string; replaces?: string }
      ) =>
        as(x.w, x.r).mutation(api.tabs.prepareTip, {
          requestId: o.id ?? `${START_TEXT}-${nextPress()}`,
          articleId: x.w.articleId,
          keyId: 0,
          amountCents: 100,
          pressId: o.press ?? nextPress(),
          seenRevision: null,
          leftPressId: [x.first],
          firstPressId: o.first ?? x.first,
          ...(o.replaces ? { replacesRequestId: o.replaces } : {}),
        }) as Promise<{ prepareId: Id<'tips'> }>
      /** While saved tips are switched off, one holds no other tip back. */
      const switchedOff = async <V>(work: () => Promise<V>): Promise<V> => {
        vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
        try {
          return await work()
        } finally {
          vi.stubEnv('FIRST_TIP_SAVED_ENABLED', 'true')
        }
      }
      /** An open tip of that press, made as the article had other words. */
      const openTip = async (x: Offered) => {
        const article = await one(x.w, 'chainArticles')
        await set(x.w, article._id, { contentHash: 'ab'.repeat(32) })
        const requestId = `${START_TEXT}-${nextPress()}`
        const p = await switchedOff(() =>
          ask(x, { press: x.first, id: requestId })
        )
        await set(x.w, article._id, { contentHash: article.contentHash })
        return { ...p, requestId }
      }
      const release = (x: Offered, requestId: string) =>
        as(x.w, x.r).mutation(api.tabs.releasePrepare, {
          requestId,
          pressId: x.first,
        })

      it('a page that offers the tip again hears that it was sent', async () => {
        const x = await offered()
        expect((await accept(x)).status).toBe('sent')
        for (const id of [`none-${x.first}`, `${START_TEXT}-${nextPress()}`])
          for (const o of [{ id }, { replaces: id }])
            expect(await ask(x, o)).toMatchObject({
              accepted: true,
              requestId: x.s.requestId,
            })
        expect((await all(x.w)).receipts).toHaveLength(1)
      })

      it('each id that its press brought leads to it', async () => {
        const [first, press] = [nextPress(), nextPress()]
        const [none, lost] = [`none-${first}`, `${START_TEXT}-${nextPress()}`]
        for (const replaces of [none, lost]) {
          const x = await offered({
            pressId: press,
            first: 'offered',
            replaces,
          })
          expect((await accept(x)).status).toBe('sent')
          // Another tab has that id alone, or the saved tip's own.
          for (const id of [replaces, x.s.requestId])
            for (const o of [{ first: id }, { first: id, replaces: id }])
              expect(await ask(x, o)).toMatchObject({
                accepted: true,
                requestId: x.s.requestId,
              })
          expect((await all(x.w)).receipts).toHaveLength(1)
        }
      })

      /** The names that the server joined, sorted in each group. */
      const joined = (w: World) =>
        w.t.run(async ({ db }) => {
          const groups: Set<string>[] = []
          for (const join of await db.query('joinedPresses').collect()) {
            const pair = [join.firstPressId, join.otherPressId]
            const mine = groups.filter((g) => pair.some((each) => g.has(each)))
            const all = new Set([...mine.flatMap((g) => [...g]), ...pair])
            groups.splice(0, 9, ...groups.filter((g) => !mine.includes(g)), all)
          }
          return groups.map((g) => [...g].sort())
        })

      it('an id that it brought has a tip of another first press: each name leads to the saved one', async () => {
        const [first, pressId, theirs] = [nextPress(), nextPress(), nextPress()]
        const [requestId, replaces] = [1, 2].map(
          () => `${START_TEXT}-${nextPress()}`
        ) as [string, string]
        const x = await offered(
          { requestId, replaces, pressId, first },
          // Set by hand: a page that asked for a gift can leave such a tip.
          (w, r) =>
            w.t.run(async ({ db }) => {
              const { authorId, title, slug } = (await db.get(w.articleId))!
              const at = Date.now() - 1
              const prepareId = await db.insert('tips', {
                ...{ articleId: w.articleId, tipperId: r.id, authorId },
                ...{ articleTitle: title, articleSlug: slug },
                ...{ amountUsd: 1, amountCents: 100, channel: 'tab' },
                ...{ requestId: replaces, clientRef: 'ce'.repeat(16) },
                ...{ status: 'EXPIRED', createdAt: at, updatedAt: at },
              })
              await db.insert('tipPresses', {
                ...{ prepareId, userId: r.id, pressId: theirs },
                ...{
                  firstPressId: theirs,
                  seen: 'null',
                  step: { from: '0', to: '1' },
                },
                ...{ steppedAt: at, beforeAt: null, firstAt: at },
              })
            })
        )
        expect(await joined(x.w)).toEqual([
          [first, requestId, replaces, theirs].sort(),
        ])
        expect((await accept(x)).status).toBe('sent')
        for (const name of [theirs, replaces, requestId, first])
          expect(await ask(x, { first: name })).toMatchObject({
            accepted: true,
            requestId,
          })
        expect((await all(x.w)).receipts).toHaveLength(1)
      })

      it('one that was dropped never gets a tip, and its id still leads to the next', async () => {
        const [first, dropped] = [nextPress(), `${START_TEXT}-${nextPress()}`]
        const x = await offered(
          {
            pressId: nextPress(),
            first,
            replaces: `${START_TEXT}-${nextPress()}`,
          },
          async (w, r) => {
            const o = { requestId: dropped, pressId: nextPress(), first }
            await saved(w, r, o)
            await as(w, r).mutation(api.savedTips.drop, { requestId: dropped })
          }
        )
        expect((await accept(x)).status).toBe('sent')
        // Another tab has that id alone.
        for (const o of [{}, { id: dropped }, { replaces: dropped }])
          expect(await ask(x, { first: dropped, ...o })).toMatchObject({
            accepted: true,
            requestId: x.s.requestId,
          })
        expect((await all(x.w)).receipts).toHaveLength(1)
      })

      it('its own press is joined with its id, and one that is refused joins nothing', async () => {
        const x = await offered()
        const own = [[x.first, x.s.requestId].sort()]
        expect(await joined(x.w)).toEqual(own)
        // An id that names the press is that press.
        const third = await newcomer(x.w)
        const pressId = nextPress()
        await save(x.w, third, { requestId: `none-${pressId}`, pressId })
        expect(await joined(x.w)).toEqual(own)
        const other = await newcomer(x.w)
        const requestId = `${START_TEXT}-${nextPress()}`
        const o = { requestId, pressId: nextPress(), first: nextPress() }
        const replaces = `none-${o.first}`
        const refused = (more: SaveOptions) =>
          errorCode(save(x.w, other, { ...o, replaces, ...more }))
        expect(await refused({ cents: 101 })).toBe('SAVED_TIP_AMOUNT')
        for (const bad of ['', 'a b', 'a'.repeat(101)])
          expect(await refused({ replaces: bad })).toBe('SAVED_TIP_INVALID')
        expect(await joined(x.w)).toEqual(own)
      })

      it('waits while one of them can still be sent', async () => {
        const x = await offered()
        const p = await openTip(x)
        expect(await accept(x)).toEqual({ status: 'wait', why: 'other-tip' })
        expect((await all(x.w)).receipts).toEqual([])
        expect(await release(x, p.requestId)).toBe(true)
        expect((await accept(x)).status).toBe('sent')
        expect((await all(x.w)).receipts).toHaveLength(1)
      })

      it('goes on with what it found: each of their names leads to it', async () => {
        const x = await offered()
        const p = await openTip(x)
        expect(await release(x, p.requestId)).toBe(true)
        // A server of an earlier release put another one in its place, and
        // kept no first press.
        const next = nextPress()
        await x.w.t.run(async ({ db }) => {
          const { _id, _creationTime, ...row } = (await db.get(p.prepareId))!
          await db.insert('tips', {
            ...(row as Omit<Doc<'tips'>, '_id' | '_creationTime'>),
            requestId: next,
            clientRef: 'cd'.repeat(16),
          })
          await db.patch(p.prepareId, { replacedByRequestId: next })
        })
        expect((await accept(x)).status).toBe('sent')
        expect(await ask(x, { first: next, replaces: next })).toMatchObject({
          accepted: true,
          requestId: x.s.requestId,
        })
        expect((await all(x.w)).receipts).toHaveLength(1)
      })

      it.each(['more of them than are read', 'one that cannot be found'])(
        'ends, and holds no other tip back: %s',
        async (how) => {
          const x = await offered()
          const p = await openTip(x)
          expect(await release(x, p.requestId)).toBe(true)
          // Set by hand: a page cannot leave either of the two.
          await x.w.t.run(async ({ db }) => {
            if (how === 'one that cannot be found')
              return db.patch(p.prepareId, { replacedByRequestId: nextPress() })
            const { _id, _creationTime, ...row } = (await db.get(p.prepareId))!
            const [press] = await db.query('tipPresses').collect()
            const { _id: id, _creationTime: at, ...kept } = press!
            for (let i = 0; i < MOST_OF_ONE_PRESS; i++) {
              const prepareId = await db.insert('tips', {
                ...(row as Omit<Doc<'tips'>, '_id' | '_creationTime'>),
                requestId: nextPress(),
              })
              await db.insert('tipPresses', { ...kept, prepareId })
            }
          })
          expect(await accept(x)).toEqual({ status: 'ended', reason: 'other' })
          const { saved: rows, receipts } = await all(x.w)
          expect(rows).toMatchObject([{ status: 'ended' }])
          expect(receipts).toEqual([])
          expect(
            await as(x.w, x.r).mutation(api.tabs.prepareTip, {
              requestId: nextPress(),
              articleId: x.w.otherArticleId,
              keyId: 0,
              amountCents: 50,
            })
          ).toMatchObject({ existing: false })
        }
      )
    })

    const prepare = async (
      x: Part,
      o: { tipId?: Id<'savedTips'>; requestId?: string } = {}
    ) => {
      const tip = await row(x)
      return x.w.t.run((ctx) =>
        prepareTabTip(ctx, {
          sessionId: tip.sessionId,
          userId: x.r.id,
          requestId: o.requestId ?? tip.requestId,
          articleId: tip.articleId,
          keyId: 0,
          amountCents: tip.amountCents,
          saved: {
            tipId: o.tipId ?? tip._id,
            clientRef: tip.clientRef,
            priceUsd: tip.priceUsd,
            source: tip.priceSource,
            fetchedAt: tip.priceFetchedAt,
          },
          now: Date.now(),
        })
      )
    }

    it('its price is taken for this tip and this request only, with its gift on its way', async () => {
      const x = await funded()
      await feesHigh(x.w)
      const other = await newcomer(x.w)
      const { requestId } = await saved(x.w, other)
      const { _id: otherTip } = await rowOf(x.w, requestId)
      const refused = async (o?: Parameters<typeof prepare>[1]) =>
        expect(await errorCode(prepare(x, o))).toBe('HOLD_NOT_LIVE')
      await refused({ tipId: otherTip })
      await refused({ requestId: 'another-request' })
      await set(x.w, x.tipId, { grantId: undefined })
      await refused()
      await set(x.w, x.tipId, { grantId: x.gift._id })
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      await refused()
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', 'true')
      expect((await prepare(x)).receipt.seq).toBe(1)
    })

    it('a tip with no gift yet stands in the way of no other tip', async () => {
      const x = await ready()
      await accountMade(x.w, x.r)
      const own = () =>
        errorCode(
          as(x.w, x.r).mutation(api.tabs.prepareTip, {
            requestId: 'another',
            articleId: x.w.otherArticleId,
            keyId: 0,
            amountCents: 50,
          })
        )
      const before = await own()
      expect(before).not.toBe('TAB_FIRST_TIP_HELD')
      await drop(x)
      expect(await own()).toBe(before)
    })
  })

  describe('the offer', () => {
    it('no tip is saved with an open alert, a gift under the Tab’s least, or a gift under $1', async () => {
      const { w, r } = await highWorld()
      const closed = async () => {
        expect((await offerFor(w)).mode).toBe('none')
        expect(await errorCode(save(w, r))).toBe('SAVED_TIP_CLOSED')
      }
      const open = await alert(w)
      await closed()
      await set(w, open, { acknowledgedAt: Date.now() })
      const { _id, warnings } = await service(w, 'practice')
      await set(w, _id, { warnings: [...warnings, 'gift_below_min_deposit'] })
      await closed()
      await set(w, _id, { warnings })
      vi.stubEnv('PRACTICE_GIFT_CENTS', '99')
      await closed()
      vi.stubEnv('PRACTICE_GIFT_CENTS', '100')
      expect((await offerFor(w)).mode).toBe('save')
      expect((await save(w, r)).status).toBe('unsigned')
    })

    it('none with the switch off, whoever asks', async () => {
      const { w } = await highWorld()
      const asked = () =>
        w.t.run(async (ctx) => {
          const found = await savedOffer(ctx, {
            now: Date.now(),
            pressed: true,
          })
          return found?.giftCents ?? null
        })
      expect(await asked()).toBe(500)
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      expect(await asked()).toBeNull()
    })

    it('nothing is offered while the fee was not read, and a fee over its cap is one that waits', async () => {
      const { w } = await highWorld()
      const way = async () =>
        w.t.run(async (ctx) => (await firstTipWay(ctx)).way)
      const { _id, warnings } = await service(w, 'practice')
      await set(w, _id, { warnings: ['grant_not_simulated'] })
      expect(await way()).toBe('none')
      expect((await offerFor(w)).mode).toBe('none')
      // By what the last check found alone, before it is written as waiting.
      for (const name of ['sponsor', 'practice'] as const)
        await set(w, (await service(w, name))._id, {
          warnings: [],
          feeCalm: undefined,
        })
      expect(await way()).toBe('now')
      await set(w, _id, { warnings })
      expect(await way()).toBe('later')
    })

    it('a fee that comes down once is no offer of a gift yet', async () => {
      const { w } = await highWorld()
      net.giftFee = 1_300_000
      net.deployFee = 900_000
      vi.advanceTimersByTime(10 * MINUTE)
      await checks(w)
      expect((await offerFor(w)).mode).toBe('save')
      // No room for another saved tip: still nothing, not a gift.
      await set(w, (await service(w, 'practice'))._id, { spendable: '0' })
      expect((await offerFor(w)).mode).toBe('none')
      vi.advanceTimersByTime(10 * MINUTE)
      await checks(w)
      expect((await offerFor(w)).mode).toBe('grant')
    })

    it('a refused fee is noted only with the switch on', async () => {
      const w = await world({ FIRST_TIP_SAVED_ENABLED: '' })
      await checks(w)
      const noted = async () => {
        await w.t.mutation(internal.sponsorStore.noteGiftFee, {})
        return (await service(w, 'practice')).feeCalm
      }
      expect(await noted()).toBeUndefined()
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', 'true')
      expect(await noted()).toBe(0)
    })

    it('none for who had a first gift, and the ordinary one to all once the switch is off', async () => {
      const done = await sent()
      expect((await offerFor(done.w)).mode).toBe('grant')
      expect((await offerFor(done.w, done.r)).mode).toBe('none')
      const x = await ready()
      expect((await offerFor(x.w, x.r)).mode).toBe('none')
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      expect((await offerFor(x.w, x.r)).mode).toBe('grant')
    })

    it('the passkey used again moves no tip while the switch is off', async () => {
      const x = await ready()
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      vi.advanceTimersByTime(1_000)
      const next = await as(x.w, x.r).mutation(internal.passkeys.recordSignIn, {
        rowId: (await passkeyOf(x.w, x.r))._id,
        counter: 0,
        backedUp: true,
        nonce: 'switched-off',
        origin: 'http://localhost',
        rpId: 'localhost',
        expiresAt: Date.now() + MINUTE,
      })
      expect(next.sessionId).not.toBe(x.r.sessionId)
      expect((await row(x)).sessionId).toBe(x.r.sessionId)
    })
  })

  describe('the money', () => {
    const DAILY = '26400000000'
    const room = (w: World, over: Fields = {}) =>
      w.t.run((ctx) =>
        savedGiftHasRoom(ctx, {
          cfg: { ...practiceConfig(), ...over },
          gift: GIFT,
          day: day(),
        })
      )
    const roomToSave = (w: World, over: Fields = {}) =>
      w.t.run(async (ctx) => {
        const rows = await ctx.db.query('signerReadiness').collect()
        return saveRoom(ctx, {
          cfg: { ...practiceConfig(), ...over },
          gift: GIFT,
          practice: rows.find((x) => x.service === 'practice')!,
          sponsor: rows.find((x) => x.service === 'sponsor')!,
          now: Date.now(),
        })
      })
    const kept = (w: World, o: { daily?: bigint; feeBudget?: bigint } = {}) =>
      w.t.run(async (ctx) => {
        const asked = {
          daily: o.daily ?? BigInt(DAILY),
          feeBudget: o.feeBudget ?? practiceConfig().dailyFeeBudgetStroops,
          gift: GIFT,
          day: day(),
          now: Date.now(),
        }
        return {
          money: await moneyKeptForSaved(ctx, asked),
          fees: await feesKeptForSaved(ctx, asked),
        }
      })
    const half = BigInt(DAILY) / BigInt(2)

    it('a gift has room to the last unit of each limit, and not one more', async () => {
      const w = await world()
      await checks(w)
      const fees = practiceConfig().dailyFeeBudgetStroops
      const limits: [string, (by: number) => Promise<boolean>][] = [
        [
          'the day',
          async (by) => {
            await today(w, { givenStroops: plus(DAILY, by - Number(GIFT)) })
            return room(w)
          },
        ],
        [
          'the day’s fees',
          async (by) => {
            const feeStroops = (fees - GRANT_FEE_COMMIT + BigInt(by)).toString()
            await today(w, { feeStroops })
            return room(w)
          },
        ],
        [
          'the saved tips’ part of the day',
          async (by) => {
            await today(w, { savedStroops: plus(half - GIFT, by) })
            return room(w)
          },
        ],
        [
          'the total',
          (by) => room(w, { totalBudgetStroops: GIFT - BigInt(by) }),
        ],
      ]
      for (const [name, has] of limits) {
        await today(w, {
          givenStroops: '0',
          feeStroops: '0',
          savedStroops: '0',
        })
        expect([name, await has(0)]).toEqual([name, true])
        expect([name, await has(1)]).toEqual([name, false])
      }
    })

    it('no room while the Tab’s own limits were not read', async () => {
      const w = await world()
      await checks(w)
      expect([await room(w), (await roomToSave(w)).ok]).toEqual([true, true])
      await set(w, (await service(w, 'practice'))._id, {
        grantLimits: undefined,
      })
      expect([await room(w), (await roomToSave(w)).ok]).toEqual([false, false])
    })

    it('a day of fees for one gift has that one, and no second', async () => {
      const w = await world()
      await checks(w)
      const allows = () =>
        w.t.run((ctx) =>
          savedShareAllows(ctx, {
            daily: BigInt(DAILY),
            feeBudget: GRANT_FEE_COMMIT,
            gift: GIFT,
            day: day(),
          })
        )
      expect(await allows()).toBe(true)
      await today(w, { savedFeeStroops: '1' })
      expect(await allows()).toBe(false)
    })

    it('one more may wait only while the total has a gift for all of them', async () => {
      const { w, r } = await highWorld()
      const ok = async (total: bigint) =>
        (await roomToSave(w, { totalBudgetStroops: total })).ok
      const ONE = BigInt(1)
      const TWO = BigInt(2)
      expect([await ok(GIFT), await ok(GIFT - ONE)]).toEqual([true, false])
      await saved(w, r)
      expect([await ok(GIFT * TWO), await ok(GIFT * TWO - ONE)]).toEqual([
        true,
        false,
      ])
    })

    it('one connection may always save one, however short the queue is', async () => {
      const w = await world()
      await checks(w)
      const spendable = ((GIFT + GRANT_FEE_COMMIT) * BigInt(2)).toString()
      await set(w, (await service(w, 'practice'))._id, { spendable })
      expect(await roomToSave(w)).toEqual({ ok: true, perConnection: 1 })
    })

    it('nothing is kept with the switch off, nor for a tip that has its gift', async () => {
      const x = await ready()
      const one = { money: GIFT, fees: GRANT_FEE_COMMIT }
      const none = { money: BigInt(0), fees: BigInt(0) }
      expect(await kept(x.w)).toEqual(one)
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', '')
      expect(await kept(x.w)).toEqual(none)
      const y = await funded()
      expect((await row(y)).status).toBe('saved')
      expect(await kept(y.w)).toEqual(none)
    })

    it('what saved tips used of their half is not kept again, and never less than nothing', async () => {
      const { w } = await highWorld()
      for (let i = 0; i < 3; i++) await saved(w, await newcomer(w))
      const FOUR = BigInt(4)
      const small = { daily: GIFT * FOUR, feeBudget: GRANT_FEE_COMMIT * FOUR }
      const used = (gifts: number) =>
        today(w, {
          savedStroops: (GIFT * BigInt(gifts)).toString(),
          savedFeeStroops: (GRANT_FEE_COMMIT * BigInt(gifts)).toString(),
        })
      for (const [gifts, left] of [
        [0, 2],
        [1, 1],
        [2, 0],
        [3, 0],
      ] as const) {
        await used(gifts)
        expect(await kept(w, small)).toEqual({
          money: GIFT * BigInt(left),
          fees: GRANT_FEE_COMMIT * BigInt(left),
        })
      }
    })

    it('the last gift the day’s fees have is kept: the offer is closed, and so is the gift itself', async () => {
      const x = await ready({
        PRACTICE_DAILY_FEE_BUDGET_STROOPS: (
          GRANT_FEE_COMMIT * BigInt(2)
        ).toString(),
      })
      await today(x.w, { feeStroops: GRANT_FEE_COMMIT.toString() })
      const other = await newcomer(x.w)
      await accountMade(x.w, other)
      expect((await offerFor(x.w)).mode).toBe('none')
      expect(await errorCode(reserve(x.w, other))).toBe('PRACTICE_BUSY')
      await drop(x)
      expect((await offerFor(x.w)).mode).toBe('grant')
      expect(await reserve(x.w, other)).toMatchObject({ reader: other.address })
    })

    it('a reader’s next practice money leaves the kept gift, and takes nothing when it sends nothing', async () => {
      const done = await sent()
      const { w, r } = done
      await feesHigh(w)
      const other = { w, r: await newcomer(w), s: done.s, tipId: done.tipId }
      other.s = await saved(w, other.r)
      await feesLow(w)
      vi.advanceTimersByTime(DAY)
      await checks(w)
      const refill = async () =>
        (await as(w, r).query(api.balance.session, {}))?.practice.refillFor
      // The Tab's own day has four gifts; three are given, one is kept.
      net.dailyCap = (GIFT * BigInt(4)).toString()
      await checks(w)
      const refillFor = await refill()
      expect(refillFor).toEqual(expect.any(String))
      await today(w, { givenStroops: (GIFT * BigInt(3)).toString() })
      expect(await refill()).toBeUndefined()
      const next = (o: Fields) => reserve(w, r, { kind: 'gift', ...o })
      const more = { refillFor, devicePublicKey: undefined }
      expect(await errorCode(next(more))).toBe('PRACTICE_BUSY')
      // XLM is worth three times as much: the tokens are there already.
      await checks(w, { price: PRICE * 3 })
      await today(w, { givenStroops: DAILY })
      expect(await next({ devicePublicKey: undefined })).toMatchObject({
        amount: '0',
      })
      await drop(other)
    })
  })

  /** The reservation `practice.sendSaved` makes, or any other first gift. */
  const reserve = (w: World, r: Reader, over: Fields = {}) => {
    const cfg = practiceConfig()
    return w.t.mutation(internal.practiceStore.reserve, {
      userId: r.id,
      kind: 'session',
      cents: cfg.giftCents,
      marginPct: cfg.marginPct,
      minGrantStroops: cfg.minGrantStroops.toString(),
      devicePublicKey: r.device,
      sessionId: r.sessionId,
      passphrase: PASSPHRASE,
      tabContractId: TAB,
      chainEpoch: EPOCH,
      dailyBudgetStroops: cfg.dailyBudgetStroops.toString(),
      totalBudgetStroops: cfg.totalBudgetStroops.toString(),
      readerDailyStroops: cfg.readerDailyStroops.toString(),
      readerTotalStroops: cfg.readerTotalStroops.toString(),
      dailyFeeBudgetStroops: cfg.dailyFeeBudgetStroops.toString(),
      keyDays: cfg.keyDays,
      now: Date.now(),
      ...over,
    } as never) as Promise<{ grantId: Id<'practiceGrants'>; reader: string }>
  }

  describe('the gift of a saved tip', () => {
    /** Its account is there, long after the passkey was used. */
    async function open(over: Record<string, string> = {}) {
      const x = await ready(over)
      await accountMade(x.w, x.r)
      const give = (o: Fields = {}) =>
        reserve(x.w, x.r, { savedTipId: x.tipId, ...o })
      return { ...x, give }
    }

    it('is counted as the saved tips’ part of the day, its fee too', async () => {
      const x = await open()
      const { grantId } = await x.give()
      expect((await row(x)).grantId).toBe(grantId)
      expect(await one(x.w, 'practiceDays')).toMatchObject({
        givenStroops: GIFT.toString(),
        savedStroops: GIFT.toString(),
        feeStroops: GRANT_FEE_COMMIT.toString(),
        savedFeeStroops: GRANT_FEE_COMMIT.toString(),
      })
    })

    type Open = Awaited<ReturnType<typeof open>>
    const refusals: [string, string, (x: Open) => Promise<Fields | void>][] = [
      [
        'the switch is off',
        'PRACTICE_TIP_ENDED',
        async () => void vi.stubEnv('FIRST_TIP_SAVED_ENABLED', ''),
      ],
      [
        'it is named for the tip of someone else',
        'PRACTICE_TIP_ENDED',
        async (x) => {
          await feesHigh(x.w)
          const { requestId } = await saved(x.w, await newcomer(x.w))
          return { savedTipId: (await rowOf(x.w, requestId))._id }
        },
      ],
      [
        'the tip names an earlier one',
        'PRACTICE_TIP_ENDED',
        async (x) => set(x.w, (await x.give()).grantId, { status: 'failed' }),
      ],
      [
        'the account is not there',
        'PRACTICE_TIP_ENDED',
        async (x) => {
          await setAccount(x.w, x.r, { stage: 'failed' })
          await set(x.w, x.r.id, { stellarAddressVerifiedAt: undefined })
        },
      ],
      [
        'the reader’s address is another one',
        'PRACTICE_TIP_ENDED',
        async (x) => set(x.w, x.r.id, { stellarAddress: elsewhere }),
      ],
      [
        'it is for another device key',
        'PRACTICE_TIP_ENDED',
        async () => ({ devicePublicKey: seedOf(9).device }),
      ],
      [
        'it is asked from another session',
        'PRACTICE_TIP_ENDED',
        async (x) => ({ sessionId: await otherSession(x.w, x.r) }),
      ],
      [
        'it covers the tip no more',
        'PRACTICE_GIFT_TOO_SMALL',
        async (x) => void (await checks(x.w, { price: PRICE * 6.5 })),
      ],
      [
        'the saved tips’ part of the day is given out',
        'PRACTICE_BUSY',
        async (x) => today(x.w, { savedStroops: '13200000000' }),
      ],
    ]
    it.each(refusals)('is refused when %s (%s)', async (_, code, change) => {
      const x = await open()
      const over = (await change(x)) ?? {}
      const before = (await all(x.w)).grants.length
      expect(await errorCode(x.give(over))).toBe(code)
      expect((await all(x.w)).grants).toHaveLength(before)
    })

    it('is given when none of that is so', async () => {
      const x = await open()
      expect(await x.give()).toMatchObject({ reader: x.r.address })
    })

    it('is signed only while its own tip waits for it', async () => {
      const x = await open()
      const { grantId } = await x.give()
      const claim = (name: string) =>
        x.w.t.mutation(internal.practiceStore.claimToSign, {
          grantId,
          claim: name,
          now: Date.now(),
        })
      const over = { ok: false, why: 'refused', code: 'PRACTICE_TIP_ENDED' }
      await set(x.w, x.tipId, { grantId: undefined })
      expect(await claim('one')).toEqual(over)
      await set(x.w, x.tipId, { grantId, status: 'ended' })
      expect(await claim('two')).toEqual(over)
      await set(x.w, x.tipId, { status: 'saved' })
      expect(await claim('three')).toEqual({ ok: true })
    })
  })

  describe('one run', () => {
    const run = (x: Part) =>
      during(x.w.t.action(internal.practice.sendSaved, { tipId: x.tipId }))

    it('makes no account while a service is not ready', async () => {
      const x = await ready()
      await set(x.w, (await service(x.w, 'practice'))._id, { ready: false })
      await run(x)
      expect(net.deployTries).toBe(0)
      expect(await row(x)).toMatchObject({ status: 'saved', tries: 1 })
    })

    it('makes no account while the gift’s fee cannot be read', async () => {
      const x = await ready()
      net.onSimulated = async () => {
        throw new Error('no answer')
      }
      await run(x)
      expect(net.deployTries).toBe(0)
      expect(await row(x)).toMatchObject({
        status: 'saved',
        tries: 1,
        lastWait: 'network',
      })
    })

    it('tries to make the account once, and leaves the rest to a later run', async () => {
      const x = await ready()
      net.deployFee = HIGH
      await run(x)
      expect(net.deployTries).toBe(1)
      expect(await row(x)).toMatchObject({
        status: 'saved',
        tries: 1,
        lastWait: 'deploy',
      })
    })

    it('a gift that covers the tip no more, found at the last moment, ends it', async () => {
      const x = await ready()
      await accountMade(x.w, x.r)
      net.onSimulated = async () => {
        net.onSimulated = null
        const price = await one(x.w, 'xlmPriceCache')
        await set(x.w, price._id, { priceUsd: PRICE * 6.5 })
      }
      await run(x)
      expect(await row(x)).toMatchObject({ status: 'ended', reason: 'price' })
      await nothingSent(x.w)
    })

    it('a gift the network confirms late is found in the same run', async () => {
      const x = await ready()
      net.result = 'not_found'
      const work = x.w.t.action(internal.practice.sendSaved, {
        tipId: x.tipId,
      })
      // The send stopped waiting for it, and the run looks for it.
      await settle(x.w)
      expect(await row(x)).toMatchObject({ status: 'saved', tries: 0 })
      net.result = 'success'
      await x.w.t.action(internal.practice.reconcile, {})
      await during(work)
      expect(sentGifts).toHaveLength(1)
      expect(await row(x)).toMatchObject({ status: 'sent', tries: 0 })
    })
  })
})
