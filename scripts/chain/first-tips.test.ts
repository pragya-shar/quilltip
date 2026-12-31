/// <reference types="vite/client" />
/**
 * The held first tip (convex/firstTips.ts): the page signs a newcomer's $1
 * tip before the practice money lands, Quilltip keeps the signature, and
 * accepts it itself with the existing prepare and `submitTabTip` once the
 * gift is sent and indexed and the account's deploy is recorded. Each test
 * names the rule it proves.
 */
import { signedInFixture } from './fixtures/liveCaller'
import { bindFixtureSession } from './fixtures/passkeySession'
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { HeldTip } from '../../convex/firstTips'
import {
  closeUnpaidPair,
  netOf,
  prepareTabTip,
} from '../../convex/lib/chain/tabLedger'
import {
  HOLD_GIFT_ASKS,
  HOLD_LIFE_MS,
  HOLDS_PER_DAY,
  failHoldsOfGift,
} from '../../convex/lib/chain/firstTipHold'
import { CHECK_STEP_MS, acceptHold } from '../../convex/firstTips'
import { START_TEXT, renewRevisions } from '../../convex/lib/chain/tipRevision'
import type { ActionCtx } from '../../convex/_generated/server'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import {
  TAB_STATE_MAX_AGE_MS,
  TAB_STATE_MAX_SILENCE_MS,
} from '../../convex/lib/chain/tabReadiness'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import {
  networkIdOf,
  receiptLeafHex,
  receiptsRootHex,
  voucherPayloadBytes,
} from '../../convex/lib/chain/voucher'
import { signEd25519 } from '../../lib/stellar/v2/tab/encoding'
import {
  ACCEPTOR_PUBLIC,
  EPOCH,
  HIGHLIGHT,
  HIGHLIGHT_PREFIX,
  LEDGER,
  PASSPHRASE,
  SESSION_PUBLIC,
  SESSION_SEED,
  SETTLER,
  TAB,
  TOKEN,
  VALID_UNTIL,
  OTHER_WRITER,
  VECTOR_RECEIPTS,
  WRITER,
  XLM,
  errorCode,
  ev,
  i128,
  ingest,
  modules,
  tabEvent,
  toSign,
  u32,
  withTabEnv,
  type T,
} from './tab-kit'
import { pageOf } from './fixtures/pageCaller'
import { notTheCaller, wholeStore } from './fixtures/wholeStore'

withTabEnv()

const DAY_MS = 86_400_000
const READER_C = StrKey.encodeContract(Buffer.alloc(32, 7))
const TREASURY = Keypair.fromRawEd25519Seed(
  new Uint8Array(32).fill(71)
).publicKey()
/** $5 at $1 per XLM, and the first tip, $1. */
const GIFT = BigInt(5) * XLM
const TIP = XLM
const TX = 'cd'.repeat(32)
const OTHER_SEED = new Uint8Array(32).fill(9)
const OTHER_PUBLIC = bytesToHex(
  Keypair.fromRawEd25519Seed(Buffer.from(OTHER_SEED)).rawPublicKey()
)

function practiceEnv() {
  vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'true')
  vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
  vi.stubEnv('PRACTICE_TREASURY_PUBLIC_KEY', TREASURY)
}

type Newcomer = {
  readerId: Id<'users'>
  sessionId: Id<'authSessions'>
  articleId: Id<'articles'>
  ownArticleId: Id<'articles'>
}

const articleDoc = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: HIGHLIGHT_PREFIX + HIGHLIGHT.text }],
    },
  ],
}

/**
 * A newcomer: a passkey account written a moment ago and not deployed (no
 * verified address), its passkey's session, a writer with a registered
 * article, the chain config, cursor and price.
 */
async function seedNewcomer(t: T): Promise<Newcomer> {
  practiceEnv()
  return t.run(async (ctx) => {
    const now = Date.now()
    const db = ctx.db
    const readerId = await db.insert('users', {
      username: 'newcomer',
      createdAt: now,
      updatedAt: now,
    })
    await db.insert('passkeyCredentials', {
      userId: readerId,
      credentialId: 'cred-newcomer',
      publicKey: 'pk',
      publicKeyRaw: '04'.padEnd(130, '0'),
      userHandle: 'handle',
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: READER_C,
        salt: '00'.repeat(32),
        deployer: 'G',
        network: PASSPHRASE,
        stage: 'pending' as const,
        attempts: 0,
        updatedAt: now,
      },
      createdAt: now,
      lastUsedAt: now,
    })
    await db.insert('authAccounts', {
      userId: readerId,
      provider: 'passkey',
      providerAccountId: 'cred-newcomer',
    })
    const sessionId = await db.insert('authSessions', {
      userId: readerId,
      expirationTime: now + DAY_MS,
    })
    await bindFixtureSession(ctx, sessionId)
    const writerId = await db.insert('users', {
      username: 'writer',
      email: 'writer@example.test',
      stellarAddress: WRITER,
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: now,
      updatedAt: now,
    })
    const article = (authorId: Id<'users'>, slug: string) =>
      db.insert('articles', {
        slug,
        title: slug,
        content: articleDoc,
        published: true,
        authorId,
        authorUsername: slug,
        createdAt: now,
        updatedAt: now,
      })
    const articleId = await article(writerId, 'on-writing-well')
    const ownArticleId = await article(readerId, 'my-own')
    for (const [id, key] of [
      [articleId, VECTOR_RECEIPTS[0]!.article_id],
      [ownArticleId, 'ef'.repeat(32)],
    ] as const) {
      await db.insert('chainArticles', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleId: id,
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
      priceUsd: 1,
      source: 'test',
      fetchedAt: now,
    })
    return { readerId, sessionId, articleId, ownArticleId }
  })
}

const asReader = (t: T, n: Newcomer) =>
  pageOf(t, `${n.readerId}|${n.sessionId}`)

let requestSeq = 0
const nextRequest = () => `press-${++requestSeq}`

async function hold(
  t: T,
  n: Newcomer,
  o: {
    requestId?: string
    device?: string
    extractable?: boolean
    cents?: number
    articleId?: Id<'articles'>
    highlight?: typeof HIGHLIGHT
    pressId?: string
  } = {}
): Promise<HeldTip> {
  return asReader(t, n).mutation(api.firstTips.hold, {
    devicePublicKey: o.device ?? SESSION_PUBLIC,
    extractable: o.extractable ?? false,
    requestId: o.requestId ?? nextRequest(),
    articleId: o.articleId ?? n.articleId,
    amountCents: o.cents ?? 100,
    ...(o.highlight ? { highlight: o.highlight } : {}),
    ...(o.pressId ? { pressId: o.pressId } : {}),
  })
}

/** The page's signature: the voucher over the held receipt, by `seed`. */
function signHeld(
  h: HeldTip,
  seed: Uint8Array = SESSION_SEED,
  publicKey = SESSION_PUBLIC
): string {
  const payload = voucherPayloadBytes({
    tab: h.tabContractId,
    networkId: networkIdOf(PASSPHRASE),
    reader: h.readerAddress,
    writer: h.writer,
    keyId: h.keyId,
    publicKey: hexToBytes(publicKey),
    cumulative: BigInt(h.receipt.cumulativeAfter),
    receiptsRoot: hexToBytes(
      receiptsRootHex([...h.leafHashes, receiptLeafHex(h.receipt)])
    ),
  })
  return bytesToHex(signEd25519(seed, payload))
}

async function signed(t: T, n: Newcomer, o: Parameters<typeof hold>[2] = {}) {
  const h = await hold(t, n, o)
  await asReader(t, n).mutation(api.firstTips.sign, {
    holdId: h.holdId,
    signature: signHeld(h),
  })
  return h
}

const sessionGranted = (device: string) => [
  ev.deposited(READER_C, GIFT, GIFT, { txHash: TX }),
  ev.keyRegistered(READER_C, 0, VALID_UNTIL, GIFT, {
    publicKey: device,
    txHash: TX,
  }),
  tabEvent(
    'session_granted',
    [TREASURY, READER_C],
    [
      ['key_id', u32(0)],
      ['amount', i128(GIFT)],
      ['spend_limit', i128(GIFT)],
      ['gift_after', i128(GIFT)],
    ],
    { txHash: TX }
  ),
]

/** The gift's phases, as `practiceStore` and the indexer record them. */
const gift = {
  async reserve(t: T, n: Newcomer, device = SESSION_PUBLIC) {
    return t.run(async (ctx) => {
      const now = Date.now()
      const cents = await ctx.db.query('practiceCents').collect()
      if (!cents.some((c) => c.userId === n.readerId)) {
        await ctx.db.insert('practiceCents', {
          userId: n.readerId,
          grantedCents: 0,
          spentCents: 0,
          updatedAt: now,
        })
      }
      return ctx.db.insert('practiceGrants', {
        sessionId: n.sessionId,
        userId: n.readerId,
        reader: READER_C,
        kind: 'session',
        amount: GIFT.toString(),
        cents: 500,
        devicePublicKey: device,
        expectedEvent: 'session_granted',
        day: new Date(now).toISOString().slice(0, 10),
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      })
    })
  },
  async send(t: T, grantId: Id<'practiceGrants'>) {
    await t.run((ctx) => ctx.db.patch(grantId, { txHash: TX }))
    await t.mutation(internal.practiceStore.finish, {
      grantId,
      txHash: TX,
      keyId: 0,
      ledger: LEDGER,
      now: Date.now(),
    })
  },
  async fail(
    t: T,
    grantId: Id<'practiceGrants'>,
    error = 'PRACTICE_FAILED',
    noFee = false
  ) {
    await t.mutation(internal.practiceStore.fail, {
      grantId,
      error,
      force: true,
      ...(noFee ? { noFee } : {}),
      now: Date.now(),
    })
  },
  async index(t: T, device = SESSION_PUBLIC) {
    await ingest(t, ...sessionGranted(device))
  },
  async deployRecorded(t: T, n: Newcomer) {
    await t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.patch(n.readerId, {
        stellarAddress: READER_C,
        stellarAddressVerifiedAt: now,
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
      const cred = (await ctx.db.query('passkeyCredentials').collect()).find(
        (c) => c.userId === n.readerId
      )!
      await ctx.db.patch(cred._id, {
        account: { ...cred.account!, stage: 'deployed' as const },
      })
    })
  },
  /** Every phase: reserved, sent, indexed, deploy recorded. */
  async land(t: T, n: Newcomer, device = SESSION_PUBLIC) {
    const grantId = await gift.reserve(t, n, device)
    await gift.send(t, grantId)
    await gift.deployRecorded(t, n)
    await gift.index(t, device)
    return grantId
  },
}

/**
 * Runs the scheduled functions through a hold's whole life and a little
 * more, the clock moving 5 s at a time, so each runs at its own time.
 */
async function drain(t: T) {
  for (let ms = 0; ms <= HOLD_LIFE_MS + 60_000; ms += 5_000) {
    vi.advanceTimersByTime(5_000)
    await t.finishInProgressScheduledFunctions()
  }
}

const acceptOne = (t: T, holdId: Id<'firstTipHolds'>) =>
  t.action(internal.firstTips.acceptOne, { holdId })

const holdRow = (t: T, holdId: Id<'firstTipHolds'>) =>
  t.run(async (ctx) => (await ctx.db.get(holdId))!)

const receipts = (t: T) => t.run((ctx) => ctx.db.query('tabReceipts').collect())

const tipRows = (t: T) =>
  t.run(async (ctx) => [
    ...(await ctx.db.query('tips').collect()),
    ...(await ctx.db.query('highlightTips').collect()),
  ])

const tabAccount = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('tabAccounts').collect()).find(
      (a) => a.readerAddress === READER_C
    )
  )

// ---------------------------------------------------------------------------

describe('1. the hold', () => {
  it('fixes a fresh account’s receipt at the current price', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n, { highlight: HIGHLIGHT })
    expect(h).toMatchObject({
      status: 'unsigned',
      tabContractId: TAB,
      readerAddress: READER_C,
      writer: WRITER,
      keyId: 0,
      seq: 1,
      cumulativeBefore: '0',
      amount: TIP.toString(),
      leafHashes: [],
      existing: false,
    })
    expect(h.receipt).toMatchObject({
      amount: TIP.toString(),
      cumulativeAfter: TIP.toString(),
      articleId: VECTOR_RECEIPTS[0]!.article_id,
      contentHash: VECTOR_RECEIPTS[0]!.content_hash,
      seq: 1,
    })
    expect(h.receipt.highlightId).toMatch(/^[0-9a-f]{64}$/)
    expect(h.expiresAt).toBe(Date.now() + HOLD_LIFE_MS)
    expect((await holdRow(t, h.holdId)).sessionId).toBe(n.sessionId)
    // Nothing anywhere else: no tip row, no receipt, no account.
    expect(await tipRows(t)).toEqual([])
    expect(await receipts(t)).toEqual([])
  })

  it('the same press again answers the same hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const a = await hold(t, n, { requestId: 'same' })
    const b = await hold(t, n, { requestId: 'same' })
    expect(b).toEqual({ ...a, existing: true, lifeMs: expect.any(Number) })
    // The life left, as of each answer: the page counts it on its own clock.
    expect(a.lifeMs).toBe(HOLD_LIFE_MS)
    expect(b.lifeMs).toBeLessThanOrEqual(a.lifeMs)
  })

  it('requires a binding for a new hold but lets an earlier hold finish', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const earlier = await hold(t, n)
    await t.run(async (ctx) => {
      const binding = await ctx.db.query('passkeySessionBindings').unique()
      await ctx.db.delete(binding!._id)
    })
    expect(await errorCode(hold(t, n, { requestId: 'next' }))).toBe(
      'SIGN_IN_AGAIN'
    )
    await asReader(t, n).mutation(api.firstTips.sign, {
      holdId: earlier.holdId,
      signature: signHeld(earlier),
    })
  })

  it('refuses a session older than 10 minutes', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    vi.advanceTimersByTime(10 * 60_000 + 1)
    await t.run(async (ctx) =>
      ctx.db.patch((await ctx.db.query('xlmPriceCache').first())!._id, {
        fetchedAt: Date.now(),
      })
    )
    expect(await errorCode(hold(t, n))).toBe('SIGN_IN_AGAIN')
  })

  it('refuses a session no passkey made', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    // A session made before the passkey's last use.
    await t.run(async (ctx) => {
      const cred = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(cred._id, { lastUsedAt: Date.now() + 1 })
    })
    expect(await errorCode(hold(t, n))).toBe('SIGN_IN_AGAIN')
  })

  it('refuses an account that can also sign in with a password', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await t.run((ctx) =>
      ctx.db.insert('authAccounts', {
        userId: n.readerId,
        provider: 'password',
        providerAccountId: 'newcomer@example.test',
      })
    )
    expect(await errorCode(hold(t, n))).toBe('PRACTICE_NOT_PASSKEY')
  })

  it('refuses an extractable key', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    expect(await errorCode(hold(t, n, { extractable: true }))).toBe(
      'TAB_KEY_UNPROTECTED'
    )
  })

  it('refuses a self-tip', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    expect(await errorCode(hold(t, n, { articleId: n.ownArticleId }))).toBe(
      'TAB_SELF_TIP'
    )
  })

  it('refuses a new hold on an unpublished registered article', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await t.run((ctx) => ctx.db.patch(n.articleId, { published: false }))
    expect(await errorCode(hold(t, n, { highlight: HIGHLIGHT }))).toBe(
      'TAB_ARTICLE_UNKNOWN'
    )
    expect(
      await t.run((ctx) => ctx.db.query('firstTipHolds').first())
    ).toBeNull()
  })

  it('refuses while tips are off', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await t.run(async (ctx) => {
      const config = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(config._id, { paused: { core: false, tab: true } })
    })
    expect(await errorCode(hold(t, n))).toBe('TAB_NOT_READY')
  })

  it('refuses while practice money is paused', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
    expect(await errorCode(hold(t, n))).toBe('PRACTICE_PAUSED')
  })

  it('refuses an amount other than $1', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    expect(await errorCode(hold(t, n, { cents: 200 }))).toBe('HOLD_AMOUNT')
    expect(await errorCode(hold(t, n, { cents: 99 }))).toBe('HOLD_AMOUNT')
  })

  it('refuses a stale price', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await t.run(async (ctx) => {
      const price = (await ctx.db.query('xlmPriceCache').first())!
      await ctx.db.patch(price._id, { fetchedAt: Date.now() - 31 * 60_000 })
    })
    expect(await errorCode(hold(t, n))).toBe('TAB_PRICE_UNAVAILABLE')
  })

  it('refuses a second live hold, and a fourth hold in a day', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const first = await hold(t, n)
    expect(await errorCode(hold(t, n))).toBe('HOLD_LIVE')
    // Each fails; the next is a new hold, up to three a day.
    await t.mutation(internal.firstTips.failHold, {
      holdId: first.holdId,
      failure: 'TEST',
    })
    for (let i = 1; i < HOLDS_PER_DAY; i++) {
      const next = await hold(t, n)
      await t.mutation(internal.firstTips.failHold, {
        holdId: next.holdId,
        failure: 'TEST',
      })
    }
    expect(await errorCode(hold(t, n))).toBe('HOLD_DAY_LIMIT')
  })

  it('refuses a request id a prepared tip already has', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n, { requestId: 'taken' })
    // Another user cannot take the same press.
    const other = await t.run(async (ctx) => {
      const now = Date.now()
      return ctx.db.insert('users', {
        username: 'other',
        createdAt: now,
        updatedAt: now,
      })
    })
    expect(
      await errorCode(
        (await signedInFixture(t, other)).mutation(api.firstTips.hold, {
          devicePublicKey: SESSION_PUBLIC,
          extractable: false,
          requestId: 'taken',
          articleId: n.articleId,
          amountCents: 100,
        })
      )
    ).toBe('HOLD_INVALID')
    expect(h.existing).toBe(false)
  })

  it('refuses when a first gift with another key exists', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await gift.reserve(t, n, OTHER_PUBLIC)
    expect(await errorCode(hold(t, n))).toBe('HOLD_NOT_FIRST')
  })

  it('refuses a tip for another account than the one signed in, with nothing written; with its own name it is held', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const other = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'other',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    const args = {
      devicePublicKey: SESSION_PUBLIC,
      extractable: false,
      requestId: 'press-of-one',
      articleId: n.articleId,
      amountCents: 100,
    }
    const store = await wholeStore(t)
    for (const [what, forAccount] of notTheCaller(other)) {
      const answers = [
        // The name is looked at first: nothing else of the tip is judged.
        ...(['press-of-one', ''] as const).map((requestId) =>
          asReader(t, n).mutation(api.firstTips.hold, {
            ...args,
            requestId,
            forAccount,
          })
        ),
      ]
      for (const answer of answers)
        expect([what, await errorCode(answer)]).toEqual([what, 'WRONG_ACCOUNT'])
    }
    expect(await wholeStore(t)).toEqual(store)
    expect(
      await asReader(t, n).mutation(api.firstTips.hold, args)
    ).toMatchObject({ status: 'unsigned', existing: false })
  })

  it('refuses a signed-out caller', async () => {
    const t = convexTest(schema, modules)
    await seedNewcomer(t)
    const n = await seedNewcomer(t)
    expect(
      await errorCode(
        t.mutation(api.firstTips.hold, {
          devicePublicKey: SESSION_PUBLIC,
          extractable: false,
          requestId: 'x',
          articleId: n.articleId,
          amountCents: 100,
        })
      )
    ).toBe('UNAUTHENTICATED')
  })
})

describe('2. the signature', () => {
  it('refuses a signature that does not verify, and stores nothing', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    // Another key's signature over the right payload.
    expect(
      await errorCode(
        asReader(t, n).mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(h, OTHER_SEED),
        })
      )
    ).toBe('TAB_INVALID_SIGNATURE')
    // The right key over another amount.
    const altered = {
      ...h,
      receipt: { ...h.receipt, cumulativeAfter: (TIP + XLM).toString() },
    }
    expect(
      await errorCode(
        asReader(t, n).mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(altered),
        })
      )
    ).toBe('TAB_INVALID_SIGNATURE')
    const row = await holdRow(t, h.holdId)
    expect(row.status).toBe('unsigned')
    expect(row.signature).toBeUndefined()
  })

  it('stores no new signature after the article is unpublished or deleted', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n, { requestId: 'before-unpublish' })
    const before = await holdRow(t, h.holdId)
    const args = { holdId: h.holdId, signature: signHeld(h) }
    const sign = () => asReader(t, n).mutation(api.firstTips.sign, args)
    await t.run((ctx) => ctx.db.patch(n.articleId, { published: false }))
    expect((await hold(t, n, { requestId: 'before-unpublish' })).holdId).toBe(
      h.holdId
    )
    expect(await errorCode(sign())).toBe('TAB_ARTICLE_UNKNOWN')
    expect(await holdRow(t, h.holdId)).toEqual(before)
    await t.run((ctx) => ctx.db.delete(n.articleId))
    expect(await errorCode(sign())).toBe('TAB_ARTICLE_UNKNOWN')
    expect(await holdRow(t, h.holdId)).toEqual(before)
  })

  it('a repeated good signature is answered the same; another is refused', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    const sig = signHeld(h)
    const sign = (signature: string) =>
      asReader(t, n).mutation(api.firstTips.sign, {
        holdId: h.holdId,
        signature,
      })
    expect(await sign(sig)).toEqual({ status: 'held' })
    const at = (await holdRow(t, h.holdId)).signedAt
    vi.advanceTimersByTime(1000)
    expect(await sign(sig.toUpperCase())).toEqual({ status: 'held' })
    expect((await holdRow(t, h.holdId)).signedAt).toBe(at)
    expect(await errorCode(sign(signHeld(h, OTHER_SEED)))).toBe('HOLD_SIGNED')
  })

  it('only the hold’s own user signs it', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    const other = await t.run(async (ctx) => {
      const now = Date.now()
      return ctx.db.insert('users', {
        username: 'other',
        createdAt: now,
        updatedAt: now,
      })
    })
    expect(
      await errorCode(
        (await signedInFixture(t, other)).mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(h),
        })
      )
    ).toBe('HOLD_NOT_FOUND')
  })

  it('an expired hold is not signed', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    vi.advanceTimersByTime(HOLD_LIFE_MS + 1)
    expect(
      await errorCode(
        asReader(t, n).mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(h),
        })
      )
    ).toBe('HOLD_EXPIRED')
  })
})

describe('3. acceptance', () => {
  it('accepts the signed receipt once, through submitTabTip, and counts it once', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    const r = await acceptOne(t, h.holdId)
    expect(r.status).toBe('accepted')
    if (r.status !== 'accepted') throw new Error('not accepted')
    expect(r.accepted.alreadyAccepted).toBe(false)
    // The accepted receipt is the signed one.
    expect(r.accepted.receipt).toEqual(h.receipt)
    expect(r.accepted.voucher).toMatchObject({
      reader: READER_C,
      writer: WRITER,
      keyId: 0,
      publicKey: SESSION_PUBLIC,
      cumulative: TIP.toString(),
      signature: signHeld(h),
      acceptor: ACCEPTOR_PUBLIC,
    })
    const [receipt] = await receipts(t)
    expect(receipt).toMatchObject({
      status: 'ACCEPTED',
      seq: 1,
      amount: TIP.toString(),
      clientRef: h.receipt.clientRef,
      requestId: (await holdRow(t, h.holdId)).requestId,
      granted: true,
      amountCents: 100,
    })
    const tips = await tipRows(t)
    expect(tips).toHaveLength(1)
    expect(tips[0]).toMatchObject({ status: 'ACCEPTED', amountCents: 100 })
    const after = await tabAccount(t)
    expect(after).toMatchObject({
      outstanding: TIP.toString(),
      acceptedToday: TIP.toString(),
      acceptedTodayCents: 100,
    })
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'accepted',
      receiptId: receipt!._id,
      tipRowId: tips[0]!._id,
    })

    // Again, from any path: the same acceptance, nothing counted twice.
    const again = await acceptOne(t, h.holdId)
    expect(again).toMatchObject({
      status: 'accepted',
      accepted: { receiptId: receipt!._id, alreadyAccepted: true },
    })
    expect(
      await t.action(internal.firstTips.acceptOne, { holdId: h.holdId })
    ).toMatchObject({ status: 'accepted' })
    expect(await receipts(t)).toHaveLength(1)
    expect(await tipRows(t)).toHaveLength(1)
    expect(await tabAccount(t)).toMatchObject({
      outstanding: TIP.toString(),
      acceptedTodayCents: 100,
    })
  })

  it('replays an existing signature after unpublishing but refuses acceptance', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const before = await holdRow(t, h.holdId)
    await t.run((ctx) => ctx.db.patch(n.articleId, { published: false }))
    expect(
      await asReader(t, n).mutation(api.firstTips.sign, {
        holdId: h.holdId,
        signature: signHeld(h),
      })
    ).toEqual({ status: 'held' })
    expect(await holdRow(t, h.holdId)).toEqual(before)
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_ARTICLE_UNKNOWN',
    })
    expect(await receipts(t)).toEqual([])
    expect(await tipRows(t)).toEqual([])
    expect((await tabAccount(t))?.outstanding).toBe('0')
  })

  it('a stored signature that does not verify fails the hold, and nothing is accepted', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await t.run((ctx) =>
      ctx.db.patch(h.holdId, { signature: signHeld(h, OTHER_SEED) })
    )
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_INVALID_SIGNATURE',
    })
    expect(await receipts(t)).toEqual([])
    expect(await tipRows(t)).toEqual([])
    expect((await tabAccount(t))?.outstanding).toBe('0')
  })

  it('a key 0 indexed with another public key fails the hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const grantId = await gift.reserve(t, n)
    await gift.send(t, grantId)
    await gift.deployRecorded(t, n)
    await gift.index(t, OTHER_PUBLIC)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'HOLD_NOT_FIRST',
    })
    expect(await receipts(t)).toEqual([])
  })

  it('every rule of acceptance applies: a writer who is no longer verified fails it', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await t.run(async (ctx) => {
      const writer = (await ctx.db.query('users').collect()).find(
        (u) => u.username === 'writer'
      )!
      await ctx.db.patch(writer._id, { stellarAddressVerifiedAt: undefined })
    })
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_WRITER_UNVERIFIED',
    })
    expect(await receipts(t)).toEqual([])
    expect(await tipRows(t)).toEqual([])
  })

  it('the daily limit at acceptance applies', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    vi.stubEnv('TAB_DAILY_LIMIT_CENTS', '50')
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_DAILY_LIMIT',
    })
  })

  it('an article edited since the hold fails it', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('chainArticles').collect()).find(
        (r) => r.articleId === n.articleId
      )!
      await ctx.db.patch(row._id, { contentHash: '11'.repeat(32) })
    })
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_RECEIPT_MISMATCH',
    })
    expect(await receipts(t)).toEqual([])
    expect(await tipRows(t)).toEqual([])
  })

  it('accepts a held passage tip with its highlight', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n, { highlight: HIGHLIGHT })
    await gift.land(t, n)
    const r = await acceptOne(t, h.holdId)
    expect(r).toMatchObject({ status: 'accepted' })
    const [receipt] = await receipts(t)
    expect(receipt!.highlightId).toBe(h.receipt.highlightId)
    const rows = await t.run((ctx) => ctx.db.query('highlightTips').collect())
    expect(rows).toHaveLength(1)
  })
})

describe('4. the grant’s own path', () => {
  it('acceptFor answers the accepted tip once the gift is indexed, and waits before', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const grantId = await gift.reserve(t, n)
    const before = await t.action(internal.firstTips.acceptFor, {
      userId: n.readerId,
    })
    expect(before).toEqual({ status: 'waiting', why: 'gift' })
    await gift.send(t, grantId)
    await gift.deployRecorded(t, n)
    await gift.index(t)
    const after = await t.action(internal.firstTips.acceptFor, {
      userId: n.readerId,
    })
    expect(after).toMatchObject({
      status: 'accepted',
      accepted: { receipt: h.receipt },
    })
  })

  it('without a hold, acceptFor changes nothing', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await gift.land(t, n)
    expect(
      await t.action(internal.firstTips.acceptFor, { userId: n.readerId })
    ).toEqual({ status: 'none' })
    expect(await receipts(t)).toEqual([])
  })

  it('waits while the deploy is not recorded, though the gift is indexed', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const grantId = await gift.reserve(t, n)
    await gift.send(t, grantId)
    await gift.index(t)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'waiting',
      why: 'gift',
    })
    expect(await receipts(t)).toEqual([])
    await gift.deployRecorded(t, n)
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
  })
})

describe('5. the page leaves before the gift', () => {
  it('the hold’s own checks accept it, once', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    // The first check finds no gift, and waits.
    vi.advanceTimersByTime(CHECK_STEP_MS)
    await t.finishInProgressScheduledFunctions()
    expect((await holdRow(t, h.holdId)).status).toBe('held')
    await gift.land(t, n)
    await drain(t)
    expect((await holdRow(t, h.holdId)).status).toBe('accepted')
    expect(await receipts(t)).toHaveLength(1)
    // A late call from the gift's own path replays the same acceptance.
    expect(
      await t.action(internal.firstTips.acceptFor, { userId: n.readerId })
    ).toMatchObject({ status: 'accepted', accepted: { alreadyAccepted: true } })
    expect(await receipts(t)).toHaveLength(1)
  })
})

describe('6. the gift refused, or not queued', () => {
  it('an expired grant claim closes its own signed hold before any grant signature', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const grantId = await gift.reserve(t, n)
    const claim = 'grant-owner'
    expect(
      await t.mutation(internal.practiceStore.claimToSign, {
        grantId,
        claim,
        now: Date.now(),
      })
    ).toEqual({ ok: true })
    vi.advanceTimersByTime(16_000)
    expect(
      await t.mutation(internal.practiceStore.markSigned, {
        grantId,
        claim,
        beforeSign: true,
        txHash: TX,
        maxTime: Math.floor(Date.now() / 1000) + 60,
        now: Date.now(),
      })
    ).toBe('expired')
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'PRACTICE_CLAIM_EXPIRED',
    })
    const grant = await t.run((ctx) => ctx.db.get(grantId))
    expect(grant?.status).toBe('failed')
    expect(grant?.txHash).toBeUndefined()
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'PRACTICE_CLAIM_EXPIRED',
    })
    expect(await receipts(t)).toEqual([])
    expect(await tipRows(t)).toEqual([])
    expect((await tabAccount(t))?.outstanding).toBe('0')
  })

  it('a gift refused for good fails the hold, and nothing is accepted or counted', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const grantId = await gift.reserve(t, n)
    // The gift's own close fails the hold, in the same mutation.
    await gift.fail(t, grantId, 'PRACTICE_ACCOUNT_FAILED')
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'PRACTICE_ACCOUNT_FAILED',
    })
    // Even when a gift lands later.
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'PRACTICE_ACCOUNT_FAILED',
    })
    expect(await receipts(t)).toEqual([])
    expect(await tipRows(t)).toEqual([])
    expect((await tabAccount(t))?.outstanding).toBe('0')
  })

  it('a gift the node did not queue leaves the hold held; the next send’s success accepts it', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const first = await gift.reserve(t, n)
    // Not queued by the node: closed with its fee given back.
    await gift.fail(t, first, 'SPONSOR_SEND_REFUSED', true)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'waiting',
      why: 'gift',
    })
    expect((await holdRow(t, h.holdId)).status).toBe('held')
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
  })
})

describe('7. other tips while a hold is live', () => {
  it('a prepare of another tip is refused; after acceptance seq 2 works', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    const prepare = (requestId: string) =>
      asReader(t, n).mutation(api.tabs.prepareTip, {
        requestId,
        articleId: n.articleId,
        amountCents: 100,
        keyId: 0,
      })
    expect(await errorCode(prepare('second-tab'))).toBe('TAB_FIRST_TIP_HELD')
    // Also under the hold's own request id: only the acceptance prepares it.
    const row = await holdRow(t, h.holdId)
    expect(await errorCode(prepare(row.requestId))).toBe('TAB_FIRST_TIP_HELD')
    expect(await tipRows(t)).toEqual([])

    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
    const p = (await prepare('after')) as HeldTip & {
      prepareId: Id<'tips'>
    }
    expect(p.seq).toBe(2)
    const signature = signHeld({ ...p, readerAddress: READER_C })
    const accepted = await asReader(t, n).mutation(api.tabs.submitTip, {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature,
    })
    expect(accepted.receipt.seq).toBe(2)
    expect((await tabAccount(t))?.outstanding).toBe(
      (TIP * BigInt(2)).toString()
    )
  })

  it('a second tab’s hold is refused while the first is live', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await signed(t, n)
    expect(await errorCode(hold(t, n))).toBe('HOLD_LIVE')
  })

  it('the acceptance’s own prepare needs the live hold it names', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await t.mutation(internal.firstTips.failHold, {
      holdId: h.holdId,
      failure: 'TEST',
    })
    // A failed hold: the fixed quote is refused, and acceptance answers failed.
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TEST',
    })
    expect(await receipts(t)).toEqual([])
  })

  it('the fixed quote is refused for a hold that is not live, or another hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    const row = await holdRow(t, h.holdId)
    const prepareHeld = (holdId: Id<'firstTipHolds'>) =>
      errorCode(
        t.run((ctx) =>
          prepareTabTip(ctx as never, {
            userId: n.readerId,
            sessionId: n.sessionId,
            requestId: row.requestId,
            articleId: row.articleId,
            keyId: 0,
            amountCents: 100,
            held: {
              holdId,
              clientRef: row.clientRef,
              priceUsd: row.priceUsd,
              source: row.priceSource,
              fetchedAt: row.priceFetchedAt,
            },
            now: Date.now(),
          })
        )
      )
    // Another hold's id while this one is live.
    const other = await t.run(async (ctx) => {
      const { _id, _creationTime, ...fields } = row
      void _id
      void _creationTime
      return ctx.db.insert('firstTipHolds', {
        ...fields,
        requestId: 'old-press',
        status: 'failed',
      })
    })
    expect(await prepareHeld(other)).toBe('HOLD_NOT_LIVE')
    await t.mutation(internal.firstTips.failHold, {
      holdId: h.holdId,
      failure: 'TEST',
    })
    expect(await prepareHeld(h.holdId)).toBe('HOLD_NOT_LIVE')
    expect(await tipRows(t)).toEqual([])
  })

  it('a held price that is no longer fresh at acceptance fails the hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await t.run((ctx) =>
      ctx.db.patch(h.holdId, { priceFetchedAt: Date.now() - 29 * 60_000 })
    )
    vi.advanceTimersByTime(2 * 60_000)
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { updatedAt: Date.now() })
    })
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_PRICE_UNAVAILABLE',
    })
    expect(await receipts(t)).toEqual([])
  })

  it('a held price stamped ahead of the clock fails the hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await t.run((ctx) =>
      ctx.db.patch(h.holdId, { priceFetchedAt: Date.now() + 60_000 })
    )
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_PRICE_UNAVAILABLE',
    })
    expect(await receipts(t)).toEqual([])
  })

  it('an accepted hold is never marked failed afterwards', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
    // A refusal recorded late, by a run that lost the race.
    await t.mutation(internal.firstTips.failHold, {
      holdId: h.holdId,
      failure: 'TAB_DAILY_LIMIT',
    })
    await t.run((ctx) =>
      failHoldsOfGift(ctx, {
        userId: n.readerId,
        devicePublicKey: SESSION_PUBLIC,
        failure: 'TAB_DAILY_LIMIT',
        now: Date.now(),
      })
    )
    expect(await holdRow(t, h.holdId)).toMatchObject({ status: 'accepted' })
    expect((await holdRow(t, h.holdId)).failure).toBeUndefined()
  })

  it('an index out of step waits, and the hold stays held', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { status: 'RESET_DETECTED' })
    })
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'waiting',
      why: 'TAB_CHAIN_STATE_UNKNOWN',
    })
    expect((await holdRow(t, h.holdId)).status).toBe('held')
    await t.run(async (ctx) => {
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { status: 'OK' })
    })
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
  })
})

describe('8. settlement', () => {
  it('a held tip is no settlement candidate; an accepted one settles at 97.5%', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    const candidates = () =>
      t.query(internal.tabSettlement.selectCandidates, {
        ledger: LEDGER + 1,
        now: Date.now() + DAY_MS,
      })
    expect((await candidates()).candidates).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('tabVouchers').collect())).toEqual(
      []
    )
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
    await t.run((ctx) => ctx.db.patch(n.articleId, { published: false }))
    expect(
      await asReader(t, n).mutation(api.firstTips.sign, {
        holdId: h.holdId,
        signature: signHeld(h),
      })
    ).toEqual({ status: 'accepted' })
    expect(await acceptOne(t, h.holdId)).toMatchObject({
      status: 'accepted',
      accepted: { alreadyAccepted: true },
    })
    expect(await receipts(t)).toHaveLength(1)
    const [voucher] = await t.run((ctx) =>
      ctx.db.query('tabVouchers').collect()
    )
    expect(voucher).toMatchObject({
      cumulative: TIP.toString(),
      paidOnChain: '0',
      unsettled: true,
      state: 'ACTIVE',
      pendingNet: netOf(TIP).toString(),
    })
    // 97.5% of $1 to the writer.
    expect(netOf(TIP)).toBe((TIP * BigInt(975)) / BigInt(1000))
    expect((await candidates()).candidates.length).toBe(1)
  })
})

describe('9. expiry', () => {
  it('expiry fails the hold; a gift that lands after accepts nothing', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await drain(t)
    expect(Date.now()).toBeGreaterThan(h.expiresAt)
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_EXPIRED',
    })
    await t.run(async (ctx) => {
      const price = (await ctx.db.query('xlmPriceCache').first())!
      await ctx.db.patch(price._id, { fetchedAt: Date.now() })
      const cursor = (await ctx.db.query('chainCursor').first())!
      await ctx.db.patch(cursor._id, { updatedAt: Date.now() })
    })
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'HOLD_EXPIRED',
    })
    expect(await receipts(t)).toEqual([])
    // The newcomer can tip as before: no hold is live.
    const p = await asReader(t, n).mutation(api.tabs.prepareTip, {
      requestId: 'after-expiry',
      articleId: n.articleId,
      amountCents: 100,
      keyId: 0,
    })
    expect(toSign(p).seq).toBe(1)
  })

  it('accept itself fails a hold past its life, before its check', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    vi.advanceTimersByTime(HOLD_LIFE_MS + 1)
    expect(
      await t.mutation(internal.firstTips.accept, { holdId: h.holdId })
    ).toEqual({ status: 'failed', failure: 'HOLD_EXPIRED' })
    expect((await holdRow(t, h.holdId)).status).toBe('failed')
  })
})

// ---------------------------------------------------------------------------
// 11. The switch and the scheduled checks

const scheduled = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query('_scheduled_functions').collect()).map((f) => ({
      name: f.name,
      state: f.state.kind,
    }))
  )
const checkRuns = async (t: T) =>
  (await scheduled(t)).filter((f) => f.name.includes('firstTips:check'))

describe('11. the switch and the checks', () => {
  it('while off, hold and sign refuse with one code, for anyone, and store nothing', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', '')
    const args = {
      devicePublicKey: SESSION_PUBLIC,
      extractable: false,
      requestId: 'off-press',
      articleId: n.articleId,
      amountCents: 100,
    }
    expect(await errorCode(t.mutation(api.firstTips.hold, args))).toBe(
      'FIRST_TIP_HOLD_OFF'
    )
    expect(await errorCode(hold(t, n, { requestId: 'off-press' }))).toBe(
      'FIRST_TIP_HOLD_OFF'
    )
    expect(
      await errorCode(
        t.mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(h),
        })
      )
    ).toBe('FIRST_TIP_HOLD_OFF')
    expect(
      await errorCode(
        asReader(t, n).mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(h),
        })
      )
    ).toBe('FIRST_TIP_HOLD_OFF')
    const holds = await t.run((ctx) => ctx.db.query('firstTipHolds').collect())
    expect(holds.map((x) => x.requestId)).toEqual([
      (await holdRow(t, h.holdId)).requestId,
    ])
    expect((await holdRow(t, h.holdId)).status).toBe('unsigned')
    // While off a check fails the hold and ends its chain, scheduling nothing.
    const before = (await scheduled(t)).length
    expect(
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    ).toBe('ended')
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(await scheduled(t)).toHaveLength(before)
    expect(
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    ).toBe('ended')
    expect((await holdRow(t, h.holdId)).failure).toBe('HOLD_OFF')
  })

  it('with no hold, nothing is scheduled', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await gift.land(t, n)
    expect(await scheduled(t)).toEqual([])
  })

  it('an unsigned hold makes one check, at the end of its life', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    expect(await checkRuns(t)).toEqual([
      { name: 'firstTips:check', state: 'pending' },
    ])
    await drain(t)
    expect(await checkRuns(t)).toEqual([
      { name: 'firstTips:check', state: 'success' },
    ])
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_EXPIRED',
    })
  })

  it('a held hold whose gift never lands makes a bounded number of checks, and its end ends the chain', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await drain(t)
    const runs = await checkRuns(t)
    // One at the end of the unsigned life, and the chain from the signature:
    // every 30 s to the end of the life, and one just after it.
    expect(runs.length).toBeLessThanOrEqual(HOLD_LIFE_MS / CHECK_STEP_MS + 2)
    expect(runs.length).toBeGreaterThan(HOLD_LIFE_MS / CHECK_STEP_MS - 2)
    expect(runs.every((r) => r.state === 'success')).toBe(true)
    // No acceptance is asked while the gift has not landed.
    expect(
      (await scheduled(t)).filter((f) => f.name.includes('acceptOne'))
    ).toEqual([])
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_EXPIRED',
    })
    // An ended hold schedules nothing more.
    expect(
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    ).toBe('ended')
    expect((await checkRuns(t)).length).toBe(runs.length)
    expect((await scheduled(t)).filter((f) => f.state === 'pending')).toEqual(
      []
    )
  })

  it('an accepted hold ends its chain at the next check', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await drain(t)
    expect((await holdRow(t, h.holdId)).status).toBe('accepted')
    // The first check asks for the acceptance, the next finds it accepted
    // and schedules nothing more; and the run at the end of the life.
    expect((await checkRuns(t)).length).toBe(3)
    expect(
      (await scheduled(t)).filter((f) => f.name.includes('acceptOne')).length
    ).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 12. Off while a hold is live; first tips only; when acceptance waits

const pagePrepare = (t: T, n: Newcomer, requestId: string) =>
  asReader(t, n).mutation(api.tabs.prepareTip, {
    requestId,
    articleId: n.articleId,
    amountCents: 100,
    keyId: 0,
  })

const grantPrepare = (t: T, n: Newcomer, requestId: string) =>
  asReader(t, n).mutation(internal.practiceStore.prepareFirstTip, {
    userId: n.readerId,
    keyId: 0,
    requestId,
    articleId: n.articleId,
    amountCents: 100,
  })

const holdState = (t: T, n: Newcomer, requestId: string) =>
  asReader(t, n).query(api.firstTips.state, { requestId })

describe('12. turning held tips off releases every live hold', () => {
  it('turning off closes the hold and allows only one new prepare', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const { requestId } = await holdRow(t, h.holdId)
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'false')
    await gift.land(t, n)
    // A flag change is reversible until a mutation actually closes the hold.
    vi.advanceTimersByTime(100)
    expect(await holdState(t, n, requestId)).toEqual({
      holdId: h.holdId,
      status: 'held',
      ready: true,
      failure: null,
      expiresAt: h.expiresAt,
      lifeMs: HOLD_LIFE_MS - 100,
      expiredMs: 0,
    })
    expect(await pagePrepare(t, n, 'today-page')).toMatchObject({
      seq: 1,
      cumulativeBefore: '0',
    })
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'true')
    expect(await acceptOne(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(await errorCode(grantPrepare(t, n, 'today-grant'))).toBe(
      'TAB_TIP_PENDING'
    )
    await drain(t)
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(await holdState(t, n, requestId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(await receipts(t)).toEqual([])
    // On again, the failed hold stays failed and blocks nothing.
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'true')
    expect(await pagePrepare(t, n, 'today-page-2')).toMatchObject({ seq: 1 })
  })

  it('the prepare skips holds only while off', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await signed(t, n)
    await gift.land(t, n)
    expect(await errorCode(pagePrepare(t, n, 'while-on'))).toBe(
      'TAB_FIRST_TIP_HELD'
    )
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', '')
    expect(await pagePrepare(t, n, 'while-off')).toMatchObject({ seq: 1 })
  })

  it('accept while off fails the hold and prepares and countersigns nothing', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'false')
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(
      await t.action(internal.firstTips.acceptFor, { userId: n.readerId })
    ).toEqual({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(await receipts(t)).toEqual([])
    expect(await tipRows(t)).toEqual([])
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'true')
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(await receipts(t)).toEqual([])
  })

  it('a check while off fails a held hold and schedules nothing more', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'false')
    const before = (await scheduled(t)).length
    expect(
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    ).toBe('ended')
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_OFF',
    })
    expect(await scheduled(t)).toHaveLength(before)
  })
})

describe('13. a hold is for the first tip only', () => {
  async function secondArticle(t: T) {
    return t.run(async (ctx) => {
      const now = Date.now()
      const writer = await ctx.db.insert('users', {
        username: 'writer2',
        email: 'w2@example.test',
        stellarAddress: OTHER_WRITER,
        stellarAddressVerifiedAt: now,
        stellarAddressVerifiedNetwork: PASSPHRASE,
        createdAt: now,
        updatedAt: now,
      })
      const articleId = await ctx.db.insert('articles', {
        slug: 'second',
        title: 'second',
        content: articleDoc,
        published: true,
        authorId: writer,
        authorUsername: 'writer2',
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.insert('chainArticles', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        articleId,
        articleKey: 'ab'.repeat(32),
        authorAddress: OTHER_WRITER,
        contentHash: VECTOR_RECEIPTS[0]!.content_hash,
        contentVersion: 1,
        splits: [],
        totals: {},
        status: 'REGISTERED',
        updatedAt: now,
      })
      return articleId
    })
  }

  it('after an accepted tip, a hold for another writer is refused', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
    const other = await secondArticle(t)
    expect(await errorCode(hold(t, n, { articleId: other }))).toBe(
      'HOLD_NOT_FIRST'
    )
    expect(await receipts(t)).toHaveLength(1)
  })

  it('an accepted receipt alone refuses a hold, on any of the user’s accounts or the reader’s', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
    const other = await secondArticle(t)
    // Key 0's total read as zero: the receipt still says this is not first.
    await t.run(async (ctx) => {
      const key = (await ctx.db.query('tabSessionKeys').collect()).find(
        (k) => k.keyId === 0
      )!
      await ctx.db.patch(key._id, { acceptedTotal: '0' })
    })
    expect(await errorCode(hold(t, n, { articleId: other }))).toBe(
      'HOLD_NOT_FIRST'
    )
    // The reader's account written for another user: found by the reader.
    await t.run(async (ctx) => {
      const someoneElse = await ctx.db.insert('users', {
        username: 'someone',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      const account = (await ctx.db.query('tabAccounts').collect()).find(
        (a) => a.readerAddress === READER_C
      )!
      await ctx.db.patch(account._id, { userId: someoneElse })
    })
    expect(await errorCode(hold(t, n, { articleId: other }))).toBe(
      'HOLD_NOT_FIRST'
    )
  })

  it('key 0 with tips accepted refuses a hold, and fails one at acceptance', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    const tipped = async (total: string) =>
      t.run(async (ctx) => {
        const key = (await ctx.db.query('tabSessionKeys').collect()).find(
          (k) => k.keyId === 0
        )!
        await ctx.db.patch(key._id, { acceptedTotal: total })
      })
    await tipped('1')
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'HOLD_NOT_FIRST',
    })
    expect(await receipts(t)).toEqual([])
    // The failed hold is not live: a new one meets the same rule.
    expect(await errorCode(hold(t, n))).toBe('HOLD_NOT_FIRST')
    await tipped('0')
    expect((await hold(t, n)).status).toBe('unsigned')
  })
})

describe('14. what the server says, and when acceptance waits', () => {
  it('measures time from expiry even when a hold fails early', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const { requestId } = await holdRow(t, h.holdId)
    expect(await t.query(api.firstTips.state, { requestId })).toBeNull()
    const other = await signedInFixture(
      t,
      await t.run(async (c) => (await c.db.get(n.articleId))!.authorId)
    )
    expect(await other.query(api.firstTips.state, { requestId })).toBeNull()
    vi.setSystemTime(h.expiresAt - 480_000)
    expect(await holdState(t, n, requestId)).toMatchObject({
      status: 'held',
      lifeMs: 480_000,
      expiredMs: 0,
    })
    await asReader(t, n).mutation(api.firstTips.release, { holdId: h.holdId })
    expect(await holdState(t, n, requestId)).toMatchObject({
      status: 'failed',
      lifeMs: 480_000,
      expiredMs: 0,
    })
    vi.setSystemTime(h.expiresAt + 25 * 60_000)
    expect(await holdState(t, n, requestId)).toMatchObject({
      status: 'failed',
      lifeMs: 0,
      expiredMs: 25 * 60_000,
    })
  })

  it('past its life a hold reads as failed once its end-of-life run is done', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const { requestId } = await holdRow(t, h.holdId)
    expect(await holdState(t, n, requestId)).toMatchObject({
      status: 'held',
      expiresAt: h.expiresAt,
    })
    await drain(t)
    expect(Date.now()).toBeGreaterThan(h.expiresAt)
    expect(await holdState(t, n, requestId)).toEqual({
      holdId: h.holdId,
      status: 'failed',
      ready: false,
      failure: 'HOLD_EXPIRED',
      expiresAt: h.expiresAt,
      lifeMs: 0,
      expiredMs: Date.now() - h.expiresAt,
    })
  })

  it('failHold answers from the row: a hold accepted first stays accepted', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await acceptOne(t, h.holdId)
    expect(
      await t.mutation(internal.firstTips.failHold, {
        holdId: h.holdId,
        failure: 'TAB_SELF_TIP',
      })
    ).toMatchObject({ status: 'accepted', accepted: { alreadyAccepted: true } })
    expect((await holdRow(t, h.holdId)).status).toBe('accepted')
    expect(await receipts(t)).toHaveLength(1)
  })

  it('a late Tab state refresh is a wait; a pause fails the hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    const config = (patch: Record<string, unknown>) =>
      t.run(async (ctx) => {
        const row = (await ctx.db.query('chainConfig').first())!
        await ctx.db.patch(row._id, patch)
      })
    const late = Date.now() - TAB_STATE_MAX_SILENCE_MS - 1
    await config({ tabStateReadAt: late, refreshedAt: late })
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'waiting',
      why: 'state',
    })
    expect((await holdRow(t, h.holdId)).status).toBe('held')
    expect(await receipts(t)).toEqual([])
    // The refresh comes back within the hold's life: accepted.
    await config({ tabStateReadAt: Date.now(), refreshedAt: Date.now() })
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
  })

  it('refreshes that keep failing to store are a late state too: a wait', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(row._id, {
        tabStateReadAt: Date.now() - TAB_STATE_MAX_AGE_MS - 1,
        refreshedAt: Date.now(),
      })
    })
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'waiting',
      why: 'state',
    })
  })

  // A late state waits only when its last whole read would be ready; each of
  // these fails the hold at once.
  const late = () => Date.now() - TAB_STATE_MAX_SILENCE_MS - 1
  for (const [name, patch] of [
    [
      'an acceptor key the last read does not list',
      () => ({
        tabAcceptorKeys: ['00'.repeat(32)],
        tabStateReadAt: late(),
        refreshedAt: late(),
      }),
    ],
    [
      'a settler the last read does not list',
      () => ({
        tabSettlers: [TREASURY],
        tabStateReadAt: late(),
        refreshedAt: late(),
      }),
    ],
    [
      'another token than the settings name',
      () => ({
        tabTokenContractId: READER_C,
        tabStateReadAt: late(),
        refreshedAt: late(),
      }),
    ],
    [
      'acceptor keys never read',
      () => ({
        tabAcceptorKeys: undefined,
        tabStateReadAt: late(),
        refreshedAt: late(),
      }),
    ],
    [
      'a read time in the future',
      () => ({
        tabStateReadAt: Date.now() + 60_000,
        refreshedAt: Date.now() + 60_000,
      }),
    ],
  ] as const) {
    it(`a late state with ${name} fails the hold`, async () => {
      const t = convexTest(schema, modules)
      const n = await seedNewcomer(t)
      const h = await signed(t, n)
      await gift.land(t, n)
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('chainConfig').first())!
        await ctx.db.patch(row._id, patch())
      })
      expect(await acceptOne(t, h.holdId)).toEqual({
        status: 'failed',
        failure: 'TAB_NOT_READY',
      })
      expect(await receipts(t)).toEqual([])
    })
  }

  it('another readiness refusal with a fresh state fails the hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('chainConfig').first())!
      await ctx.db.patch(row._id, { tabAcceptorKeys: ['00'.repeat(32)] })
    })
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'TAB_NOT_READY',
    })
  })

  it('a refusal for a hold another run accepted first answers accepted', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await acceptOne(t, h.holdId)
    // This run's accept was refused before the other run's acceptance was
    // stored; its failure then meets the accepted row.
    const ctx = {
      runQuery: () => Promise.reject(new Error('not used')),
      runMutation: (fn: FunctionReference<'mutation'>, args: never) =>
        getFunctionName(fn) === 'firstTips:accept'
          ? Promise.reject(
              new ConvexError({ code: 'TAB_SELF_TIP', message: 'refused' })
            )
          : t.mutation(fn, args),
    } as unknown as ActionCtx
    expect(await acceptHold(ctx, { holdId: h.holdId })).toMatchObject({
      status: 'accepted',
      accepted: { alreadyAccepted: true },
    })
    expect((await holdRow(t, h.holdId)).status).toBe('accepted')
  })

  it('a pause fails the hold, also when the state is late too', async () => {
    for (const lateToo of [false, true]) {
      const t = convexTest(schema, modules)
      const n = await seedNewcomer(t)
      const h = await signed(t, n)
      await gift.land(t, n)
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('chainConfig').first())!
        const late = Date.now() - TAB_STATE_MAX_SILENCE_MS - 1
        await ctx.db.patch(row._id, {
          paused: { core: false, tab: true },
          ...(lateToo ? { tabStateReadAt: late, refreshedAt: late } : {}),
        })
      })
      expect(await acceptOne(t, h.holdId)).toEqual({
        status: 'failed',
        failure: 'TAB_NOT_READY',
      })
      expect(await receipts(t)).toEqual([])
    }
  })
})

// ---------------------------------------------------------------------------
// 10. Random orders

/** A small seeded generator (mulberry32), so a failing order repeats. */
function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

type Step =
  | 'hold'
  | 'sign'
  | 'reserve'
  | 'send'
  | 'index'
  | 'deploy'
  | 'notQueued'
  | 'accept'
  | 'check'
  | 'reload'
  | 'secondTab'
  | 'expire'
  | 'refused'

const STEPS: Step[] = [
  'hold',
  'sign',
  'reserve',
  'send',
  'index',
  'deploy',
  'notQueued',
  'accept',
  'check',
  'reload',
  'secondTab',
  'expire',
  'refused',
]

describe('10. random orders', () => {
  const ORDERS = 24
  /** How the orders ended, so none passes by never reaching acceptance. */
  const ends = { accepted: 0, failed: 0, none: 0 }
  for (let seed = 1; seed <= ORDERS; seed++) {
    it(`order ${seed}: one press, at most one tip; accepted means signed and indexed; failed means no receipt`, async () => {
      const next = random(seed)
      const t = convexTest(schema, modules)
      const n = await seedNewcomer(t)
      const requestId = `random-${seed}`
      const page: { held: HeldTip | null } = { held: null }
      let grantId: Id<'practiceGrants'> | null = null
      let sent = false
      let indexed = false
      let deployed = false
      const steps: Step[] = []
      const run = async (step: Step) => {
        steps.push(step)
        switch (step) {
          case 'hold':
          case 'reload': {
            // The page asks again with the same press after a reload.
            const r = await errorCode(
              hold(t, n, { requestId }).then((h) => {
                page.held = h
              })
            )
            if (r !== 'no error') expect(r).toMatch(/^(HOLD_|SIGN_IN_AGAIN)/)
            break
          }
          case 'sign':
            if (page.held) {
              await errorCode(
                asReader(t, n).mutation(api.firstTips.sign, {
                  holdId: page.held.holdId,
                  signature: signHeld(page.held),
                })
              )
            }
            break
          case 'reserve':
            if (!grantId) grantId = await gift.reserve(t, n)
            break
          case 'notQueued':
            // The node did not queue it: failed, and asked again.
            if (grantId && !sent) {
              await gift.fail(t, grantId, 'PRACTICE_NOT_QUEUED')
              grantId = await gift.reserve(t, n)
            }
            break
          case 'send':
            if (grantId && !sent) {
              await gift.send(t, grantId)
              sent = true
            }
            break
          case 'index':
            if (sent && !indexed) {
              await gift.index(t)
              indexed = true
            }
            break
          case 'deploy':
            if (!deployed) {
              await gift.deployRecorded(t, n)
              deployed = true
            }
            break
          case 'accept':
            if (page.held) {
              await t.action(internal.firstTips.acceptOne, {
                holdId: page.held.holdId,
              })
            }
            await t
              .action(internal.firstTips.acceptFor, { userId: n.readerId })
              .catch(() => undefined)
            break
          case 'check':
            // The hold's next scheduled check, and the acceptance it asks for.
            vi.advanceTimersByTime(CHECK_STEP_MS)
            await t.finishInProgressScheduledFunctions()
            vi.advanceTimersByTime(1)
            await t.finishInProgressScheduledFunctions()
            break
          case 'secondTab': {
            const code = await errorCode(
              asReader(t, n).mutation(api.tabs.prepareTip, {
                requestId: `${requestId}-other`,
                articleId: n.articleId,
                amountCents: 100,
                keyId: 0,
              })
            )
            // Only a signed hold blocks another tip.
            const live = await t.run(async (ctx) =>
              (await ctx.db.query('firstTipHolds').collect()).some(
                (h) => h.status === 'held' && h.expiresAt >= Date.now()
              )
            )
            if (live) expect(code).toBe('TAB_FIRST_TIP_HELD')
            break
          }
          case 'expire':
            vi.advanceTimersByTime(HOLD_LIFE_MS / 2)
            await t.finishInProgressScheduledFunctions()
            // The price and the index stay fresh; only the hold ages.
            await t.run(async (ctx) => {
              const price = (await ctx.db.query('xlmPriceCache').first())!
              await ctx.db.patch(price._id, { fetchedAt: Date.now() })
              const cursor = (await ctx.db.query('chainCursor').first())!
              await ctx.db.patch(cursor._id, { updatedAt: Date.now() })
              const config = (await ctx.db.query('chainConfig').first())!
              await ctx.db.patch(config._id, {
                tabStateReadAt: Date.now(),
                refreshedAt: Date.now(),
              })
            })
            break
          case 'refused':
            if (next() < 0.3) {
              await t.run((ctx) =>
                failHoldsOfGift(ctx, {
                  userId: n.readerId,
                  devicePublicKey: SESSION_PUBLIC,
                  failure: 'PRACTICE_ACCOUNT_FAILED',
                  now: Date.now(),
                })
              )
            }
            break
        }
      }
      const length = 12 + Math.floor(next() * 16)
      for (let i = 0; i < length; i++) {
        await run(STEPS[Math.floor(next() * STEPS.length)]!)
      }
      // The ordinary end: every phase once, then the paths that accept.
      for (const step of [
        'sign',
        'reserve',
        'send',
        'deploy',
        'index',
        'accept',
        'check',
      ] as const) {
        await run(step)
      }

      const holds = await t.run((ctx) =>
        ctx.db.query('firstTipHolds').collect()
      )
      const all = await receipts(t)
      const context = `steps: ${steps.join(' ')}`
      // At most one accepted tip per press.
      for (const h of holds) {
        expect(
          all.filter((r) => r.requestId === h.requestId).length,
          context
        ).toBeLessThanOrEqual(1)
      }
      expect(all.length, context).toBeLessThanOrEqual(1)
      for (const h of holds) {
        const mine = all.filter((r) => r.requestId === h.requestId)
        if (h.status === 'accepted') {
          // Accepted means signed, and the gift sent and indexed.
          expect(h.signature, context).toBeDefined()
          expect(mine, context).toHaveLength(1)
          expect(mine[0]!.voucherSignature, context).toBe(h.signature)
          expect(sent && indexed && deployed, context).toBe(true)
        } else {
          // Failed (or never accepted) means no receipt.
          expect(mine, context).toHaveLength(0)
        }
      }
      const end = holds.find((h) => h.requestId === requestId)
      if (end?.status === 'accepted') ends.accepted++
      else if (end?.status === 'failed') ends.failed++
      else ends.none++
      // Every receipt belongs to an accepted hold.
      for (const r of all) {
        expect(
          holds.some(
            (h) => h.status === 'accepted' && h.requestId === r.requestId
          ),
          context
        ).toBe(true)
      }
    })
  }

  it('the orders reach both ends', () => {
    expect(ends.accepted).toBeGreaterThan(0)
    expect(ends.failed).toBeGreaterThan(0)
  })
})

describe('15. the gift’s own answers reach the hold', () => {
  const giftAsksRun = async (t: T) =>
    (await scheduled(t)).filter((f) => f.name.includes('askGiftAgain'))
  const acceptRuns = async (t: T) =>
    (await scheduled(t)).filter((f) => f.name.includes('acceptOne'))
  const account = (
    t: T,
    n: Newcomer,
    over: Partial<{
      contractId: string
      stage: 'pending' | 'deploying' | 'deployed' | 'failed'
      retrying: boolean
      error: string
    }>
  ) =>
    t.run(async (ctx) => {
      const cred = (await ctx.db.query('passkeyCredentials').collect()).find(
        (c) => c.userId === n.readerId
      )!
      await ctx.db.patch(cred._id, { account: { ...cred.account!, ...over } })
    })

  it.each([
    ['refused at the send', 'SPONSOR_TX_FAILED'],
    ['the deploy wait over', 'PRACTICE_DEPLOY_WAIT'],
    ['signed out before the send', 'SIGN_IN_AGAIN'],
    ['expired at its time bound', 'SPONSOR_EXPIRED'],
  ])(
    'a first gift closed for good (%s) fails its hold in the same mutation',
    async (_name, code) => {
      const t = convexTest(schema, modules)
      const n = await seedNewcomer(t)
      const h = await signed(t, n)
      const grantId = await gift.reserve(t, n)
      await gift.fail(t, grantId, code)
      expect(await holdRow(t, h.holdId)).toMatchObject({
        status: 'failed',
        failure: code,
      })
      // Never accepted, whatever lands later.
      await gift.land(t, n)
      expect(await acceptOne(t, h.holdId)).toEqual({
        status: 'failed',
        failure: code,
      })
      expect(await receipts(t)).toEqual([])
    }
  )

  it('an unsigned hold fails with its gift too', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    await gift.fail(t, await gift.reserve(t, n), 'PRACTICE_ACCOUNT_FEE')
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'PRACTICE_ACCOUNT_FEE',
    })
  })

  it('a gift the node did not queue, a gift of another device key, or a later gift leaves the hold held', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.fail(t, await gift.reserve(t, n), 'SPONSOR_SEND_REFUSED', true)
    await gift.fail(
      t,
      await gift.reserve(t, n, OTHER_PUBLIC),
      'SPONSOR_TX_FAILED'
    )
    expect((await holdRow(t, h.holdId)).status).toBe('held')
    // A daily gift (not the first) closed for good: not this hold's gift.
    await t
      .run(async (ctx) => {
        const now = Date.now()
        const grantId = await ctx.db.insert('practiceGrants', {
          userId: n.readerId,
          reader: READER_C,
          kind: 'gift',
          amount: GIFT.toString(),
          cents: 500,
          devicePublicKey: SESSION_PUBLIC,
          expectedEvent: 'gift_granted',
          day: new Date(now).toISOString().slice(0, 10),
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        })
        return grantId
      })
      .then((grantId) => gift.fail(t, grantId, 'SPONSOR_TX_FAILED'))
    expect((await holdRow(t, h.holdId)).status).toBe('held')
  })

  it('a gift that was indexed closes as sent, and its hold is not failed', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const grantId = await gift.reserve(t, n)
    await gift.send(t, grantId)
    await gift.index(t)
    await t.run((ctx) => ctx.db.patch(grantId, { status: 'pending' }))
    await gift.fail(t, grantId, 'SPONSOR_TX_FAILED')
    expect((await holdRow(t, h.holdId)).status).toBe('held')
  })

  it.each([
    [
      'a deploy that failed with no retry left',
      { stage: 'failed' as const, retrying: false },
      'PRACTICE_ACCOUNT_FAILED',
    ],
    [
      'a deploy fee over its cap',
      {
        stage: 'failed' as const,
        retrying: true,
        error: 'SPONSOR_FEE_OVER_CAP',
      },
      'PRACTICE_ACCOUNT_FEE',
    ],
    [
      'an account at another address',
      { contractId: StrKey.encodeContract(Buffer.alloc(32, 8)) },
      'PRACTICE_NOT_PASSKEY',
    ],
  ])(
    'a check fails a hold whose account cannot open: %s',
    async (_name, over, code) => {
      const t = convexTest(schema, modules)
      const n = await seedNewcomer(t)
      const h = await signed(t, n)
      await account(t, n, over)
      expect(
        await t.mutation(internal.firstTips.check, { holdId: h.holdId })
      ).toBe('ended')
      expect(await holdRow(t, h.holdId)).toMatchObject({
        status: 'failed',
        failure: code,
      })
    }
  )

  it('a deploy that failed with a retry to come keeps the hold', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await account(t, n, { stage: 'failed', retrying: true })
    expect(
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    ).toBe('next')
    expect((await holdRow(t, h.holdId)).status).toBe('held')
  })

  it('a gift not queued is asked again by a check, under the hold’s session, at most HOLD_GIFT_ASKS times', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    expect(await giftAsksRun(t)).toHaveLength(0)
    await gift.fail(t, await gift.reserve(t, n), 'SPONSOR_SEND_REFUSED', true)
    for (let i = 0; i < HOLD_GIFT_ASKS + 2; i++) {
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    }
    expect(await giftAsksRun(t)).toHaveLength(HOLD_GIFT_ASKS)
    expect((await holdRow(t, h.holdId)).giftAsks).toBe(HOLD_GIFT_ASKS)
    expect(
      await t.query(internal.firstTips.giftAsk, { holdId: h.holdId })
    ).toEqual({
      userId: n.readerId,
      devicePublicKey: SESSION_PUBLIC,
      sessionId: n.sessionId,
    })
  })

  it('no ask again while a gift is open, before any ask, for an unsigned hold, or with the switch off', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    // Unsigned: checked only at the end of its life.
    const u = await hold(t, n)
    await gift.fail(t, await gift.reserve(t, n), 'SPONSOR_SEND_REFUSED', true)
    await t.mutation(internal.firstTips.check, { holdId: u.holdId })
    expect(await giftAsksRun(t)).toHaveLength(0)
    expect(
      await t.query(internal.firstTips.giftAsk, { holdId: u.holdId })
    ).toBeNull()

    const t2 = convexTest(schema, modules)
    const n2 = await seedNewcomer(t2)
    const h = await signed(t2, n2)
    // No gift asked yet: the page's own ask is under way.
    await t2.mutation(internal.firstTips.check, { holdId: h.holdId })
    // One closed and another open: the open one answers.
    await gift.fail(
      t2,
      await gift.reserve(t2, n2),
      'SPONSOR_SEND_REFUSED',
      true
    )
    await gift.reserve(t2, n2)
    await t2.mutation(internal.firstTips.check, { holdId: h.holdId })
    expect(await giftAsksRun(t2)).toHaveLength(0)
    vi.stubEnv('FIRST_TIP_HOLD_ENABLED', '')
    expect(
      await t2.query(internal.firstTips.giftAsk, { holdId: h.holdId })
    ).toBeNull()
  })

  it('a signature that comes after the gift landed is accepted at once, not at the next check', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    await gift.land(t, n)
    await asReader(t, n).mutation(api.firstTips.sign, {
      holdId: h.holdId,
      signature: signHeld(h),
    })
    expect(await acceptRuns(t)).toHaveLength(1)
    // Well before the first check (30 s).
    vi.advanceTimersByTime(1)
    await t.finishInProgressScheduledFunctions()
    expect(await holdRow(t, h.holdId)).toMatchObject({ status: 'accepted' })
    expect(await receipts(t)).toHaveLength(1)
    expect(
      (await checkRuns(t)).filter((f) => f.state !== 'pending')
    ).toHaveLength(0)
  })

  it('a signature before the gift asks for no acceptance', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await signed(t, n)
    expect(await acceptRuns(t)).toHaveLength(0)
  })

  it('release fails the caller’s hold that is not accepted, and only theirs', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const u = await hold(t, n)
    // Someone else, or nobody signed in: not found, nothing changes.
    const other = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'other',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    expect(
      await errorCode(
        (await signedInFixture(t, other)).mutation(api.firstTips.release, {
          holdId: u.holdId,
        })
      )
    ).toBe('HOLD_NOT_FOUND')
    expect(
      await errorCode(t.mutation(api.firstTips.release, { holdId: u.holdId }))
    ).toBe('UNAUTHENTICATED')
    expect((await holdRow(t, u.holdId)).status).toBe('unsigned')
    expect(
      await asReader(t, n).mutation(api.firstTips.release, {
        holdId: u.holdId,
      })
    ).toEqual({ status: 'failed' })
    expect(await holdRow(t, u.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_RELEASED',
    })
    // Released, the press goes on as any tip: its own prepare works.
    await gift.land(t, n)
    const p = await asReader(t, n).mutation(api.tabs.prepareTip, {
      requestId: (await holdRow(t, u.holdId)).requestId,
      articleId: n.articleId,
      amountCents: 100,
      keyId: 0,
    })
    expect(toSign(p).seq).toBe(1)
    // A signature after the release is refused.
    expect(
      await errorCode(
        asReader(t, n).mutation(api.firstTips.sign, {
          holdId: u.holdId,
          signature: signHeld(u),
        })
      )
    ).toBe('HOLD_FAILED')
  })

  it('release of a held hold fails it; of an accepted one answers accepted and changes nothing', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    expect(
      await asReader(t, n).mutation(api.firstTips.release, {
        holdId: h.holdId,
      })
    ).toEqual({ status: 'failed' })
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toEqual({
      status: 'failed',
      failure: 'HOLD_RELEASED',
    })

    const t2 = convexTest(schema, modules)
    const n2 = await seedNewcomer(t2)
    const a = await signed(t2, n2)
    await gift.land(t2, n2)
    expect(await acceptOne(t2, a.holdId)).toMatchObject({ status: 'accepted' })
    expect(
      await asReader(t2, n2).mutation(api.firstTips.release, {
        holdId: a.holdId,
      })
    ).toEqual({ status: 'accepted' })
    expect(await holdRow(t2, a.holdId)).toMatchObject({ status: 'accepted' })
    expect(await receipts(t2)).toHaveLength(1)
  })

  it('another device follows the hold into exactly one committed tip', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const reader = () => asReader(t, n).query(api.tabs.recentTipOutcomes, {})
    const row = await holdRow(t, h.holdId)
    expect((await reader())?.outcomes).toMatchObject([
      { requestId: row.requestId, state: 'pending', receipt: null },
    ])
    const onArticle = () =>
      asReader(t, n).query(api.tabs.recentTipOutcomes, {
        articleId: row.articleId,
      })
    expect((await onArticle())?.outcomes).toEqual((await reader())?.outcomes)
    await gift.land(t, n)
    await acceptOne(t, h.holdId)
    const answers = (await reader())!.outcomes
    expect((await onArticle())?.outcomes).toEqual(answers)
    expect(answers).toHaveLength(1)
    expect(answers[0]).toMatchObject({
      requestId: row.requestId,
      state: 'accepted',
      receipt: { seq: 1, grossBaseUnits: row.amount },
    })
  })

  it('follows a gift and a repeat tip from another device through separate settlements', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    // Only the original device has the signing key. This session starts
    // without any local request ids, saved submits or receipt history.
    const otherSession = await t.run((ctx) =>
      ctx.db.insert('authSessions', {
        userId: n.readerId,
        expirationTime: Date.now() + DAY_MS,
      })
    )
    const read = async () => {
      const other = asReader(t, { ...n, sessionId: otherSession })
      const result = await other.query(api.tabs.recentTipOutcomes, {})
      return result!.outcomes.map((o) => [o.requestId, o.state]).sort()
    }
    const writerId = await t.run(
      async (ctx) => (await ctx.db.get(n.articleId))!.authorId
    )
    const writer = await signedInFixture(t, writerId)
    const expectWriter = async (pending: bigint, earned: bigint) => {
      const totals = await writer.query(api.tabs.getWriterPending, {})
      expect(totals?.totals[TOKEN]).toEqual({
        pending: pending.toString(),
        earned: earned.toString(),
      })
    }
    const first = await signed(t, n, { requestId: 'first' })
    expect(await read()).toEqual([['first', 'pending']])
    await gift.land(t, n)
    const accept = () => acceptOne(t, first.holdId)
    await accept()
    expect(await accept()).toMatchObject({
      status: 'accepted',
      accepted: { alreadyAccepted: true },
    })
    expect(await read()).toEqual([['first', 'accepted']])
    await expectWriter(netOf(TIP), BigInt(0))

    const reader = asReader(t, n)
    const p = (await reader.mutation(api.tabs.prepareTip, {
      requestId: 'second',
      articleId: n.articleId,
      amountCents: 100,
      keyId: 0,
    })) as HeldTip & { prepareId: Id<'tips'> }
    expect(await read()).toEqual([
      ['first', 'accepted'],
      ['second', 'pending'],
    ])
    const submit = {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature: signHeld({ ...p, readerAddress: READER_C }),
    }
    const send = () => reader.mutation(api.tabs.submitTip, submit)
    await send()
    expect(await send()).toMatchObject({ alreadyAccepted: true })
    expect(await read()).toEqual([
      ['first', 'accepted'],
      ['second', 'accepted'],
    ])
    await expectWriter(netOf(TIP * BigInt(2)), BigInt(0))

    // The first settlement covers only the first receipt. Replay both
    // requests and the event at each step. Neither side can count twice.
    for (const seq of [1, 2]) {
      const cumulative = TIP * BigInt(seq)
      const event = ev.tabSettled(
        {
          reader: READER_C,
          cumulative,
          paidAfter: cumulative,
          gross: TIP,
          fee: TIP - netOf(TIP),
        },
        { ledger: LEDGER + seq }
      )
      await ingest(t, event)
      await ingest(t, event)
      expect(await accept()).toMatchObject({
        status: 'accepted',
        accepted: { alreadyAccepted: true },
      })
      expect(await send()).toMatchObject({ alreadyAccepted: true })
      expect(await read()).toEqual([
        ['first', 'settled'],
        ['second', seq === 1 ? 'accepted' : 'settled'],
      ])
      await expectWriter(seq === 1 ? netOf(TIP) : BigInt(0), netOf(cumulative))
      expect(await receipts(t)).toHaveLength(2)
      expect(await tabAccount(t)).toMatchObject({
        confirmedBalance: (GIFT - cumulative).toString(),
        outstanding: (TIP * BigInt(2) - cumulative).toString(),
        acceptedTodayCents: 200,
      })
    }
  })

  it('an accepted hold with a missing tip stays uncertain but its choice lock expires', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await acceptOne(t, h.holdId)
    const row = await holdRow(t, h.holdId)
    await t.run(async (ctx) => {
      await ctx.db.delete(row.tipRowId!)
      await ctx.db.patch(h.holdId, { expiresAt: Date.now() - 60_000 })
    })
    const reader = asReader(t, n)
    const read = async () =>
      (await reader.query(api.tabs.recentTipOutcomes, {
        articleId: row.articleId,
      }))!.outcomes
    const press = () =>
      reader.mutation(api.tabs.prepareTip, {
        articleId: row.articleId,
        amountCents: row.amountCents,
        keyId: 0,
        requestId: 'after-hold',
      })
    await expect(press()).rejects.toThrow('Checking the earlier tip.')
    await t.run((ctx) =>
      ctx.db.patch(h.holdId, { expiresAt: Date.now() - 60_001 })
    )
    expect(await read()).toMatchObject([
      { state: 'uncertain', blocksForMs: 0, receipt: null },
    ])
    expect(toSign(await press()).seq).toBe(2)
  })

  it('a closed receipt resolves the accepted hold without another submission', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    await acceptOne(t, h.holdId)
    const row = await holdRow(t, h.holdId)
    await t.run(async (ctx) => {
      const pair = (await ctx.db.query('tabVouchers').unique())!
      await closeUnpaidPair(ctx, pair._id, Date.now())
    })
    const reader = asReader(t, n)
    const closed = { status: 'failed', failure: 'TAB_NOT_ACCEPTED' }
    expect(
      await reader.query(api.firstTips.state, { requestId: row.requestId })
    ).toMatchObject(closed)
    expect(
      await t.query(internal.firstTips.holdOf, {
        userId: row.userId,
        requestId: row.requestId,
      })
    ).toMatchObject(closed)
    expect(
      await reader.mutation(api.firstTips.release, { holdId: h.holdId })
    ).toEqual(closed)
    expect(await acceptOne(t, h.holdId)).toMatchObject(closed)
    expect(await receipts(t)).toHaveLength(1)
  })

  it.each(['receipt', 'voucher'])(
    'a missing %s stays unknown on reload and release',
    async (missing) => {
      const t = convexTest(schema, modules)
      const n = await seedNewcomer(t)
      const h = await signed(t, n)
      await gift.land(t, n)
      expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
      const row = await holdRow(t, h.holdId)
      await t.run(async (ctx) => {
        if (missing === 'receipt') return ctx.db.delete(row.receiptId!)
        const voucher = await ctx.db.query('tabVouchers').unique()
        await ctx.db.delete(voucher!._id)
      })
      const reader = asReader(t, n)
      expect(
        (await reader.query(api.tabs.recentTipOutcomes, {}))?.outcomes
      ).toMatchObject([{ state: 'uncertain', receipt: null }])
      expect(
        await errorCode(
          reader.mutation(api.tabs.submitTip, {
            prepareId: row.tipRowId!,
            receipt: h.receipt,
            signature: signHeld(h),
          })
        )
      ).toBe('TAB_TIP_PENDING')
      expect(
        await reader.mutation(api.tabs.checkTipRequests, {
          requestIds: [row.requestId],
        })
      ).toMatchObject([{ state: 'unknown' }])
      expect(
        await asReader(t, n).query(api.firstTips.state, {
          requestId: row.requestId,
        })
      ).toBeNull()
      expect(
        await errorCode(
          asReader(t, n).mutation(api.firstTips.release, { holdId: h.holdId })
        )
      ).toBe('HOLD_UNCONFIRMED')
      expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'waiting' })
    }
  )

  it('an accepted hold’s own request id: the prepare and the submit answer that acceptance', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.land(t, n)
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'accepted' })
    const row = await holdRow(t, h.holdId)
    const p = (await asReader(t, n).mutation(api.tabs.prepareTip, {
      requestId: row.requestId,
      articleId: n.articleId,
      amountCents: 100,
      keyId: 0,
    })) as HeldTip & { prepareId: Id<'tips'> }
    expect(p).toMatchObject({
      prepareId: row.tipRowId,
      seq: 1,
      cumulativeBefore: '0',
      leafHashes: [],
      receipt: h.receipt,
      existing: true,
    })
    // The page signs the same receipt again: the same signature, and the
    // submit answers the same acceptance.
    const again = await asReader(t, n).mutation(api.tabs.submitTip, {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature: signHeld(h),
    })
    expect(again).toMatchObject({ alreadyAccepted: true })
    expect(await receipts(t)).toHaveLength(1)
  })

  it('holdOf answers the caller’s own press only; holdForGift the hold waiting on that device’s gift', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const row = await holdRow(t, h.holdId)
    expect(
      await t.query(internal.firstTips.holdOf, {
        userId: n.readerId,
        requestId: row.requestId,
      })
    ).toEqual({ holdId: h.holdId, status: 'held' })
    expect(
      await t.query(internal.firstTips.holdOf, {
        userId: n.readerId,
        requestId: 'another-press',
      })
    ).toBeNull()
    const other = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'other',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    expect(
      await t.query(internal.firstTips.holdOf, {
        userId: other,
        requestId: row.requestId,
      })
    ).toBeNull()
    expect(
      await t.query(internal.firstTips.holdForGift, {
        userId: n.readerId,
        devicePublicKey: SESSION_PUBLIC.toUpperCase(),
      })
    ).toBe(h.holdId)
    expect(
      await t.query(internal.firstTips.holdForGift, {
        userId: n.readerId,
        devicePublicKey: OTHER_PUBLIC,
      })
    ).toBeNull()
    await gift.land(t, n)
    await acceptOne(t, h.holdId)
    expect(
      await t.query(internal.firstTips.holdForGift, {
        userId: n.readerId,
        devicePublicKey: SESSION_PUBLIC,
      })
    ).toBeNull()
  })
})

describe('16. a hold the page did not sign blocks nothing', () => {
  const todayTip = async (t: T, n: Newcomer, requestId: string) => {
    const p = (await pagePrepare(t, n, requestId)) as HeldTip & {
      prepareId: Id<'tips'>
    }
    return asReader(t, n).mutation(api.tabs.submitTip, {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature: signHeld({ ...p, readerAddress: READER_C }),
    })
  }

  it('an unsigned hold permits a new prepare but a second overlapping id cannot race it', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    await gift.land(t, n)
    expect(await pagePrepare(t, n, 'another')).toMatchObject({ seq: 1 })
    expect(
      await errorCode(
        grantPrepare(t, n, (await holdRow(t, h.holdId)).requestId)
      )
    ).toBe('TAB_TIP_PENDING')
  })

  it("the press's hold answer was lost: today's path is accepted, then a late signature of the old hold is refused, and only one tip exists", async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    const requestId = (await holdRow(t, h.holdId)).requestId
    await gift.land(t, n)
    // Today's path, under the press's own id.
    expect((await todayTip(t, n, requestId)).receipt.seq).toBe(1)
    expect(
      await errorCode(
        asReader(t, n).mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(h),
        })
      )
    ).toBe('HOLD_NOT_FIRST')
    // Nothing written: it stays unsigned, is never accepted, and its end
    // fails it.
    expect((await holdRow(t, h.holdId)).status).toBe('unsigned')
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'waiting' })
    await drain(t)
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'HOLD_EXPIRED',
    })
    expect(await receipts(t)).toHaveLength(1)
  })

  it('a late signature after another tip was accepted, or after the press was prepared as today, is refused', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await hold(t, n)
    await gift.land(t, n)
    expect((await todayTip(t, n, 'another')).receipt.seq).toBe(1)
    expect(
      await errorCode(
        asReader(t, n).mutation(api.firstTips.sign, {
          holdId: h.holdId,
          signature: signHeld(h),
        })
      )
    ).toBe('HOLD_NOT_FIRST')

    const t2 = convexTest(schema, modules)
    const n2 = await seedNewcomer(t2)
    const h2 = await hold(t2, n2)
    await gift.land(t2, n2)
    await grantPrepare(t2, n2, (await holdRow(t2, h2.holdId)).requestId)
    expect(
      await errorCode(
        asReader(t2, n2).mutation(api.firstTips.sign, {
          holdId: h2.holdId,
          signature: signHeld(h2),
        })
      )
    ).toBe('HOLD_NOT_FIRST')
    expect((await holdRow(t2, h2.holdId)).status).toBe('unsigned')
    expect(await receipts(t2)).toEqual([])
  })

  it('a signed hold still blocks another tip until it ends', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    await signed(t, n)
    expect(await errorCode(pagePrepare(t, n, 'another'))).toBe(
      'TAB_FIRST_TIP_HELD'
    )
  })
})

describe('17. an operator close of a stuck first gift', () => {
  it('fails the hold of that device key, and Quilltip asks for no new first gift', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    const grantId = await gift.reserve(t, n)
    // Sent, its time bound long passed on the index's ledger clock.
    await t.run((ctx) =>
      ctx.db.patch(grantId, {
        txHash: TX,
        maxTime: Math.floor(Date.now() / 1000) - 3_600,
      })
    )
    await t.mutation(internal.practiceStore.closeStuckGrant, {
      txHash: TX,
      note: 'stuck',
    })
    expect(await holdRow(t, h.holdId)).toMatchObject({
      status: 'failed',
      failure: 'PRACTICE_CLOSED_UNKNOWN',
    })
    for (let i = 0; i < HOLD_GIFT_ASKS + 1; i++) {
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    }
    expect(
      (await scheduled(t)).filter((f) => f.name.includes('askGiftAgain'))
    ).toHaveLength(0)
    expect(
      await t.query(internal.firstTips.giftAsk, { holdId: h.holdId })
    ).toBeNull()
    // Its event indexed later: the hold stays failed, nothing accepted.
    await gift.deployRecorded(t, n)
    expect(await acceptOne(t, h.holdId)).toMatchObject({ status: 'failed' })
    expect(await receipts(t)).toEqual([])
  })
})

describe('18. after a sign-out', () => {
  it('a check asks for no gift again under the ended session', async () => {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const h = await signed(t, n)
    await gift.fail(t, await gift.reserve(t, n), 'SPONSOR_SEND_REFUSED', true)
    // Signed out: the session row is gone.
    await t.run((ctx) => ctx.db.delete(n.sessionId))
    for (let i = 0; i < HOLD_GIFT_ASKS + 1; i++) {
      await t.mutation(internal.firstTips.check, { holdId: h.holdId })
    }
    expect(
      (await scheduled(t)).filter((f) => f.name.includes('askGiftAgain'))
    ).toHaveLength(0)
    expect((await holdRow(t, h.holdId)).giftAsks ?? 0).toBe(0)
    expect(
      await t.query(internal.firstTips.giftAsk, { holdId: h.holdId })
    ).toBeNull()
    // A re-ask already scheduled before the sign-out finds nothing to ask.
    await t.action(internal.practice.askGiftAgain, { holdId: h.holdId })
    expect(
      (await t.run((ctx) => ctx.db.query('practiceGrants').collect())).length
    ).toBe(1)
  })
})

describe('19. the id of a hold, and what is told while a receipt may be missing', () => {
  const renew = (t: T, restored: boolean) =>
    t.run((ctx) => renewRevisions(ctx as never, { now: Date.now(), restored }))
  const uuid = () => crypto.randomUUID()

  it('a hold is made only under the present text, or alone with its press', async () => {
    const press = uuid()
    const old = async (
      t: T,
      n: Newcomer,
      requestId: string,
      pressId?: string
    ) => {
      expect(
        await hold(t, n, { requestId, pressId }).then(
          () => 'held',
          (error) => error.data
        )
      ).toMatchObject(
        pressId
          ? {
              code: 'TAB_OLD_ID',
              tipRevision: expect.stringMatching(/^[0-9a-z]{16}:0$/),
            }
          : { code: 'TAB_CONTRACT_MISMATCH', reason: 'page_old' }
      )
      expect(
        await t.run((ctx) => ctx.db.query('firstTipHolds').collect())
      ).toEqual([])
    }
    for (const renewed of [false, true]) {
      const t = convexTest(schema, modules)
      const n = await seedNewcomer(t)
      const text = renewed ? (await renew(t, false)).text : START_TEXT
      await old(t, n, `k3v9q0c7x2m8b1zt-${uuid()}`, press)
      await old(t, n, `none-${uuid()}`, press)
      await old(t, n, `none-${press}`)
      // Without a press only the plain id of an earlier release makes one.
      await old(t, n, `${text}-${uuid()}`)
      await old(t, n, uuid(), press)
      if (renewed) {
        await old(t, n, uuid())
        await old(t, n, `${START_TEXT}-${uuid()}`, press)
      }
      const requestId = renewed ? `${text}-${uuid()}` : `none-${press}`
      const h = await hold(t, n, { requestId, pressId: press })
      expect(h.status).toBe('unsigned')
      // The same press again, after one more renewal: its own hold.
      await renew(t, false)
      expect(await hold(t, n, { requestId, pressId: press })).toMatchObject({
        holdId: h.holdId,
        existing: true,
      })
    }
  })

  /** What a page asks: how its hold stands, and to close it. */
  async function told(kind: 'unsigned' | 'held' | 'failed' | 'accepted') {
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const requestId = `${START_TEXT}-${uuid()}`
    const by = { requestId, pressId: uuid() }
    const h =
      kind === 'unsigned' ? await hold(t, n, by) : await signed(t, n, by)
    if (kind === 'accepted') {
      await gift.land(t, n)
      await acceptOne(t, h.holdId)
    }
    const state = (id = requestId) =>
      asReader(t, n).query(api.firstTips.state, { requestId: id })
    const release = () =>
      asReader(t, n).mutation(api.firstTips.release, { holdId: h.holdId })
    if (kind === 'failed') expect(await release()).toEqual({ status: 'failed' })
    return { t, n, h, state, release }
  }

  const OPEN = ['unsigned', 'held', 'failed'] as const
  it.each(OPEN)(
    'a hold that is %s: never "failed" while tips are off or after a restore, and it is closed',
    async (kind) => {
      for (const how of ['not-yet', 'not-here'] as const) {
        const w = await told(kind)
        if (how === 'not-yet') vi.stubEnv('SETTLEMENT_ENABLED', 'false')
        else {
          await w.t.run(async () => {
            vi.setSystemTime(Date.now() + 1000)
          })
          await renew(w.t, true)
        }
        expect(await w.state()).toEqual({ status: how })
        expect(await w.release()).toEqual({ status: how })
        expect((await holdRow(w.t, w.h.holdId)).status).toBe('failed')
        // Asked again, it is the same.
        expect(await w.release()).toEqual({ status: how })
        vi.stubEnv('SETTLEMENT_ENABLED', 'true')
        if (how === 'not-yet')
          expect(await w.state()).toMatchObject({ status: 'failed' })
      }
    }
  )

  it('an accepted hold is accepted, whatever happened since', async () => {
    const w = await told('accepted')
    await renew(w.t, true)
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await w.state()).toMatchObject({ status: 'accepted' })
    expect(await w.release()).toEqual({ status: 'accepted' })
  })

  it('a hold made after the restore, and one after a renewal alone, has today’s answers', async () => {
    const alone = await told('held')
    await renew(alone.t, false)
    expect(await alone.state()).toMatchObject({ status: 'held' })
    expect(await alone.release()).toEqual({ status: 'failed' })
    const t = convexTest(schema, modules)
    const n = await seedNewcomer(t)
    const { text } = await renew(t, true)
    const by = { requestId: `${text}-${uuid()}`, pressId: uuid() }
    const h = await hold(t, n, by)
    expect(
      await asReader(t, n).mutation(api.firstTips.release, { holdId: h.holdId })
    ).toEqual({ status: 'failed' })
  })

  it('an id with no hold: null only where none can be missing', async () => {
    const w = await told('unsigned')
    const { text } = await renew(w.t, true)
    expect(await w.state(`${text}-${uuid()}`)).toBeNull()
    for (const id of [`${START_TEXT}-${uuid()}`, `none-${uuid()}`, uuid()])
      expect(await w.state(id)).toEqual({ status: 'not-here' })
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await w.state(`${text}-${uuid()}`)).toEqual({ status: 'not-yet' })
  })
})
