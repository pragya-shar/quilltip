/**
 * "Stop tips from other devices" on the server (convex/lib/passkey/stopOthers):
 * the stopped device's sign-in gives it no new key either, so it has to use
 * the passkey again. The browser that asked keeps its own key and its own
 * sign-in, and a key the page stops by itself ends no sign-in at all.
 */
import { convexTest } from 'convex-test'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { DAY_LEDGERS } from '../../convex/lib/chain/tabLedger'
import { renewalMessage } from '../../lib/balance/renewal'
import {
  EPOCH,
  LEDGER,
  PASSPHRASE,
  READER as WALLET,
  T0,
  TAB,
  as,
  errorCode,
  modules,
  seed,
  withTabEnv,
} from './tab-kit'
import { pageOf } from './fixtures/pageCaller'

withTabEnv()
beforeEach(() => vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true'))

const MIN = 60_000
const HOUR = 60 * MIN
const READER = StrKey.encodeContract(Buffer.alloc(32, 9))
const GIFT = BigInt(400_000_000)
/** The key ids the two devices of `world` hold. */
const PHONE = 0
const LAPTOP = 1

let devices = 0
const newDevice = () => (++devices).toString(16).padStart(64, 'c')

/**
 * A reader with a passkey account and practice money, with a live granted
 * key on a phone and one on a laptop. `at` moves the server's clock.
 */
async function world(o: { liveKeys?: boolean } = {}) {
  const t = convexTest(schema, modules)
  const phone = Keypair.random()
  const laptop = Keypair.random()
  const userId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'reader1',
      email: 'reader1@example.test',
      stellarAddress: READER,
      stellarAddressVerifiedAt: T0,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: T0,
      updatedAt: T0,
    })
    await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: 'cred-reader1',
      publicKey: 'pk',
      publicKeyRaw: '04'.padEnd(130, '0'),
      userHandle: 'handle',
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: READER,
        salt: '00'.repeat(32),
        deployer: 'G',
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        updatedAt: T0,
      },
      createdAt: T0,
      lastUsedAt: T0,
    })
    await ctx.db.insert('authAccounts', {
      userId,
      provider: 'passkey',
      providerAccountId: 'cred-reader1',
    })
    await ctx.db.insert('chainCursor', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      lastLedger: LEDGER,
      lastLedgerCloseTime: Math.floor(T0 / 1000),
      latestLedger: LEDGER,
      oldestLedger: LEDGER - 100_000,
      lagLedgers: 0,
      status: 'OK',
      updatedAt: T0,
    })
    // The first gift made the phone's key a day ago; the laptop's came after.
    const before = T0 - 24 * HOUR
    for (const [keyId, kind] of (['session', 'key'] as const).entries()) {
      await ctx.db.insert('practiceGrants', {
        userId,
        reader: READER,
        kind,
        amount: kind === 'session' ? GIFT.toString() : '0',
        ...(kind === 'session' ? { cents: 500 } : {}),
        devicePublicKey: newDevice(),
        credentialId: 'cred-reader1',
        day: new Date(before).toISOString().slice(0, 10),
        status: 'sent',
        txHash: `${keyId}`.repeat(64),
        keyId,
        validUntil: LEDGER + 7 * DAY_LEDGERS,
        indexedAt: before,
        createdAt: before,
        updatedAt: before,
      })
    }
    const tabAccountId = await ctx.db.insert('tabAccounts', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      userId,
      readerAddress: READER,
      tabContractId: TAB,
      settledSinceBalance: [],
      confirmedBalance: GIFT.toString(),
      gift: GIFT.toString(),
      outstanding: '0',
      acceptedToday: '0',
      acceptedDay: '2026-12-01',
      status: 'OPEN',
      pendingKeys: [],
      createdAt: T0,
      updatedAt: T0,
    })
    for (const [keyId, held] of [phone, laptop].entries()) {
      await ctx.db.insert('tabSessionKeys', {
        network: 'TESTNET',
        chainEpoch: EPOCH,
        tabAccountId,
        keyId,
        publicKey: Buffer.from(held.rawPublicKey()).toString('hex'),
        validUntilLedger: LEDGER + 7 * DAY_LEDGERS,
        spendLimit: GIFT.toString(),
        spentOnChain: '0',
        acceptedTotal: '0',
        revoked: o.liveKeys === false,
        extractable: false,
        granted: true,
        createdAt: T0,
        updatedAt: T0,
      })
    }
    return userId
  })

  const at = (ms: number) => vi.setSystemTime(ms)
  /** A sign-in with the passkey now: the step after its proof is checked. */
  const signIn = async () => {
    const row = await t.run((ctx) =>
      ctx.db.query('passkeyCredentials').unique()
    )
    const { sessionId } = await t.mutation(internal.passkeys.recordSignIn, {
      rowId: row!._id,
      counter: row!.counter + 1,
      backedUp: true,
      nonce: `assertion-${row!.counter + 1}`,
      origin: 'http://localhost:3000',
      rpId: 'localhost',
      expiresAt: Date.now() + 2 * MIN,
    })
    return sessionId
  }
  type Session = Id<'authSessions'>
  const from = (sessionId: Session) => pageOf(t, `${userId}|${sessionId}`)
  /** The reader's press, as the page sends it. */
  const press = (sessionId: Session, keyId: number) =>
    from(sessionId).mutation(api.tabs.prepareRevokeKey, {
      keyId,
      readerAddress: READER,
      otherDevice: true,
    })
  /** A stop the page sends by itself. */
  const pageStop = (sessionId: Session, keyId: number) =>
    from(sessionId).mutation(api.tabs.prepareRevokeKey, {
      keyId,
      readerAddress: READER,
    })
  const reserve = async (
    kind: 'key' | 'gift',
    sessionId: Session | undefined,
    more: {
      devicePublicKey?: string
      renewal?: { replaces: number; nonce: string; signature: string }
      renewOnly?: boolean
    } = {}
  ) => {
    await t.run(async (ctx) => {
      const row = await ctx.db.query('xlmPriceCache').first()
      if (row) return ctx.db.patch(row._id, { fetchedAt: Date.now() })
      await ctx.db.insert('xlmPriceCache', {
        priceUsd: 0.125,
        source: 'test',
        fetchedAt: Date.now(),
      } as never)
    })
    return t.mutation(internal.practiceStore.reserve, {
      userId,
      kind,
      cents: kind === 'key' ? 0 : 500,
      marginPct: 0,
      minGrantStroops: '10000000',
      passphrase: PASSPHRASE,
      tabContractId: TAB,
      chainEpoch: EPOCH,
      dailyBudgetStroops: (GIFT * BigInt(100)).toString(),
      totalBudgetStroops: (GIFT * BigInt(1000)).toString(),
      readerDailyStroops: (GIFT * BigInt(10)).toString(),
      readerTotalStroops: (GIFT * BigInt(100)).toString(),
      dailyFeeBudgetStroops: '100000000000',
      keyDays: 7,
      now: Date.now(),
      ...(sessionId ? { sessionId } : {}),
      ...more,
    })
  }
  const grants = () => t.run((ctx) => ctx.db.query('practiceGrants').collect())
  /** Whether this session gets a key for a browser with none. */
  const newKey = async (sessionId: Session) => {
    const before = await grants()
    const answer = await errorCode(
      reserve('key', sessionId, { devicePublicKey: newDevice() })
    )
    const after = await grants()
    // A refusal reserves nothing.
    expect(after).toHaveLength(before.length + (answer === 'no error' ? 1 : 0))
    // The key is not waited for by the next one.
    for (const g of after.slice(before.length))
      await t.mutation(internal.practiceStore.fail, {
        grantId: g._id,
        error: 'TEST',
        now: Date.now(),
      })
    return answer === 'no error' ? 'a new key' : answer
  }
  const credential = () =>
    t.run((ctx) => ctx.db.query('passkeyCredentials').unique())
  const keys = () =>
    t.run(async (ctx) =>
      (await ctx.db.query('tabSessionKeys').collect()).map((k) => k.revoked)
    )
  const claim = (grantId: Id<'practiceGrants'>) =>
    t.mutation(internal.practiceStore.claimToSign, {
      grantId,
      claim: 'run',
      now: Date.now(),
    })
  const live = (grantId: Id<'practiceGrants'>) =>
    t.query(internal.practiceStore.grantSessionLive, { grantId })
  /** The proof that a browser held `old`, for its next key. */
  const renewal = async (
    sessionId: Session,
    old: Keypair,
    replaces: number,
    newKey: string
  ) => {
    const { nonce } = await from(sessionId).mutation(
      api.practiceStore.renewalChallenge,
      {}
    )
    const message = renewalMessage({
      passphrase: PASSPHRASE,
      reader: READER,
      replaces,
      newKey,
      nonce,
    })
    return {
      replaces,
      nonce,
      signature: Buffer.from(old.sign(Buffer.from(message))).toString('hex'),
    }
  }
  return {
    t,
    userId,
    phone,
    laptop,
    at,
    signIn,
    from,
    press,
    pageStop,
    reserve,
    grants,
    newKey,
    credential,
    keys,
    claim,
    live,
    renewal,
  }
}
const grantOf = (r: object) => (r as { grantId: Id<'practiceGrants'> }).grantId

describe('the phone signed in last, and a laptop signed in earlier asks for the stop', () => {
  /** The laptop signed in an hour ago, the phone five minutes ago. */
  async function phoneIsNewest() {
    const w = await world()
    w.at(T0)
    const laptop = await w.signIn()
    w.at(T0 + HOUR)
    const phone = await w.signIn()
    w.at(T0 + HOUR + 5 * MIN)
    return { w, laptop, phone }
  }

  it('the phone gets no new key, and the laptop is asked for the passkey', async () => {
    const { w, laptop, phone } = await phoneIsNewest()
    // Before the stop the phone's sign-in is enough.
    expect(await w.newKey(phone)).toBe('a new key')
    await w.press(laptop, PHONE)
    expect(await w.keys()).toEqual([true, false])
    expect(await w.newKey(phone)).toBe('SIGN_IN_AGAIN')
    expect(await w.newKey(laptop)).toBe('SIGN_IN_AGAIN')
  })

  it.each(['laptop', 'phone'])(
    'the next sign-in with the passkey, on the %s, gets a key',
    async () => {
      const { w, laptop, phone } = await phoneIsNewest()
      await w.press(laptop, PHONE)
      w.at(T0 + HOUR + 6 * MIN)
      const again = await w.signIn()
      expect(await w.newKey(again)).toBe('a new key')
      // It brings no earlier sign-in back.
      expect(await w.newKey(phone)).toBe('SIGN_IN_AGAIN')
    }
  )

  it('the phone asking for a stop itself gets nothing back', async () => {
    const { w, laptop, phone } = await phoneIsNewest()
    await w.press(laptop, PHONE)
    const ended = (await w.credential())!.keyUsesFrom
    // Its sign-in is still the newest one, which a stop otherwise spares.
    await w.press(phone, LAPTOP)
    expect((await w.credential())!.keyUsesFrom).toBe(ended)
    expect(await w.newKey(phone)).toBe('SIGN_IN_AGAIN')
  })

  it('a gift that needs a new key is refused in the same way', async () => {
    const w = await world({ liveKeys: false })
    w.at(T0)
    const laptop = await w.signIn()
    w.at(T0 + HOUR)
    const phone = await w.signIn()
    await w.press(laptop, PHONE)
    const gift = () =>
      w.reserve('gift', phone, { devicePublicKey: newDevice() })
    const before = await w.grants()
    expect(await errorCode(gift())).toBe('SIGN_IN_AGAIN')
    expect(await w.grants()).toEqual(before)
  })
})

describe('the laptop signed in last and asks for the stop', () => {
  /** The phone signed in five minutes ago, the laptop one minute ago. */
  async function laptopIsNewest() {
    const w = await world()
    w.at(T0)
    const phone = await w.signIn()
    w.at(T0 + 4 * MIN)
    const laptop = await w.signIn()
    w.at(T0 + 5 * MIN)
    return { w, laptop, phone }
  }

  it('the laptop is not asked for the passkey again, and the phone gets no new key', async () => {
    const { w, laptop, phone } = await laptopIsNewest()
    await w.press(laptop, PHONE)
    expect(await w.newKey(laptop)).toBe('a new key')
    expect(await w.newKey(phone)).toBe('SIGN_IN_AGAIN')
  })

  it('the phone asking for a stop after that gets nothing back', async () => {
    const { w, laptop, phone } = await laptopIsNewest()
    await w.press(laptop, PHONE)
    await w.press(phone, LAPTOP)
    expect(await w.newKey(phone)).toBe('SIGN_IN_AGAIN')
    // The laptop's next key needs the passkey: a stop from another device.
    expect(await w.newKey(laptop)).toBe('SIGN_IN_AGAIN')
  })

  it('two stops in a row leave the laptop as one does', async () => {
    const { w, laptop, phone } = await laptopIsNewest()
    await w.press(laptop, PHONE)
    const once = await w.credential()
    await w.press(laptop, PHONE)
    expect(await w.credential()).toEqual(once)
    expect(await w.newKey(laptop)).toBe('a new key')
    expect(await w.newKey(phone)).toBe('SIGN_IN_AGAIN')
  })

  it('its sign-in still lasts ten minutes and no longer', async () => {
    const { w, laptop } = await laptopIsNewest()
    await w.press(laptop, PHONE)
    w.at(T0 + 14 * MIN + 1_000)
    expect(await w.newKey(laptop)).toBe('SIGN_IN_AGAIN')
  })
})

describe('a stop the page sends by itself', () => {
  it('changes nothing on the passkey, and the sign-in just made still gets a key', async () => {
    const w = await world()
    w.at(T0)
    const older = await w.signIn()
    w.at(T0 + HOUR)
    const newest = await w.signIn()
    const before = await w.credential()
    expect(before!.keyUsesFrom).toBeUndefined()
    // From the browser that just signed in, and from one signed in before.
    await w.pageStop(newest, PHONE)
    await w.pageStop(older, LAPTOP)
    expect(await w.keys()).toEqual([true, true])
    expect(await w.credential()).toEqual(before)
    expect(await w.newKey(newest)).toBe('a new key')
  })

  it('does not undo a stop the reader asked for', async () => {
    const w = await world()
    w.at(T0)
    const laptop = await w.signIn()
    w.at(T0 + HOUR)
    const phone = await w.signIn()
    await w.press(laptop, PHONE)
    const ended = await w.credential()
    await w.pageStop(phone, PHONE)
    expect(await w.credential()).toEqual(ended)
    expect(await w.newKey(phone)).toBe('SIGN_IN_AGAIN')
  })
})

describe('a key asked for before the stop and not signed yet', () => {
  /** Asked for by the phone; the laptop then stops it. */
  async function asked(o: { laptopIsNewest: boolean }) {
    const w = await world()
    w.at(T0)
    const early = o.laptopIsNewest ? null : await w.signIn()
    w.at(T0 + HOUR)
    const phone = await w.signIn()
    const grantId = grantOf(
      await w.reserve('key', phone, { devicePublicKey: newDevice() })
    )
    w.at(T0 + HOUR + MIN)
    const laptop = early ?? (await w.signIn())
    return { w, phone, laptop, grantId }
  }
  const refused = { ok: false, why: 'refused', code: 'SIGN_IN_AGAIN' }

  it.each([true, false])(
    'is not signed (the laptop signed in last: %s)',
    async (laptopIsNewest) => {
      const { w, laptop, grantId } = await asked({ laptopIsNewest })
      expect(await w.live(grantId)).toBe(true)
      await w.press(laptop, PHONE)
      expect(await w.live(grantId)).toBe(false)
      expect(await w.claim(grantId)).toEqual(refused)
      const row = await w.t.run((ctx) => ctx.db.get(grantId))
      expect(row!.signClaim).toBeUndefined()
    }
  )

  it("goes on after a later sign-in alone, and after the page's own stops", async () => {
    const { w, laptop, grantId } = await asked({ laptopIsNewest: true })
    await w.pageStop(laptop, PHONE)
    expect(await w.live(grantId)).toBe(true)
    expect(await w.claim(grantId)).toEqual({ ok: true })
  })

  it('goes on when it is the laptop’s own', async () => {
    const w = await world()
    const laptop = await w.signIn()
    const grantId = grantOf(
      await w.reserve('key', laptop, { devicePublicKey: newDevice() })
    )
    await w.press(laptop, PHONE)
    expect(await w.live(grantId)).toBe(true)
    expect(await w.claim(grantId)).toEqual({ ok: true })
  })

  it('a session with no passkey use on record is refused only once there is a stop', async () => {
    const { w, laptop, phone, grantId } = await asked({ laptopIsNewest: false })
    await w.t.run(async (ctx) => {
      const binding = await ctx.db
        .query('passkeySessionBindings')
        .withIndex('by_session', (q) => q.eq('sessionId', phone))
        .unique()
      await ctx.db.delete(binding!._id)
    })
    expect(await w.live(grantId)).toBe(true)
    await w.press(laptop, PHONE)
    expect(await w.live(grantId)).toBe(false)
    expect(await w.claim(grantId)).toEqual(refused)
  })

  it('is not signed when the stop comes after the claim', async () => {
    const { w, laptop, grantId } = await asked({ laptopIsNewest: false })
    const sign = () =>
      w.t.mutation(internal.practiceStore.markSigned, {
        grantId,
        txHash: 'b'.repeat(64),
        maxTime: Math.floor(Date.now() / 1000) + 60,
        claim: 'run',
        beforeSign: true,
        now: Date.now(),
      })
    expect(await w.claim(grantId)).toEqual({ ok: true })
    await w.press(laptop, PHONE)
    expect(await errorCode(sign())).toBe('SIGN_IN_AGAIN')
    const row = await w.t.run((ctx) => ctx.db.get(grantId))
    expect(row).toMatchObject({ status: 'pending' })
    expect(row!.txHash).toBeUndefined()
  })

  it('one already signed stays as it is', async () => {
    const { w, laptop, grantId } = await asked({ laptopIsNewest: false })
    await w.t.mutation(internal.practiceStore.markSigned, {
      grantId,
      txHash: 'b'.repeat(64),
      maxTime: Math.floor(Date.now() / 1000) + 60,
      now: Date.now(),
    })
    const signed = await w.t.run((ctx) => ctx.db.get(grantId))
    await w.press(laptop, PHONE)
    expect(await w.claim(grantId)).toEqual({ ok: false, why: 'closed' })
    expect(await w.t.run((ctx) => ctx.db.get(grantId))).toEqual(signed)
  })
})

describe("this browser's own live key", () => {
  it('stays on, gets the next gift and renews, all with no passkey', async () => {
    const w = await world()
    const laptop = await w.signIn()
    w.at(T0 + HOUR)
    await w.signIn()
    await w.press(laptop, PHONE)
    expect(await w.keys()).toEqual([true, false])
    // Half of the gift is spent: the next one raises the laptop's key.
    await w.t.run(async (ctx) => {
      const account = await ctx.db.query('tabAccounts').unique()
      await ctx.db.patch(account!._id, {
        confirmedBalance: (GIFT / BigInt(2)).toString(),
        gift: (GIFT / BigInt(2)).toString(),
      })
    })
    const gift = await w.reserve('gift', laptop)
    expect(gift).toMatchObject({ raiseKeyId: LAPTOP, newKey: false })
    // Also when the row names the session it was asked from: the raise took
    // no consent from it.
    await w.t.run((ctx) => ctx.db.patch(grantOf(gift), { sessionId: laptop }))
    expect(await w.live(grantOf(gift))).toBe(true)
    expect(await w.claim(grantOf(gift))).toEqual({ ok: true })
    await w.t.mutation(internal.practiceStore.fail, {
      grantId: grantOf(gift),
      error: 'TEST',
      now: Date.now(),
    })
    // Near its end the laptop's key alone renews itself.
    await w.t.run(async (ctx) => {
      for (const k of await ctx.db.query('tabSessionKeys').collect())
        await ctx.db.patch(k._id, { validUntilLedger: LEDGER + 30 })
      for (const g of await ctx.db.query('practiceGrants').collect())
        if (g.validUntil !== undefined)
          await ctx.db.patch(g._id, { validUntil: LEDGER + 30 })
    })
    const next = newDevice()
    const renewed = await w.reserve('key', laptop, {
      devicePublicKey: next,
      renewal: await w.renewal(laptop, w.laptop, LAPTOP, next),
      renewOnly: true,
    })
    expect(renewed).toMatchObject({ newKey: true })
    expect(await w.claim(grantOf(renewed))).toEqual({ ok: true })
    // The stopped phone's key does not.
    const lost = newDevice()
    expect(
      await w.reserve('key', laptop, {
        devicePublicKey: lost,
        renewal: await w.renewal(laptop, w.phone, PHONE, lost),
        renewOnly: true,
      })
    ).toEqual({ refused: 'PRACTICE_NOT_RENEWABLE' })
  })
})

describe('a stop that does not happen, and a reader with no passkey', () => {
  it.each([
    ['another balance', { readerAddress: WALLET }, 'TAB_READER_CHANGED'],
    ['an unknown key', { keyId: 9 }, 'TAB_KEY_UNKNOWN'],
  ])('for %s ends no sign-in', async (_name, wrong, code) => {
    const w = await world()
    const laptop = await w.signIn()
    w.at(T0 + HOUR)
    const phone = await w.signIn()
    const before = await w.credential()
    expect(
      await errorCode(
        w.from(laptop).mutation(api.tabs.prepareRevokeKey, {
          keyId: PHONE,
          readerAddress: READER,
          otherDevice: true,
          ...wrong,
        })
      )
    ).toBe(code)
    expect(await w.credential()).toEqual(before)
    expect(await w.keys()).toEqual([false, false])
    expect(await w.newKey(phone)).toBe('a new key')
  })

  it('stops the key of a reader who pays from a wallet, and writes no passkey row', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await as(t, s.readerId).mutation(api.tabs.prepareRevokeKey, {
      keyId: 0,
      readerAddress: WALLET,
      otherDevice: true,
    })
    const rows = await t.run(async (ctx) => ({
      keys: await ctx.db.query('tabSessionKeys').collect(),
      passkeys: await ctx.db.query('passkeyCredentials').collect(),
    }))
    expect(rows.keys).toMatchObject([{ revoked: true, revokedInApp: true }])
    expect(rows.passkeys).toEqual([])
  })
})
