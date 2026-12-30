/// <reference types="vite/client" />
/**
 * A newcomer's saved first tip on a local network (`convex/savedTips.ts`):
 * signed while a first gift costs more than Quilltip pays for it, sent by the
 * queue with the page closed, and paid out to the writer. Every balance is
 * read on chain.
 *
 * What runs for real:
 * - The Tab contract on Quickstart, with its grant limits, roles and keys.
 * - The practice treasury's first gift (`convex/practice.ts`): simulated,
 *   signed, sent and confirmed, and its readiness check.
 * - The page's own saving step (`saveFirstTip`) with the browser tab library
 *   over fake-indexeddb.
 * - The indexer (`pollEvents`), which reads the gift from the network's events.
 * - The saved tip's queue, its checks and the acceptance (`submitTabTip`).
 * - The settler's run, so the contract itself verifies the signature that was
 *   made before the account had any money.
 *
 * What stands in:
 * - The server refuses every network but testnet, so its chain settings are
 *   given this network's passphrase and address here.
 * - No test can change what the network asks for storage. The most Quilltip
 *   pays for a first gift is set under that price instead, and put back.
 * - The birth of the passkey account: its program is not in this repository.
 *   With QUILLTIP_ACCOUNT_WASM_DIR (the account's and the verifier's Wasm),
 *   the sponsor's real deploy and its readiness check run too.
 *
 *   QUILLTIP_WASM_DIR=<dir> STELLAR_RPC_URL=http://localhost:8000/rpc \
 *     bunx vitest run --config scripts/integration/saved-tip.config.mts
 */
import { join } from 'path'
import { convexTest } from 'convex-test'
import { IDBFactory } from 'fake-indexeddb'
import { Keypair, StrKey, rpc } from '@stellar/stellar-sdk'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx } from '../../convex/_generated/server'

const site = vi.hoisted(() => ({
  passphrase: 'Standalone Network ; February 2017',
  /** The most a first gift may cost; null for Quilltip's own limit. */
  giftCap: null as bigint | null,
  /** Whether the sponsor's real deploy runs. */
  realAccount: false,
  /** Runs once, right after the account was made. */
  afterAccount: null as (() => void) | null,
}))

vi.mock('../../convex/lib/chain/env', async (importOriginal) => {
  const m =
    (await importOriginal()) as typeof import('../../convex/lib/chain/env')
  const here = <C extends object>(chain: C) => ({
    ...chain,
    passphrase: site.passphrase,
  })
  return {
    ...m,
    readChainEnv: (env?: Record<string, string | undefined>) =>
      here(m.readChainEnv(env)),
    requireChainV2Enabled: (env?: Record<string, string | undefined>) =>
      here(m.requireChainV2Enabled(env)),
  }
})

vi.mock('../../convex/lib/practiceConfig', async (importOriginal) => {
  const m =
    (await importOriginal()) as typeof import('../../convex/lib/practiceConfig')
  return {
    ...m,
    get GRANT_FEE_CAP() {
      return site.giftCap ?? m.GRANT_FEE_CAP
    },
  }
})

vi.mock('../../convex/passkeys', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  isRegistrationOpen: () => true,
}))

/** The account's birth: claimed and recorded as the real run does. */
vi.mock('../../convex/passkeyDeploy', async (importOriginal) => {
  const m =
    (await importOriginal()) as typeof import('../../convex/passkeyDeploy')
  const { internal } = await import('../../convex/_generated/api')
  return {
    ...m,
    deployAccount: async (
      ctx: ActionCtx,
      rowId: Id<'passkeyCredentials'>,
      ...rest: []
    ) => {
      const made = () => {
        site.afterAccount?.()
        site.afterAccount = null
      }
      if (site.realAccount) {
        await m.deployAccount(ctx, rowId, ...rest)
        return made()
      }
      const target = await ctx.runMutation(
        internal.passkeyAccountStore.claimDeploy,
        { rowId }
      )
      if (!target) return
      await ctx.runMutation(internal.passkeyAccountStore.finishDeploy, {
        rowId,
        contractId: target.contractId,
        attempt: target.attempts,
        outcome: {
          kind: 'deployed',
          txHash: 'de'.repeat(32),
          ledger: 1,
          birthWasmHash: '22'.repeat(32),
          birthConstructorArgsHash: '33'.repeat(32),
        },
        salt: target.salt,
        deployer: null,
      })
      made()
    },
  }
})

import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { articleContentHashHex, bytesToHex } from '../../convex/lib/chain/ids'
import { accountAddress } from '../../convex/lib/passkey/account'
import { createRpcClient, type RpcFetch } from '../../convex/lib/chain/rpc'
import { runSettlementCycle } from '../../convex/lib/chain/settler'
import { localKeySubmitter } from '../../convex/lib/chain/settlementSubmitter'
import { convexSettlementLedger } from '../../convex/tabSettler'
import { saveFirstTip } from '../../components/newcomer/live/savedTip'
import { articleId, articleRef } from '../../lib/stellar/v2/ids'
import { Client as TabClient } from '../../lib/stellar/v2/bindings/tab'
import {
  createLocalLedger,
  createSessionKeyStore,
} from '../../lib/stellar/v2/tab'
import { publicKeyOf } from '../../lib/stellar/v2/tab/encoding'
import { bindFixtureSession } from '../chain/fixtures/passkeySession'
import { pageOf } from '../chain/fixtures/pageCaller'
import deployFixture from '../chain/fixtures/sponsor-deploy.json'
import { Harness, LOCAL_PASSPHRASE, XLM } from './harness'

const modules = import.meta.glob('../../convex/**/*.ts')
const wasmDir = process.env.QUILLTIP_WASM_DIR ?? ''
const accountDir = process.env.QUILLTIP_ACCOUNT_WASM_DIR ?? ''
const EPOCH = 'testnet-local-saved-tip'
const PRICE = 0.116215
const MINUTE = 60_000
const TITLE = 'On writing well'
const TEXT = 'Clutter is the disease of writing. Strip every sentence.'
const PASSAGE = 'Strip every sentence.'
const HIGHLIGHT = {
  text: PASSAGE,
  startOffset: TEXT.indexOf(PASSAGE),
  endOffset: TEXT.length,
}
const CONTENT = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: TEXT }] }],
}
const feeOf = (x: bigint) => (x * BigInt(250)) / BigInt(10_000)

const h = new Harness()
const server = new rpc.Server(h.net.rpcUrl, { allowHttp: true })
const localRpc = createRpcClient({
  url: h.net.rpcUrl,
  fetch: fetch as unknown as RpcFetch,
})
const acceptorSeed = crypto.getRandomValues(new Uint8Array(32))
let admin: Keypair, settler: Keypair, treasury: Keypair, sponsor: Keypair
let practice: Keypair, writer: Keypair
let tabId = ''
let accountWasm = ''
let verifier = ''
const tab = (kp: Keypair) => new TabClient(h.opts(tabId, kp))

type Sendable = Promise<{
  signAndSend: () => Promise<{
    getTransactionResponse?: { status: string }
  }>
}>
async function send(call: Sendable) {
  const sent = await (await call).signAndSend()
  expect(sent.getTransactionResponse?.status).toBe('SUCCESS')
}

beforeAll(async () => {
  expect(wasmDir, 'QUILLTIP_WASM_DIR').not.toBe('')
  expect(site.passphrase).toBe(LOCAL_PASSPHRASE)
  await h.assertLocalNetwork()
  ;[admin, settler, treasury, practice, writer, sponsor] = (await h.accounts(
    6
  )) as [Keypair, Keypair, Keypair, Keypair, Keypair, Keypair]
  const token = h.ensureNativeSac(admin)
  tabId = h.deploy(
    h.uploadWasm(join(wasmDir, 'quilltip_tab.wasm'), admin),
    admin,
    {
      admin: admin.publicKey(),
      pauser: admin.publicKey(),
      upgrader: admin.publicKey(),
      settler: settler.publicKey(),
      token,
      treasury: treasury.publicKey(),
      max_balance: (BigInt(1_000) * XLM).toString(),
      min_deposit: XLM.toString(),
      acceptor_key: bytesToHex(publicKeyOf(acceptorSeed)),
    }
  )
  await send(
    tab(admin).grant_role({
      account: practice.publicKey(),
      role: 'grantor',
      caller: admin.publicKey(),
    })
  )
  await send(
    tab(admin).set_grant_limits({
      daily_cap: BigInt(2_640) * XLM,
      reader_cap: BigInt(330) * XLM,
      key_cap: BigInt(330) * XLM,
    })
  )
  if (accountDir) {
    accountWasm = h.uploadWasm(join(accountDir, 'account.wasm'), admin)
    verifier = h.deploy(
      h.uploadWasm(join(accountDir, 'verifier.wasm'), admin),
      admin,
      {}
    )
  }
}, 600_000)

afterEach(() => {
  site.giftCap = null
  site.afterAccount = null
  vi.unstubAllEnvs()
})

type T = ReturnType<typeof convexTest>
const run = <R>(t: T, fn: (ctx: MutationCtx) => Promise<R>) =>
  t.run(fn as never) as Promise<R>

/** The site with one article, its checks run, and one newcomer signed in. */
async function world() {
  site.realAccount = accountDir !== ''
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
    NEXT_PUBLIC_NETWORK_PASSPHRASE: LOCAL_PASSPHRASE,
    NETWORK_PASSPHRASE: '',
    STELLAR_RPC_URL: h.net.rpcUrl,
    QUILLTIP_NETWORK_GUARD_OPT_IN: '',
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: EPOCH,
    TAB_CONTRACT_ID: tabId,
    TOKEN_CONTRACT_ID: h.nativeSac,
    CORE_CONTRACT_ID: '',
    SETTLEMENT_ENABLED: 'true',
    TAB_SETTLE_AFTER_ACCEPT_MS: 'off',
    TAB_ACCEPTOR_SECRET: bytesToHex(acceptorSeed),
    TAB_SETTLER_SECRET: settler.secret(),
    TAB_PRE_GRANT_WASM: '',
    FIRST_TIP_SAVED_ENABLED: 'true',
    PRACTICE_GRANTS_ENABLED: 'true',
    PRACTICE_TREASURY_PUBLIC_KEY: practice.publicKey(),
    PRACTICE_TREASURY_SECRET: practice.secret(),
    PRACTICE_MAX_TREASURY_STROOPS: '900000000000',
    PRACTICE_INDEX_WAIT_MS: '0',
    SPONSOR_ENABLED: 'true',
    SPONSOR_PUBLIC_KEY: sponsor.publicKey(),
    SPONSOR_SECRET: sponsor.secret(),
    ...(accountDir
      ? {
          SPONSOR_ACCOUNT_WASM_HASH: accountWasm,
          SPONSOR_ACCOUNT_VERIFIER: verifier,
        }
      : {}),
  }))
    vi.stubEnv(k, v)
  const t = convexTest(schema, modules)
  const ledger = await h.latestLedger()
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const reader = site.realAccount
    ? accountAddress(salt, LOCAL_PASSPHRASE, sponsor.publicKey())
    : StrKey.encodeContract(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
      )
  const credentialId = Buffer.from(
    deployFixture.signerKey.slice(130),
    'hex'
  ).toString('base64url')
  const ids = await run(t, async (ctx) => {
    const now = Date.now()
    const db = ctx.db
    const writerId = await db.insert('users', {
      username: 'writer',
      name: 'A Writer',
      email: 'writer@example.test',
      stellarAddress: writer.publicKey(),
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: LOCAL_PASSPHRASE,
      createdAt: now,
      updatedAt: now,
    })
    const article = await db.insert('articles', {
      slug: 'on-writing-well',
      title: TITLE,
      content: CONTENT,
      published: true,
      authorId: writerId,
      authorUsername: 'writer',
      createdAt: now,
      updatedAt: now,
    })
    await db.insert('chainArticles', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      articleId: article,
      articleKey: bytesToHex(
        articleId(writer.publicKey(), articleRef(article))
      ),
      authorAddress: writer.publicKey(),
      contentHash: await articleContentHashHex({
        articleId: article,
        authorId: writerId,
        title: TITLE,
        content: CONTENT,
        contentVersion: 1,
      }),
      contentVersion: 1,
      splits: [],
      totals: {},
      status: 'REGISTERED',
      updatedAt: now,
    })
    await db.insert('chainConfig', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabContractId: tabId,
      tokenContractId: h.nativeSac,
      minTip: '100000',
      feeBps: 250,
      tabAcceptorKeys: [bytesToHex(publicKeyOf(acceptorSeed))],
      tabSettlers: [settler.publicKey()],
      tabStateReadAt: now,
      paused: { core: false, tab: false },
      refreshedAt: now,
    })
    await db.insert('chainCursor', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      lastLedger: ledger,
      lastLedgerCloseTime: Math.floor(now / 1000),
      latestLedger: ledger,
      oldestLedger: 2,
      lagLedgers: 0,
      status: 'OK',
      updatedAt: now,
    })
    await db.insert('xlmPriceCache', {
      priceUsd: PRICE,
      source: 'test',
      fetchedAt: now,
    })
    const userId = await db.insert('users', {
      username: 'newcomer',
      createdAt: now,
      updatedAt: now,
    })
    await db.insert('passkeyCredentials', {
      userId,
      credentialId,
      publicKey: 'pk',
      publicKeyRaw: deployFixture.signerKey.slice(0, 130),
      userHandle: 'handle-of-the-newcomer',
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: reader,
        salt,
        deployer: sponsor.publicKey(),
        network: LOCAL_PASSPHRASE,
        stage: 'failed',
        error: 'SPONSOR_FEE_OVER_CAP',
        attempts: 1,
        updatedAt: now,
      },
      createdAt: now,
      lastUsedAt: now,
    })
    await db.insert('authAccounts', {
      userId,
      provider: 'passkey',
      providerAccountId: credentialId,
    })
    const sessionId = await db.insert('authSessions', {
      userId,
      expirationTime: now + 30 * 24 * 60 * MINUTE,
    })
    await bindFixtureSession(ctx, sessionId)
    return { article, userId, sessionId }
  })
  const w = {
    t,
    reader,
    ...ids,
    me: pageOf(t, `${ids.userId}|${ids.sessionId}`),
  }
  await checks(w)
  return w
}
type World = Awaited<ReturnType<typeof world>>

/** Both services' checks, as the cron jobs run them. */
async function checks({ t }: Pick<World, 't'>) {
  const gift = await t.action(internal.practice.checkReadiness, {})
  expect(gift?.failed).toEqual([])
  if (site.realAccount) {
    const account = await t.action(internal.sponsor.checkReadiness, {})
    expect(account?.failed).toEqual([])
    expect(account?.warnings).not.toContain('deploy_not_simulated')
  } else {
    // As the real check records it: without what the sponsor can pay, no tip
    // is saved.
    const { balance } = (await server.getAccountEntry(
      sponsor.publicKey()
    )) as unknown as { balance: unknown }
    await t.mutation(internal.sponsorStore.recordReadiness, {
      service: 'sponsor',
      ready: true,
      failed: [],
      warnings: [],
      fingerprint: 'sponsor',
      spendable: String(balance),
    })
  }
}

/** A browser of the newcomer: its own store and key, and the press. */
async function browser(w: World) {
  const db = { indexedDB: new IDBFactory(), dbName: 'saved-tip-local' }
  const keys = createSessionKeyStore(db)
  const ledger = createLocalLedger(db)
  const scope = { tabContractId: tabId, readerAddress: w.reader }
  const key = await keys.generate(scope)
  const requestId = crypto.randomUUID()
  const press = () =>
    saveFirstTip(
      {
        save: ({ tip, ...args }) =>
          w.me.mutation(api.savedTips.save, {
            ...args,
            ...tip,
            articleId: tip.articleId as Id<'articles'>,
          }),
        sign: (args) => w.me.mutation(api.savedTips.sign, args),
        drop: (args) => w.me.mutation(api.savedTips.drop, args),
        scope: Promise.resolve(scope),
        networkPassphrase: LOCAL_PASSPHRASE,
        keys,
        ledger,
      },
      {
        tip: {
          requestId,
          articleId: w.article as string,
          amountCents: 100,
          highlight: HIGHLIGHT,
        },
        devicePublicKey: key.info.publicKey,
        extractable: false,
        priceUsd: PRICE,
        pressedAt: Date.now(),
        payTo: writer.publicKey(),
        mine: () => true,
      }
    )
  return { key: key.info.publicKey, press, requestId }
}

const row = (w: World) =>
  run(w.t, async (ctx) => (await ctx.db.query('savedTips').first())!)
const mine = (w: World) => w.me.query(api.savedTips.mine, {})
const pass = (w: World) => w.t.mutation(internal.savedTips.pass, {})

/** Waits until `is` holds for the saved tip, and its run has ended. */
async function until(
  w: World,
  is: (tip: Awaited<ReturnType<typeof row>>) => boolean
) {
  for (let i = 0; i < 120; i++) {
    const tip = await row(w)
    if (is(tip) && tip.runningUntil === undefined) return tip
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`the saved tip stays ${JSON.stringify(await row(w))}`)
}
/** A run that had started would be on the network within this time. */
const quiet = () => new Promise((r) => setTimeout(r, 4_000))
/** The queue's next look at the tip is due now, not in some minutes. */
const due = (w: World) =>
  run(w.t, async (ctx) => {
    const tip = (await ctx.db.query('savedTips').first())!
    await ctx.db.patch(tip._id, { nextTryAt: Date.now() })
  })

/** What the network holds of this reader and of the two that pay. */
async function onChain(w: World) {
  const client = tab(admin)
  return {
    account: (await client.account({ reader: w.reader })).result,
    granted: (await client.granted_total({ reader: w.reader })).result,
    practice: await h.balance(practice.publicKey()),
    sequence: (await server.getAccount(practice.publicKey())).sequenceNumber(),
    sponsored: (await server.getAccount(sponsor.publicKey())).sequenceNumber(),
    tab: await h.balance(tabId),
    writer: (await client.claimable({ owner: writer.publicKey() })).result,
    treasury: (await client.claimable({ owner: treasury.publicKey() })).result,
  }
}

/** One run of the settler against this network. */
const settle = (w: World) =>
  runSettlementCycle({
    holder: 'saved-tip-settler',
    passphrase: LOCAL_PASSPHRASE,
    tabContractId: tabId,
    ledger: convexSettlementLedger({
      runQuery: (ref: unknown, args: unknown) =>
        (w.t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args),
      runMutation: (ref: unknown, args: unknown) =>
        (w.t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(
          ref,
          args
        ),
    } as unknown as ActionCtx),
    latestLedger: async () => {
      const health = await localRpc.getHealth()
      return {
        sequence: health.latestLedger,
        closeTime: health.latestLedgerCloseTime,
      }
    },
    submitter: localKeySubmitter({
      keypair: settler,
      passphrase: LOCAL_PASSPHRASE,
      tabContractId: tabId,
      server,
      rpcClient: localRpc,
    }),
    now: () => Date.now(),
    log: () => {},
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    pollAttempts: 30,
  })

describe('a saved first tip on a local network', () => {
  it('signed at too high a price, it is sent once, later, and the writer is paid', async () => {
    // The network's own price for a first gift is over what is paid for one.
    site.giftCap = BigInt(1_000)
    const w = await world()
    expect(await w.me.query(api.practiceOffer.offer, {})).toEqual({
      mode: 'save',
      giftCents: 500,
      maxCents: 100,
      days: 7,
    })
    const b = await browser(w)
    const before = await onChain(w)
    expect(await b.press()).toMatchObject({ ok: true })
    const signed = await row(w)
    expect(signed).toMatchObject({ status: 'saved', devicePublicKey: b.key })

    // The queue passes: nothing is signed, sent or made on the network.
    await pass(w)
    await quiet()
    expect(await row(w)).toEqual(signed)
    expect(await onChain(w)).toEqual(before)
    expect(await mine(w)).toMatchObject({ state: 'saved', here: true })

    // The price is under the limit again. The page is closed: only the queue
    // runs, twice in the same moment.
    site.giftCap = null
    await checks(w)
    await due(w)
    await Promise.all([pass(w), pass(w)])
    const sent = await until(w, (tip) => tip.status !== 'saved')
    expect(sent).toMatchObject({ status: 'sent', amount: signed.amount })
    expect(sent.signature).toBeUndefined()
    expect(await mine(w)).toMatchObject({ state: 'sent' })

    const rows = await run(w.t, async (ctx) => ({
      grants: await ctx.db.query('practiceGrants').collect(),
      receipts: await ctx.db.query('tabReceipts').collect(),
      tips: [
        ...(await ctx.db.query('tips').collect()),
        ...(await ctx.db.query('highlightTips').collect()),
      ],
    }))
    expect(rows.grants).toMatchObject([
      { status: 'sent', kind: 'session', savedTipId: sent._id },
    ])
    expect(rows.receipts).toMatchObject([
      { voucherSignature: signed.signature, amount: signed.amount, seq: 1 },
    ])
    expect(rows.tips).toMatchObject([{ amountCents: 100 }])

    // One gift on the network, to the key that signed before it had money.
    const gift = BigInt(rows.grants[0]!.amount)
    const given = await onChain(w)
    expect(given.account).toMatchObject({ balance: gift })
    expect(given.granted).toBe(gift)
    expect(given.tab - before.tab).toBe(gift)
    expect(BigInt(given.sequence) - BigInt(before.sequence)).toBe(BigInt(1))
    expect(BigInt(given.sponsored) - BigInt(before.sponsored)).toBe(
      BigInt(site.realAccount ? 1 : 0)
    )
    expect(given.writer ?? BigInt(0)).toBe(BigInt(0))

    // Asked again by the page and by the queue: nothing more happens.
    expect(await b.press()).toEqual({ ok: 'over' })
    await pass(w)
    expect(await onChain(w)).toEqual(given)

    // The contract takes that signature and pays the writer.
    expect(await settle(w)).toMatchObject({ status: 'confirmed', submitted: 1 })
    const amount = BigInt(signed.amount)
    const paid = await onChain(w)
    expect(paid.writer).toBe(amount - feeOf(amount))
    expect(paid.treasury).toBe(feeOf(amount))
    expect(paid.account).toMatchObject({ balance: gift - amount })
    expect(await settle(w)).toMatchObject({ status: 'nothing_due' })
  })

  it.each(['taken back', 'signed out'])(
    '%s while it waits: the network never hears of it',
    async (how) => {
      site.giftCap = BigInt(1_000)
      const w = await world()
      const b = await browser(w)
      const before = await onChain(w)
      expect(await b.press()).toMatchObject({ ok: true })
      if (how === 'taken back')
        await w.me.mutation(api.savedTips.drop, { requestId: b.requestId })
      else
        await w.me.mutation(internal.auth.store, { args: { type: 'signOut' } })
      site.giftCap = null
      await checks(w)
      await due(w)
      await pass(w)
      const ended = await until(w, (tip) => tip.status !== 'saved')
      expect(ended).toMatchObject({
        status: 'ended',
        reason: how === 'taken back' ? 'dropped' : 'signed-out',
      })
      expect(ended.signature).toBeUndefined()
      await quiet()
      expect(await onChain(w)).toEqual(before)
      expect(
        await run(w.t, (ctx) => ctx.db.query('practiceGrants').collect())
      ).toEqual([])
    }
  )

  it('the price rises between the account and the gift: the gift waits, and is given once later', async () => {
    site.giftCap = BigInt(1_000)
    const w = await world()
    const b = await browser(w)
    expect(await b.press()).toMatchObject({ ok: true })
    const before = await onChain(w)
    site.giftCap = null
    await checks(w)
    site.afterAccount = () => {
      site.giftCap = BigInt(1_000)
    }
    await due(w)
    await pass(w)
    const waiting = await until(w, (tip) => tip.tries > 0)
    expect(waiting).toMatchObject({ status: 'saved', lastWait: 'fee' })
    const made = await run(w.t, (ctx) =>
      ctx.db.query('passkeyCredentials').first()
    )
    expect(made!.account!.stage).toBe('deployed')
    const between = await onChain(w)
    expect({ ...between, sponsored: before.sponsored }).toEqual(before)

    site.giftCap = null
    await checks(w)
    await due(w)
    await pass(w)
    await until(w, (tip) => tip.status === 'sent')
    const given = await onChain(w)
    expect(BigInt(given.sequence) - BigInt(before.sequence)).toBe(BigInt(1))
    expect(given.sponsored).toBe(between.sponsored)
  })
})
