/// <reference types="vite/client" />
import { signedInFixture } from './fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type SendMode = 'pending' | 'error' | 'try_again' | 'throws'
type GetMode = 'not_found' | 'success' | 'failed' | 'throws'

const node = vi.hoisted(() => {
  const st = {
    send: 'pending' as SendMode,
    get: 'not_found' as GetMode,
    /** The node's latest ledger close time (seconds) for "not found". */
    closeTime: 0,
    /** The close time of the oldest ledger the node still holds. */
    oldestCloseTime: 0,
    /** The token the Tab's `config` reports. */
    token: '',
    /** Simulation error text for balance calls (never for `config`). */
    simError: '',
    /** Error text thrown by every RPC call when set. */
    rpcThrows: '',
    simFee: 80_000,
    /** The resource fee in the simulation's transaction data, when it is
     * not `simFee` (a wrong or hostile RPC). */
    dataFee: null as number | null,
    feeCharged: 123_456,
    balance: '100000000000',
    codeExists: true,
    readerWasm: '',
    sent: [] as string[],
    lastArgs: [] as string[],
    /** Contract functions simulated, in order. */
    simulated: [] as string[],
    auth: (() => null) as () => unknown,
    reset() {
      this.send = 'pending'
      this.get = 'not_found'
      this.closeTime = 0
      this.oldestCloseTime = 0
      this.simError = ''
      this.rpcThrows = ''
      this.simFee = 80_000
      this.dataFee = null
      this.feeCharged = 123_456
      this.balance = '100000000000'
      this.codeExists = true
      this.sent = []
      this.simulated = []
      this.lastArgs = []
    },
  }
  return st
})

/** SDK 17 unions: `{ type: '<arm>', <arm>: value }`, fields as properties. */
type Union = { type: string } & Record<string, unknown>

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const m = (await importOriginal()) as typeof import('@stellar/stellar-sdk')
  class Server {
    constructor(public url: string) {}
    async getAccount(id: string) {
      return new m.Account(id, '1')
    }
    async getAccountEntry() {
      if (node.rpcThrows) throw new Error(node.rpcThrows)
      return { balance: node.balance }
    }
    async getLedgerEntries(key: unknown) {
      if ((key as Union).type === 'contractCode') {
        return { latestLedger: 1, entries: node.codeExists ? [{}] : [] }
      }
      return {
        latestLedger: 1,
        entries: [
          {
            val: {
              type: 'contractData',
              value: {
                val: {
                  type: 'scvContractInstance',
                  value: {
                    executable: {
                      type: 'contractExecutableWasm',
                      value: {
                        toXDR: () => Buffer.from(node.readerWasm, 'hex'),
                      },
                    },
                  },
                },
              },
            },
          },
        ],
      }
    }
    async simulateTransaction(tx: { operations: { func?: unknown }[] }) {
      const func = tx.operations[0]?.func as Union | undefined
      const name =
        func?.type === 'hostFunctionTypeInvokeContract'
          ? String(
              (func.invokeContract as { functionName: unknown }).functionName
            )
          : 'deploy'
      node.simulated.push(name)
      if (name === 'register_article') {
        node.lastArgs = (
          (func!.invokeContract as { args: { toXDR(f: 'base64'): string }[] })
            .args ?? []
        ).map((a) => a.toXDR('base64'))
      }
      if (node.simError && name !== 'config')
        return {
          _parsed: true,
          id: '1',
          latestLedger: 1000,
          events: [],
          error: node.simError,
        }
      const retval =
        name === 'config'
          ? m.xdr.ScVal.scvMap([
              new m.xdr.ScMapEntry({
                key: m.xdr.ScVal.scvSymbol('token'),
                val: new m.Address(node.token).toScVal(),
              }),
            ])
          : m.xdr.ScVal.scvVoid()
      return {
        _parsed: true,
        id: '1',
        latestLedger: 1000,
        events: [],
        minResourceFee: String(node.simFee),
        transactionData: new m.SorobanDataBuilder().setResourceFee(
          BigInt(node.dataFee ?? node.simFee)
        ),
        result: {
          auth: name === 'config' || name === 'deploy' ? [] : [node.auth()],
          retval,
        },
      }
    }
    async sendTransaction(tx: { hash(): Uint8Array }) {
      const hash = Buffer.from(tx.hash()).toString('hex')
      node.sent.push(hash)
      if (node.send === 'throws')
        throw new Error('socket hang up from rpc-internal.example:8000')
      const status = {
        pending: 'PENDING',
        error: 'ERROR',
        try_again: 'TRY_AGAIN_LATER',
      }[node.send]
      return { status, hash }
    }
    async getTransaction() {
      if (node.get === 'throws') throw new Error('rpc down')
      if (node.get === 'not_found')
        return {
          status: 'NOT_FOUND',
          latestLedger: 900,
          latestLedgerCloseTime: String(node.closeTime),
          oldestLedgerCloseTime: String(node.oldestCloseTime),
        }
      return {
        status: node.get === 'success' ? 'SUCCESS' : 'FAILED',
        ledger: 1001,
        resultXdr: { feeCharged: node.feeCharged },
      }
    }
  }
  return { ...m, rpc: { ...m.rpc, Server } }
})

import {
  Address,
  Keypair,
  StrKey,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  OPEN_REGISTRATIONS_PER_USER,
  PER_USER_PER_DAY,
  PER_USER_PER_HOUR,
  REGISTER_ARTICLE_FEE_CAP,
  REGISTRATIONS_PER_DAY,
  REGISTRATIONS_PER_HOUR,
  REPREPARES_PER_DAY,
  REPREPARES_PER_HOUR,
  contractFn,
  coreCallArgs,
} from '../../convex/lib/sponsor/policy'
import { ARTICLE_SCHEMA, articleRefHex } from '../../convex/lib/chain/ids'
import deploy from './fixtures/sponsor-deploy.json'

/**
 * An article's registration paid by the fee sponsor for a passkey writer
 * (convex/sponsor.ts `prepareArticleRegistration` and
 * `submitArticleRegistration`), end to end against a fake RPC node. Each
 * `describe` is one row of the threat table (W1 to W8,
 * sessions/passkey-writer-tips.md section 2).
 */

const modules = import.meta.glob('../../convex/**/*.ts')
const PASSPHRASE = 'Test SDF Network ; September 2015'
const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const g = (n: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n))
const TAB = c(21)
const TOKEN = c(22)
const CORE = c(23)
const WRITER = c(7)
const STRANGER = c(9)
const WASM = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'
const HASH = 'ab'.repeat(32)
type T = ReturnType<typeof convexTest>
type As = ReturnType<T['withIdentity']>

let sponsorKey = Keypair.random()

/** What the node's simulation records as the author's auth, per test. */
let authShape: {
  address?: string
  args?: xdr.ScVal[]
  fn?: string
  subs?: xdr.SorobanAuthorizedInvocation[]
  count?: number
} = {}
let builtRef = ''

function inv(
  fn: xdr.SorobanAuthorizedFunction,
  subs: xdr.SorobanAuthorizedInvocation[] = []
) {
  return new xdr.SorobanAuthorizedInvocation({
    function: fn,
    subInvocations: subs,
  } as never)
}
function entry(
  root: xdr.SorobanAuthorizedInvocation,
  o: {
    address?: string
    expiry?: number
    signature?: xdr.ScVal
    nonce?: bigint
  } = {}
) {
  const creds = new xdr.SorobanAddressCredentials({
    address: new Address(o.address ?? WRITER).toScAddress(),
    nonce: o.nonce ?? BigInt(5),
    signatureExpirationLedger: o.expiry ?? 0,
    signature: o.signature ?? xdr.ScVal.scvVoid(),
  } as never)
  const C = xdr.SorobanCredentials as unknown as Record<
    string,
    (c: unknown) => xdr.SorobanCredentials
  >
  return new xdr.SorobanAuthorizationEntry({
    credentials: C.sorobanCredentialsAddressV2!(creds),
    rootInvocation: root,
  } as never)
}
/** The author's auth for the call simulated, as a node records it. */
node.auth = () => {
  const simulated = node.lastArgs.map((a) => xdr.ScVal.fromXDR(a, 'base64'))
  return entry(
    inv(
      contractFn(
        CORE,
        authShape.fn ?? 'register_article',
        authShape.args ?? simulated
      ),
      authShape.subs ?? []
    ),
    { address: authShape.address }
  )
}
const sign = (b64: string, o: { nonce?: bigint; expiry?: number } = {}) =>
  entry(xdr.SorobanAuthorizationEntry.fromXDR(b64, 'base64').rootInvocation, {
    expiry: o.expiry ?? 1050,
    nonce: o.nonce,
    signature: xdr.ScVal.scvBytes(Buffer.alloc(64, 1)),
  }).toXDR('base64')

function env(over: Record<string, string | undefined> = {}) {
  const base: Record<string, string | undefined> = {
    STELLAR_NETWORK: 'TESTNET',
    STELLAR_RPC_URL: 'http://127.0.0.1:9',
    SPONSOR_ENABLED: 'true',
    TAB_CONTRACT_ID: TAB,
    TOKEN_CONTRACT_ID: TOKEN,
    SPONSOR_ACCOUNT_WASM_HASH: WASM,
    SPONSOR_ACCOUNT_VERIFIER: deploy.verifier,
    SPONSOR_PUBLIC_KEY: sponsorKey.publicKey(),
    SPONSOR_SECRET: sponsorKey.secret(),
    SPONSOR_DAILY_BUDGET_STROOPS: '20000000000',
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: 'testnet-test',
    CORE_CONTRACT_ID: CORE,
    PASSKEY_REGISTRATION: 'open',
    ...over,
  }
  for (const [k, v] of Object.entries(base)) vi.stubEnv(k, v ?? '')
}

type Writer = {
  address?: string
  stage?: 'pending' | 'deploying' | 'deployed' | 'failed' | 'conflict' | null
}

async function addWriter(t: T, name: string, w: Writer = {}) {
  const address = w.address ?? WRITER
  const stage = w.stage === undefined ? 'deployed' : w.stage
  return t.run(async (ctx) => {
    const now = Date.now()
    const id = await ctx.db.insert('users', {
      username: name,
      email: `${name}@example.test`,
      stellarAddress: address,
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: now,
      updatedAt: now,
    })
    if (stage !== null) {
      await ctx.db.insert('passkeyCredentials', {
        userId: id,
        credentialId: `cred-${name}`,
        publicKey: 'pk',
        publicKeyRaw: 'pk',
        userHandle: `handle-${name}`,
        rpId: 'localhost',
        counter: 0,
        backupEligible: false,
        backedUp: false,
        aaguid: 'zz',
        account: {
          contractId: address,
          salt: '11'.repeat(32),
          deployer: g(3),
          network: PASSPHRASE,
          stage,
          attempts: 1,
          updatedAt: now,
        },
        createdAt: now,
        lastUsedAt: now,
      })
    }
    return id
  })
}

async function addArticle(
  t: T,
  authorId: Id<'users'>,
  o: { published?: boolean; slug?: string } = {}
) {
  return t.run(async (ctx) => {
    const now = Date.now()
    return ctx.db.insert('articles', {
      slug: o.slug ?? 'words',
      title: 'Words',
      content: { type: 'doc', content: [] },
      published: o.published ?? true,
      authorId,
      authorUsername: 'writer',
      contentHash: HASH,
      contentVersion: 1,
      contentHashSchema: ARTICLE_SCHEMA,
      createdAt: now,
      updatedAt: now,
    })
  })
}

async function setup(
  o: { env?: Record<string, string | undefined>; writer?: Writer } = {}
) {
  node.reset()
  node.readerWasm = WASM
  node.token = TOKEN
  node.get = 'success'
  authShape = {}
  sponsorKey = Keypair.random()
  env(o.env)
  const t = convexTest(schema, modules)
  const id = await addWriter(t, 'writer', o.writer)
  const articleId = await addArticle(t, id)
  builtRef = await articleRefHex(articleId)
  return { t, id, articleId, as: await signedInFixture(t, id) }
}

async function outcome<V>(p: Promise<V>) {
  try {
    return { code: 'ALLOWED', message: '', value: (await p) as V | null }
  } catch (e) {
    const data = (e as { data?: { code?: string; message?: string } }).data
    return {
      code: data?.code ?? 'THROWN',
      message: data?.message ?? String((e as Error).message),
      value: null,
    }
  }
}

const page = (
  articleId: Id<'articles'>,
  o: {
    contentVersion?: number
    contentHash?: string
    arweaveId?: string | null
  } = {}
) => ({
  articleId,
  contentVersion: o.contentVersion ?? 1,
  contentHash: o.contentHash ?? HASH,
  arweaveId: o.arweaveId === undefined ? null : o.arweaveId,
})

const prepare = (as: As, articleId: Id<'articles'>, o = {}) =>
  as.action(api.sponsor.prepareArticleRegistration, page(articleId, o))

type Prepared = Exclude<
  Awaited<ReturnType<typeof prepare>>,
  { alreadyOn: true }
>

async function prepared(as: As, articleId: Id<'articles'>): Promise<Prepared> {
  const p = await prepare(as, articleId)
  if ('alreadyOn' in p) throw new Error('expected a prepared registration')
  return p
}

const submit = (as: As, p: Prepared, signed = sign(p.entry.b64)) =>
  outcome(
    as.action(api.sponsor.submitArticleRegistration, {
      requestId: p.requestId,
      signedEntry: signed,
    })
  )

const calls = (t: T) => t.run((ctx) => ctx.db.query('sponsoredCalls').collect())
const submissions = (t: T) =>
  t.run((ctx) => ctx.db.query('chainSubmissions').collect())
const chainArticles = (t: T) =>
  t.run((ctx) => ctx.db.query('chainArticles').collect())

async function markRegistered(t: T, articleId: Id<'articles'>, author: string) {
  await t.run(async (ctx) => {
    const now = Date.now()
    await ctx.db.insert('chainArticles', {
      network: 'TESTNET',
      chainEpoch: 'testnet-test',
      articleId,
      articleKey: 'ee'.repeat(32),
      articleRef: builtRef,
      authorAddress: author,
      contentHash: HASH,
      contentVersion: 1,
      splits: [],
      status: 'REGISTERED',
      totals: {},
      updatedAt: now,
    })
  })
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('no network in tests')))
  )
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('the route: prepare, sign, submit', () => {
  it('prepares the server-built call and submits it once, with the hash on the article before the send', async () => {
    const { t, as, articleId } = await setup()
    const p = await prepared(as, articleId)
    expect(p).toMatchObject({
      articleId,
      contentVersion: 1,
      articleRef: builtRef,
      contentHash: HASH,
      arweaveId: null,
      entry: { contexts: 1, expiration: 1100 },
    })
    expect(p.maxTime).toBeGreaterThan(Math.floor(Date.now() / 1000))
    const [prep] = await calls(t)
    expect(prep).toMatchObject({
      call: 'register_article',
      reader: WRITER,
      status: 'prepared',
      // W7: the cap plus the inclusion fee is committed before signing.
      feeStroops: (REGISTER_ARTICLE_FEE_CAP + BigInt(100)).toString(),
    })
    const r = await submit(as, p)
    expect(r.code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)
    const [row] = await calls(t)
    expect(row).toMatchObject({ status: 'sent', txHash: node.sent[0] })
    const [sub] = await submissions(t)
    expect(sub).toMatchObject({
      kind: 'register',
      status: 'SUBMITTED',
      txHash: node.sent[0],
      contractId: CORE,
    })
    expect((await chainArticles(t))[0]).toMatchObject({
      status: 'SUBMITTED',
      txHash: node.sent[0],
      authorAddress: WRITER,
      splits: [],
    })
  })

  it('a send whose outcome is unknown leaves the article SUBMITTED with the hash and tells the page to wait', async () => {
    const { t, as, articleId } = await setup()
    node.send = 'throws'
    const r = await submit(as, await prepared(as, articleId))
    expect(r.code).toBe('SPONSOR_PENDING')
    const [sub] = await submissions(t)
    expect(sub).toMatchObject({ status: 'SUBMITTED', txHash: node.sent[0] })
    expect((await calls(t))[0]!.status).toBe('pending')
  })

  it('the node refusing the envelope fails the article submission too, so the writer can try again', async () => {
    const { t, as, articleId } = await setup()
    node.send = 'error'
    const r = await submit(as, await prepared(as, articleId))
    expect(r.code).toBe('SPONSOR_SEND_REFUSED')
    expect((await submissions(t))[0]!.status).toBe('FAILED')
    expect((await calls(t))[0]!.status).toBe('failed')
    node.send = 'pending'
    expect((await outcome(prepared(as, articleId))).code).toBe('ALLOWED')
  })

  it('availability: on only with the sponsor on and ready, and v2 on with Core', async () => {
    const { t } = await setup()
    const read = () => t.query(api.sponsorStore.passkeyWriterAvailability, {})
    expect(await read()).toEqual({ registration: true, turnOnTips: false })
    await t.action(internal.sponsor.checkReadiness, {})
    expect(await read()).toEqual({ registration: true, turnOnTips: true })
    vi.stubEnv('CHAIN_V2_ENABLED', 'false')
    expect((await read()).turnOnTips).toBe(false)
    vi.stubEnv('CHAIN_V2_ENABLED', 'true')
    vi.stubEnv('CORE_CONTRACT_ID', '')
    expect((await read()).turnOnTips).toBe(false)
    vi.stubEnv('CORE_CONTRACT_ID', CORE)
    vi.stubEnv('SPONSOR_ENABLED', 'false')
    expect((await read()).turnOnTips).toBe(false)
    vi.stubEnv('PASSKEY_REGISTRATION', 'closed')
    expect(await read()).toEqual({ registration: false, turnOnTips: false })
  })
})

describe('W1: a hostile caller cannot make the sponsor pay for many registrations', () => {
  it(`counts ${REGISTRATIONS_PER_HOUR} first prepares an hour per writer`, async () => {
    const { t, as, id, articleId } = await setup()
    const ids = [articleId]
    for (let i = 1; i <= REGISTRATIONS_PER_HOUR; i++)
      ids.push(await addArticle(t, id, { slug: `a${i}` }))
    for (const a of ids.slice(0, REGISTRATIONS_PER_HOUR)) {
      expect((await outcome(prepare(as, a))).code).toBe('ALLOWED')
      await expireOpen(t)
    }
    const sixth = await outcome(prepare(as, ids[REGISTRATIONS_PER_HOUR]!))
    expect(sixth.code).toBe('SPONSOR_RATE_LIMITED')
  })

  it('a registered article answers alreadyOn and counts nothing', async () => {
    const { t, as, articleId } = await setup()
    await markRegistered(t, articleId, WRITER)
    for (let i = 0; i < 10; i++)
      expect(await prepare(as, articleId)).toEqual({ alreadyOn: true })
    expect(await calls(t)).toEqual([])
    expect(node.simulated.filter((n) => n === 'register_article')).toEqual([])
  })

  it('an article registered to another address is refused', async () => {
    const { t, as, articleId } = await setup()
    await markRegistered(t, articleId, STRANGER)
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'REGISTERED_ELSEWHERE'
    )
  })

  it('a re-prepare replaces the unclaimed one, frees its commitment and counts apart', async () => {
    const { t, as, articleId } = await setup()
    const first = await prepared(as, articleId)
    for (let i = 0; i < 10; i++) await prepared(as, articleId)
    const all = await calls(t)
    expect(all.filter((r) => r.status === 'prepared')).toHaveLength(1)
    expect(
      all
        .filter((r) => r.error === 'SPONSOR_SUPERSEDED')
        .map((r) => r.feeStroops)
    ).toEqual(Array(10).fill('0'))
    const subs = await submissions(t)
    expect(subs.filter((s) => s.status === 'FAILED')).toHaveLength(10)
    // The replaced request can no longer be submitted.
    const r = await submit(as, first)
    expect(r.code).toBe('SPONSOR_BAD_STATE')
    expect(node.sent).toEqual([])
  })

  it('a registration in flight refuses a new prepare', async () => {
    const { as, articleId } = await setup()
    node.send = 'throws'
    await submit(as, await prepared(as, articleId))
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'REGISTRATION_PENDING'
    )
  })

  it('a request in flight refuses a new prepare even when its submission no longer blocks', async () => {
    const { t, as, articleId } = await setup()
    node.send = 'throws'
    await submit(as, await prepared(as, articleId))
    await t.run(async (ctx) => {
      for (const s of await ctx.db.query('chainSubmissions').collect())
        await ctx.db.patch(s._id, { status: 'FAILED' })
    })
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'REGISTRATION_PENDING'
    )
  })

  it('a used-up budget refuses before any row, limit or simulation', async () => {
    const { t, as, articleId } = await setup({
      env: { SPONSOR_DAILY_BUDGET_STROOPS: '1000000' },
    })
    await t.run((ctx) =>
      ctx.db.insert('sponsorDays', {
        day: new Date().toISOString().slice(0, 10),
        spentStroops: '1000000',
      })
    )
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_BUDGET_REACHED'
    )
    expect(await calls(t)).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('rateLimits').collect())).toEqual(
      []
    )
    expect(node.simulated.filter((n) => n === 'register_article')).toEqual([])
  })

  it("the page's arguments are checked for shape before the article is read", async () => {
    const { as, articleId } = await setup()
    for (const o of [{ contentHash: 'not-hex' }, { contentVersion: 0 }])
      expect((await outcome(prepare(as, articleId, o))).code).toBe(
        'SPONSOR_INVALID'
      )
  })

  it("the day's budget refuses the commitment before anything is signed", async () => {
    const { t, as, articleId } = await setup({
      env: { SPONSOR_DAILY_BUDGET_STROOPS: '1000000' },
    })
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_BUDGET_REACHED'
    )
    expect((await calls(t))[0]).toMatchObject({
      status: 'failed',
      feeStroops: '0',
    })
    expect(node.sent).toEqual([])
  })
})

describe('W2: content updates are not sponsored', () => {
  it('the sponsor offers no update entry, and the policy refuses any Core call but a registration', async () => {
    expect(Object.keys(api.sponsor)).not.toContain('prepareContentUpdate')
    const { checkCoreSpec } = await import('../../convex/lib/sponsor/policy')
    expect(() =>
      checkCoreSpec({
        call: 'update_content' as never,
        coreContractId: CORE,
        reader: WRITER,
        articleRef: 'aa'.repeat(32),
        contentHash: HASH,
        arweaveId: null,
      })
    ).toThrow('Unknown call.')
  })
})

describe('W3: the client chooses nothing that is registered', () => {
  it('the simulated call is the server anchor, the caller account as author, no shares', async () => {
    const { as, articleId } = await setup()
    await prepared(as, articleId)
    const args = node.lastArgs.map((a) => xdr.ScVal.fromXDR(a, 'base64'))
    expect(args).toHaveLength(5)
    expect(Address.fromScVal(args[0]!).toString()).toBe(WRITER)
    expect(
      Buffer.from(scValToNative(args[1]!) as Uint8Array).toString('hex')
    ).toBe(builtRef)
    expect(
      Buffer.from(scValToNative(args[2]!) as Uint8Array).toString('hex')
    ).toBe(HASH)
    expect(args[3]!.toXDR('base64')).toBe(xdr.ScVal.scvVoid().toXDR('base64'))
    expect(scValToNative(args[4]!)).toEqual([])
  })

  it('a page version, hash or Arweave id that is not the server anchor is "changed", and nothing is simulated', async () => {
    const { as, articleId } = await setup()
    for (const o of [
      { contentHash: 'cd'.repeat(32) },
      { contentVersion: 2 },
      { arweaveId: 'ef'.repeat(32) },
    ]) {
      expect((await outcome(prepare(as, articleId, o))).code).toBe(
        'ARTICLE_CHANGED'
      )
    }
    expect(node.simulated).not.toContain('register_article')
  })

  it('auth for another address, another call or with a nested call is refused, and the commitment released', async () => {
    for (const shape of [
      { address: STRANGER },
      { fn: 'update_content' },
      {
        args: coreCallArgs({
          call: 'register_article',
          coreContractId: CORE,
          reader: WRITER,
          articleRef: 'aa'.repeat(32),
          contentHash: HASH,
          arweaveId: null,
        }).args,
      },
      {
        subs: [
          inv(contractFn(TOKEN, 'transfer', [new Address(WRITER).toScVal()])),
        ],
      },
    ]) {
      const { t, as, articleId } = await setup()
      authShape = shape
      const r = await outcome(prepare(as, articleId))
      expect(r.code).toBe('SPONSOR_AUTH_REFUSED')
      expect((await calls(t))[0]!.status).toBe('failed')
      expect((await submissions(t))[0]!.status).toBe('FAILED')
    }
  })

  it('a signed entry that is not the prepared one is refused before any send', async () => {
    const { as, articleId } = await setup()
    const p = await prepared(as, articleId)
    const r = await submit(as, p, sign(p.entry.b64, { nonce: BigInt(6) }))
    expect(r.code).toBe('SPONSOR_SIGNED_MISMATCH')
    const late = await submit(
      as,
      await prepared(as, articleId),
      sign(p.entry.b64, { expiry: 5000 })
    )
    expect(late.code).toBe('SPONSOR_SIGNED_MISMATCH')
    expect(node.sent).toEqual([])
  })
})

describe('W4: no registration before the account exists', () => {
  for (const [name, writer] of [
    ['a wallet writer (G address)', { address: g(4), stage: null }],
    ['a passkey account still setting up', { stage: 'deploying' }],
    ['a passkey account that failed', { stage: 'failed' }],
    ['a verified contract address with no passkey row', { stage: null }],
  ] as const) {
    it(`refuses ${name}`, async () => {
      const { t, as, articleId } = await setup({ writer })
      expect((await outcome(prepare(as, articleId))).code).toBe(
        'SPONSOR_READER_NOT_PASSKEY'
      )
      expect(await calls(t)).toEqual([])
    })
  }

  it('refuses a contract address that is linked but not verified', async () => {
    const { t, as, id, articleId } = await setup()
    await t.run((ctx) =>
      ctx.db.patch(id, {
        stellarAddressVerifiedAt: undefined,
        stellarAddressVerifiedNetwork: undefined,
      })
    )
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_READER_NOT_PASSKEY'
    )
  })

  it("refuses when the deployed passkey account is not the writer's verified address", async () => {
    const { t, as, id, articleId } = await setup()
    await t.run(async (ctx) => {
      const [row] = await ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', id))
        .collect()
      await ctx.db.patch(row!._id, {
        account: { ...row!.account!, contractId: STRANGER },
      })
    })
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_READER_NOT_PASSKEY'
    )
  })

  it('refuses a passkey account deployed on another network', async () => {
    const { t, as, id, articleId } = await setup()
    await t.run(async (ctx) => {
      const [row] = await ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', id))
        .collect()
      await ctx.db.patch(row!._id, {
        account: {
          ...row!.account!,
          network: 'Public Global Stellar Network ; September 2015',
        },
      })
    })
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_READER_NOT_PASSKEY'
    )
  })

  it('refuses an account whose code on chain is not the allowlisted passkey WASM', async () => {
    const { as, articleId } = await setup()
    node.readerWasm = '00'.repeat(32)
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_READER_NOT_ALLOWED'
    )
  })
})

describe("W5: only the caller's own published article", () => {
  it("refuses another writer's article as if it did not exist", async () => {
    const { t, as } = await setup()
    const other = await addWriter(t, 'other', { address: STRANGER })
    const theirs = await addArticle(t, other, { slug: 'theirs' })
    expect((await outcome(prepare(as, theirs))).code).toBe('NOT_FOUND')
    expect(await calls(t)).toEqual([])
  })

  it("answers alike for a deleted article and another writer's", async () => {
    const { t, as, id } = await setup()
    const other = await addWriter(t, 'other', { address: STRANGER })
    const theirs = await addArticle(t, other, { slug: 'theirs' })
    const gone = await addArticle(t, id, { slug: 'gone' })
    await t.run((ctx) => ctx.db.delete(gone))
    const answer = async (a: Id<'articles'>) => {
      const { code, message } = await outcome(prepare(as, a))
      return { code, message }
    }
    const missing = await answer(gone)
    expect(missing).toEqual({
      code: 'NOT_FOUND',
      message: 'Article not found.',
    })
    expect(await answer(theirs)).toEqual(missing)
    expect(await calls(t)).toEqual([])
  })

  it("a wallet writer asking for another writer's article reads 'not found', not 'no passkey account'", async () => {
    const { t, as, articleId } = await setup({
      writer: { address: g(4), stage: null },
    })
    const other = await addWriter(t, 'other', { address: STRANGER })
    const theirs = await addArticle(t, other, { slug: 'theirs' })
    expect(await outcome(prepare(as, theirs))).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Article not found.',
    })
    // The account's own refusal comes only for the writer's own article.
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_READER_NOT_PASSKEY'
    )
    expect(await calls(t)).toEqual([])
  })

  it('answers for the article before the configuration, in words that name no setting', async () => {
    const { t, as, id, articleId } = await setup({
      env: { CORE_CONTRACT_ID: '' },
    })
    const other = await addWriter(t, 'other', { address: STRANGER })
    const theirs = await addArticle(t, other, { slug: 'theirs' })
    expect((await outcome(prepare(as, theirs))).code).toBe('NOT_FOUND')
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'CHAIN_CONFIG_MISSING'
    )
    // The store's own refusal, before the client's words replace it.
    const store = await outcome(
      as.mutation(internal.sponsorStore.reserveRegistration, {
        userId: id,
        articleId,
        contentVersion: 1,
        contentHash: HASH,
        arweaveId: null,
        dailyBudgetStroops: '0',
        now: Date.now(),
      })
    )
    expect(store).toMatchObject({
      code: 'CHAIN_CONFIG_MISSING',
      message: 'Tips on Stellar are not available right now.',
    })
  })

  it('refuses an unpublished article', async () => {
    const { t, as, id } = await setup()
    const draft = await addArticle(t, id, { published: false, slug: 'd' })
    expect((await outcome(prepare(as, draft))).code).toBe('NOT_PUBLISHED')
  })
})

describe('W6: replay and double submit', () => {
  it('a request is submitted once', async () => {
    const { as, articleId } = await setup()
    const p = await prepared(as, articleId)
    expect((await submit(as, p)).code).toBe('ALLOWED')
    expect((await submit(as, p)).code).toBe('SPONSOR_BAD_STATE')
    expect(node.sent).toHaveLength(1)
  })

  it('an expired request is refused', async () => {
    const { t, as, articleId } = await setup()
    const p = await prepared(as, articleId)
    await t.run(async (ctx) => {
      const [row] = await ctx.db.query('sponsoredCalls').collect()
      await ctx.db.patch(row!._id, { expiresAt: Date.now() - 1 })
    })
    expect((await submit(as, p)).code).toBe('SPONSOR_EXPIRED')
    expect(node.sent).toEqual([])
  })

  it("another user's request is unknown", async () => {
    const { t, as, articleId } = await setup()
    const p = await prepared(as, articleId)
    const other = await addWriter(t, 'other', { address: STRANGER })
    const r = await submit(await signedInFixture(t, other), p)
    expect(r.code).toBe('SPONSOR_UNKNOWN_REQUEST')
    void as
  })

  it('a registration request is not a balance call, and a balance call is not a registration', async () => {
    const { t, as, articleId } = await setup()
    const p = await prepared(as, articleId)
    const asBalance = await outcome(
      as.action(api.sponsor.submit, {
        requestId: p.requestId,
        signedEntries: [sign(p.entry.b64)],
      })
    )
    expect(asBalance.code).toBe('SPONSOR_BAD_STATE')
    expect((await calls(t))[0]!.status).toBe('prepared')
    expect(node.sent).toEqual([])

    // The other way: a prepared balance call of the same writer, submitted
    // as a registration.
    const reg = (await calls(t))[0]!
    const now = Date.now()
    await t.run((ctx) =>
      ctx.db.insert('sponsoredCalls', {
        requestId: 'sp_balance_1',
        userId: reg.userId,
        reader: reg.reader,
        call: 'deposit',
        amount: '10000000',
        key: null,
        keyId: null,
        status: 'prepared',
        entries: reg.entries,
        maxExpiration: reg.maxExpiration,
        feeStroops: '1000100',
        day: reg.day,
        expiresAt: now + 60_000,
        createdAt: now,
        updatedAt: now,
      })
    )
    const asRegistration = await outcome(
      as.action(api.sponsor.submitArticleRegistration, {
        requestId: 'sp_balance_1',
        signedEntry: sign(p.entry.b64),
      })
    )
    expect(asRegistration.code).toBe('SPONSOR_BAD_STATE')
    const balance = (await calls(t)).find((c) => c.requestId === 'sp_balance_1')
    expect(balance!.status).toBe('prepared')
    expect(node.sent).toEqual([])
  })
})

describe('W7: the fee cap', () => {
  it('a simulated fee over the cap is refused at prepare, nothing committed', async () => {
    const { t, as, articleId } = await setup()
    node.simFee = Number(REGISTER_ARTICLE_FEE_CAP) + 1
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_FEE_OVER_CAP'
    )
    const [row] = await calls(t)
    expect(row).toMatchObject({ status: 'failed', feeStroops: '0' })
  })

  it('a fee over the cap with the real signature is refused at submit, nothing sent', async () => {
    const { as, articleId } = await setup()
    const p = await prepared(as, articleId)
    node.simFee = Number(REGISTER_ARTICLE_FEE_CAP) + 1
    expect((await submit(as, p)).code).toBe('SPONSOR_FEE_OVER_CAP')
    expect(node.sent).toEqual([])
  })
})

describe('W8: a call that fails on chain is not sent', () => {
  it('a paused Core fails in simulation at prepare and at submit', async () => {
    const { t, as, articleId } = await setup()
    node.simError = 'HostError: Error(Contract, #3) paused'
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_SIMULATION_FAILED'
    )
    expect((await submissions(t))[0]!.status).toBe('FAILED')
    node.simError = ''
    const p = await prepared(as, articleId)
    node.simError = 'HostError: Error(Contract, #3) paused'
    expect((await submit(as, p)).code).toBe('SPONSOR_SIMULATION_FAILED')
    expect(node.sent).toEqual([])
  })

  it('a Core contract changed between prepare and submit is refused', async () => {
    const { as, articleId } = await setup()
    const p = await prepared(as, articleId)
    vi.stubEnv('CORE_CONTRACT_ID', c(24))
    expect((await submit(as, p)).code).toBe('SPONSOR_CONFIG_INVALID')
    expect(node.sent).toEqual([])
  })
})

describe('the way back: dropping registration rows before a rollback', () => {
  it('refuses while a registration is in flight, lists on a dry run, then drops and releases', async () => {
    const { t, id, as, articleId } = await setup()
    const second = await addArticle(t, id, { slug: 'second-article' })
    // One sent, one unclaimed.
    await submit(as, await prepared(as, articleId))
    const open = await prepared(as, second)
    const drop = (dryRun: boolean) =>
      outcome(
        t.mutation(internal.sponsorStore.dropRegistrationCalls, { dryRun })
      )

    const dry = await drop(true)
    expect(dry.code).toBe('ALLOWED')
    expect(dry.value!.dropped).toBe(0)
    expect(dry.value!.rows.map((r) => r.status).sort()).toEqual([
      'prepared',
      'sent',
    ])
    expect(await calls(t)).toHaveLength(2)

    // A row in flight blocks the drop.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('sponsoredCalls').collect()).find(
        (r) => r.requestId === open.requestId
      )!
      await ctx.db.patch(row._id, { status: 'pending' })
    })
    expect((await drop(false)).code).toBe('REGISTRATION_PENDING')
    expect(await calls(t)).toHaveLength(2)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('sponsoredCalls').collect()).find(
        (r) => r.requestId === open.requestId
      )!
      await ctx.db.patch(row._id, { status: 'prepared' })
    })

    const openSubId = (await calls(t)).find(
      (r) => r.requestId === open.requestId
    )!.article!.chainSubmissionId
    const done = await drop(false)
    expect(done.value!.dropped).toBe(2)
    expect(await calls(t)).toEqual([])
    const subs = await submissions(t)
    expect(subs.find((s) => s._id === openSubId)!.status).toBe('FAILED')
    expect(subs.filter((s) => s.status === 'SUBMITTED')).toHaveLength(1)
  })
})

/** A limit's window, already at `count` now (as if used earlier this window). */
async function fill(t: T, key: string, count: number) {
  await t.run(async (ctx) => {
    await ctx.db.insert('rateLimits', { key, windowStart: Date.now(), count })
  })
}

/** Every open prepared request runs out, as if its 5 minutes had passed. */
async function expireOpen(t: T) {
  await t.run(async (ctx) => {
    for (const r of await ctx.db.query('sponsoredCalls').collect())
      if (r.status === 'prepared')
        await ctx.db.patch(r._id, { expiresAt: Date.now() - 1 })
  })
}

describe(`W1: at most ${OPEN_REGISTRATIONS_PER_USER} open registration requests per writer`, () => {
  async function articles(t: T, id: Id<'users'>, first: Id<'articles'>) {
    const ids = [first]
    for (let i = 1; i <= OPEN_REGISTRATIONS_PER_USER; i++)
      ids.push(await addArticle(t, id, { slug: `open${i}` }))
    return ids
  }

  it('refuses one more article before any row, limit or simulation', async () => {
    const { t, id, as, articleId } = await setup()
    const ids = await articles(t, id, articleId)
    for (const a of ids.slice(0, OPEN_REGISTRATIONS_PER_USER))
      await prepared(as, a)
    const limits = await t.run((ctx) => ctx.db.query('rateLimits').collect())
    const r = await outcome(prepare(as, ids[OPEN_REGISTRATIONS_PER_USER]!))
    expect(r.code).toBe('SPONSOR_RATE_LIMITED')
    expect(await calls(t)).toHaveLength(OPEN_REGISTRATIONS_PER_USER)
    expect(await t.run((ctx) => ctx.db.query('rateLimits').collect())).toEqual(
      limits
    )
    expect(node.simulated.filter((n) => n === 'register_article')).toHaveLength(
      OPEN_REGISTRATIONS_PER_USER
    )
  })

  it("an article's own open request does not count: a re-prepare is allowed", async () => {
    const { t, id, as, articleId } = await setup()
    const ids = await articles(t, id, articleId)
    for (const a of ids.slice(0, OPEN_REGISTRATIONS_PER_USER))
      await prepared(as, a)
    expect((await outcome(prepare(as, ids[0]!))).code).toBe('ALLOWED')
    const open = (await calls(t)).filter((r) => r.status === 'prepared')
    expect(open).toHaveLength(OPEN_REGISTRATIONS_PER_USER)
  })

  it('an expired or sent request frees its place; one in flight keeps it', async () => {
    const { t, id, as, articleId } = await setup()
    const ids = await articles(t, id, articleId)
    const last = ids[OPEN_REGISTRATIONS_PER_USER]!
    // One sent, one expired: both free.
    await submit(as, await prepared(as, ids[0]!))
    await prepared(as, ids[1]!)
    await expireOpen(t)
    expect((await outcome(prepare(as, last))).code).toBe('ALLOWED')
    // One in flight and one open: full.
    node.send = 'throws'
    await submit(as, await prepared(as, ids[1]!))
    const fourth = await addArticle(t, id, { slug: 'open-last' })
    expect((await outcome(prepare(as, fourth))).code).toBe(
      'SPONSOR_RATE_LIMITED'
    )
  })

  it("the writer's open balance calls do not count", async () => {
    const { t, id, as, articleId } = await setup()
    await t.run(async (ctx) => {
      const now = Date.now()
      for (let i = 0; i < OPEN_REGISTRATIONS_PER_USER; i++)
        await ctx.db.insert('sponsoredCalls', {
          requestId: `balance-${i}`,
          userId: id,
          reader: WRITER,
          call: 'deposit',
          amount: '1',
          key: null,
          keyId: null,
          status: 'prepared',
          entries: [],
          maxExpiration: 0,
          feeStroops: '2000100',
          day: new Date(now).toISOString().slice(0, 10),
          expiresAt: now + 60_000,
          createdAt: now,
          updatedAt: now,
        })
    })
    expect((await outcome(prepare(as, articleId))).code).toBe('ALLOWED')
  })
})

describe('W1: each limit refuses on its own', () => {
  const fresh: [string, (id: Id<'users'>) => string, number][] = [
    ['the shared hour', (id) => `sponsor:hour:${id}`, PER_USER_PER_HOUR],
    ['the shared day', (id) => `sponsor:day:${id}`, PER_USER_PER_DAY],
    [
      'the registrations a day',
      (id) => `sponsor:register:day:${id}`,
      REGISTRATIONS_PER_DAY,
    ],
  ]
  for (const [name, key, limit] of fresh) {
    it(`a first prepare is refused when ${name} is used up`, async () => {
      const { t, id, as, articleId } = await setup()
      await fill(t, key(id), limit)
      expect((await outcome(prepare(as, articleId))).code).toBe(
        'SPONSOR_RATE_LIMITED'
      )
      expect(node.simulated.filter((n) => n === 'register_article')).toEqual([])
    })
  }

  const again: [string, (id: Id<'users'>) => string, number][] = [
    [
      'the re-prepares an hour',
      (id) => `sponsor:reprepare:hour:${id}`,
      REPREPARES_PER_HOUR,
    ],
    [
      'the re-prepares a day',
      (id) => `sponsor:reprepare:day:${id}`,
      REPREPARES_PER_DAY,
    ],
  ]
  for (const [name, key, limit] of again) {
    it(`a re-prepare is refused when ${name} is used up, and the open request stays`, async () => {
      const { t, id, as, articleId } = await setup()
      await prepared(as, articleId)
      await fill(t, key(id), limit)
      expect((await outcome(prepare(as, articleId))).code).toBe(
        'SPONSOR_RATE_LIMITED'
      )
      const open = (await calls(t)).filter((r) => r.status === 'prepared')
      expect(open).toHaveLength(1)
    })
  }

  it('expired requests re-prepared in a loop stop at the day limit', async () => {
    const { t, as, articleId } = await setup()
    await prepared(as, articleId)
    let allowed = 0
    let code = 'ALLOWED'
    // Each round: the open request runs out, then the page prepares again.
    // The hour limit is lifted between rounds, as if an hour had passed.
    for (let i = 0; i < REPREPARES_PER_DAY + 5 && code === 'ALLOWED'; i++) {
      await t.run(async (ctx) => {
        for (const r of await ctx.db.query('sponsoredCalls').collect())
          if (r.status === 'prepared')
            await ctx.db.patch(r._id, { expiresAt: Date.now() - 1 })
        for (const r of await ctx.db.query('rateLimits').collect())
          if (r.key.startsWith('sponsor:reprepare:hour:'))
            await ctx.db.patch(r._id, { count: 0 })
      })
      code = (await outcome(prepare(as, articleId))).code
      if (code === 'ALLOWED') allowed++
    }
    expect(allowed).toBe(REPREPARES_PER_DAY)
    expect(code).toBe('SPONSOR_RATE_LIMITED')
  })
})

describe('the switches, checked at prepare and at submit', () => {
  const off: [string, Record<string, string>, string][] = [
    ['the sponsor off', { SPONSOR_ENABLED: '' }, 'SPONSOR_DISABLED'],
    ['v2 off', { CHAIN_V2_ENABLED: 'false' }, 'CHAIN_V2_DISABLED'],
    ['Core unset', { CORE_CONTRACT_ID: '' }, 'CHAIN_CONFIG_MISSING'],
  ]
  for (const [name, over, want] of off) {
    it(`prepare with ${name} is refused before any write`, async () => {
      const { t, as, articleId } = await setup({ env: over })
      expect((await outcome(prepare(as, articleId))).code).toBe(want)
      expect(await calls(t)).toEqual([])
      expect(await submissions(t)).toEqual([])
      expect(node.simulated.filter((n) => n === 'register_article')).toEqual([])
    })
  }

  it('submit with v2 switched off after prepare is refused before signing', async () => {
    const { t, as, articleId } = await setup()
    const p = await prepared(as, articleId)
    vi.stubEnv('CHAIN_V2_ENABLED', 'false')
    expect((await submit(as, p)).code).toBe('CHAIN_V2_DISABLED')
    expect(node.sent).toEqual([])
    expect((await calls(t))[0]!.status).toBe('failed')
  })

  it('submit with the sponsor switched off after prepare is refused before any write', async () => {
    const { t, as, articleId } = await setup()
    const p = await prepared(as, articleId)
    vi.stubEnv('SPONSOR_ENABLED', 'false')
    expect((await submit(as, p)).code).toBe('SPONSOR_DISABLED')
    expect(node.sent).toEqual([])
    expect((await calls(t))[0]!.status).toBe('prepared')
  })

  it('a wallet-path registration that can still land refuses a sponsored prepare', async () => {
    const { as, articleId } = await setup()
    await as.mutation(api.chain.articles.prepareRegistration, {
      articleId,
      requestId: 'wallet-1',
    })
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'REGISTRATION_PENDING'
    )
  })
})

describe('readiness, checked at prepare and at submit', () => {
  it('a sponsor that is not ready refuses the prepare before simulating the call', async () => {
    const { as, articleId } = await setup()
    node.codeExists = false
    expect((await outcome(prepare(as, articleId))).code).toBe(
      'SPONSOR_NOT_READY'
    )
    expect(node.simulated.filter((n) => n === 'register_article')).toEqual([])
  })

  it('a sponsor found not ready after the prepare refuses the submit, nothing sent', async () => {
    const { t, as, articleId } = await setup()
    const p = await prepared(as, articleId)
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('signerReadiness').collect())
        await ctx.db.patch(r._id, { ready: false })
    })
    expect((await submit(as, p)).code).toBe('SPONSOR_NOT_READY')
    expect(node.sent).toEqual([])
  })
})

describe('the article is read again before signing', () => {
  const changes: [
    string,
    string,
    (t: T, a: Id<'articles'>) => Promise<void>,
  ][] = [
    [
      'unpublished',
      'NOT_PUBLISHED',
      (t, a) => t.run((ctx) => ctx.db.patch(a, { published: false })),
    ],
    ['deleted', 'NOT_FOUND', (t, a) => t.run((ctx) => ctx.db.delete(a))],
    [
      "now another writer's",
      'NOT_FOUND',
      async (t, a) => {
        const other = await addWriter(t, 'other', { address: STRANGER })
        await t.run((ctx) => ctx.db.patch(a, { authorId: other }))
      },
    ],
  ]
  for (const [name, want, change] of changes) {
    it(`an article ${name} after the prepare is refused at submit, nothing signed`, async () => {
      const { t, as, articleId } = await setup()
      const p = await prepared(as, articleId)
      await change(t, articleId)
      expect((await submit(as, p)).code).toBe(want)
      expect(node.sent).toEqual([])
      expect((await calls(t))[0]!.status).toBe('prepared')
    })
  }
})

describe('the hash is recorded only on a submission awaiting it', () => {
  async function claimed(t: T, id: Id<'users'>, as: As, a: Id<'articles'>) {
    const p = await prepared(as, a)
    await as.mutation(internal.sponsorStore.claim, {
      requestId: p.requestId,
      userId: id,
      kind: 'register_article',
    })
    return p
  }
  const record = (t: As, requestId: string, txHash: string) =>
    outcome(
      t.mutation(internal.sponsorStore.markSigned, {
        requestId,
        txHash,
        envelopeFee: '10000100',
        maxTime: Math.floor(Date.now() / 1000) + 60,
        now: Date.now(),
      })
    )

  it('refuses when the article submission is no longer PREPARED', async () => {
    const { t, id, as, articleId } = await setup()
    const p = await claimed(t, id, as, articleId)
    await t.run(async (ctx) => {
      for (const s of await ctx.db.query('chainSubmissions').collect())
        await ctx.db.patch(s._id, { status: 'FAILED' })
    })
    expect((await record(as, p.requestId, 'cd'.repeat(32))).code).toBe(
      'SPONSOR_BAD_STATE'
    )
  })

  it('refuses a hash another submission already holds', async () => {
    const { t, id, as, articleId } = await setup()
    expect((await submit(as, await prepared(as, articleId))).code).toBe(
      'ALLOWED'
    )
    const used = (await submissions(t)).find((s) => s.txHash)!.txHash!
    const second = await addArticle(t, id, { slug: 'second' })
    const p = await claimed(t, id, as, second)
    expect((await record(as, p.requestId, used)).code).toBe('SPONSOR_BAD_STATE')
  })
})

describe('W7: each fee check alone', () => {
  it('an envelope whose transaction data is over the cap is refused, though the simulated fee is under it', async () => {
    const { as, articleId } = await setup()
    const p = await prepared(as, articleId)
    node.dataFee = Number(REGISTER_ARTICLE_FEE_CAP) + 1
    expect((await submit(as, p)).code).toBe('SPONSOR_FEE_OVER_CAP')
    expect(node.sent).toEqual([])
  })

  it('a simulated fee over the cap is refused, though the transaction data is under it', async () => {
    const { as, articleId } = await setup()
    const p = await prepared(as, articleId)
    node.simFee = Number(REGISTER_ARTICLE_FEE_CAP) + 1
    node.dataFee = 80_000
    expect((await submit(as, p)).code).toBe('SPONSOR_FEE_OVER_CAP')
    expect(node.sent).toEqual([])
  })
})
