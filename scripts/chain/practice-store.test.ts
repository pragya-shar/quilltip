/// <reference types="vite/client" />
/**
 * Practice money limits (convex/practiceStore.ts): reader and treasury
 * budgets, the order (one first grant, gifts
 * after it), a gift raising only a live granted key, and the pending rules:
 * a failed grant gives its budget back, a sent or hashed one never fails
 * without the network's answer. The sign-in gate of the actions too.
 */
import { signedInFixture } from './fixtures/liveCaller'
import { bindFixtureSession } from './fixtures/passkeySession'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { createHash } from 'node:crypto'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { gateFor } from '../../lib/passkey/routeGate'
import { renewalMessage } from '../../lib/balance/renewal'
import { matchPracticeGrant } from '../../convex/lib/chain/practiceMatch'
import { readChainEnv } from '../../convex/lib/chain/env'
import { tokensFor } from '../../convex/lib/practiceTokens'
import { GRANT_FEE_CAP } from '../../convex/practice'
import {
  LATER_FEES_PER_DAY,
  limits as limitsQuery,
  utcDay,
} from '../../convex/practiceStore'
import { REFILL_DAY_ROWS } from '../../convex/lib/practiceTotals'
import { RENEWAL_PASSKEY_DAYS } from '../../convex/lib/practiceKeyDays'
import { pageOf } from './fixtures/pageCaller'
import { notTheCaller, wholeStore } from './fixtures/wholeStore'

const modules = import.meta.glob('../../convex/**/*.ts')
const PASSPHRASE = 'Test SDF Network ; September 2015'
const NOW = Date.UTC(2026, 10, 28, 12)
const DAY = 86_400_000
type T = ReturnType<typeof convexTest>

const hash = (s: string) => createHash('sha256').update(s).digest('hex')

async function user(
  t: T,
  address: string | null = StrKey.encodeContract(
    Buffer.from(hash(Math.random().toString()), 'hex')
  )
) {
  return t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: `u${Math.random().toString(16).slice(2, 10)}`,
      email: `${Math.random().toString(16).slice(2)}@example.test`,
      stellarAddress: address,
      stellarAddressVerifiedAt: NOW,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: NOW,
      updatedAt: NOW,
    })
    // The passkey that controls the account (`passkeySessionCredential`).
    if (address && StrKey.isValidContract(address)) {
      await ctx.db.insert('passkeyCredentials', credentialRow(userId, address))
      await ctx.db.insert('authAccounts', {
        userId,
        provider: 'passkey',
        providerAccountId: `cred-${hash(address).slice(0, 16)}`,
      })
    }
    return userId
  })
}

/** A passkey credential row for `userId` that controls `address`. */
function credentialRow(userId: Id<'users'>, address: string, usedAt = NOW) {
  return {
    userId,
    credentialId: `cred-${hash(address).slice(0, 16)}`,
    publicKey: 'pk',
    publicKeyRaw: '04'.padEnd(130, '0'),
    userHandle: 'handle',
    rpId: 'localhost',
    counter: 0,
    backupEligible: true,
    backedUp: true,
    aaguid: '00000000-0000-0000-0000-000000000000',
    account: {
      contractId: address,
      salt: '00'.repeat(32),
      deployer: 'G',
      network: PASSPHRASE,
      stage: 'deployed' as const,
      attempts: 1,
      updatedAt: usedAt,
    },
    createdAt: usedAt,
    lastUsedAt: usedAt,
  }
}

// Ordinary sign-in carries no fresh passkey proof.
function ordinarySession(t: T, userId: Id<'users'>, now: number) {
  return t.run((ctx) =>
    ctx.db.insert('authSessions', {
      userId,
      expirationTime: Math.max(Date.now(), now) + DAY,
    })
  )
}

/**
 * A session the user's passkey made at `at`: the passkey's last use is set
 * to the session's start (the server clock is moved to `at` for the insert).
 */
async function passkeySession(
  t: T,
  userId: Id<'users'>,
  at: number
): Promise<Id<'authSessions'>> {
  const sessionEnd = Math.max(at, Date.now()) + DAY
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
  try {
    return await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert('authSessions', {
        userId,
        expirationTime: Math.max(sessionEnd, Date.now() + DAY),
      })
      const made = (await ctx.db.get(sessionId))!._creationTime
      const credential = await ctx.db
        .query('passkeyCredentials')
        .filter((q) => q.eq(q.field('userId'), userId))
        .first()
      if (credential) await ctx.db.patch(credential._id, { lastUsedAt: made })
      await bindFixtureSession(ctx, sessionId)
      return sessionId
    })
  } finally {
    clock.mockRestore()
  }
}

const PRICE = 0.1273
/** $5 at $0.1273 per XLM, with no margin. */
const AMOUNT = BigInt(392_772_977)
const LEDGER = 1_000_000
const EPOCH = 'testnet-epoch'
/** The grant fee cap plus the inclusion fee: what one grant commits. */
const FEE = GRANT_FEE_CAP + BigInt(100)

const args = (
  userId: Id<'users'>,
  o: {
    kind?: 'session' | 'gift' | 'key'
    now?: number
    budget?: bigint
    total?: bigint
    readerDaily?: bigint
    readerTotal?: bigint
    feeBudget?: bigint
    devicePublicKey?: string
    marginPct?: number
  } = {}
) => ({
  userId,
  kind: o.kind ?? ('gift' as const),
  cents: o.kind === 'key' ? 0 : 500,
  priceUsd: PRICE,
  marginPct: o.marginPct ?? 0,
  minGrantStroops: '10000000',
  ...(o.devicePublicKey ? { devicePublicKey: o.devicePublicKey } : {}),
  passphrase: PASSPHRASE,
  tabContractId: StrKey.encodeContract(Buffer.alloc(32, 7)),
  chainEpoch: EPOCH,
  dailyBudgetStroops: (o.budget ?? AMOUNT * BigInt(100)).toString(),
  totalBudgetStroops: (o.total ?? AMOUNT * BigInt(1000)).toString(),
  readerDailyStroops: (o.readerDaily ?? AMOUNT * BigInt(10)).toString(),
  readerTotalStroops: (o.readerTotal ?? AMOUNT * BigInt(100)).toString(),
  dailyFeeBudgetStroops: (o.feeBudget ?? FEE * BigInt(1000)).toString(),
  keyDays: 7,
  now: o.now ?? NOW,
})

/** Every grant so far seen by the index, as the indexer marks them. */
async function seenAll(t: T) {
  await t.run(async (ctx) => {
    for (const g of await ctx.db.query('practiceGrants').collect()) {
      if (g.indexedAt === undefined) {
        await ctx.db.patch(g._id, { indexedAt: g.createdAt })
      }
    }
  })
}

/** The indexer's clock at `LEDGER`, as of `NOW`. */
async function cursor(t: T) {
  await t.run(async (ctx) => {
    if (await ctx.db.query('chainCursor').first()) return
    await ctx.db.insert('chainCursor', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      lastLedger: LEDGER,
      lastLedgerCloseTime: Math.floor(NOW / 1000),
      latestLedger: LEDGER,
      oldestLedger: LEDGER - 100_000,
      lagLedgers: 0,
      status: 'OK',
      updatedAt: NOW,
    })
  })
}

let deviceSeq = 0
const device = () => (++deviceSeq).toString(16).padStart(64, 'a')

async function outcome(
  p: Promise<unknown>
): Promise<{ code: string; message: string }> {
  try {
    await p
    return { code: 'ALLOWED', message: '' }
  } catch (e) {
    const d = (e as { data?: { code?: string; message?: string } }).data
    return { code: d?.code ?? String(e), message: d?.message ?? '' }
  }
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'ALLOWED'
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e)
  }
}

type Renewal = { replaces: number; nonce: string; signature: string }
/** The stored XLM price a reservation reads, as fresh as the cron keeps it. */
async function price(t: T, priceUsd: number) {
  await t.run(async (ctx) => {
    const row = await ctx.db.query('xlmPriceCache').first()
    const now = { priceUsd, source: 'test', fetchedAt: Date.now() }
    if (row) await ctx.db.patch(row._id, now)
    else await ctx.db.insert('xlmPriceCache', now as never)
  })
}

/** The reservation; a refusal answered without throwing is thrown here. */
const reserve = async (
  t: T,
  a: ReturnType<typeof args> & {
    renewal?: Renewal
    renewOnly?: boolean
    sessionId?: Id<'authSessions'>
  }
) => {
  // Every call comes from a session its passkey just made, unless the test
  // names one (`sessionId: undefined` for ordinary sign-in).
  const withSession = !('sessionId' in a)
    ? { ...a, sessionId: await passkeySession(t, a.userId, a.now) }
    : {
        ...a,
        sessionId: a.sessionId ?? (await ordinarySession(t, a.userId, a.now)),
      }
  const { priceUsd, ...asked } = withSession
  await price(t, priceUsd)
  const r = await t.mutation(internal.practiceStore.reserve, asked)
  if ('alreadyFull' in r) throw Error('Expected a new grant')
  if ('refused' in r) {
    throw Object.assign(new Error(r.refused), { data: { code: r.refused } })
  }
  // The same browser asking again: its grant, as the action answers it.
  if ('replay' in r) {
    const answer = `REPLAY_${r.replay.status}`
    throw Object.assign(new Error(answer), { data: { code: answer } })
  }
  return r
}

/**
 * `finish`, and the indexer's match of the grant's event (`indexedAt`), so
 * the sent grant is no alert in later days' reservations.
 */
async function finishSeen(
  t: T,
  a: {
    grantId: Id<'practiceGrants'>
    txHash: string
    keyId?: number
    ledger?: number
    now: number
  }
) {
  await t.mutation(internal.practiceStore.finish, a)
  await t.run((ctx) => ctx.db.patch(a.grantId, { indexedAt: a.now }))
}

/** A reader whose first grant was sent, with key 0 indexed as granted. */
async function started(
  t: T,
  key: {
    revoked?: boolean
    validUntilLedger?: number
    granted?: boolean
    gift?: bigint
    publicKey?: string
  } = {}
) {
  await cursor(t)
  const id = await user(t)
  const r = await reserve(
    t,
    args(id, { kind: 'session', now: NOW - DAY, devicePublicKey: device() })
  )
  // The key's end as the grant registered it.
  await t.mutation(internal.practiceStore.markSigned, {
    grantId: r.grantId,
    txHash: 'first',
    maxTime: Math.floor((NOW - DAY) / 1000) + 120,
    validUntil: key.validUntilLedger ?? LEDGER + 7 * 17_280,
    now: NOW - DAY,
  })
  await finishSeen(t, {
    grantId: r.grantId,
    txHash: 'first',
    keyId: 0,
    now: NOW - DAY,
  })
  await t.run(async (ctx) => {
    const acct = await ctx.db.insert('tabAccounts', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      userId: id,
      readerAddress: r.reader,
      tabContractId: StrKey.encodeContract(Buffer.alloc(32, 7)),
      settledSinceBalance: [],
      confirmedBalance: AMOUNT.toString(),
      gift: (key.gift ?? AMOUNT).toString(),
      outstanding: '0',
      acceptedToday: '0',
      acceptedDay: '2026-11-27',
      status: 'OPEN',
      pendingKeys: [],
      createdAt: NOW,
      updatedAt: NOW,
    })
    await ctx.db.insert('tabSessionKeys', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      tabAccountId: acct,
      keyId: 0,
      publicKey: key.publicKey ?? 'ab'.repeat(32),
      validUntilLedger: key.validUntilLedger ?? LEDGER + 7 * 17_280,
      spendLimit: AMOUNT.toString(),
      spentOnChain: '0',
      acceptedTotal: '0',
      revoked: key.revoked ?? false,
      extractable: false,
      granted: key.granted ?? true,
      createdAt: NOW,
      updatedAt: NOW,
    })
  })
  return id
}

const given = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('practiceDays').collect())[0])

describe('first grant connection budget', () => {
  const secret = 'fixture secret for the first grant only'
  const proof = (
    ip = '192.0.2.1',
    purpose: 'practice-first' | 'passkey' | 'practice-check' = 'practice-first'
  ) =>
    gateFor(
      new Request('https://example.test/api/practice/first', {
        headers: { 'x-vercel-forwarded-for': ip },
      }),
      purpose,
      { VERCEL: '1', PASSKEY_GATE_SECRET: secret }
    )
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.stubEnv('SITE_URL', 'https://example.test')
    vi.stubEnv('CONVEX_CLOUD_URL', 'https://example.convex.cloud')
    vi.stubEnv('PASSKEY_GATE_SECRET', secret)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })
  async function first(t: T, budget = AMOUNT * BigInt(4)) {
    const userId = await user(t)
    const now = Date.now()
    const sessionId = await passkeySession(t, userId, now)
    const { priceUsd, ...a } = args(userId, {
      kind: 'session',
      budget,
      now,
      devicePublicKey: device(),
    })
    await price(t, priceUsd)
    return { ...a, sessionId }
  }

  it('the public gate check proves agreement without a gift, reservation, counter, handle or challenge', async () => {
    const t = convexTest(schema, modules)
    const gate = await proof('192.0.2.1', 'practice-check')
    const check = () => t.query(api.practiceStore.firstGateAgrees, { gate })
    expect(await check()).toBe(true)
    expect(
      await t.query(api.practiceStore.firstGateAgrees, { gate: await proof() })
    ).toBe(false)
    expect(
      await code(
        t.mutation(internal.practiceStore.reserve, {
          ...(await first(t)),
          gate,
        })
      )
    ).toBe('PRACTICE_NOT_READY')
    vi.stubEnv('PASSKEY_GATE_SECRET', 'other')
    expect(await check()).toBe(false)
    vi.stubEnv('PASSKEY_GATE_SECRET', '')
    expect(await check()).toBe(false)
    await t.run(async (ctx) => {
      for (const table of [
        'practiceGrants',
        'practiceDays',
        'practiceFirstCharges',
        'practiceFirstConnections',
        'rateLimits',
        'passkeyChallenges',
      ] as const) {
        expect(await ctx.db.query(table).collect()).toEqual([])
      }
    })
  })

  it('serializes the last slot, keeps another network open, and replays before verifying a gate', async () => {
    const t = convexTest(schema, modules)
    const one = await first(t)
    const two = await first(t)
    const gate = await proof()
    const ask = (a: typeof one, g = gate) =>
      t.mutation(internal.practiceStore.reserve, { ...a, gate: g })
    const outcomes = await Promise.all([code(ask(one)), code(ask(two))])
    expect(outcomes.slice().sort()).toEqual([
      'ALLOWED',
      'PRACTICE_CONNECTION_LIMIT',
    ])
    const [winner, loser] = outcomes[0] === 'ALLOWED' ? [one, two] : [two, one]
    expect(
      await t.mutation(internal.practiceStore.reserve, winner)
    ).toMatchObject({ replay: { status: 'pending' } })
    expect(await ask(winner, await proof('192.0.2.2'))).toMatchObject({
      replay: { status: 'pending' },
    })
    await expect(ask(loser)).rejects.toMatchObject({
      data: { code: 'PRACTICE_CONNECTION_LIMIT', resetAt: NOW + DAY / 2 },
    })
    expect(await code(ask(loser, await proof('192.0.2.2')))).toBe('ALLOWED')
    expect((await given(t))?.givenStroops).toBe(String(AMOUNT * BigInt(2)))
    const grants = await t.run((ctx) =>
      ctx.db.query('practiceGrants').collect()
    )
    expect(grants).toHaveLength(2)
    expect(JSON.stringify(grants)).not.toContain(gate!.caller)
  })

  it('rejects absent, old, altered and other-purpose proofs on hosted first grants', async () => {
    const t = convexTest(schema, modules)
    const a = await first(t)
    const gate = (await proof())!
    for (const invalid of [
      undefined,
      await proof('192.0.2.1', 'passkey'),
      { ...gate, caller: 'x'.repeat(43) },
    ]) {
      expect(
        await code(
          t.mutation(internal.practiceStore.reserve, { ...a, gate: invalid })
        )
      ).toBe('PRACTICE_NOT_READY')
    }
    vi.setSystemTime(NOW + 60_001)
    expect(
      await code(t.mutation(internal.practiceStore.reserve, { ...a, gate }))
    ).toBe('PRACTICE_NOT_READY')
    vi.stubEnv('PASSKEY_GATE_SECRET', '')
    expect(await code(t.mutation(internal.practiceStore.reserve, a))).toBe(
      'PRACTICE_NOT_READY'
    )
    expect(await given(t)).toBeNull()
  })

  it('returns an unsent reservation once and keeps a confirmed grant counted without its temporary link', async () => {
    const t = convexTest(schema, modules)
    const gate = await proof()
    const ask = async () =>
      t.mutation(internal.practiceStore.reserve, { ...(await first(t)), gate })
    const r = await ask()
    if (!('grantId' in r)) throw Error('expected a new grant')
    for (const n of [1, 2])
      await t.mutation(internal.practiceStore.fail, {
        grantId: r.grantId,
        now: NOW + n,
        error: 'PRACTICE_FAILED',
      })
    const next = await ask()
    if (!('grantId' in next)) throw Error('expected a replacement')
    await finishSeen(t, {
      grantId: next.grantId,
      txHash: 'confirmed',
      now: NOW,
    })
    expect(await code(ask())).toBe('PRACTICE_CONNECTION_LIMIT')
    expect(
      await t.run((ctx) => ctx.db.query('practiceFirstCharges').collect())
    ).toHaveLength(0)
  })

  it.each(['not queued', 'signed', 'indexed'] as const)(
    'resolves a %s grant without returning the same share twice',
    async (state) => {
      const t = convexTest(schema, modules)
      const gate = await proof()
      const ask = async () =>
        t.mutation(internal.practiceStore.reserve, {
          ...(await first(t)),
          gate,
        })
      const grant = await ask()
      if (!('grantId' in grant)) throw Error('expected a new grant')
      const { grantId } = grant
      const txHash = 'signed'
      await t.mutation(internal.practiceStore.markSigned, {
        grantId,
        txHash,
        maxTime: NOW / 1000 + 120,
        now: NOW,
      })
      const fail = { grantId, txHash, error: 'SPONSOR_PENDING', now: NOW + 1 }
      await t.mutation(internal.practiceStore.fail, fail)
      expect(await code(ask())).toBe('PRACTICE_CONNECTION_LIMIT')
      if (state === 'indexed') {
        await t.run((ctx) =>
          matchPracticeGrant(ctx, {
            event: 'session_granted',
            eventId: 'index',
            txHash,
            ledger: LEDGER,
            funder: 'treasury',
            reader: grant.reader,
            amount: AMOUNT,
            now: NOW + 1,
          })
        )
        expect(
          await t.run((ctx) => ctx.db.query('practiceFirstCharges').collect())
        ).toHaveLength(0)
      }
      const close = () =>
        t.mutation(internal.practiceStore.fail, {
          ...fail,
          force: true,
          noFee: state !== 'signed',
        })
      await close()
      expect(await code(ask())).toBe(
        state === 'not queued' ? 'ALLOWED' : 'PRACTICE_CONNECTION_LIMIT'
      )
      await close()
      expect(await code(ask())).toBe('PRACTICE_CONNECTION_LIMIT')
    }
  )

  it.each([-10_000, 10_000])(
    'a proof and reservation on opposite sides of midnight (offset %i) wait for a fresh ask without a charge',
    async (offset) => {
      const t = convexTest(schema, modules)
      const midnight = NOW + DAY / 2
      vi.setSystemTime(midnight + offset)
      const gate = await proof()
      vi.setSystemTime(midnight - offset)
      const a = await first(t)
      expect(
        await code(t.mutation(internal.practiceStore.reserve, { ...a, gate }))
      ).toBe('PRACTICE_PENDING')
      const fresh = await proof()
      expect(
        await code(
          t.mutation(internal.practiceStore.reserve, {
            ...a,
            now: midnight + offset,
            gate: fresh,
          })
        )
      ).toBe('PRACTICE_PENDING')
      expect(await given(t)).toBeNull()
      expect(
        await t.run((ctx) => ctx.db.query('practiceFirstConnections').collect())
      ).toEqual([])
      expect(
        await code(
          t.mutation(internal.practiceStore.reserve, { ...a, gate: fresh })
        )
      ).toBe('ALLOWED')
      expect(
        (await t.run((ctx) => ctx.db.query('practiceGrants').unique()))?.day
      ).toBe(new Date(midnight - offset).toISOString().slice(0, 10))
    }
  )

  it('scopes a connection to a UTC day and purpose, splits IPv6 at /64, and prunes only the previous day', async () => {
    const t = convexTest(schema, modules)
    vi.setSystemTime(NOW + DAY / 2 - 2000)
    const gate = (await proof('2001:db8:1:2::5'))!
    expect(gate.caller).toBe((await proof('2001:0db8:1:2:ff::1'))!.caller)
    expect(gate.caller).not.toBe(
      (await proof('2001:db8:1:2::5', 'passkey'))!.caller
    )
    await t.mutation(internal.practiceStore.reserve, {
      ...(await first(t)),
      gate,
    })
    vi.setSystemTime(NOW + DAY / 2 + 1)
    const a = await first(t)
    expect(
      await code(t.mutation(internal.practiceStore.reserve, { ...a, gate }))
    ).toBe('PRACTICE_PENDING')
    const fresh = (await proof('2001:db8:1:2::5'))!
    expect(fresh.caller).not.toBe(gate.caller)
    await t.mutation(internal.practiceStore.reserve, { ...a, gate: fresh })
    vi.setSystemTime(NOW + DAY / 2 + 21 * 60_000)
    await t.mutation(internal.passkeys.pruneLimits, {})
    const counters = await t.run((ctx) =>
      ctx.db.query('practiceFirstConnections').collect()
    )
    expect(counters.map((c) => c.caller)).toEqual([fresh.caller])
    expect(
      await t.run((ctx) => ctx.db.query('practiceFirstCharges').collect())
    ).toHaveLength(1)
  })

  it('allows one affordable first gift in a small budget and no extra count cap in a larger one', async () => {
    for (const [multiple, count] of [
      [3, 1],
      [16, 4],
    ] as const) {
      const t = convexTest(schema, modules)
      const gate = await proof()
      const ask = async () =>
        t.mutation(internal.practiceStore.reserve, {
          ...(await first(t, AMOUNT * BigInt(multiple))),
          gate,
        })
      for (let i = 0; i < count; i++) expect(await code(ask())).toBe('ALLOWED')
      expect(await code(ask())).toBe('PRACTICE_CONNECTION_LIMIT')
    }
  })
})

describe('practice money limits', () => {
  it('refuses the actions to a stranger', async () => {
    const t = convexTest(schema, modules)
    expect(
      await code(
        t.action(api.practice.grantFirst, {
          extractable: false,
          devicePublicKey: 'ab'.repeat(32),
        })
      )
    ).toBe('NOT_SIGNED_IN')
    expect(await code(t.action(api.practice.grantDaily, {}))).toBe(
      'NOT_SIGNED_IN'
    )
  })

  // You's money sentence rests on this (components/you/YouView.tsx,
  // ONLY_YOU): an account that is not a passkey account holds only money
  // its reader added, because no grant of any kind reaches it.
  it('serves a passkey account only', async () => {
    const t = convexTest(schema, modules)
    for (const id of [
      await user(t, Keypair.random().publicKey()),
      await user(t, null),
    ]) {
      for (const kind of ['session', 'gift', 'key'] as const)
        expect(
          await code(
            reserve(
              t,
              args(id, {
                kind,
                ...(kind === 'gift'
                  ? {}
                  : { devicePublicKey: 'ab'.repeat(32) }),
              })
            )
          ),
          kind
        ).toBe('PRACTICE_NOT_PASSKEY')
    }
  })

  it('gives the first grant once, ever, and a gift only after it was sent', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    expect(await code(reserve(t, args(id)))).toBe('PRACTICE_NOT_STARTED')
    const r = await reserve(t, args(id, { kind: 'session' }))
    expect(
      await code(reserve(t, args(id, { kind: 'session', now: NOW + 3 * DAY })))
    ).toBe('PRACTICE_ALREADY_STARTED')
    // Still pending: no gift yet.
    expect(await code(reserve(t, args(id, { now: NOW + DAY })))).toBe(
      'PRACTICE_NOT_STARTED'
    )
    await finishSeen(t, {
      grantId: r.grantId,
      txHash: 'h',
      keyId: 0,
      now: NOW,
    })
    expect(
      await code(
        reserve(t, args(id, { now: NOW + DAY, devicePublicKey: device() }))
      )
    ).toBe('ALLOWED')
  })

  it('an unversioned ask stays limited to once per day per account', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    expect(await code(reserve(t, args(id)))).toBe('ALLOWED')
    expect(await code(reserve(t, args(id)))).toBe('PRACTICE_TODAY_USED')
    await seenAll(t)
    expect(await code(reserve(t, args(id, { now: NOW + DAY })))).toBe('ALLOWED')
  })

  it('no other limit below the caps: many days in a row, and many accounts on one day', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    for (let d = 0; d < 40; d++) {
      await seenAll(t)
      // A device key each day: after the granted key ends, the gift comes
      // with a new one.
      expect(
        await code(
          reserve(
            t,
            args(id, { now: NOW + d * DAY, devicePublicKey: device() })
          )
        )
      ).toBe('ALLOWED')
    }
    for (let i = 0; i < 5; i++) {
      expect(
        await code(reserve(t, args(await user(t), { kind: 'session' })))
      ).toBe('ALLOWED')
    }
  })

  it('a daily treasury budget for everyone', async () => {
    const t = convexTest(schema, modules)
    const budget = AMOUNT * BigInt(2)
    for (let i = 0; i < 2; i++) {
      expect(
        await code(reserve(t, args(await user(t), { kind: 'session', budget })))
      ).toBe('ALLOWED')
    }
    expect(
      await code(reserve(t, args(await user(t), { kind: 'session', budget })))
    ).toBe('PRACTICE_BUSY')
    expect((await given(t))?.givenStroops).toBe(budget.toString())
    // The next day has its own budget.
    expect(
      await code(
        reserve(
          t,
          args(await user(t), { kind: 'session', budget, now: NOW + DAY })
        )
      )
    ).toBe('ALLOWED')
  })

  it('a failed grant gives its budget and its day back; a pending one keeps both', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const r = await reserve(t, args(id))
    await t.mutation(internal.practiceStore.fail, {
      grantId: r.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      now: NOW,
    })
    const today = async () =>
      t.run(async (ctx) =>
        (await ctx.db.query('practiceDays').collect()).find(
          (d) => d.day === '2026-11-28'
        )
      )
    expect((await today())?.givenStroops).toBe('0')
    const again = await reserve(t, args(id))
    expect(await code(reserve(t, args(id)))).toBe('PRACTICE_TODAY_USED')
    expect((await today())?.givenStroops).toBe(AMOUNT.toString())
    expect(again.grantId).toBeDefined()
  })

  it('never fails a sent grant, nor a hashed one without force', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const r = await reserve(t, args(id))
    await t.mutation(internal.practiceStore.markSigned, {
      grantId: r.grantId,
      txHash: 'h',
      maxTime: Math.floor(NOW / 1000) + 120,
      now: NOW,
    })
    await t.mutation(internal.practiceStore.fail, {
      grantId: r.grantId,
      error: 'SPONSOR_PENDING',
      now: NOW,
    })
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.status).toBe(
      'pending'
    )
    await finishSeen(t, {
      grantId: r.grantId,
      txHash: 'h',
      now: NOW,
    })
    await t.mutation(internal.practiceStore.fail, {
      grantId: r.grantId,
      error: 'late',
      force: true,
      now: NOW,
    })
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.status).toBe('sent')
  })

  it('records a signed grant once: hash and time bound, only while unsigned', async () => {
    const t = convexTest(schema, modules)
    const r = await reserve(t, args(await user(t), { kind: 'session' }))
    const sign = () =>
      t.mutation(internal.practiceStore.markSigned, {
        grantId: r.grantId,
        txHash: 'h1',
        maxTime: 1_800_000_000,
        now: NOW,
      })
    await sign()
    expect(await code(sign())).toBe('PRACTICE_BAD_STATE')
    expect(await t.run((ctx) => ctx.db.get(r.grantId))).toMatchObject({
      txHash: 'h1',
      maxTime: 1_800_000_000,
    })
  })

  it('lists open grants for the reconciler from any day, with or without a hash', async () => {
    const t = convexTest(schema, modules)
    const old = NOW - 3 * DAY
    const a = await reserve(
      t,
      args(await user(t), { kind: 'session', now: old })
    )
    const b = await reserve(t, args(await user(t), { kind: 'session' }))
    await t.mutation(internal.practiceStore.markSigned, {
      grantId: b.grantId,
      txHash: 'hb',
      maxTime: Math.floor(NOW / 1000) + 120,
      now: NOW,
    })
    const open = await t.query(internal.practiceStore.openGrants, {
      now: NOW + 60_000,
      olderThanMs: 30_000,
    })
    expect(open.map((s) => s.txHash).sort()).toEqual([null, 'hb'].sort())
    expect(open.find((s) => s.grantId === a.grantId)?.kind).toBe('session')
  })
})

describe("the first grant takes the device key only from the passkey's own session", () => {
  const MIN = 60_000
  // Later than any real clock in the test, so each insert keeps its time.
  const T0 = Date.now() + 365 * DAY

  /** A session started at `at`, with the passkey last used at `usedAt`. */
  async function session(
    t: T,
    userId: Id<'users'>,
    at: number,
    usedAt = at
  ): Promise<Id<'authSessions'>> {
    const sessionEnd = Math.max(at, Date.now()) + DAY
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
    try {
      return await t.run(async (ctx) => {
        const id = await ctx.db.insert('authSessions', {
          userId,
          expirationTime: Math.max(sessionEnd, Date.now() + DAY),
        })
        const c = await ctx.db
          .query('passkeyCredentials')
          .filter((q) => q.eq(q.field('userId'), userId))
          .first()
        if (c) await ctx.db.patch(c._id, { lastUsedAt: usedAt })
        await bindFixtureSession(ctx, id)
        return id
      })
    } finally {
      clock.mockRestore()
    }
  }

  const first = (
    t: T,
    userId: Id<'users'>,
    sessionId: Id<'authSessions'> | undefined,
    now: number
  ) =>
    code(
      reserve(t, {
        ...args(userId, { kind: 'session', now, devicePublicKey: device() }),
        sessionId,
      })
    )

  const nothingUsed = async (t: T) => {
    expect(
      await t.run((ctx) => ctx.db.query('practiceGrants').collect())
    ).toEqual([])
    expect(
      await t.run((ctx) => ctx.db.query('practiceDays').collect())
    ).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('rateLimits').collect())).toEqual(
      []
    )
  }

  it('refuses a fresh unbound session before reserving a grant', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const s = await session(t, id, T0)
    await t.run(async (ctx) => {
      const binding = await ctx.db.query('passkeySessionBindings').unique()
      await ctx.db.delete(binding!._id)
    })
    expect(await first(t, id, s, T0 + MIN)).toBe('SIGN_IN_AGAIN')
    await nothingUsed(t)
  })

  it('does not spend the first ask before passkey confirmation', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const s = await passkeySession(t, id, NOW)
    const mark = (sid: Id<'authSessions'>) =>
      pageOf(t, `${id}|${sid}`).mutation(internal.practiceStore.markFirstAsk, {
        passphrase: PASSPHRASE,
        now: NOW,
      })
    await t.run(async (ctx) => {
      const binding = await ctx.db.query('passkeySessionBindings').unique()
      await ctx.db.delete(binding!._id)
    })
    expect(await mark(s)).toBe('no')
    expect(
      await t.run((ctx) => ctx.db.query('practiceFirstAsks').collect())
    ).toEqual([])
    expect(await mark(await passkeySession(t, id, NOW))).toBe('first_deployed')
  })

  it('marks no first ask for another account than the caller, or for none', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const sid = await passkeySession(t, id, NOW)
    const page = pageOf(t, `${id}|${sid}`)
    const args = { passphrase: PASSPHRASE, now: NOW }
    const store = await wholeStore(t)
    for (const [what, forAccount] of notTheCaller('another-reader'))
      expect([
        what,
        await page.mutation(internal.practiceStore.markFirstAsk, {
          ...args,
          forAccount,
        }),
      ]).toEqual([what, 'no'])
    expect(await wholeStore(t)).toEqual(store)
    expect(await page.mutation(internal.practiceStore.markFirstAsk, args)).toBe(
      'first_deployed'
    )
  })

  it('keeps a reserved grant through a binding rollout', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const sessionId = await passkeySession(t, id, NOW)
    const request = {
      ...args(id, { kind: 'session', devicePublicKey: device() }),
      sessionId,
    }
    const { grantId } = await reserve(t, request)
    await t.run(async (ctx) => {
      const binding = await ctx.db.query('passkeySessionBindings').unique()
      await ctx.db.delete(binding!._id)
    })
    expect(await code(reserve(t, request))).toBe('REPLAY_pending')
    await t.mutation(internal.practiceStore.markSigned, {
      grantId,
      txHash: 'first',
      maxTime: Math.floor(NOW / 1000) + 120,
      validUntil: LEDGER + 7 * 17_280,
      now: NOW,
    })
    await finishSeen(t, { grantId, txHash: 'first', keyId: 0, now: NOW })
    expect(
      await t.run((ctx) => ctx.db.query('practiceGrants').unique())
    ).toMatchObject({
      _id: grantId,
      status: 'sent',
    })
  })

  it('records the credential id of the passkey that made the session', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const s = await session(t, id, T0)
    expect(await first(t, id, s, T0 + MIN)).toBe('ALLOWED')
    const [row] = await t.run((ctx) => ctx.db.query('practiceGrants').collect())
    const cred = await t.run((ctx) =>
      ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', id))
        .first()
    )
    expect(row!.credentialId).toBe(cred!.credentialId)
    expect(row!.credentialId).toMatch(/^cred-/)
  })

  it.each([false, true])(
    'checks the binding despite clock order, later assertion %s',
    async (later) => {
      const t = convexTest(schema, modules)
      const id = await user(t)
      const s = await session(t, id, T0, T0 + 1)
      if (later)
        await t.run(async (ctx) => {
          const c = await ctx.db.query('passkeyCredentials').unique()
          await ctx.db.patch(c!._id, { lastUsedAt: T0 + 2 })
        })
      expect(await first(t, id, s, T0 + MIN)).toBe(
        later ? 'SIGN_IN_AGAIN' : 'ALLOWED'
      )
    }
  )

  it('a session up to ten minutes old, started up to two minutes after the passkey step, is taken', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const s = await session(t, id, T0 + 2 * MIN, T0)
    expect(await first(t, id, s, T0 + 12 * MIN)).toBe('ALLOWED')
  })

  it.each([
    ['no session', 'none' as const, 0, 0, 1],
    ['a session older than ten minutes', 'own' as const, 0, 0, 10 * 60_000 + 1],
    [
      'a session started more than two minutes after the passkey step',
      'own' as const,
      2 * 60_000 + 1,
      0,
      3 * 60_000,
    ],
    [
      'a binding outside the two-minute link window in the other direction',
      'own' as const,
      0,
      2 * MIN + 1,
      3 * MIN,
    ],
    ["another user's session", 'other' as const, 0, 0, 60_000],
  ])(
    '%s: SIGN_IN_AGAIN, and nothing is reserved or counted',
    async (_name, whose, startAfterUse, usedLater, age) => {
      const t = convexTest(schema, modules)
      const id = await user(t)
      const other = await user(t)
      const at = T0 + startAfterUse
      const s =
        whose === 'none'
          ? undefined
          : await session(t, whose === 'own' ? id : other, at, T0 + usedLater)
      if (whose === 'other') await session(t, id, at + 1, T0)
      expect(await first(t, id, s, at + age)).toBe('SIGN_IN_AGAIN')
      await nothingUsed(t)
    }
  )

  it('a passkey for another address or another network does not count: PRACTICE_NOT_PASSKEY', async () => {
    for (const change of ['address', 'network'] as const) {
      const t = convexTest(schema, modules)
      const id = await user(t)
      const s = await session(t, id, T0)
      await t.run(async (ctx) => {
        const c = (await ctx.db
          .query('passkeyCredentials')
          .withIndex('by_user', (q) => q.eq('userId', id))
          .first())!
        await ctx.db.patch(c._id, {
          account: {
            ...c.account!,
            ...(change === 'address'
              ? {
                  contractId: StrKey.encodeContract(
                    Buffer.from(hash('elsewhere'), 'hex')
                  ),
                }
              : { network: 'Public Global Stellar Network ; September 2015' }),
          },
        })
      })
      expect(await first(t, id, s, T0 + MIN)).toBe('PRACTICE_NOT_PASSKEY')
      await nothingUsed(t)
    }
  })

  it.each([
    ['a password as well (an added passkey)', 'password' as const],
    ['no sign-in account row at all', 'none' as const],
  ])(
    'an account that does not sign in with its passkey only, %s: PRACTICE_NOT_PASSKEY inside the window',
    async (_name, how) => {
      const t = convexTest(schema, modules)
      const id = await user(t)
      await t.run(async (ctx) => {
        if (how === 'password') {
          await ctx.db.insert('authAccounts', {
            userId: id,
            provider: 'password',
            providerAccountId: 'someone@example.test',
          })
        } else {
          for (const a of await ctx.db
            .query('authAccounts')
            .filter((q) => q.eq(q.field('userId'), id))
            .collect()) {
            await ctx.db.delete(a._id)
          }
        }
      })
      const s = await session(t, id, T0)
      expect(await first(t, id, s, T0 + MIN)).toBe('PRACTICE_NOT_PASSKEY')
      await nothingUsed(t)
    }
  )

  it('a passkey-only account inside the window: the first grant once, then PRACTICE_ALREADY_STARTED', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const s = await session(t, id, T0)
    expect(await first(t, id, s, T0 + MIN)).toBe('ALLOWED')
    expect(await first(t, id, s, T0 + 2 * MIN)).toBe('PRACTICE_ALREADY_STARTED')
  })

  it('a gift after the first grant needs no fresh session', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const s = await session(t, id, T0)
    const r = await reserve(t, {
      ...args(id, { kind: 'session', now: T0, devicePublicKey: device() }),
      sessionId: s,
    })
    await finishSeen(t, {
      grantId: r.grantId,
      txHash: 'c'.repeat(64),
      keyId: 0,
      ledger: LEDGER,
      now: T0,
    })
    const later = T0 + 2 * DAY
    expect(
      await code(
        reserve(
          t,
          args(id, { kind: 'gift', now: later, devicePublicKey: device() })
        )
      )
    ).toBe('ALLOWED')
  })
})

describe('a daily grant whose tokens are already there sends nothing', () => {
  it('closes as sent with nothing to index: no never-indexed alert, and its cents count', async () => {
    const t = convexTest(schema, modules)
    // The gift's tokens cover far more than the cents.
    const id = await started(t)
    await t.run(async (ctx) => {
      const acct = (await ctx.db.query('tabAccounts').first())!
      const ten = (AMOUNT * BigInt(10)).toString()
      await ctx.db.patch(acct._id, { gift: ten, confirmedBalance: ten })
    })
    const r = await reserve(t, args(id))
    expect(r.amount).toBe('0')
    expect(r.raiseKeyId).toBe(0)
    expect(await t.run((ctx) => ctx.db.get(r.grantId))).toMatchObject({
      status: 'sent',
      indexedAt: NOW,
    })
    // A late finish from an old action cannot credit it twice.
    await t.mutation(internal.practiceStore.finish, {
      grantId: r.grantId,
      noSend: true,
      keyId: 0,
      now: NOW,
    })
    const row = await t.run((ctx) => ctx.db.get(r.grantId))
    expect(row).toMatchObject({ status: 'sent', indexedAt: NOW })
    expect(row?.txHash).toBeUndefined()
    const later = await t.query(internal.practiceStore.alertState, {
      now: NOW + DAY,
    })
    expect(later.unindexed).toBe(0)
    const cents = await t.run((ctx) =>
      ctx.db
        .query('practiceCents')
        .filter((q) => q.eq(q.field('userId'), id))
        .unique()
    )
    expect(cents?.grantedCents).toBe(1000)
  })

  it('counts no tokens, and raises no key, of an account in another balance contract', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    await t.run(async (ctx) => {
      const acct = (await ctx.db.query('tabAccounts').first())!
      const ten = (AMOUNT * BigInt(10)).toString()
      await ctx.db.patch(acct._id, {
        tabContractId: StrKey.encodeContract(Buffer.alloc(32, 8)),
        gift: ten,
        confirmedBalance: ten,
      })
    })
    const fresh = { devicePublicKey: device() }
    expect(await code(reserve(t, args(id, { kind: 'key', ...fresh })))).toBe(
      'PRACTICE_NO_GIFT'
    )
    const r = await reserve(t, args(id, fresh))
    // The whole value of 1,000 cents, with a new key: no live one is there.
    expect(r.amount).toBe((AMOUNT * BigInt(2)).toString())
    expect(r.raiseKeyId).toBeNull()
  })

  it('a top-up below the minimum grant sends nothing; at the minimum it sends', async () => {
    // At margin 0 the target is the value of 1,000 cents: twice one gift.
    for (const [short, sends] of [
      [BigInt(9_999_999), false],
      [BigInt(10_000_000), true],
    ] as const) {
      const t = convexTest(schema, modules)
      const id = await started(t)
      await t.run(async (ctx) => {
        const acct = (await ctx.db.query('tabAccounts').first())!
        const pot = (AMOUNT * BigInt(2) - short).toString()
        await ctx.db.patch(acct._id, { gift: pot, confirmedBalance: pot })
      })
      const r = await reserve(t, args(id))
      expect(r.amount).toBe(sends ? short.toString() : '0')
    }
  })

  it('a grant that sends money cannot be closed as sent without a transaction', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const r = await reserve(t, args(id))
    expect(BigInt(r.amount)).toBeGreaterThan(BigInt(0))
    expect(
      await code(
        t.mutation(internal.practiceStore.finish, {
          grantId: r.grantId,
          noSend: true,
          now: NOW,
        })
      )
    ).toBe('PRACTICE_BAD_STATE')
    expect(
      await code(
        t.mutation(internal.practiceStore.finish, {
          grantId: r.grantId,
          now: NOW,
        })
      )
    ).toBe('PRACTICE_BAD_STATE')
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.status).toBe(
      'pending'
    )
  })
})

describe('a top-up waits for the index, and every grant that landed counts its cents', () => {
  const HOUR = 3_600_000
  const lateToday = NOW + 11 * HOUR + 59 * 60_000
  const earlyTomorrow = NOW + 12 * HOUR + 60_000
  const centsOf = (t: T, id: Id<'users'>) =>
    t.run(
      async (ctx) =>
        (
          await ctx.db
            .query('practiceCents')
            .filter((q) => q.eq(q.field('userId'), id))
            .unique()
        )?.grantedCents ?? 0
    )
  const days = (t: T) => t.run((ctx) => ctx.db.query('practiceDays').collect())

  for (const finished of [true, false]) {
    it(`a grant at 23:59 ${finished ? 'sent' : 'still pending'} and not indexed: one at 00:01 is PRACTICE_INDEX_WAITING and holds nothing; once seen, it goes`, async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      const late = await reserve(t, args(id, { now: lateToday }))
      if (finished) {
        await t.mutation(internal.practiceStore.finish, {
          grantId: late.grantId,
          txHash: 'late',
          keyId: 0,
          now: lateToday,
        })
      }
      const before = await days(t)
      const rows = (
        await t.run((ctx) => ctx.db.query('practiceGrants').collect())
      ).length
      expect(
        await outcome(reserve(t, args(id, { now: earlyTomorrow })))
      ).toEqual({
        code: 'PRACTICE_INDEX_WAITING',
        message:
          'Waiting for Stellar testnet to confirm your last practice money.',
      })
      expect(await days(t)).toEqual(before)
      expect(
        (await t.run((ctx) => ctx.db.query('practiceGrants').collect())).length
      ).toBe(rows)
      await seenAll(t)
      expect(await code(reserve(t, args(id, { now: earlyTomorrow })))).toBe(
        'ALLOWED'
      )
    })
  }

  it('an acknowledged, never-indexed grant stops blocking and counts as landed: the next top-up sends one gift, not two', async () => {
    const t = convexTest(schema, modules)
    // The first grant (one gift, at margin 0) is seen; the mirror holds it.
    const id = await started(t)
    const g1 = await reserve(t, args(id, { now: lateToday }))
    // The cents left (500) plus the gift (500), less the mirror's one gift.
    expect(g1.amount).toBe(AMOUNT.toString())
    await t.mutation(internal.practiceStore.finish, {
      grantId: g1.grantId,
      txHash: 'never-seen',
      keyId: 0,
      now: lateToday,
    })
    await t.mutation(internal.practiceStore.acknowledgeAlerts, {
      txHashes: ['never-seen'],
      note: 'looked into',
    })
    // The mirror never shows g1's tokens. The target is 1,000 cents left
    // plus 500: three gifts. Counting g1 as landed, one gift is missing.
    const g2 = await reserve(t, args(id, { now: earlyTomorrow }))
    expect(g2.amount).toBe(AMOUNT.toString())
  })

  it('an acknowledged grant indexed later counts once: the next top-up still sends one gift', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const g1 = await reserve(t, args(id, { now: lateToday }))
    await t.mutation(internal.practiceStore.finish, {
      grantId: g1.grantId,
      txHash: 'late-seen',
      keyId: 0,
      now: lateToday,
    })
    await t.mutation(internal.practiceStore.acknowledgeAlerts, {
      txHashes: ['late-seen'],
      note: 'looked into',
    })
    // Its event arrives after all: the index marks it and the mirror holds
    // its tokens, so it must not be counted a second time.
    await t.run(async (ctx) => {
      await ctx.db.patch(g1.grantId, { indexedAt: lateToday })
      const acct = (await ctx.db.query('tabAccounts').first())!
      const two = (AMOUNT * BigInt(2)).toString()
      await ctx.db.patch(acct._id, { gift: two, confirmedBalance: two })
    })
    const g2 = await reserve(t, args(id, { now: earlyTomorrow }))
    expect(g2.amount).toBe(AMOUNT.toString())
  })

  describe('an operator closes a grant stuck pending past its time bound', () => {
    const BOUND = Math.floor(NOW / 1000)
    const MARGIN = 600
    /** A grant signed with time bound `BOUND`, never resolved. */
    async function stuck(t: T, id: Id<'users'>, txHash = 'stuck') {
      const g = await reserve(t, args(id, { now: lateToday }))
      await t.mutation(internal.practiceStore.markSigned, {
        grantId: g.grantId,
        txHash,
        maxTime: BOUND,
        now: lateToday,
      })
      return g
    }
    /** The current epoch's index cursor, its last ledger closed at `closeTime`. */
    async function indexAt(t: T, closeTime: number, chainEpoch?: string) {
      await t.run(async (ctx) => {
        const epoch = chainEpoch ?? readChainEnv().chainEpoch
        for (const c of await ctx.db.query('chainCursor').collect()) {
          if (c.chainEpoch === epoch) await ctx.db.delete(c._id)
        }
        await ctx.db.insert('chainCursor', {
          network: 'TESTNET',
          chainEpoch: epoch,
          lastLedger: LEDGER,
          lastLedgerCloseTime: closeTime,
          latestLedger: LEDGER,
          oldestLedger: 1,
          lagLedgers: 0,
          status: 'OK',
          updatedAt: NOW,
        })
      })
    }
    const close = (t: T, txHash = 'stuck', note = 'history moved on') =>
      t.mutation(internal.practiceStore.closeStuckGrant, { txHash, note })
    const dayOf = async (t: T) =>
      (await t.run((ctx) => ctx.db.query('practiceDays').collect())).find(
        (d) => d.day === new Date(lateToday).toISOString().slice(0, 10)
      )?.givenStroops

    it('closes only once the index is more than ten minutes past the bound, by its ledger clock', async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      await stuck(t, id)
      // No cursor for this epoch, or only another epoch's: refused.
      expect(await code(close(t))).toBe('PRACTICE_BAD_STATE')
      await indexAt(t, BOUND + 10 * MARGIN, 'an-older-epoch')
      expect(await code(close(t))).toBe('PRACTICE_BAD_STATE')
      // At the margin exactly: refused; one second past: closed.
      await indexAt(t, BOUND + MARGIN)
      expect(await code(close(t))).toBe('PRACTICE_BAD_STATE')
      await indexAt(t, BOUND + MARGIN + 1)
      expect(await close(t)).toEqual({ closed: true })
    })

    it('counts as landed everywhere: nothing goes back, the wait ends, and the next top-up counts its tokens', async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      const g = await stuck(t, id)
      await indexAt(t, BOUND + MARGIN + 1)
      expect(await dayOf(t)).toBe(AMOUNT.toString())
      expect(await code(reserve(t, args(id, { now: earlyTomorrow })))).toBe(
        'PRACTICE_INDEX_WAITING'
      )
      const lines: string[] = []
      const spy = vi.spyOn(console, 'log').mockImplementation((...a) => {
        lines.push(a.map(String).join(' '))
      })
      try {
        expect(await close(t)).toEqual({ closed: true })
      } finally {
        spy.mockRestore()
      }
      expect(lines).toEqual([
        JSON.stringify({
          code: 'PRACTICE_GRANT_CLOSED_UNKNOWN',
          txHash: 'stuck',
        }),
      ])
      expect(await t.run((ctx) => ctx.db.get(g.grantId))).toMatchObject({
        status: 'failed',
        error: 'PRACTICE_CLOSED_UNKNOWN',
        alertNote: 'history moved on',
      })
      // Nothing given back: the day's budget still counts it.
      expect(await dayOf(t)).toBe(AMOUNT.toString())
      expect(await code(close(t))).toBe('PRACTICE_BAD_STATE')
      // The wait is over; its tokens count as landed: the cents left (500,
      // its own were never confirmed) plus the gift need two gifts, and the
      // mirror's one plus this one cover them, so nothing is sent.
      const next = await reserve(t, args(id, { now: earlyTomorrow }))
      expect(next.amount).toBe('0')
    })

    it("stays in the reader's caps: a cap that the closed grant fills refuses the next one", async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      await stuck(t, id)
      await indexAt(t, BOUND + MARGIN + 1)
      await close(t)
      // The gift spent, so the next top-up needs one gift; the first grant
      // and the closed one already fill a total of two.
      await t.run(async (ctx) => {
        const acct = (await ctx.db.query('tabAccounts').first())!
        await ctx.db.patch(acct._id, { gift: '0' })
      })
      expect(
        await code(
          reserve(
            t,
            args(id, {
              now: earlyTomorrow,
              readerTotal: AMOUNT * BigInt(2),
            })
          )
        )
      ).toBe('PRACTICE_CAP_REACHED')
    })

    // Gifts of AMOUNT at margin 0, the next top-up at a 20% margin. With the
    // closed grant counted by user, the sizing also counts its tokens: the
    // top-up is 0.4 gifts, and 1 + 1 + 0.4 passes a total of 2.2. With it
    // only under another user, the top-up is 1.4 gifts: 1 + 1 + 1.4 passes
    // 2.5, while 1 + 1.4 without it would fit.
    it.each([
      ['as it is', 'none' as const, 22],
      ['counted only by user (its address is another)', 'address' as const, 22],
      ['counted only by address (its user is another)', 'user' as const, 25],
    ])(
      "stays in one reader's caps, %s: the next top-up with a 20%% margin is refused",
      async (_name, move, tenths) => {
        const t = convexTest(schema, modules)
        const id = await started(t)
        const readerTotal = (AMOUNT * BigInt(tenths)) / BigInt(10)
        const g = await reserve(t, args(id, { now: lateToday, readerTotal }))
        await t.mutation(internal.practiceStore.markSigned, {
          grantId: g.grantId,
          txHash: 'capped',
          maxTime: BOUND,
          now: lateToday,
        })
        await indexAt(t, BOUND + MARGIN + 1)
        expect(await close(t, 'capped')).toEqual({ closed: true })
        if (move === 'address') {
          await t.run((ctx) =>
            ctx.db.patch(g.grantId, {
              reader: StrKey.encodeContract(Buffer.alloc(32, 99)),
            })
          )
        }
        if (move === 'user') {
          const other = await user(t)
          await t.run((ctx) => ctx.db.patch(g.grantId, { userId: other }))
        }
        expect(
          await code(
            reserve(
              t,
              args(id, { now: earlyTomorrow, readerTotal, marginPct: 20 })
            )
          )
        ).toBe('PRACTICE_CAP_REACHED')
      }
    )

    it('if its event comes later, only its cents are added: the budget does not count it twice', async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      const g = await stuck(t, id)
      await indexAt(t, BOUND + MARGIN + 1)
      await close(t)
      const cents = async () =>
        (await t.run((ctx) =>
          ctx.db
            .query('practiceCents')
            .filter((q) => q.eq(q.field('userId'), id))
            .unique()
        ))!.grantedCents
      const before = await cents()
      await t.run((ctx) =>
        matchPracticeGrant(ctx, {
          event: 'gift_granted',
          eventId: 'e-stuck',
          txHash: 'stuck',
          ledger: LEDGER,
          funder: Keypair.random().publicKey(),
          reader: g.reader,
          amount: BigInt(g.amount),
          now: NOW,
        })
      )
      expect((await t.run((ctx) => ctx.db.get(g.grantId)))?.status).toBe('sent')
      expect(await dayOf(t)).toBe(AMOUNT.toString())
      expect(await cents()).toBe(before + 500)
    })

    it('closes a stuck first grant; its reader may try the first grant again, and is not started until then', async () => {
      const t = convexTest(schema, modules)
      await cursor(t)
      const id = await user(t)
      const first = await reserve(
        t,
        args(id, { kind: 'session', now: lateToday, devicePublicKey: device() })
      )
      await t.mutation(internal.practiceStore.markSigned, {
        grantId: first.grantId,
        txHash: 'first-stuck',
        maxTime: BOUND,
        now: lateToday,
      })
      await indexAt(t, BOUND + MARGIN + 1)
      expect(await close(t, 'first-stuck')).toEqual({ closed: true })
      // Not started: no daily grant yet.
      expect(await code(reserve(t, args(id, { now: earlyTomorrow })))).toBe(
        'PRACTICE_NOT_STARTED'
      )
      // A first grant again goes to the Tab, which decides.
      expect(
        await code(
          reserve(
            t,
            args(id, {
              kind: 'session',
              now: earlyTomorrow,
              devicePublicKey: device(),
            })
          )
        )
      ).toBe('ALLOWED')
    })

    it('the retry of a first grant at a reader total of one gift goes: the closed one stays out of the caps, but in the totals', async () => {
      const t = convexTest(schema, modules)
      await cursor(t)
      const id = await user(t)
      const oneGift = {
        readerTotal: AMOUNT,
        readerDaily: AMOUNT,
      }
      const first = await reserve(
        t,
        args(id, {
          kind: 'session',
          now: lateToday,
          devicePublicKey: device(),
          ...oneGift,
        })
      )
      await t.mutation(internal.practiceStore.markSigned, {
        grantId: first.grantId,
        txHash: 'first-one-gift',
        maxTime: BOUND,
        now: lateToday,
      })
      await indexAt(t, BOUND + MARGIN + 1)
      await close(t, 'first-one-gift')
      expect(
        await code(
          reserve(
            t,
            args(id, {
              kind: 'session',
              now: earlyTomorrow,
              devicePublicKey: device(),
              ...oneGift,
            })
          )
        )
      ).toBe('ALLOWED')
      // The totals still count both.
      const total = await t.run(
        async (ctx) =>
          (await ctx.db.query('practiceTotals').first())!.givenStroops
      )
      expect(BigInt(total)).toBe(AMOUNT * BigInt(2))
    })

    it('a closed first grant reopened by its late event blocks a new first grant', async () => {
      const t = convexTest(schema, modules)
      await cursor(t)
      const id = await user(t)
      const first = await reserve(
        t,
        args(id, { kind: 'session', now: lateToday, devicePublicKey: device() })
      )
      await t.mutation(internal.practiceStore.markSigned, {
        grantId: first.grantId,
        txHash: 'first-late',
        maxTime: BOUND,
        now: lateToday,
      })
      await indexAt(t, BOUND + MARGIN + 1)
      await close(t, 'first-late')
      await t.run((ctx) =>
        matchPracticeGrant(ctx, {
          event: 'session_granted',
          eventId: 'e-first-late',
          txHash: 'first-late',
          ledger: LEDGER,
          funder: Keypair.random().publicKey(),
          reader: first.reader,
          amount: BigInt(first.amount),
          keyId: 0,
          now: NOW,
        })
      )
      expect((await t.run((ctx) => ctx.db.get(first.grantId)))?.status).toBe(
        'sent'
      )
      // The late landing raised its alert; an operator looks and closes it.
      await t.mutation(internal.practiceStore.acknowledgeAlerts, {
        eventIds: ['e-first-late'],
        note: 'landed after the close',
      })
      expect(
        await code(
          reserve(
            t,
            args(id, {
              kind: 'session',
              now: earlyTomorrow,
              devicePublicKey: device(),
            })
          )
        )
      ).toBe('PRACTICE_ALREADY_STARTED')
    })

    it('once its start is proven, the reader is started: a daily grant goes, and no first grant again', async () => {
      const t = convexTest(schema, modules)
      await cursor(t)
      const id = await user(t)
      const first = await reserve(
        t,
        args(id, { kind: 'session', now: lateToday, devicePublicKey: device() })
      )
      await t.mutation(internal.practiceStore.markSigned, {
        grantId: first.grantId,
        txHash: 'first-landed',
        maxTime: BOUND,
        now: lateToday,
      })
      await indexAt(t, BOUND + MARGIN + 1)
      await close(t, 'first-landed')
      expect(
        await t.mutation(internal.practiceStore.recordStartProven, {
          userId: id,
          now: NOW,
        })
      ).toBe(true)
      // A second call finds nothing more to prove.
      expect(
        await t.mutation(internal.practiceStore.recordStartProven, {
          userId: id,
          now: NOW,
        })
      ).toBe(false)
      expect(
        await code(
          reserve(
            t,
            args(id, {
              kind: 'session',
              now: earlyTomorrow,
              devicePublicKey: device(),
            })
          )
        )
      ).toBe('PRACTICE_ALREADY_STARTED')
      expect(
        await code(
          reserve(
            t,
            args(id, { now: earlyTomorrow, devicePublicKey: device() })
          )
        )
      ).toBe('ALLOWED')
    })

    it('refuses a seen grant, a grant with no time bound, a sent grant, an unknown hash and an empty note', async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      await indexAt(t, BOUND + 100 * MARGIN)
      const g = await stuck(t, id)
      await t.run((ctx) => ctx.db.patch(g.grantId, { indexedAt: NOW }))
      expect(await code(close(t))).toBe('PRACTICE_BAD_STATE')
      await t.run((ctx) =>
        ctx.db.patch(g.grantId, { indexedAt: undefined, maxTime: 0 })
      )
      expect(await code(close(t))).toBe('PRACTICE_BAD_STATE')
      await t.run((ctx) => ctx.db.patch(g.grantId, { maxTime: BOUND }))
      expect(await code(close(t, 'first'))).toBe('PRACTICE_BAD_STATE')
      expect(await code(close(t, 'no-such-hash'))).toBe('PRACTICE_BAD_STATE')
      expect(await code(close(t, 'stuck', '  '))).toBe('PRACTICE_INVALID')
      expect((await t.run((ctx) => ctx.db.get(g.grantId)))?.status).toBe(
        'pending'
      )
    })

    it('is internal: no reader can call it', async () => {
      const store = await import('../../convex/practiceStore')
      expect(
        (store.closeStuckGrant as unknown as { isInternal: boolean }).isInternal
      ).toBe(true)
    })
  })

  it('a grant failed after its event was seen closes as sent and counts its cents', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const before = await centsOf(t, id)
    const r = await reserve(t, args(id))
    await t.run((ctx) => ctx.db.patch(r.grantId, { indexedAt: NOW }))
    await t.mutation(internal.practiceStore.fail, {
      grantId: r.grantId,
      error: 'SPONSOR_TX_FAILED',
      force: true,
      now: NOW,
    })
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.status).toBe('sent')
    expect(await centsOf(t, id)).toBe(before + 500)
  })

  it('a grant closed as failed whose event then arrives is sent again and counts its cents', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const before = await centsOf(t, id)
    const r = await reserve(t, args(id))
    await t.mutation(internal.practiceStore.fail, {
      grantId: r.grantId,
      error: 'PRACTICE_NOT_LANDED',
      force: true,
      now: NOW,
    })
    await t.run((ctx) => ctx.db.patch(r.grantId, { txHash: 'h-landed' }))
    await t.run((ctx) =>
      matchPracticeGrant(ctx, {
        event: 'gift_granted',
        eventId: 'e-landed',
        txHash: 'h-landed',
        ledger: LEDGER,
        funder: Keypair.random().publicKey(),
        reader: r.reader,
        amount: BigInt(r.amount),
        now: NOW,
      })
    )
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.status).toBe('sent')
    expect(await centsOf(t, id)).toBe(before + 500)
  })

  it('a no-send close is refused on a grant with a hash, with a new device key, or with no key id', async () => {
    for (const patch of [
      { txHash: 'x' },
      { devicePublicKey: 'ab'.repeat(32) },
      { keyId: undefined },
    ]) {
      const t = convexTest(schema, modules)
      const id = await started(t)
      await t.run(async (ctx) => {
        const acct = (await ctx.db.query('tabAccounts').first())!
        const ten = (AMOUNT * BigInt(10)).toString()
        await ctx.db.patch(acct._id, { gift: ten, confirmedBalance: ten })
      })
      const r = await reserve(t, args(id))
      expect(r.amount).toBe('0')
      // A pending no-send row left by the previous two-step path.
      await t.run((ctx) =>
        ctx.db.patch(r.grantId, {
          status: 'pending',
          indexedAt: undefined,
          ...patch,
        })
      )
      expect(
        await code(
          t.mutation(internal.practiceStore.finish, {
            grantId: r.grantId,
            noSend: true,
            keyId: 0,
            now: NOW,
          })
        )
      ).toBe('PRACTICE_BAD_STATE')
      expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.status).toBe(
        'pending'
      )
    }
  })

  it("the index wait reads the current epoch's cursor, never another epoch's", async () => {
    const t = convexTest(schema, modules)
    const cursorAt = (chainEpoch: string, lastLedger: number) =>
      t.run((ctx) =>
        ctx.db.insert('chainCursor', {
          network: 'TESTNET',
          chainEpoch,
          lastLedger,
          lastLedgerCloseTime: Math.floor(NOW / 1000),
          latestLedger: lastLedger,
          oldestLedger: 1,
          lagLedgers: 0,
          status: 'OK',
          updatedAt: NOW,
        })
      )
    await cursorAt('an-older-epoch', LEDGER + 1000)
    await cursorAt(EPOCH, LEDGER)
    const through = (ledger: number) =>
      t.query(internal.practiceStore.indexedThrough, {
        ledger,
        chainEpoch: EPOCH,
      })
    expect(await through(LEDGER)).toBe(true)
    expect(await through(LEDGER + 1)).toBe(false)
  })
})

describe('a gift raises the granted key', () => {
  it('raises a live granted key', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const r = await reserve(t, args(id))
    expect(r.raiseKeyId).toBe(0)
    expect(r.newKey).toBe(false)
  })

  it("with no live granted key (revoked, ending, or the reader's own), it needs a device key and makes a new granted key", async () => {
    const t = convexTest(schema, modules)
    for (const key of [
      { revoked: true },
      { validUntilLedger: LEDGER + 30 },
      { granted: false },
    ]) {
      const id = await started(t, key)
      expect(await code(reserve(t, args(id)))).toBe('PRACTICE_KEY_NEEDED')
      const r = await reserve(t, args(id, { devicePublicKey: device() }))
      expect(r.raiseKeyId).toBeNull()
      expect(r.newKey).toBe(true)
    }
  })
})

describe("a new device key needs the passkey's new session; a raise and a proven renewal do not", () => {
  const MIN = 60_000
  const none = { sessionId: undefined }
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  // Later than any real clock in the test, so the session keeps its time.
  const LATER = Date.now() + 365 * DAY
  /** The call at `LATER` from a session 11 minutes old, right after a passkey use. */
  async function stale<A extends { now: number }>(t: T, id: Id<'users'>, a: A) {
    return {
      ...a,
      now: LATER,
      sessionId: await passkeySession(t, id, LATER - 11 * MIN),
    }
  }
  const rows = (t: T) =>
    t.run((ctx) => ctx.db.query('practiceGrants').collect())
  const credentialOf = (t: T, id: Id<'users'>) =>
    t.run(
      async (ctx) =>
        (await ctx.db
          .query('passkeyCredentials')
          .filter((q) => q.eq(q.field('userId'), id))
          .first())!.credentialId
    )

  it('a gift with a new key (no live key): SIGN_IN_AGAIN with no fresh proof or an old one, nothing counted; a new one passes and is recorded', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t, { revoked: true })
    const before = (await rows(t)).length
    const gift = args(id, { devicePublicKey: device() })
    expect(await code(reserve(t, { ...gift, ...none }))).toBe('SIGN_IN_AGAIN')
    expect(await code(reserve(t, await stale(t, id, gift)))).toBe(
      'SIGN_IN_AGAIN'
    )
    expect(await rows(t)).toHaveLength(before)
    const r = await reserve(t, gift)
    expect(r.newKey).toBe(true)
    const row = await t.run((ctx) => ctx.db.get(r.grantId))
    expect(row!.credentialId).toBe(await credentialOf(t, id))
  })

  it.each(['gift', 'key'] as const)(
    'refuses a fresh unbound session for a new %s device key',
    async (kind) => {
      const t = convexTest(schema, modules)
      const id = await started(t, { revoked: true })
      const sessionId = await passkeySession(t, id, NOW)
      const before = await rows(t)
      await t.run(async (ctx) => {
        const binding = await ctx.db
          .query('passkeySessionBindings')
          .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
          .unique()
        await ctx.db.delete(binding!._id)
      })
      const request = args(id, { kind, devicePublicKey: device() })
      expect(await code(reserve(t, { ...request, sessionId }))).toBe(
        'SIGN_IN_AGAIN'
      )
      expect(await rows(t)).toEqual(before)
      expect((await reserve(t, request)).newKey).toBe(true)
    }
  )

  it('a gift that raises a live key needs no fresh passkey, and records no credential', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const r = await reserve(t, { ...args(id), ...none })
    expect(r.raiseKeyId).toBe(0)
    const row = await t.run((ctx) => ctx.db.get(r.grantId))
    expect(row!.credentialId).toBeUndefined()
  })

  it('a key for a new phone: SIGN_IN_AGAIN with no fresh proof or an old one; a new one passes and is recorded', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const key = args(id, { kind: 'key', devicePublicKey: device() })
    expect(await code(reserve(t, { ...key, ...none }))).toBe('SIGN_IN_AGAIN')
    expect(await code(reserve(t, await stale(t, id, key)))).toBe(
      'SIGN_IN_AGAIN'
    )
    const r = await reserve(t, key)
    const row = await t.run((ctx) => ctx.db.get(r.grantId))
    expect(row!.credentialId).toBe(await credentialOf(t, id))
  })

  it('a key for a new phone on an account with a password as well: PRACTICE_NOT_PASSKEY', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    await t.run((ctx) =>
      ctx.db.insert('authAccounts', {
        userId: id,
        provider: 'password',
        providerAccountId: 'someone@example.test',
      })
    )
    expect(
      await code(
        reserve(t, args(id, { kind: 'key', devicePublicKey: device() }))
      )
    ).toBe('PRACTICE_NOT_PASSKEY')
  })

  it('a proven renewal needs no fresh passkey; a proof of a key that is not ending is a new phone and needs one', async () => {
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
    const t = convexTest(schema, modules)
    const old = Keypair.random()
    const ending = await started(t, {
      validUntilLedger: LEDGER + 30,
      publicKey: Buffer.from(old.rawPublicKey()).toString('hex'),
    })
    const proofFor = async (id: Id<'users'>, signer: Keypair, d: string) => {
      const { nonce } = await (
        await signedInFixture(t, id)
      ).mutation(api.practiceStore.renewalChallenge, {})
      const reader = await t.run(
        async (ctx) => (await ctx.db.get(id))!.stellarAddress!
      )
      const message = renewalMessage({
        passphrase: PASSPHRASE,
        reader,
        replaces: 0,
        newKey: d,
        nonce,
      })
      return {
        replaces: 0,
        nonce,
        signature: Buffer.from(signer.sign(Buffer.from(message))).toString(
          'hex'
        ),
      }
    }
    const d = device()
    const r = await reserve(t, {
      ...args(ending, { kind: 'key', devicePublicKey: d }),
      renewal: await proofFor(ending, old, d),
      ...none,
    })
    const row = await t.run((ctx) => ctx.db.get(r.grantId))
    expect(row!.replaces).toBe(0)
    expect(row!.credentialId).toBeUndefined()

    const old2 = Keypair.random()
    const live = await started(t, {
      publicKey: Buffer.from(old2.rawPublicKey()).toString('hex'),
    })
    const d2 = device()
    expect(
      await code(
        reserve(t, {
          ...args(live, { kind: 'key', devicePublicKey: d2 }),
          renewal: await proofFor(live, old2, d2),
          ...none,
        })
      )
    ).toBe('SIGN_IN_AGAIN')
  })
})

describe('a new granted key for an unspent gift', () => {
  it('only after the first grant, only with an unspent gift, and moves no money', async () => {
    const t = convexTest(schema, modules)
    const fresh = await user(t)
    expect(
      await code(
        reserve(t, args(fresh, { kind: 'key', devicePublicKey: device() }))
      )
    ).toBe('PRACTICE_NOT_STARTED')
    const spent = await started(t, { gift: BigInt(0) })
    expect(
      await code(
        reserve(t, args(spent, { kind: 'key', devicePublicKey: device() }))
      )
    ).toBe('PRACTICE_NO_GIFT')
    const id = await started(t)
    const before = (await given(t))?.givenStroops
    const r = await reserve(
      t,
      args(id, { kind: 'key', devicePublicKey: device() })
    )
    expect(r.newKey).toBe(true)
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.amount).toBe('0')
    expect((await given(t))?.givenStroops).toBe(before)
    // A key grant does not use the day's money grant.
    expect(await code(reserve(t, args(id)))).toBe('ALLOWED')
  })

  it('waits while a later gift is on its way: its cap would miss that gift', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const gift = await reserve(t, args(id))
    expect(BigInt(gift.amount)).toBeGreaterThan(BigInt(0))
    const d = device()
    const key = () =>
      code(reserve(t, args(id, { kind: 'key', devicePublicKey: d })))
    expect(await key()).toBe('PRACTICE_INDEX_WAITING')
    // Even when the last of the older gift is spent meanwhile.
    const pot = (value: string) =>
      t.run(async (ctx) => {
        const account = (await ctx.db.query('tabAccounts').first())!
        await ctx.db.patch(account._id, { gift: value })
      })
    await pot('0')
    expect(await key()).toBe('PRACTICE_INDEX_WAITING')
    await t.mutation(internal.practiceStore.finish, {
      grantId: gift.grantId,
      txHash: 'second',
      keyId: 0,
      now: NOW,
    })
    expect(await key()).toBe('PRACTICE_INDEX_WAITING')
    await seenAll(t)
    await pot(gift.amount)
    // The same device key goes on: nothing was held for it.
    expect(await key()).toBe('ALLOWED')
  })

  it('goes on when the later gift failed, or sent nothing', async () => {
    const t = convexTest(schema, modules)
    const failed = await started(t)
    const gift = await reserve(t, args(failed))
    await t.mutation(internal.practiceStore.fail, {
      grantId: gift.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      now: NOW,
    })
    const covered = await started(t)
    await t.run(async (ctx) => {
      const account = (await ctx.db
        .query('tabAccounts')
        .filter((q) => q.eq(q.field('userId'), covered))
        .unique())!
      const ten = (AMOUNT * BigInt(10)).toString()
      await ctx.db.patch(account._id, { gift: ten, confirmedBalance: ten })
    })
    expect((await reserve(t, args(covered))).amount).toBe('0')
    for (const id of [failed, covered])
      expect(
        await code(
          reserve(t, args(id, { kind: 'key', devicePublicKey: device() }))
        )
      ).toBe('ALLOWED')
  })

  it('one granted key per device key, ever, and at most two new keys a day', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const d = device()
    await reserve(t, args(id, { kind: 'key', devicePublicKey: d }))
    // The same call again answers its own grant; the key for another grant
    // is refused.
    expect(
      await code(reserve(t, args(id, { kind: 'key', devicePublicKey: d })))
    ).toBe('REPLAY_pending')
    expect(
      await code(reserve(t, args(id, { kind: 'gift', devicePublicKey: d })))
    ).toBe('PRACTICE_KEY_USED')
    await reserve(t, args(id, { kind: 'key', devicePublicKey: device() }))
    expect(
      await code(
        reserve(t, args(id, { kind: 'key', devicePublicKey: device() }))
      )
    ).toBe('PRACTICE_TODAY_USED')
    expect(
      await code(
        reserve(
          t,
          args(id, { kind: 'key', devicePublicKey: device(), now: NOW + DAY })
        )
      )
    ).toBe('ALLOWED')
  })
})

describe('the order of the refusals in one reservation', () => {
  const noPrice = (t: T) =>
    t.run(async (ctx) => {
      for (const r of await ctx.db.query('xlmPriceCache').collect())
        await ctx.db.delete(r._id)
    })
  /** The reservation with the stored price as the test left it. */
  const ask = async (
    t: T,
    a: ReturnType<typeof args> & { sessionId?: Id<'authSessions'> }
  ) => {
    const { priceUsd: _price, ...asked } = {
      ...a,
      sessionId: a.sessionId ?? (await ordinarySession(t, a.userId, a.now)),
    }
    const r = await t.mutation(internal.practiceStore.reserve, asked)
    return 'replay' in r ? `replay ${r.replay.status}` : 'reserved'
  }

  it('the same browser asking again is answered first, also with no price and an open alert, and nothing is written', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const d = device()
    const a = args(id, { kind: 'session', devicePublicKey: d })
    await reserve(t, a)
    await noPrice(t)
    await t.run((ctx) =>
      ctx.db.insert('practiceUnexplained', {
        eventId: 'e1',
        txHash: 'f'.repeat(64),
        event: 'gift_granted',
        funder: 'G',
        reader: 'C',
        amount: '1',
        ledger: 1,
        reason: 'no_record',
        seenAt: NOW,
      })
    )
    const before = await t.run((ctx) =>
      ctx.db.query('practiceGrants').collect()
    )
    expect(await ask(t, a)).toBe('replay pending')
    expect(
      await t.run((ctx) => ctx.db.query('practiceGrants').collect())
    ).toEqual(before)
    // Another browser: no current price comes before the alert.
    const other = args(id, { kind: 'session', devicePublicKey: device() })
    expect(await code(ask(t, other))).toBe('PRACTICE_PRICE_UNAVAILABLE')
    await price(t, PRICE)
    expect(await code(ask(t, other))).toBe('PRACTICE_NOT_READY')
  })

  it("no current price comes before the reservation's own rules, for every grant that gives money; a key grant needs none", async () => {
    const t = convexTest(schema, modules)
    // No passkey account: the reservation's first rule.
    const id = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'no-passkey',
        createdAt: NOW,
        updatedAt: NOW,
      })
    )
    for (const kind of ['session', 'gift'] as const)
      expect(
        await code(ask(t, args(id, { kind, devicePublicKey: device() })))
      ).toBe('PRACTICE_PRICE_UNAVAILABLE')
    expect(
      await code(ask(t, args(id, { kind: 'key', devicePublicKey: device() })))
    ).toBe('PRACTICE_NOT_PASSKEY')
    // A price too old to use is none.
    await price(t, PRICE)
    await t.run(async (ctx) => {
      const row = await ctx.db.query('xlmPriceCache').first()
      await ctx.db.patch(row!._id, { fetchedAt: Date.now() - 31 * 60_000 })
    })
    const gift = args(id, { kind: 'session', devicePublicKey: device() })
    expect(await code(ask(t, gift))).toBe('PRACTICE_PRICE_UNAVAILABLE')
    await price(t, PRICE)
    expect(await code(ask(t, gift))).toBe('PRACTICE_NOT_PASSKEY')
  })
})

describe("a grant sets the gift's tokens to its cents plus the margin", () => {
  const amountOf = async (r: { amount: string }) => BigInt(r.amount)

  it('the first grant is the cents plus the margin', async () => {
    const t = convexTest(schema, modules)
    const r = await reserve(
      t,
      args(await user(t), { kind: 'session', marginPct: 20 })
    )
    expect(await amountOf(r)).toBe(tokensFor(500, PRICE, 20))
  })

  it('a daily grant tops the tokens up to all cents left plus the margin, reusing what is there', async () => {
    const t = convexTest(schema, modules)
    // $5 left, its tokens worth exactly $5 at this price.
    const id = await started(t)
    const r = await reserve(t, args(id, { marginPct: 20 }))
    expect(await amountOf(r)).toBe(tokensFor(1000, PRICE, 20) - AMOUNT)
  })

  it('after a rise it sends less, and nothing when the tokens already cover it', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const doubled = await reserve(t, {
      ...args(id, { marginPct: 20 }),
      priceUsd: PRICE * 2,
    })
    expect(await amountOf(doubled)).toBe(
      tokensFor(1000, PRICE * 2, 20) - AMOUNT
    )
    const id2 = await started(t)
    const tripled = await reserve(t, {
      ...args(id2, { marginPct: 20 }),
      priceUsd: PRICE * 3,
    })
    expect(await amountOf(tripled)).toBe(BigInt(0))
    // Nothing sent counts nothing against the day's budget.
    const row = await t.run((ctx) => ctx.db.get(tripled.grantId))
    expect(row).toMatchObject({ amount: '0', cents: 500 })
  })

  it('the cents count when the grant is confirmed, once', async () => {
    const t = convexTest(schema, modules)
    const id = await user(t)
    const r = await reserve(t, args(id, { kind: 'session' }))
    const cents = () =>
      t.run(async (ctx) =>
        (await ctx.db.query('practiceCents').collect()).find(
          (c) => c.userId === id
        )
      )
    // The row exists from the reservation, with no cents until confirmed.
    expect((await cents())?.grantedCents).toBe(0)
    for (let i = 0; i < 2; i++) {
      await t.mutation(internal.practiceStore.finish, {
        grantId: r.grantId,
        txHash: 'h',
        keyId: 0,
        now: NOW,
      })
    }
    expect((await cents())?.grantedCents).toBe(500)
  })
})

describe('a renewal is not a new phone', () => {
  beforeEach(() => {
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** A reader whose granted key 0 is `old`'s public key. */
  async function withOldKey(t: T, k: { validUntilLedger?: number } = {}) {
    const old = Keypair.random()
    const id = await started(t, {
      validUntilLedger: k.validUntilLedger ?? LEDGER + 30,
      publicKey: Buffer.from(old.rawPublicKey()).toString('hex'),
    })
    return { id, old }
  }

  async function challenge(t: T, id: Id<'users'>) {
    return (await signedInFixture(t, id)).mutation(
      api.practiceStore.renewalChallenge,
      {}
    )
  }

  async function proof(
    t: T,
    id: Id<'users'>,
    signer: Keypair,
    newKey: string,
    o: { replaces?: number; nonce?: string } = {}
  ): Promise<Renewal> {
    const nonce = o.nonce ?? (await challenge(t, id)).nonce
    const reader = await t.run(
      async (ctx) => (await ctx.db.get(id))!.stellarAddress!
    )
    const message = renewalMessage({
      passphrase: PASSPHRASE,
      reader,
      replaces: o.replaces ?? 0,
      newKey,
      nonce,
    })
    return {
      replaces: o.replaces ?? 0,
      nonce,
      signature: Buffer.from(signer.sign(Buffer.from(message))).toString('hex'),
    }
  }

  const key = (t: T, id: Id<'users'>, d: string, renewal?: Renewal) =>
    reserve(t, {
      ...args(id, { kind: 'key', devicePublicKey: d }),
      ...(renewal ? { renewal } : {}),
    })

  it('a proven renewal of an ending granted key does not count toward two new phones a day, once per key', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t)
    const d = device()
    const r = await key(t, id, d, await proof(t, id, old, d))
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces).toBe(0)
    // Two new phones still fit the day; a third gets the sentence.
    await key(t, id, device())
    await key(t, id, device())
    const third = await outcome(key(t, id, device()))
    expect(third).toEqual({
      code: 'PRACTICE_TODAY_USED',
      message:
        'Practice money works on two new phones a day, and this is the third today.',
    })
    // The same key renewed again counts as a new phone, and the day is used.
    const d2 = device()
    expect(await code(key(t, id, d2, await proof(t, id, old, d2)))).toBe(
      'PRACTICE_TODAY_USED'
    )
  })

  it('a one-time value for another account than the caller is refused, and the one it holds stays good', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t)
    const d = device()
    const kept = await proof(t, id, old, d)
    const store = await wholeStore(t)
    for (const [what, forAccount] of notTheCaller('another-reader'))
      expect([
        what,
        await code(
          (await signedInFixture(t, id)).mutation(
            api.practiceStore.renewalChallenge,
            { forAccount }
          ) as Promise<unknown>
        ),
      ]).toEqual([what, 'WRONG_ACCOUNT'])
    expect(await wholeStore(t)).toEqual(store)
    const { grantId } = await key(t, id, d, kept)
    expect((await t.run((ctx) => ctx.db.get(grantId)))?.replaces).toBe(0)
  })

  it('a forged proof is refused, and so is a replayed or expired challenge', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t)
    const d = device()
    // Signed by a key the browser never held.
    expect(
      await code(key(t, id, d, await proof(t, id, Keypair.random(), d)))
    ).toBe('PRACTICE_RENEWAL_INVALID')
    // Signed over another new key.
    expect(await code(key(t, id, d, await proof(t, id, old, device())))).toBe(
      'PRACTICE_RENEWAL_INVALID'
    )
    // A challenge used once cannot be used again.
    const p = await proof(t, id, old, d)
    await key(t, id, d, p)
    const d3 = device()
    expect(
      await code(
        key(t, id, d3, await proof(t, id, old, d3, { nonce: p.nonce }))
      )
    ).toBe('PRACTICE_RENEWAL_INVALID')
    // A challenge past its time.
    const c = await challenge(t, id)
    const d4 = device()
    const late = await proof(t, id, old, d4, { nonce: c.nonce })
    expect(
      await code(
        reserve(t, {
          ...args(id, {
            kind: 'key',
            devicePublicKey: d4,
            now: c.expiresAt + 1,
          }),
          renewal: late,
        })
      )
    ).toBe('PRACTICE_RENEWAL_INVALID')
    expect(
      await code(
        t.mutation(api.practiceStore.renewalChallenge, {}) as Promise<unknown>
      )
    ).toBe('NOT_SIGNED_IN')
  })

  it.each([
    ['in the app', { revoked: true, revokedInApp: true }],
    ['on chain', { revoked: true, validUntilLedger: LEDGER }],
  ])(
    'a key revoked %s that reaches its registered end is not renewable: the old browser alone gets SIGN_IN_AGAIN, and with the passkey it is a new phone',
    async (_name, patch) => {
      const t = convexTest(schema, modules)
      // Registered to end within a day: renewable, were it not revoked.
      const { id, old } = await withOldKey(t)
      await t.run(async (ctx) => {
        const k = (await ctx.db.query('tabSessionKeys').first())!
        await ctx.db.patch(k._id, patch)
      })
      const d = device()
      expect(
        await code(
          reserve(t, {
            ...args(id, { kind: 'key', devicePublicKey: d }),
            renewal: await proof(t, id, old, d),
            sessionId: undefined,
          })
        )
      ).toBe('SIGN_IN_AGAIN')
      const d2 = device()
      const r = await key(t, id, d2, await proof(t, id, old, d2))
      const row = await t.run((ctx) => ctx.db.get(r.grantId))
      expect(row?.replaces).toBeUndefined()
      expect(row?.credentialId).toBeDefined()
    }
  )

  it('the same key not revoked, at the same end, renews with no session', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t)
    const d = device()
    const r = await reserve(t, {
      ...args(id, { kind: 'key', devicePublicKey: d }),
      renewal: await proof(t, id, old, d),
      sessionId: undefined,
    })
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces).toBe(0)
  })

  it('a key revoked in the app with days left is not renewable: its renewal counts as a new phone', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t, {
      validUntilLedger: LEDGER + 7 * 17_280,
    })
    await t.run(async (ctx) => {
      const k = (await ctx.db.query('tabSessionKeys').first())!
      await ctx.db.patch(k._id, { revoked: true, revokedInApp: true })
    })
    for (let i = 0; i < 2; i++) {
      const d = device()
      const r = await key(t, id, d, await proof(t, id, old, d))
      expect(
        (await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces
      ).toBeUndefined()
    }
    const d = device()
    expect(await code(key(t, id, d, await proof(t, id, old, d)))).toBe(
      'PRACTICE_TODAY_USED'
    )
  })

  it('a key revoked on chain with days left is not renewable: the registered end decides, not the lowered one', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t, {
      validUntilLedger: LEDGER + 7 * 17_280,
    })
    // The chain's KeyRevoked lowers the key's end to now in the mirror.
    await t.run(async (ctx) => {
      const k = (await ctx.db.query('tabSessionKeys').first())!
      await ctx.db.patch(k._id, { revoked: true, validUntilLedger: LEDGER })
    })
    for (let i = 0; i < 2; i++) {
      const d = device()
      const r = await key(t, id, d, await proof(t, id, old, d))
      expect(
        (await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces
      ).toBeUndefined()
    }
    const d = device()
    expect(await code(key(t, id, d, await proof(t, id, old, d)))).toBe(
      'PRACTICE_TODAY_USED'
    )
  })

  it('a granted key with no grant row of its own is not renewable, even near its mirrored end', async () => {
    const t = convexTest(schema, modules)
    const { id } = await withOldKey(t)
    // Key 1 is granted in the mirror and ends within a day, but no grant row
    // registered it.
    const k1 = Keypair.random()
    await t.run(async (ctx) => {
      const k0 = (await ctx.db.query('tabSessionKeys').first())!
      await ctx.db.insert('tabSessionKeys', {
        ...k0,
        _id: undefined,
        _creationTime: undefined,
        keyId: 1,
        publicKey: Buffer.from(k1.rawPublicKey()).toString('hex'),
        validUntilLedger: LEDGER + 30,
      } as never)
    })
    const d = device()
    const r = await key(t, id, d, await proof(t, id, k1, d, { replaces: 1 }))
    expect(
      (await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces
    ).toBeUndefined()
  })

  it("a renewal of the reader's own key counts as a new phone", async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t)
    await t.run(async (ctx) => {
      const k = (await ctx.db.query('tabSessionKeys').first())!
      await ctx.db.patch(k._id, { granted: false })
    })
    const d = device()
    const r = await key(t, id, d, await proof(t, id, old, d))
    expect(
      (await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces
    ).toBeUndefined()
  })

  it('a refused proof uses up its challenge', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t)
    const d = device()
    const nonce = (await challenge(t, id)).nonce
    expect(
      await code(
        key(t, id, d, await proof(t, id, Keypair.random(), d, { nonce }))
      )
    ).toBe('PRACTICE_RENEWAL_INVALID')
    // A good signature on the same challenge is refused too.
    expect(
      await code(key(t, id, d, await proof(t, id, old, d, { nonce })))
    ).toBe('PRACTICE_RENEWAL_INVALID')
  })

  it('a challenge is refused while practice money is off', async () => {
    const t = convexTest(schema, modules)
    const { id } = await withOldKey(t)
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
    expect(await code(challenge(t, id))).toBe('PRACTICE_PAUSED')
  })

  it('a key that ended within PRACTICE_KEY_DAYS is renewable; one that ended longer ago needs the passkey', async () => {
    const t = convexTest(schema, modules)
    const noSession = { sessionId: undefined }
    // Ended six days ago: a renewal, with no passkey session.
    const recent = await withOldKey(t, {
      validUntilLedger: LEDGER - 6 * 17_280,
    })
    const d = device()
    const r = await reserve(t, {
      ...args(recent.id, { kind: 'key', devicePublicKey: d }),
      renewal: await proof(t, recent.id, recent.old, d),
      ...noSession,
    })
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces).toBe(0)

    // Ended eight days ago: the old key's signature alone no longer renews
    // it. With no passkey session the reader is asked to sign in again.
    const stale = await withOldKey(t, {
      validUntilLedger: LEDGER - 8 * 17_280,
    })
    const d2 = device()
    expect(
      await code(
        reserve(t, {
          ...args(stale.id, { kind: 'key', devicePublicKey: d2 }),
          renewal: await proof(t, stale.id, stale.old, d2),
          ...noSession,
        })
      )
    ).toBe('SIGN_IN_AGAIN')
    // With a passkey sign-in it is a new phone: no `replaces`, and it counts.
    const d3 = device()
    const r3 = await key(
      t,
      stale.id,
      d3,
      await proof(t, stale.id, stale.old, d3)
    )
    const row = await t.run((ctx) => ctx.db.get(r3.grantId))
    expect(row?.replaces).toBeUndefined()
    expect(row?.credentialId).toBeDefined()
  })

  it.each([
    ['at the lower edge, ended exactly seven days ago', LEDGER - 7 * 17_280, 0],
    ['one ledger past the lower edge', LEDGER - 7 * 17_280 - 1, null],
    ['at the upper edge, ending exactly a day from now', LEDGER + 17_280, 0],
    ['one ledger past the upper edge', LEDGER + 17_280 + 1, null],
  ] as const)(
    'a key %s: renewed only within both edges',
    async (_name, validUntilLedger, replaces) => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t, { validUntilLedger })
      const d = device()
      const call = reserve(t, {
        ...args(id, { kind: 'key', devicePublicKey: d }),
        renewal: await proof(t, id, old, d),
        sessionId: undefined,
      })
      if (replaces === null) {
        expect(await code(call)).toBe('SIGN_IN_AGAIN')
      } else {
        const r = await call
        expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces).toBe(
          replaces
        )
      }
    }
  )

  it('the bound follows PRACTICE_KEY_DAYS', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t, {
      validUntilLedger: LEDGER - 3 * 17_280,
    })
    const d = device()
    const renewal = await proof(t, id, old, d)
    // With keys that live two days, a key that ended three days ago is past
    // the bound; with seven, it is renewed.
    expect(
      await code(
        reserve(t, {
          ...args(id, { kind: 'key', devicePublicKey: d }),
          keyDays: 2,
          renewal,
          sessionId: undefined,
        })
      )
    ).toBe('SIGN_IN_AGAIN')
    const d2 = device()
    const r = await reserve(t, {
      ...args(id, { kind: 'key', devicePublicKey: d2 }),
      keyDays: 7,
      renewal: await proof(t, id, old, d2),
      sessionId: undefined,
    })
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces).toBe(0)
  })

  describe('a silent renewal needs a passkey use within RENEWAL_PASSKEY_DAYS', () => {
    /** Every passkey of the user last used at `at`. */
    const lastUse = (t: T, id: Id<'users'>, at: number) =>
      t.run(async (ctx) => {
        for (const c of await ctx.db
          .query('passkeyCredentials')
          .filter((q) => q.eq(q.field('userId'), id))
          .collect()) {
          await ctx.db.patch(c._id, { lastUsedAt: at })
        }
      })
    /** A renewal of key 0 with no session (nothing moves the passkey's use). */
    const renewal = async (
      t: T,
      id: Id<'users'>,
      old: Keypair,
      o: { renewOnly?: boolean } = {}
    ) => {
      const d = device()
      return reserve(t, {
        ...args(id, { kind: 'key', devicePublicKey: d }),
        renewal: await proof(t, id, old, d),
        ...(o.renewOnly ? { renewOnly: true } : {}),
        sessionId: undefined,
      })
    }
    const replaces = async (t: T, r: { grantId: Id<'practiceGrants'> }) =>
      (await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces

    it('the bound is 30 days', () => {
      expect(RENEWAL_PASSKEY_DAYS).toBe(30)
    })

    it.each([
      ['29 days ago', NOW - 29 * DAY],
      ['exactly 30 days ago', NOW - 30 * DAY],
    ] as const)(
      'a passkey last used %s: the old key alone renews',
      async (_name, at) => {
        const t = convexTest(schema, modules)
        const { id, old } = await withOldKey(t)
        await lastUse(t, id, at)
        expect(
          await replaces(t, await renewal(t, id, old, { renewOnly: true }))
        ).toBe(0)
      }
    )

    it.each([
      ['one millisecond past 30 days', NOW - 30 * DAY - 1],
      ['31 days ago', NOW - 31 * DAY],
    ] as const)(
      'a passkey last used %s: PRACTICE_NOT_RENEWABLE with renewOnly; without it the passkey is needed',
      async (_name, at) => {
        const t = convexTest(schema, modules)
        const { id, old } = await withOldKey(t)
        await lastUse(t, id, at)
        expect(await code(renewal(t, id, old, { renewOnly: true }))).toBe(
          'PRACTICE_NOT_RENEWABLE'
        )
        // Without renewOnly it is a new phone: no passkey session, so the
        // reader is asked to sign in with the passkey.
        expect(await code(renewal(t, id, old))).toBe('SIGN_IN_AGAIN')
        // A passkey sign-in (a session the passkey just made) moves the
        // passkey's use, so the same renewal then renews.
        const d = device()
        const r = await reserve(t, {
          ...args(id, { kind: 'key', devicePublicKey: d }),
          renewal: await proof(t, id, old, d),
          renewOnly: true,
        })
        expect(await replaces(t, r)).toBe(0)
      }
    )

    it("a renewal does not move the passkey's last use, so it never extends the 30 days", async () => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t)
      await lastUse(t, id, NOW - 29 * DAY)
      expect(
        await replaces(t, await renewal(t, id, old, { renewOnly: true }))
      ).toBe(0)
      const uses = await t.run(async (ctx) =>
        (
          await ctx.db
            .query('passkeyCredentials')
            .filter((q) => q.eq(q.field('userId'), id))
            .collect()
        ).map((c) => c.lastUsedAt)
      )
      expect(uses).toEqual([NOW - 29 * DAY])
    })

    it("with several passkeys of the reader's account, the newest use counts", async () => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t)
      await lastUse(t, id, NOW - 40 * DAY)
      await t.run(async (ctx) => {
        const c = (await ctx.db
          .query('passkeyCredentials')
          .filter((q) => q.eq(q.field('userId'), id))
          .first())!
        const { _id, _creationTime, ...row } = c
        void _id
        void _creationTime
        await ctx.db.insert('passkeyCredentials', {
          ...row,
          credentialId: `${row.credentialId}-2`,
          lastUsedAt: NOW - 5 * DAY,
        })
      })
      expect(
        await replaces(t, await renewal(t, id, old, { renewOnly: true }))
      ).toBe(0)
    })
  })

  describe('only a passkey that controls this reader on this network counts', () => {
    /** A second passkey row of the user, recent, changed by `change`. */
    const otherRow = (t: T, id: Id<'users'>, change: 'address' | 'network') =>
      t.run(async (ctx) => {
        const c = (await ctx.db
          .query('passkeyCredentials')
          .filter((q) => q.eq(q.field('userId'), id))
          .first())!
        const { _id, _creationTime, ...row } = c
        void _id
        void _creationTime
        await ctx.db.insert('passkeyCredentials', {
          ...row,
          credentialId: `${row.credentialId}-${change}`,
          lastUsedAt: NOW - 5 * DAY,
          account: {
            ...row.account!,
            ...(change === 'address'
              ? { contractId: `C${'Z'.repeat(55)}` }
              : { network: 'Public Global Stellar Network ; September 2015' }),
          },
        })
      })
    const renewOnlyNow = async (t: T, id: Id<'users'>, old: Keypair) => {
      const d = device()
      return code(
        reserve(t, {
          ...args(id, { kind: 'key', devicePublicKey: d }),
          renewal: await proof(t, id, old, d),
          renewOnly: true,
          sessionId: undefined,
        })
      )
    }
    const setUse = (t: T, id: Id<'users'>, at: number) =>
      t.run(async (ctx) => {
        for (const c of await ctx.db
          .query('passkeyCredentials')
          .filter((q) => q.eq(q.field('userId'), id))
          .collect()) {
          await ctx.db.patch(c._id, { lastUsedAt: at })
        }
      })

    it.each(['address', 'network'] as const)(
      "a recent passkey for another %s does not keep the reader's renewal silent",
      async (change) => {
        const t = convexTest(schema, modules)
        const { id, old } = await withOldKey(t)
        // The reader's own passkey: last used 40 days ago.
        await setUse(t, id, NOW - 40 * DAY)
        await otherRow(t, id, change)
        expect(await renewOnlyNow(t, id, old)).toBe('PRACTICE_NOT_RENEWABLE')
      }
    )

    it('a user with no passkey row: never a silent renewal', async () => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t)
      await t.run(async (ctx) => {
        for (const c of await ctx.db
          .query('passkeyCredentials')
          .filter((q) => q.eq(q.field('userId'), id))
          .collect()) {
          await ctx.db.delete(c._id)
        }
      })
      expect(await renewOnlyNow(t, id, old)).toBe('PRACTICE_NOT_RENEWABLE')
    })
  })

  describe('renewOnly: a key the server cannot renew is refused, never a new phone', () => {
    /** What a refusal must leave untouched: grants, rate windows, fees. */
    const used = (t: T) =>
      t.run(async (ctx) => ({
        grants: (await ctx.db.query('practiceGrants').collect()).length,
        windows: (await ctx.db.query('rateLimits').collect())
          .map((r) => `${r.key}:${r.count}`)
          .sort(),
        totals: (await ctx.db.query('practiceTotals').collect())
          .map((r) => JSON.stringify({ ...r, _id: 0, _creationTime: 0 }))
          .sort(),
        // The day's fee commitments: a key grant commits its fee here.
        days: (await ctx.db.query('practiceDays').collect())
          .map((r) => JSON.stringify({ ...r, _id: 0, _creationTime: 0 }))
          .sort(),
      }))
    const renewOnly = (t: T, id: Id<'users'>, d: string, renewal?: Renewal) =>
      reserve(t, {
        ...args(id, { kind: 'key', devicePublicKey: d }),
        ...(renewal ? { renewal } : {}),
        renewOnly: true,
      })

    it.each([
      ['not due (a week left)', LEDGER + 7 * 17_280],
      ['ended more than PRACTICE_KEY_DAYS ago', LEDGER - 8 * 17_280],
    ] as const)(
      'a key %s: PRACTICE_NOT_RENEWABLE inside a fresh passkey session, nothing used',
      async (_name, validUntilLedger) => {
        const t = convexTest(schema, modules)
        const { id, old } = await withOldKey(t, { validUntilLedger })
        const before = await used(t)
        const d = device()
        expect(
          await code(renewOnly(t, id, d, await proof(t, id, old, d)))
        ).toBe('PRACTICE_NOT_RENEWABLE')
        expect(await used(t)).toEqual(before)
        // Without renewOnly the same request is a new phone, as before.
        const d2 = device()
        const r = await key(t, id, d2, await proof(t, id, old, d2))
        const row = await t.run((ctx) => ctx.db.get(r.grantId))
        expect(row?.replaces).toBeUndefined()
        expect(row?.credentialId).toBeDefined()
      }
    )

    it('a key already replaced: PRACTICE_NOT_RENEWABLE, nothing used', async () => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t)
      const d = device()
      const first = await renewOnly(t, id, d, await proof(t, id, old, d))
      expect((await t.run((ctx) => ctx.db.get(first.grantId)))?.replaces).toBe(
        0
      )
      const before = await used(t)
      const d2 = device()
      expect(
        await code(renewOnly(t, id, d2, await proof(t, id, old, d2)))
      ).toBe('PRACTICE_NOT_RENEWABLE')
      expect(await used(t)).toEqual(before)
    })

    it('no proof at all: PRACTICE_NOT_RENEWABLE, nothing used', async () => {
      const t = convexTest(schema, modules)
      const { id } = await withOldKey(t)
      const before = await used(t)
      expect(await code(renewOnly(t, id, device()))).toBe(
        'PRACTICE_NOT_RENEWABLE'
      )
      expect(await used(t)).toEqual(before)
    })

    it('the refusal comes before the daily new-phone limit: after two new phones today it is still PRACTICE_NOT_RENEWABLE', async () => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t, {
        validUntilLedger: LEDGER + 7 * 17_280,
      })
      await key(t, id, device())
      await key(t, id, device())
      // A new phone now would be the third today.
      expect(await code(key(t, id, device()))).toBe('PRACTICE_TODAY_USED')
      const before = await used(t)
      const d = device()
      expect(await code(renewOnly(t, id, d, await proof(t, id, old, d)))).toBe(
        'PRACTICE_NOT_RENEWABLE'
      )
      expect(await used(t)).toEqual(before)
    })

    it('the refusal comes before the passkey session rule: with no session it is PRACTICE_NOT_RENEWABLE, not SIGN_IN_AGAIN', async () => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t, {
        validUntilLedger: LEDGER - 8 * 17_280,
      })
      const before = await used(t)
      const d = device()
      expect(
        await code(
          reserve(t, {
            ...args(id, { kind: 'key', devicePublicKey: d }),
            renewal: await proof(t, id, old, d),
            renewOnly: true,
            sessionId: undefined,
          })
        )
      ).toBe('PRACTICE_NOT_RENEWABLE')
      expect(await used(t)).toEqual(before)
    })

    it('a valid renewal still renews with renewOnly', async () => {
      const t = convexTest(schema, modules)
      const { id, old } = await withOldKey(t)
      const d = device()
      const r = await renewOnly(t, id, d, await proof(t, id, old, d))
      expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.replaces).toBe(0)
    })
  })

  it('a key with days left is not renewable: a proven new key counts as a new phone', async () => {
    const t = convexTest(schema, modules)
    const { id, old } = await withOldKey(t, {
      validUntilLedger: LEDGER + 7 * 17_280,
    })
    for (let i = 0; i < 2; i++) {
      const d = device()
      await key(t, id, d, await proof(t, id, old, d))
    }
    const d = device()
    expect(await code(key(t, id, d, await proof(t, id, old, d)))).toBe(
      'PRACTICE_TODAY_USED'
    )
  })
})

describe('a per-user window before any network read', () => {
  it('six calls an hour pass the rules and reach the network; the seventh is refused with no row written', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    // Failed grants do not block the next one; the window does.
    for (let i = 0; i < 6; i++) {
      const r = await reserve(t, args(id, { now: NOW + i }))
      await t.mutation(internal.practiceStore.fail, {
        grantId: r.grantId,
        error: 'SPONSOR_SIMULATION_FAILED',
        force: true,
        now: NOW + i,
      })
    }
    const rows = async () =>
      (await t.run((ctx) => ctx.db.query('practiceGrants').collect())).length
    const n = await rows()
    expect(await code(reserve(t, args(id, { now: NOW + 10 })))).toBe(
      'PRACTICE_RATE_LIMITED'
    )
    expect(await rows()).toBe(n)
  })
})

describe('the caps on practice money (per reader, per day, in all)', () => {
  it("per reader per day: a gift above the reader's daily cap is refused", async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    expect(
      await code(reserve(t, args(id, { readerDaily: AMOUNT - BigInt(1) })))
    ).toBe('PRACTICE_TODAY_USED')
    expect(await code(reserve(t, args(id, { readerDaily: AMOUNT })))).toBe(
      'ALLOWED'
    )
  })

  it('later gifts together take one quarter of the day: two readers race for the last one', async () => {
    const t = convexTest(schema, modules)
    const budget = AMOUNT * BigInt(4)
    const [a, b] = [await started(t), await started(t)]
    // One stroop less in the quarter, rounded down, holds no whole gift.
    expect(
      await code(reserve(t, args(a, { budget: budget - BigInt(1) })))
    ).toBe('PRACTICE_BUSY')
    // The day before's first grants are not in this day's share.
    const answers = await Promise.all([
      code(reserve(t, args(a, { budget }))),
      code(reserve(t, args(b, { budget }))),
    ])
    expect(answers.sort()).toEqual(['ALLOWED', 'PRACTICE_BUSY'])
    // The other three quarters stay for newcomers.
    for (let n = 0; n < 3; n++) {
      expect(
        await code(reserve(t, args(await user(t), { kind: 'session', budget })))
      ).toBe('ALLOWED')
    }
    expect(
      await code(reserve(t, args(await user(t), { kind: 'session', budget })))
    ).toBe('PRACTICE_BUSY')
  })

  it("newcomers' first grants take none of the later gifts' quarter", async () => {
    const t = convexTest(schema, modules)
    const budget = AMOUNT * BigInt(4)
    const id = await started(t)
    for (let n = 0; n < 3; n++)
      await reserve(t, args(await user(t), { kind: 'session', budget }))
    expect(await code(reserve(t, args(id, { budget })))).toBe('ALLOWED')
  })

  it('a later gift gives its share back only when it is known not to have landed', async () => {
    const t = convexTest(schema, modules)
    const budget = AMOUNT * BigInt(4)
    const [a, b] = [await started(t), await started(t)]
    const held = await reserve(t, args(a, { budget }))
    await t.mutation(internal.practiceStore.fail, {
      grantId: held.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      now: NOW,
    })
    // Closed with an unknown outcome, it counts as landed.
    await t.run((ctx) => ctx.db.patch(held.grantId, { closedUnknownAt: NOW }))
    expect(await code(reserve(t, args(b, { budget })))).toBe('PRACTICE_BUSY')
    await t.run((ctx) =>
      ctx.db.patch(held.grantId, { closedUnknownAt: undefined })
    )
    expect(await code(reserve(t, args(b, { budget })))).toBe('ALLOWED')
  })

  it('a day with too many rows to add up gives no later gift, and still a first one', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const other = await user(t)
    const row = {
      userId: other,
      reader: Keypair.random().publicKey(),
      kind: 'session' as const,
      amount: '1',
      day: utcDay(NOW),
      status: 'failed' as const,
      createdAt: NOW,
      updatedAt: NOW,
    }
    await t.run(async (ctx) => {
      for (let n = 0; n < REFILL_DAY_ROWS; n++)
        await ctx.db.insert('practiceGrants', row)
    })
    const last = await t.run((ctx) => ctx.db.insert('practiceGrants', row))
    expect(await code(reserve(t, args(id)))).toBe('PRACTICE_BUSY')
    expect(
      await code(reserve(t, args(await user(t), { kind: 'session' })))
    ).toBe('ALLOWED')
    // That first grant is a row of the day too, so two rows go.
    await t.run(async (ctx) => {
      await ctx.db.delete(last)
      const first = (await ctx.db
        .query('practiceGrants')
        .withIndex('by_user', (q) => q.eq('userId', other))
        .first())!
      await ctx.db.delete(first._id)
    })
    expect(await code(reserve(t, args(id)))).toBe('ALLOWED')
  })

  it('per reader in all: the first grant and later gifts count; a failed one does not', async () => {
    const t = convexTest(schema, modules)
    // The first grant (AMOUNT) was sent the day before.
    const id = await started(t)
    const readerTotal = AMOUNT * BigInt(3)
    const r = await reserve(t, args(id, { readerTotal }))
    await t.mutation(internal.practiceStore.fail, {
      grantId: r.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      force: true,
      now: NOW,
    })
    expect(await code(reserve(t, args(id, { readerTotal })))).toBe('ALLOWED')
    await seenAll(t)
    expect(
      await code(reserve(t, args(id, { readerTotal, now: NOW + DAY })))
    ).toBe('ALLOWED')
    await seenAll(t)
    expect(
      await code(reserve(t, args(id, { readerTotal, now: NOW + 2 * DAY })))
    ).toBe('PRACTICE_CAP_REACHED')
  })

  it('per reader in all counts grants to the same address under another user', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const reader = (await t.run((ctx) => ctx.db.get(id)))!.stellarAddress!
    const other = await user(t, Keypair.random().publicKey())
    await t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: other,
        reader,
        kind: 'gift',
        amount: AMOUNT.toString(),
        day: '2026-11-01',
        status: 'sent',
        indexedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
    )
    expect(
      await code(reserve(t, args(id, { readerTotal: AMOUNT * BigInt(2) })))
    ).toBe('PRACTICE_CAP_REACHED')
  })

  it('in all, for everyone: the total budget refuses past it, and a failed grant gives it back', async () => {
    const t = convexTest(schema, modules)
    const total = AMOUNT * BigInt(2)
    const a = await reserve(t, args(await user(t), { kind: 'session', total }))
    expect(
      await code(
        reserve(
          t,
          args(await user(t), { kind: 'session', total, now: NOW + DAY })
        )
      )
    ).toBe('ALLOWED')
    expect(
      await code(
        reserve(
          t,
          args(await user(t), { kind: 'session', total, now: NOW + 2 * DAY })
        )
      )
    ).toBe('PRACTICE_BUSY')
    await t.mutation(internal.practiceStore.fail, {
      grantId: a.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      now: NOW,
    })
    // The failed grant gives its amount back once.
    expect(
      (await t.run((ctx) => ctx.db.query('practiceTotals').collect()))[0]
        ?.givenStroops
    ).toBe(AMOUNT.toString())
    expect(
      await code(
        reserve(
          t,
          args(await user(t), { kind: 'session', total, now: NOW + 2 * DAY })
        )
      )
    ).toBe('ALLOWED')
  })

  it('the total is seeded from grants recorded before it existed', async () => {
    const t = convexTest(schema, modules)
    const total = AMOUNT * BigInt(2)
    const a = await reserve(t, args(await user(t), { kind: 'session', total }))
    // As if the total had not existed when that grant was reserved.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('practiceTotals').collect()) {
        await ctx.db.delete(row._id)
      }
    })
    await t.mutation(internal.practiceStore.fail, {
      grantId: a.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      now: NOW,
    })
    expect(
      (await t.run((ctx) => ctx.db.query('practiceTotals').collect()))[0]
        ?.givenStroops
    ).toBe('0')
    for (let d = 1; d <= 2; d++) {
      expect(
        await code(
          reserve(
            t,
            args(await user(t), { kind: 'session', total, now: NOW + d * DAY })
          )
        )
      ).toBe('ALLOWED')
    }
    expect(
      await code(
        reserve(
          t,
          args(await user(t), { kind: 'session', total, now: NOW + 3 * DAY })
        )
      )
    ).toBe('PRACTICE_BUSY')
  })

  it('an open alert refuses every kind of grant before any limit is used', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    await t.run((ctx) =>
      ctx.db.insert('practiceUnexplained', {
        eventId: 'e1',
        txHash: 'f'.repeat(64),
        event: 'session_granted',
        funder: Keypair.random().publicKey(),
        reader: Keypair.random().publicKey(),
        amount: '1',
        ledger: 1,
        reason: 'no_record',
        seenAt: NOW,
      })
    )
    for (const kind of ['gift', 'key'] as const) {
      expect(
        await code(reserve(t, args(id, { kind, devicePublicKey: device() })))
      ).toBe('PRACTICE_NOT_READY')
    }
    await t.mutation(internal.practiceStore.acknowledgeAlerts, {
      eventIds: ['e1'],
      note: 'test',
    })
    expect(await code(reserve(t, args(id)))).toBe('ALLOWED')
  })

  it('a sent grant never indexed refuses grants after the wait', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    await t.run(async (ctx) => {
      const first = (await ctx.db.query('practiceGrants').first())!
      await ctx.db.patch(first._id, { indexedAt: undefined })
    })
    expect(await code(reserve(t, args(id)))).toBe('PRACTICE_NOT_READY')
    await t.mutation(internal.practiceStore.acknowledgeAlerts, {
      txHashes: ['first'],
      note: 'test',
    })
    expect(await code(reserve(t, args(id)))).toBe('ALLOWED')
    // Still closed a day later, once that day's grant was seen.
    await seenAll(t)
    expect(await code(reserve(t, args(id, { now: NOW + DAY })))).toBe('ALLOWED')
  })
})

describe('a grant made by the reservation matches the event it publishes', () => {
  /** Reserve, finish with the key id the action passes, then match. */
  async function landed(
    t: T,
    a: ReturnType<typeof args>,
    keyId: number,
    event: 'session_granted' | 'gift_granted',
    amount: bigint,
    o: { legacy?: boolean } = {}
  ) {
    const r = await reserve(t, a)
    const txHash = `h-${String(r.grantId)}`
    await t.mutation(internal.practiceStore.finish, {
      grantId: r.grantId,
      txHash,
      keyId,
      now: NOW,
    })
    if (o.legacy) {
      // A record from before records named their event.
      await t.run((ctx) =>
        ctx.db.patch(r.grantId, { expectedEvent: undefined })
      )
    }
    return t.run((ctx) =>
      matchPracticeGrant(ctx, {
        event,
        eventId: `e-${txHash}`,
        txHash,
        ledger: LEDGER,
        funder: Keypair.random().publicKey(),
        reader: r.reader,
        amount,
        now: NOW,
      })
    )
  }
  const unexplained = (t: T) =>
    t.run((ctx) => ctx.db.query('practiceUnexplained').collect())

  for (const legacy of [false, true]) {
    const label = legacy ? ' (a record from before the field)' : ''
    it(`a key grant with no money publishes SessionGranted${label}`, async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      const out = await landed(
        t,
        args(id, { kind: 'key', devicePublicKey: device() }),
        1,
        'session_granted',
        BigInt(0),
        { legacy }
      )
      expect(out).toBe('matched')
      expect(await unexplained(t)).toEqual([])
    })

    it(`a gift with a new key publishes SessionGranted${label}`, async () => {
      const t = convexTest(schema, modules)
      // The first key ended: the gift comes with a new key.
      const id = await started(t, { validUntilLedger: LEDGER - 10 })
      const out = await landed(
        t,
        args(id, { devicePublicKey: device() }),
        1,
        'session_granted',
        AMOUNT,
        { legacy }
      )
      expect(out).toBe('matched')
      expect(await unexplained(t)).toEqual([])
    })

    it(`a gift that raises the live key publishes GiftGranted${label}`, async () => {
      const t = convexTest(schema, modules)
      const id = await started(t)
      const out = await landed(t, args(id), 0, 'gift_granted', AMOUNT, {
        legacy,
      })
      expect(out).toBe('matched')
      expect(await unexplained(t)).toEqual([])
    })
  }

  it('a grant whose event was seen while pending closes as sent, not failed, and keeps its amount', async () => {
    const t = convexTest(schema, modules)
    const r = await reserve(t, args(await user(t), { kind: 'session' }))
    await t.mutation(internal.practiceStore.markSigned, {
      grantId: r.grantId,
      txHash: 'h-seen',
      maxTime: 1,
      now: NOW,
    })
    await t.run((ctx) =>
      matchPracticeGrant(ctx, {
        event: 'session_granted',
        eventId: 'e-seen',
        txHash: 'h-seen',
        ledger: LEDGER,
        funder: Keypair.random().publicKey(),
        reader: r.reader,
        amount: AMOUNT,
        keyId: 0,
        now: NOW,
      })
    )
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      errors.push(a.map(String).join(' '))
    })
    await t.mutation(internal.practiceStore.fail, {
      grantId: r.grantId,
      error: 'PRACTICE_NOT_LANDED',
      force: true,
      now: NOW,
    })
    vi.restoreAllMocks()
    const row = await t.run((ctx) => ctx.db.get(r.grantId))
    // It landed: closed as sent, never pending for ever, with its key's id
    // from the event, so the key can still be renewed.
    expect(row?.status).toBe('sent')
    expect(row?.keyId).toBe(0)
    expect(
      errors.some((l) => l.includes('PRACTICE_FAIL_REFUSED_INDEXED'))
    ).toBe(true)
    expect(
      (await t.run((ctx) => ctx.db.query('practiceTotals').collect()))[0]
        ?.givenStroops
    ).toBe(AMOUNT.toString())
  })

  it('the total is seeded without grants that failed', async () => {
    const t = convexTest(schema, modules)
    const failed = await reserve(t, args(await user(t), { kind: 'session' }))
    await t.mutation(internal.practiceStore.fail, {
      grantId: failed.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      now: NOW,
    })
    await reserve(t, args(await user(t), { kind: 'session' }))
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('practiceTotals').collect()) {
        await ctx.db.delete(row._id)
      }
    })
    // The next grant seeds the total: the failed one does not count.
    await reserve(t, args(await user(t), { kind: 'session' }))
    expect(
      (await t.run((ctx) => ctx.db.query('practiceTotals').collect()))[0]
        ?.givenStroops
    ).toBe((AMOUNT * BigInt(2)).toString())
  })

  it('the total seeded with two pending grants and no total row, then one fails', async () => {
    const t = convexTest(schema, modules)
    const a = await reserve(t, args(await user(t), { kind: 'session' }))
    await reserve(t, args(await user(t), { kind: 'session' }))
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('practiceTotals').collect()) {
        await ctx.db.delete(row._id)
      }
    })
    await t.mutation(internal.practiceStore.fail, {
      grantId: a.grantId,
      error: 'SPONSOR_SIMULATION_FAILED',
      now: NOW,
    })
    expect(
      (await t.run((ctx) => ctx.db.query('practiceTotals').collect()))[0]
        ?.givenStroops
    ).toBe(AMOUNT.toString())
  })
})

describe('a daily fee budget counts every grant that signs', () => {
  const grantCount = (t: T) =>
    t.run(
      async (ctx) => (await ctx.db.query('practiceGrants').collect()).length
    )
  const dayFee = (t: T, now = NOW) =>
    t.run(async (ctx) => {
      const day = new Date(now).toISOString().slice(0, 10)
      const row = (await ctx.db.query('practiceDays').collect()).find(
        (r) => r.day === day
      )
      return row?.feeStroops ?? '0'
    })
  const laterFee = (t: T, now = NOW) =>
    t.run(async (ctx) => {
      const day = new Date(now).toISOString().slice(0, 10)
      const row = (await ctx.db.query('practiceDays').collect()).find(
        (r) => r.day === day
      )
      return row?.laterFeeStroops ?? '0'
    })

  it('commits the cap plus the inclusion fee per grant, key grants included', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const r = await reserve(
      t,
      args(id, { kind: 'key', devicePublicKey: device() })
    )
    expect(FEE).toBe(BigInt(15_000_100))
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.feeStroops).toBe(
      FEE.toString()
    )
    expect(await dayFee(t)).toBe(FEE.toString())
  })

  it.each(['session', 'key'] as const)(
    'a %s grant the node did not queue gives its fee back once, and holds it again if it landed after all',
    async (kind) => {
      const t = convexTest(schema, modules)
      const id = kind === 'session' ? await user(t) : await started(t)
      const r = await reserve(t, args(id, { kind, devicePublicKey: device() }))
      await t.mutation(internal.practiceStore.markSigned, {
        grantId: r.grantId,
        txHash: 'not-queued',
        maxTime: 1,
        now: NOW,
      })
      const later = kind === 'key' ? FEE.toString() : '0'
      expect([await dayFee(t), await laterFee(t)]).toEqual([
        FEE.toString(),
        later,
      ])
      for (let i = 0; i < 2; i++) {
        await t.mutation(internal.practiceStore.fail, {
          grantId: r.grantId,
          error: 'SPONSOR_SEND_REFUSED',
          force: true,
          noFee: true,
          now: NOW,
        })
      }
      expect([await dayFee(t), await laterFee(t)]).toEqual(['0', '0'])
      for (const eventId of ['e-1', 'e-1']) {
        await t.run((ctx) =>
          matchPracticeGrant(ctx, {
            event: 'session_granted',
            eventId,
            txHash: 'not-queued',
            ledger: LEDGER,
            funder: Keypair.random().publicKey(),
            reader: r.reader,
            amount: BigInt(r.amount),
            keyId: 0,
            now: NOW,
          })
        )
      }
      expect([await dayFee(t), await laterFee(t)]).toEqual([
        FEE.toString(),
        later,
      ])
      expect(await t.run((ctx) => ctx.db.get(r.grantId))).toMatchObject({
        status: 'sent',
        feeStroops: FEE.toString(),
      })
    }
  )

  it('the third grant of the day under a two-grant fee budget is refused before any network call; the next UTC day is open', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const budget = FEE * BigInt(2)
    expect(
      await code(
        reserve(
          t,
          args(id, {
            kind: 'key',
            devicePublicKey: device(),
            feeBudget: budget,
          })
        )
      )
    ).toBe('ALLOWED')
    expect(
      await code(
        reserve(t, args(await user(t), { kind: 'session', feeBudget: budget }))
      )
    ).toBe('ALLOWED')
    const before = await grantCount(t)
    // A first grant, which its own budgets allow, is refused on the fees.
    expect(
      await code(
        reserve(t, args(await user(t), { kind: 'session', feeBudget: budget }))
      )
    ).toBe('PRACTICE_BUSY')
    expect(await grantCount(t)).toBe(before)
    expect(await dayFee(t)).toBe(budget.toString())
    expect(
      await code(reserve(t, args(id, { feeBudget: budget, now: NOW + DAY })))
    ).toBe('ALLOWED')
  })

  it('later grants commit at most half the fee budget; first grants keep the other half', async () => {
    const t = convexTest(schema, modules)
    const [a, b, c] = [await started(t), await started(t), await started(t)]
    const budget = FEE * BigInt(4)
    const key = (u: Id<'users'>) =>
      reserve(
        t,
        args(u, { kind: 'key', devicePublicKey: device(), feeBudget: budget })
      )
    expect(await code(key(a))).toBe('ALLOWED')
    expect(await code(key(b))).toBe('ALLOWED')
    // The day's budget has room for two more grants, but not for later ones.
    expect(await outcome(key(c))).toEqual({
      code: 'PRACTICE_BUSY',
      message: "Today's practice money is given out. Come back tomorrow.",
    })
    expect(await code(reserve(t, args(c, { feeBudget: budget })))).toBe(
      'PRACTICE_BUSY'
    )
    expect(await laterFee(t)).toBe((FEE * BigInt(2)).toString())
    for (let i = 0; i < 2; i++) {
      expect(
        await code(
          reserve(
            t,
            args(await user(t), { kind: 'session', feeBudget: budget })
          )
        )
      ).toBe('ALLOWED')
    }
    expect(await dayFee(t)).toBe(budget.toString())
    expect(await laterFee(t)).toBe((FEE * BigInt(2)).toString())
  })

  it('first grants may use the whole fee budget, and later grants then wait for the next UTC day', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const budget = FEE * BigInt(2)
    for (let i = 0; i < 2; i++) {
      expect(
        await code(
          reserve(
            t,
            args(await user(t), { kind: 'session', feeBudget: budget })
          )
        )
      ).toBe('ALLOWED')
    }
    expect(
      await code(
        reserve(
          t,
          args(id, {
            kind: 'key',
            devicePublicKey: device(),
            feeBudget: budget,
          })
        )
      )
    ).toBe('PRACTICE_BUSY')
    expect(await laterFee(t)).toBe('0')
  })

  it("a reader's fourth later grant of the day is refused while the later half has room; one closed unsigned does not count", async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const day = new Date(NOW).toISOString().slice(0, 10)
    // Three later grants today that committed a fee: renewals, which no
    // other daily limit counts.
    const seeded = await t.run(async (ctx) => {
      const first = (await ctx.db.query('practiceGrants').first())!
      const ids = []
      for (let i = 0; i < LATER_FEES_PER_DAY; i++) {
        ids.push(
          await ctx.db.insert('practiceGrants', {
            userId: id,
            reader: first.reader,
            kind: 'key',
            amount: '0',
            feeStroops: FEE.toString(),
            replaces: i,
            expectedEvent: 'session_granted',
            day,
            status: 'sent',
            txHash: `seed-${i}`,
            indexedAt: NOW,
            createdAt: NOW,
            updatedAt: NOW,
          })
        )
      }
      return ids
    })
    expect(LATER_FEES_PER_DAY).toBe(3)
    const key = () =>
      reserve(t, args(id, { kind: 'key', devicePublicKey: device() }))
    expect(await outcome(key())).toEqual({
      code: 'PRACTICE_TODAY_USED',
      message: "You have had today's practice money. Come back tomorrow.",
    })
    // One of them closed before it was signed: its fee came back.
    await t.run((ctx) =>
      ctx.db.patch(seeded[0]!, { status: 'failed', txHash: undefined })
    )
    expect(await code(key())).toBe('ALLOWED')
  })

  it('two first grants at once under a one-grant fee budget: exactly one is allowed', async () => {
    const t = convexTest(schema, modules)
    await cursor(t)
    const readers = [await user(t), await user(t)]
    // The sessions first, so the clock is not mocked while both run.
    const calls = []
    for (const u of readers)
      calls.push({
        ...args(u, { kind: 'session', feeBudget: FEE }),
        sessionId: await passkeySession(t, u, NOW),
      })
    const codes = await Promise.all(calls.map((a) => code(reserve(t, a))))
    expect([...codes].sort()).toEqual(['ALLOWED', 'PRACTICE_BUSY'])
    expect(await grantCount(t)).toBe(1)
    expect(await dayFee(t)).toBe(FEE.toString())
  })

  it('a grant closed before it was signed gives its fee back; one closed by force after signing keeps it', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const unsigned = await reserve(
      t,
      args(id, { kind: 'key', devicePublicKey: device() })
    )
    await t.mutation(internal.practiceStore.fail, {
      grantId: unsigned.grantId,
      error: 'SPONSOR_FEE_OVER_CAP',
      now: NOW,
    })
    expect(await dayFee(t)).toBe('0')
    expect(await laterFee(t)).toBe('0')

    const signed = await reserve(
      t,
      args(id, { kind: 'key', devicePublicKey: device() })
    )
    await t.run((ctx) =>
      ctx.db.patch(signed.grantId, { txHash: 'cd'.repeat(32), maxTime: 1 })
    )
    await t.mutation(internal.practiceStore.fail, {
      grantId: signed.grantId,
      error: 'SPONSOR_TX_FAILED',
      force: true,
      now: NOW,
    })
    expect(await dayFee(t)).toBe(FEE.toString())
    expect(await laterFee(t)).toBe(FEE.toString())
  })

  it('a daily grant whose tokens are already there sends nothing and commits no fee', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    await t.run(async (ctx) => {
      const acct = (await ctx.db.query('tabAccounts').first())!
      const ten = (AMOUNT * BigInt(10)).toString()
      await ctx.db.patch(acct._id, { gift: ten, confirmedBalance: ten })
    })
    // Even with no fee budget left, a grant that sends nothing goes on.
    const r = await reserve(t, args(id, { feeBudget: BigInt(0) }))
    expect(r.amount).toBe('0')
    expect(r.raiseKeyId).toBe(0)
    expect((await t.run((ctx) => ctx.db.get(r.grantId)))?.feeStroops).toBe(
      undefined
    )
    expect(await dayFee(t)).toBe('0')
  })
})

describe('practiceStore.limits: the limits in force, for an operator', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('answers the constants and the key life in force, numbers only', async () => {
    const t = convexTest(schema, modules)
    vi.stubEnv('PRACTICE_KEY_DAYS', '')
    expect(await t.query(internal.practiceStore.limits, {})).toEqual({
      maxKeyDays: 7,
      keyDays: 7,
      renewalPasskeyDays: 30,
      keysPerDay: 2,
      laterFeesPerDay: LATER_FEES_PER_DAY,
      deployWaitShortStepMs: 2_000,
      deployWaitShortChecks: 6,
      deployWaitChecks: 41,
    })
    vi.stubEnv('PRACTICE_KEY_DAYS', '2')
    expect((await t.query(internal.practiceStore.limits, {})).keyDays).toBe(2)
    // An invalid setting reads as null, never a throw.
    vi.stubEnv('PRACTICE_KEY_DAYS', '9')
    expect(
      (await t.query(internal.practiceStore.limits, {})).keyDays
    ).toBeNull()
    vi.stubEnv('PRACTICE_KEY_DAYS', 'x')
    expect(
      (await t.query(internal.practiceStore.limits, {})).keyDays
    ).toBeNull()
  })

  it('answers the deploy wait the scheduler uses, from the same constants', async () => {
    const t = convexTest(schema, modules)
    const p = await import('../../convex/practice')
    const l = await t.query(internal.practiceStore.limits, {})
    expect(l.deployWaitShortStepMs).toBe(p.DEPLOY_WAIT_SHORT_STEP_MS)
    expect(l.deployWaitShortChecks).toBe(p.DEPLOY_WAIT_SHORT_CHECKS)
    expect(l.deployWaitChecks).toBe(p.DEPLOY_WAIT_CHECKS)
    // The steps the scheduler takes match what the query reports.
    expect(p.deployWaitStep(1)).toBe(0)
    expect(p.deployWaitStep(2)).toBe(l.deployWaitShortStepMs)
    expect(p.deployWaitStep(l.deployWaitShortChecks)).toBe(
      l.deployWaitShortStepMs
    )
    expect(p.deployWaitStep(l.deployWaitShortChecks + 1)).toBe(
      p.DEPLOY_WAIT_STEP_MS
    )
  })

  it('is internal, not public', () => {
    const fn = limitsQuery as unknown as {
      isQuery?: boolean
      isInternal?: boolean
      isPublic?: boolean
    }
    expect(fn.isQuery).toBe(true)
    expect(fn.isInternal).toBe(true)
    expect(fn.isPublic).toBeFalsy()
  })
})

describe('asking again for a sent first grant', () => {
  const OLD = StrKey.encodeContract(Buffer.alloc(32, 7))
  const NEW = StrKey.encodeContract(Buffer.alloc(32, 8))
  const KEY = 'ab'.repeat(32)

  it('a sent first grant whose account moved to another address is not answered as open', async () => {
    const t = convexTest(schema, modules)
    const userId = await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        username: 'reader',
        email: 'reader@example.test',
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('passkeyCredentials', {
        userId,
        credentialId: 'cred-1',
        publicKey: 'pk',
        publicKeyRaw: '04'.padEnd(130, '0'),
        userHandle: 'handle',
        rpId: 'localhost',
        counter: 0,
        backupEligible: true,
        backedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
        // `replace` gave the passkey a new address; the old one is retired.
        account: {
          contractId: NEW,
          salt: '11'.repeat(32),
          deployer: 'G',
          network: PASSPHRASE,
          stage: 'pending',
          attempts: 0,
          retired: [
            {
              contractId: OLD,
              salt: '00'.repeat(32),
              deployer: 'G',
              reason: 'deployer_changed',
              at: NOW,
            },
          ],
          updatedAt: NOW,
        },
        createdAt: NOW,
        lastUsedAt: NOW,
      })
      await ctx.db.insert('practiceGrants', {
        userId,
        reader: OLD,
        kind: 'session',
        amount: '1000000',
        devicePublicKey: KEY,
        beforeDeploy: true,
        expectedEvent: 'session_granted',
        day: '2026-11-28',
        status: 'sent',
        txHash: 'aa'.repeat(32),
        ledger: 1000,
        createdAt: NOW,
        updatedAt: NOW,
      })
      return userId
    })
    const replay = await t.query(internal.practiceStore.deviceReplay, {
      userId,
      devicePublicKey: KEY,
      kind: 'session',
      day: '2026-11-28',
      passphrase: PASSPHRASE,
    })
    expect(replay?.status).toBe('sent')
    expect(replay?.account).toBe('failed')
  })
})

describe('a first tip signed before its gift is reserved', () => {
  /** A first-tip hold of the reader on `devicePublicKey`, made at `NOW`. */
  async function holdOf(
    t: T,
    userId: Id<'users'>,
    devicePublicKey: string,
    o: { status?: 'unsigned' | 'held' | 'failed'; expiresAt?: number } = {}
  ) {
    await t.run(async (ctx) => {
      const authorId = await ctx.db.insert('users', {
        username: `w${Math.random().toString(16).slice(2, 10)}`,
        email: `${Math.random().toString(16).slice(2)}@example.test`,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const articleId = await ctx.db.insert('articles', {
        slug: 'held',
        title: 'held',
        content: { type: 'doc', content: [] },
        published: true,
        authorId,
        authorUsername: 'held',
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('firstTipHolds', {
        userId,
        requestId: `press-${Math.random().toString(16).slice(2)}`,
        status: o.status ?? 'held',
        devicePublicKey,
        reader: 'C'.padEnd(56, 'A'),
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabContractId: StrKey.encodeContract(Buffer.alloc(32, 7)),
        articleId,
        writerAddress: 'G'.padEnd(56, 'A'),
        amountCents: 100,
        amount: '1',
        priceUsd: 0.2,
        priceSource: 'test',
        priceFetchedAt: NOW,
        clientRef: '00'.repeat(16),
        contentHash: '00'.repeat(32),
        articleKey: '00'.repeat(32),
        highlightId: null,
        signature: o.status === 'unsigned' ? undefined : 'ab'.repeat(64),
        day: '2026-11-28',
        expiresAt: o.expiresAt ?? NOW + 10 * 60_000,
        createdAt: NOW - 1_000,
        updatedAt: NOW,
      })
    })
  }

  /** The `hold_ready` stage lines the call logged. */
  async function readyLines(call: () => Promise<unknown>) {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await call()
      return log.mock.calls.filter((c) => {
        try {
          const line = JSON.parse(String(c[0]))
          return line.code === 'FIRST_TIP_STAGE' && line.stage === 'hold_ready'
        } catch {
          return false
        }
      }).length
    } finally {
      log.mockRestore()
    }
  }

  it('a signed hold is ready when its gift is reserved', async () => {
    const t = convexTest(schema, modules)
    await cursor(t)
    const id = await user(t)
    const key = device()
    await holdOf(t, id, key)
    expect(
      await readyLines(() =>
        reserve(t, args(id, { kind: 'session', devicePublicKey: key }))
      )
    ).toBe(1)
  })

  it.each([
    ['an unsigned hold', { status: 'unsigned' as const }, false],
    ['a failed hold', { status: 'failed' as const }, false],
    ['an expired hold', { expiresAt: NOW - 1 }, false],
    ['a hold on another key', {}, true],
  ])('%s is not ready at the reservation', async (_name, o, other) => {
    const t = convexTest(schema, modules)
    await cursor(t)
    const id = await user(t)
    const key = device()
    await holdOf(t, id, other ? device() : key, o)
    expect(
      await readyLines(() =>
        reserve(t, args(id, { kind: 'session', devicePublicKey: key }))
      )
    ).toBe(0)
  })

  it('a key for a started reader is no first gift', async () => {
    const t = convexTest(schema, modules)
    const id = await started(t)
    const key = device()
    await holdOf(t, id, key)
    expect(
      await readyLines(() =>
        reserve(t, args(id, { kind: 'key', devicePublicKey: key }))
      )
    ).toBe(0)
  })

  it('a hold of another reader is not ready at this reservation', async () => {
    const t = convexTest(schema, modules)
    await cursor(t)
    const id = await user(t)
    const key = device()
    await holdOf(t, await user(t), key)
    expect(
      await readyLines(() =>
        reserve(t, args(id, { kind: 'session', devicePublicKey: key }))
      )
    ).toBe(0)
  })
})
