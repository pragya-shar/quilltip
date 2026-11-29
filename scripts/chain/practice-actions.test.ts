/// <reference types="vite/client" />
/**
 * The practice treasury's actions (convex/practice.ts) end to end against a
 * fake RPC node: the readiness check that fails closed, the public answer,
 * a grant's record before its send, what the client is told, and how the
 * reconciler closes grants. Each test names the rule it proves.
 */
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type SendMode = 'pending' | 'error' | 'throws'
type GetMode = 'not_found' | 'success' | 'failed'
type Union = { type: string } & Record<string, unknown>

const node = vi.hoisted(() => ({
  send: 'pending' as SendMode,
  get: 'success' as GetMode,
  closeTime: 0,
  oldestCloseTime: 0,
  balance: '200000000000',
  grantor: true,
  rpcThrows: '',
  sent: [] as string[],
  simulated: [] as string[],
  calls: [] as { name: string; args: unknown[] }[],
  ledgerReads: 0,
  reset() {
    this.send = 'pending'
    this.get = 'success'
    this.closeTime = 0
    this.oldestCloseTime = 0
    this.balance = '200000000000'
    this.grantor = true
    this.rpcThrows = ''
    this.sent = []
    this.simulated = []
    this.calls = []
    this.ledgerReads = 0
  },
}))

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
    async getLatestLedger() {
      node.ledgerReads += 1
      return { sequence: 1000 }
    }
    async simulateTransaction(tx: { operations: { func?: unknown }[] }) {
      const func = tx.operations[0]?.func as Union | undefined
      const name =
        func?.type === 'hostFunctionTypeInvokeContract'
          ? String(
              (func.invokeContract as { functionName: unknown }).functionName
            )
          : 'other'
      node.simulated.push(name)
      if (func?.type === 'hostFunctionTypeInvokeContract') {
        const args = (func.invokeContract as { args: unknown[] }).args
        node.calls.push({ name, args })
      }
      const retval =
        name === 'has_role'
          ? node.grantor
            ? m.nativeToScVal(0, { type: 'u32' })
            : m.xdr.ScVal.scvVoid()
          : name === 'grant_session' || name === 'grant_gift'
            ? m.nativeToScVal(0, { type: 'u32' })
            : m.xdr.ScVal.scvVoid()
      return {
        _parsed: true,
        id: '1',
        latestLedger: 1000,
        events: [],
        minResourceFee: '1300000',
        transactionData: new m.SorobanDataBuilder().setResourceFee(
          BigInt(1_300_000)
        ),
        result: { auth: [], retval },
      }
    }
    async sendTransaction(tx: { hash(): Uint8Array }) {
      const hash = Buffer.from(tx.hash()).toString('hex')
      node.sent.push(hash)
      if (node.send === 'throws') throw new Error('socket hang up')
      return { status: node.send === 'error' ? 'ERROR' : 'PENDING', hash }
    }
    async getTransaction() {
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
        resultXdr: { feeCharged: 1_337_066 },
        returnValue: m.nativeToScVal(0, { type: 'u32' }),
      }
    }
  }
  return { ...m, rpc: { ...m.rpc, Server } }
})

import { Keypair, StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { readChainEnv } from '../../convex/lib/chain/env'

const modules = import.meta.glob('../../convex/**/*.ts')
const PASSPHRASE = 'Test SDF Network ; September 2015'
const TAB = StrKey.encodeContract(Buffer.alloc(32, 21))
const READER = StrKey.encodeContract(Buffer.alloc(32, 7))
const DEVICE = 'ab'.repeat(32)
type T = ReturnType<typeof convexTest>

/** A throwaway key made for the test; its secret only reaches the stubbed env. */
let treasury = Keypair.random()

function env(over: Record<string, string | undefined>) {
  const base: Record<string, string | undefined> = {
    STELLAR_NETWORK: 'TESTNET',
    STELLAR_RPC_URL: 'http://127.0.0.1:9',
    PRACTICE_GRANTS_ENABLED: 'true',
    TAB_CONTRACT_ID: TAB,
    PRACTICE_TREASURY_PUBLIC_KEY: treasury.publicKey(),
    PRACTICE_TREASURY_SECRET: treasury.secret(),
    SPONSOR_ENABLED: 'true',
    ...over,
  }
  for (const [k, v] of Object.entries(base)) vi.stubEnv(k, v ?? '')
}

async function setup(over: Record<string, string | undefined> = {}) {
  node.reset()
  treasury = Keypair.random()
  env(over)
  const t = convexTest(schema, modules)
  const now = Date.now()
  await t.run(async (ctx) => {
    await ctx.db.insert('xlmPriceCache', {
      priceUsd: 0.1273,
      source: 'test',
      fetchedAt: now,
    } as never)
  })
  const id = await t.run((ctx) =>
    ctx.db.insert('users', {
      username: 'reader1',
      email: 'reader1@example.test',
      stellarAddress: READER,
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: now,
      updatedAt: now,
    })
  )
  return { t, as: t.withIdentity({ subject: `${id}|s1` }) }
}

async function outcome(p: Promise<unknown>) {
  try {
    return { code: 'ALLOWED', message: '', value: await p }
  } catch (e) {
    const data = (e as { data?: { code?: string; message?: string } }).data
    return {
      code: data?.code ?? 'THROWN',
      message: data?.message ?? String((e as Error).message),
      value: null,
    }
  }
}

const first = (as: ReturnType<T['withIdentity']>) =>
  outcome(as.action(api.practice.grantFirst, { devicePublicKey: DEVICE }))
const grants = (t: T) =>
  t.run(async (ctx) => ctx.db.query('practiceGrants').collect())
const given = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('practiceDays').collect()).map((d) => d.givenStroops)
  )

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

describe('a grant before the passkey account is deployed', () => {
  /** The user has a passkey account row at READER, not yet deployed. */
  async function notDeployed(t: T, stage: 'pending' | 'deploying' = 'pending') {
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      await ctx.db.patch(user._id, {
        stellarAddress: null,
        stellarAddressVerifiedAt: undefined,
        stellarAddressVerifiedNetwork: undefined,
      })
      await ctx.db.insert('passkeyCredentials', {
        userId: user._id,
        credentialId: 'cred-1',
        publicKey: 'pk',
        publicKeyRaw: 'pk-raw',
        userHandle: 'handle',
        rpId: 'localhost',
        counter: 0,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        account: {
          contractId: READER,
          salt: '00',
          deployer: Keypair.random().publicKey(),
          network: PASSPHRASE,
          stage,
          attempts: 1,
          updatedAt: Date.now(),
        },
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
      })
    })
  }
  /** The deploy is recorded: the account is the user's verified address. */
  async function deployed(t: T) {
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'deployed' },
      })
      await ctx.db.patch(user._id, {
        stellarAddress: READER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    })
  }
  const continuations = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('sendWhenDeployed')
      )
    )

  it('reserves at once, sends nothing, answers pending, and schedules the send', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_PENDING')
    const rows = await grants(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'pending', reader: READER })
    expect(rows[0]!.txHash).toBeUndefined()
    expect(node.sent).toEqual([])
    expect(node.simulated).toEqual([])
    expect(await continuations(t)).toHaveLength(1)
    // Asking again: still pending, no second reservation.
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    expect(await grants(t)).toHaveLength(1)
  })

  it('the continuation sends only once the deploy is recorded, then the grant answers again', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    await first(as)
    const grantId = (await grants(t))[0]!._id
    // Not deployed yet: it waits and checks again.
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 1 })
    expect(node.sent).toEqual([])
    expect((await continuations(t)).length).toBeGreaterThanOrEqual(2)
    await deployed(t)
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 2 })
    expect(node.sent).toHaveLength(1)
    expect(node.calls.find((c) => c.name === 'grant_session')).toBeDefined()
    const row = (await grants(t))[0]!
    expect(row.status).toBe('sent')
    // The same browser asking again gets that grant.
    const again = await first(as)
    expect(again.code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)
  })

  it('a deploy that is not recorded within the wait closes the reservation and gives its amount back', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    const grantId = (await grants(t))[0]!._id
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 36 })
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_DEPLOY_WAIT',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
  })

  it('an account row that no longer names the reserved address closes it', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    await first(as)
    const grantId = (await grants(t))[0]!._id
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'conflict' },
      })
    })
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 1 })
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_NOT_PASSKEY',
    })
    expect(node.sent).toEqual([])
  })
})

describe('the treasury readiness fails closed', () => {
  const cases: [
    string,
    () => Record<string, string | undefined>,
    () => void,
    string,
  ][] = [
    [
      'a malformed secret',
      () => ({ PRACTICE_TREASURY_SECRET: 'SNOTASECRET' }),
      () => {},
      'secret_invalid',
    ],
    [
      'a secret for another address',
      () => ({ PRACTICE_TREASURY_PUBLIC_KEY: Keypair.random().publicKey() }),
      () => {},
      'secret_mismatch',
    ],
    [
      'a treasury that is not the grantor',
      () => ({}),
      () => {
        node.grantor = false
      },
      'not_grantor',
    ],
    [
      'a balance under the floor plus one gift',
      () => ({}),
      () => {
        node.balance = '10000000001'
      },
      'below_floor_plus_gift',
    ],
  ]

  for (const [name, over, arrange, failed] of cases) {
    it(`${name}: not ready, the public answer is false, and no grant is signed`, async () => {
      const { t, as } = await setup(over())
      arrange()
      const r = await t.action(internal.practice.checkReadiness, {})
      expect(r?.ready).toBe(false)
      expect(r?.failed).toContain(failed)
      expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(
        false
      )
      const g = await first(as)
      expect(g.code).toBe('PRACTICE_NOT_READY')
      expect(g.message).toBe('Practice money is not available right now.')
      expect(node.simulated.filter((f) => f.startsWith('grant'))).toEqual([])
      expect(node.sent).toEqual([])
      // The refused grant gives its place in the day back.
      expect((await grants(t))[0]!.status).toBe('failed')
      expect(await given(t)).toEqual(['0'])
    })
  }

  it('ready: a signed simulation of has_role ran, nothing was sent, and with the sponsor ready the public answer is true', async () => {
    const { t } = await setup()
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true, failed: [] })
    expect(r?.warnings).toEqual(['no_confirmed_grant_yet'])
    expect(node.simulated).toEqual(['has_role'])
    expect(node.sent).toEqual([])
    await t.mutation(internal.sponsorStore.recordReadiness, {
      service: 'sponsor',
      ready: true,
      failed: [],
      warnings: [],
      fingerprint: 'f',
    })
    expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(true)
  })
})

describe('a grant is recorded before it is sent', () => {
  it('confirmed: sent with key 0, and the cap is the whole gift', async () => {
    const { t, as } = await setup()
    const g = await first(as)
    expect(g.code).toBe('ALLOWED')
    const v = g.value as { keyId: number; amount: string; spendLimit: string }
    expect(v.keyId).toBe(0)
    expect(v.spendLimit).toBe(v.amount)
    expect((await grants(t))[0]).toMatchObject({ status: 'sent', keyId: 0 })
  })

  it('a send that throws leaves the grant pending with its hash, and the client is told to wait', async () => {
    const { t, as } = await setup()
    node.send = 'throws'
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_PENDING')
    expect(g.message).toBe('Waiting for Stellar testnet to confirm it.')
    const [row] = await grants(t)
    expect(row).toMatchObject({ status: 'pending', txHash: node.sent[0] })
    expect(row!.maxTime).toBeGreaterThan(Math.floor(Date.now() / 1000))
  })

  it('the node refusing it fails the grant, gives the budget back, and says nothing was sent', async () => {
    const { t, as } = await setup()
    node.send = 'error'
    const g = await first(as)
    expect(g.code).toBe('SPONSOR_SEND_REFUSED')
    expect(g.message).toBe('That did not go through. Nothing was sent.')
    expect((await grants(t))[0]!.status).toBe('failed')
    expect(await given(t)).toEqual(['0'])
  })
})

describe('the reconciler closes grants by the chain', () => {
  async function pending() {
    const s = await setup()
    node.send = 'throws'
    await first(s.as)
    const [row] = await grants(s.t)
    await s.t.run(async (ctx) =>
      ctx.db.patch(row!._id, { updatedAt: Date.now() - 200_000 })
    )
    return { ...s, row: row! }
  }

  it('not found before the time bound stays pending; success later finishes it with key 0', async () => {
    const { t, row } = await pending()
    node.get = 'not_found'
    node.closeTime = row.maxTime! - 1
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
    await t.action(internal.practice.reconcile, {})
    expect((await grants(t))[0]!.status).toBe('pending')
    node.get = 'success'
    await t.action(internal.practice.reconcile, {})
    expect((await grants(t))[0]).toMatchObject({ status: 'sent', keyId: 0 })
  })

  it('not found past the time bound fails it and gives the budget back', async () => {
    const { t, row } = await pending()
    node.get = 'not_found'
    node.closeTime = row.maxTime! + 1
    await t.action(internal.practice.reconcile, {})
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_NOT_LANDED',
    })
    expect(await given(t)).toEqual(['0'])
  })
})

describe('nothing but codes in the log lines a public caller can receive', () => {
  function captureLogs() {
    const lines: string[] = []
    const grab = (...a: unknown[]) => {
      lines.push(
        a.map((x) => (x instanceof Error ? x.message : String(x))).join(' ')
      )
    }
    for (const level of ['error', 'warn', 'log', 'info'] as const) {
      vi.spyOn(console, level).mockImplementation(grab)
    }
    return lines
  }
  afterEach(() => vi.restoreAllMocks())

  it('a treasury under the floor at grant time: a fixed sentence, no figures', async () => {
    const { t, as } = await setup()
    await t.action(internal.practice.checkReadiness, {})
    node.balance = '5'
    const lines = captureLogs()
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_EMPTY')
    expect(g.message).toBe('Practice money is not available right now.')
    expect(lines.join('\n')).not.toMatch(/10000000000|\b5\b.*floor|floor/)
    expect(lines.join('\n')).toContain('PRACTICE_EMPTY')
  })

  it('an RPC failure with host and token in its text', async () => {
    const { as } = await setup()
    node.rpcThrows = 'MARKER rpc-internal.example:8000 token=abc'
    const lines = captureLogs()
    const g = await first(as)
    expect(g.message).not.toMatch(/MARKER|rpc-internal|token=/)
    expect(lines.join('\n')).not.toMatch(/MARKER|rpc-internal|token=/)
  })
})

describe('the same browser asking again', () => {
  it('gets its first grant back while it is sent, and "still pending" while it is pending', async () => {
    const { t, as } = await setup()
    const one = await first(as)
    expect(one.code).toBe('ALLOWED')
    const again = await first(as)
    expect(again.code).toBe('ALLOWED')
    expect(again.value).toMatchObject({
      txHash: (one.value as { txHash: string }).txHash,
      keyId: 0,
      amount: (one.value as { amount: string }).amount,
      spendLimit: (one.value as { amount: string }).amount,
    })
    // Only one grant was sent.
    expect(node.sent).toHaveLength(1)
    // While pending, the answer is to wait.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('practiceGrants').collect())[0]!
      await ctx.db.patch(row._id, { status: 'pending' })
    })
    const waiting = await first(as)
    expect(waiting.code).toBe('PRACTICE_PENDING')
    expect(waiting.message).toBe('Waiting for Stellar testnet to confirm it.')
  })

  it('another device key is refused: the gift belongs to the first browser', async () => {
    const { as } = await setup()
    await first(as)
    const other = await outcome(
      as.action(api.practice.grantFirst, { devicePublicKey: 'cd'.repeat(32) })
    )
    expect(other.code).toBe('PRACTICE_ALREADY_STARTED')
    expect(node.sent).toHaveLength(1)
  })
})

describe('"not found" proves nothing outside the node history window', () => {
  it('a node whose history starts after the signing time leaves the grant pending', async () => {
    const s = await setup()
    node.send = 'throws'
    await first(s.as)
    const [row] = await grants(s.t)
    await s.t.run(async (ctx) =>
      ctx.db.patch(row!._id, { updatedAt: Date.now() - 200_000 })
    )
    node.get = 'not_found'
    node.closeTime = row!.maxTime! + 1000
    node.oldestCloseTime = row!.signedAt! + 300
    await s.t.action(internal.practice.reconcile, {})
    expect((await grants(s.t))[0]!.status).toBe('pending')
    node.get = 'success'
    await s.t.action(internal.practice.reconcile, {})
    expect((await grants(s.t))[0]).toMatchObject({ status: 'sent', keyId: 0 })
  })
})

describe('the switch and the limits come before the network', () => {
  it('grants off: refused, with nothing read, simulated or sent', async () => {
    const { t, as } = await setup({ PRACTICE_GRANTS_ENABLED: 'false' })
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_PAUSED')
    expect(node.ledgerReads).toBe(0)
    expect(node.simulated).toEqual([])
    expect(node.sent).toEqual([])
    expect(await grants(t)).toEqual([])
  })

  it('a refusal by the limits reads nothing from the network', async () => {
    const { as } = await setup()
    await first(as)
    const reads = node.ledgerReads
    const again = await outcome(
      as.action(api.practice.grantDaily, { devicePublicKey: 'cd'.repeat(32) })
    )
    expect(again.code).toBe('PRACTICE_TODAY_USED')
    expect(node.ledgerReads).toBe(reads)
  })
})

describe('a new granted key for the unspent gift', () => {
  async function withGift(s: Awaited<ReturnType<typeof setup>>) {
    const chain = readChainEnv()
    await s.t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      await ctx.db.insert('tabAccounts', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        userId: user._id,
        readerAddress: READER,
        tabContractId: TAB,
        settledSinceBalance: [],
        confirmedBalance: '50000000',
        gift: '50000000',
        outstanding: '0',
        acceptedToday: '0',
        acceptedDay: '2026-11-27',
        status: 'OPEN',
        pendingKeys: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    })
  }

  it("keys the signed-in reader's own account with the presented device key, moves no money, and answers again with the same grant", async () => {
    const s = await setup()
    await first(s.as)
    await withGift(s)
    const device = 'cd'.repeat(32)
    const g = await outcome(
      s.as.action(api.practice.grantKey, { devicePublicKey: device })
    )
    expect(g.code).toBe('ALLOWED')
    const call = node.calls.find((c) => c.name === 'grant_gift')!
    const [, reader, amount, key] = call.args.map((a) =>
      scValToNative(a as xdr.ScVal)
    )
    expect(reader).toBe(READER)
    expect(amount).toBe(BigInt(0))
    expect(key[0]).toBe('New')
    expect(Buffer.from(key[1]).toString('hex')).toBe(device)
    expect(key[2]).toBe(1000 + 7 * 17_280)
    const row = (await grants(s.t)).find((r) => r.kind === 'key')!
    expect(row).toMatchObject({ status: 'sent', amount: '0', keyId: 0 })
    // The same device key again: the same grant, nothing new sent.
    const sent = node.sent.length
    const again = await outcome(
      s.as.action(api.practice.grantKey, { devicePublicKey: device })
    )
    expect(again.code).toBe('ALLOWED')
    expect((again.value as { txHash: string }).txHash).toBe(
      (g.value as { txHash: string }).txHash
    )
    expect(node.sent).toHaveLength(sent)
  })

  it('refuses a stranger and a malformed device key', async () => {
    const { t, as } = await setup()
    expect(
      (
        await outcome(
          t.action(api.practice.grantKey, { devicePublicKey: 'cd'.repeat(32) })
        )
      ).code
    ).toBe('NOT_SIGNED_IN')
    expect(
      (
        await outcome(
          as.action(api.practice.grantKey, { devicePublicKey: 'zz' })
        )
      ).code
    ).toBe('PRACTICE_INVALID')
  })
})

describe('the same device key is replayed only for the same call', () => {
  it("a daily grant with the first grant's device key is refused, not answered with the first grant", async () => {
    const { t, as } = await setup()
    await first(as)
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('practiceGrants').first())!
      await ctx.db.patch(g._id, { day: '2000-01-01' })
    })
    const sent = node.sent.length
    const daily = await outcome(
      as.action(api.practice.grantDaily, { devicePublicKey: DEVICE })
    )
    expect(daily.code).toBe('PRACTICE_KEY_USED')
    expect(node.sent).toHaveLength(sent)
    const key = await outcome(
      as.action(api.practice.grantKey, { devicePublicKey: DEVICE })
    )
    expect(key.code).toBe('PRACTICE_KEY_USED')
  })

  it('the first grant is replayed only for its own key, not for a key a later grant used', async () => {
    const { t, as } = await setup()
    await first(as)
    // A later grant made with another device key.
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('practiceGrants').first())!
      await ctx.db.insert('practiceGrants', {
        ...g,
        _id: undefined,
        _creationTime: undefined,
        kind: 'key',
        amount: '0',
        devicePublicKey: 'ef'.repeat(32),
        txHash: 'later',
      } as never)
    })
    const other = await outcome(
      as.action(api.practice.grantFirst, { devicePublicKey: 'ef'.repeat(32) })
    )
    expect(other.code).toBe('PRACTICE_ALREADY_STARTED')
  })

  it('a key life above seven days is refused as a setting', async () => {
    const { as } = await setup({ PRACTICE_KEY_DAYS: '8' })
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_CONFIG_INVALID')
    expect(node.sent).toEqual([])
  })
})
