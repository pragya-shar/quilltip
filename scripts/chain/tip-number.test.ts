/// <reference types="vite/client" />
/**
 * The number a press is compared with (`convex/lib/chain/tipRevision.ts`): a
 * press is no tip when another tip was prepared or accepted, or a withdrawal
 * ended, between its finger and its prepare, and its page did not know of
 * that. The real public functions, and events through the index.
 */
import { ConvexError } from 'convex/values'
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import {
  DAY_LEDGERS,
  LEDGER_SECONDS,
  MOST_JOINS,
  MOST_JOINS_ASKED,
  MOST_OF_ONE_PRESS,
  MOST_OF_A_DAY,
  MOST_RENEWAL_TIPS,
  MOST_SAVED_SINCE,
  MOST_TIP_ROWS,
  TAB_PREPARE_TTL_MS,
  TIP_CLOSED_MARGIN_MS,
  askJoins,
  newDebitBudget,
  noteClosingEnd,
  type PreparedTabTip,
  type PressAnswer,
} from '../../convex/lib/chain/tabLedger'
import {
  START_TEXT,
  isPageId,
  renewRevisions,
} from '../../convex/lib/chain/tipRevision'
import { bytesToHex, hexToBytes } from '../../convex/lib/chain/ids'
import {
  networkIdOf,
  receiptLeafHex,
  receiptsRootHex,
  voucherPayloadBytes,
} from '../../convex/lib/chain/voucher'
import { leftoverKeys, leftoverStep } from '../../lib/payments/leftovers'
import type { OutboxEntry } from '../../lib/payments/outbox'
import {
  EXPIRED_CONFIRMED,
  OUTCOME_LOST,
  PREPARE_KEY,
  type RequestAnswer,
} from '../../lib/payments/reconcile'
import { crossed as stopsPress } from '../../lib/payments/crossedPress'
import { publicKeyOf, signEd25519 } from '../../lib/stellar/v2/tab/encoding'
import { TIP_OUTCOMES } from '../../system/money/tipOutcome'
import { pageOf } from './fixtures/pageCaller'
import { wholeStore } from './fixtures/wholeStore'
import {
  HIGHLIGHT,
  HIGHLIGHT_PREFIX,
  LEDGER,
  PASSPHRASE,
  READER,
  SESSION_PUBLIC,
  SESSION_SEED,
  T0,
  XLM,
  as,
  declareKey,
  errorCode,
  ev,
  ingest,
  modules,
  receiptStatuses,
  seed,
  setLedger,
  withTabEnv,
  type Prepared,
} from './tab-kit'

withTabEnv()

const TEN = BigInt(10) * XLM
const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
const START = `${START_TEXT}:0`
/** The longest line that a tip can name, in letters of three bytes. */
const LONGEST = 'अ'.repeat(5_000)
/** The reader's second key: another device. */
const OTHER_SEED = new Uint8Array(32).fill(77)
const OTHER_PUBLIC = bytesToHex(publicKeyOf(OTHER_SEED))

type Answer = PreparedTabTip & PressAnswer
type Kind = 'article' | 'line' | 'other'
type Ask = {
  id?: string
  /** The press. `null`: a page of an earlier release, which names none. */
  press?: string | null
  /** The number at the finger; by default the present one. */
  seen?: string | null
  /** The presses it names. `null`: it brings no list. */
  left?: string[] | null
  /** The first press of the tip it goes on with. */
  first?: string
  replaces?: string
  kind?: Kind
  key?: number
  cents?: number
}

const newPress = () => crypto.randomUUID()

async function world({ transactionLimits = false } = {}) {
  const t = convexTest({ schema, modules, transactionLimits })
  const s = await seed(t)
  await declareKey(t, OTHER_PUBLIC)
  await ingest(
    t,
    ev.keyRegistered(READER, 1, undefined, undefined, {
      publicKey: OTHER_PUBLIC,
    })
  )
  const signIn = async (userId = s.readerId) => {
    const sessionId = await t.run((ctx) =>
      ctx.db.insert('authSessions', {
        userId,
        expirationTime: Date.now() + 30 * 86_400_000,
      })
    )
    return { sessionId, page: pageOf(t, `${userId}|${sessionId}`) }
  }
  let me = await signIn()

  const number = async () =>
    (await me.page.query(api.balance.tipRevision, {}))!.revision
  /** A request id as a page makes one now. */
  const newId = async () => `${(await number()).split(':')[0]}-${newPress()}`
  /** Time passes; the price and the ledger are read again. */
  const pass = async (ms: number) => {
    vi.setSystemTime(Date.now() + ms)
    await setLedger(
      t,
      LEDGER + Math.floor((Date.now() - T0) / SECOND / LEDGER_SECONDS)
    )
    await t.run(async ({ db }) => {
      const now = Date.now()
      const price = (await db.query('xlmPriceCache').first())!
      await db.patch(price._id, { fetchedAt: now })
      const config = (await db.query('chainConfig').first())!
      await db.patch(config._id, { refreshedAt: now, tabStateReadAt: now })
    })
  }

  const target = (kind: Kind) =>
    kind === 'other'
      ? { articleId: s.otherArticleId }
      : {
          articleId: s.articleId,
          ...(kind === 'line' ? { highlight: HIGHLIGHT } : {}),
        }
  const ask = async (o: Ask = {}) => {
    const { press = newPress(), left = [], kind = 'article', key = 0 } = o
    const seen = o.seen === undefined ? await number() : o.seen
    return me.page.mutation(api.tabs.prepareTip, {
      requestId: o.id ?? (press === null ? newPress() : await newId()),
      ...target(kind),
      amountCents: o.cents ?? 10,
      keyId: key,
      ...(o.replaces === undefined ? {} : { replacesRequestId: o.replaces }),
      ...(press === null
        ? {}
        : {
            pressId: press,
            seenRevision: seen,
            ...(left === null ? {} : { leftPressId: left }),
            ...(o.first === undefined ? {} : { firstPressId: o.first }),
          }),
    })
  }
  /** A prepared tip, with the names it was asked under. */
  const make = async (o: Ask = {}) => {
    const press = o.press === undefined ? newPress() : o.press
    const id = o.id ?? (press === null ? newPress() : await newId())
    const answer = await ask({ ...o, id, press })
    if ('accepted' in answer) throw new Error('that tip was accepted before')
    return { ...(answer as Answer), id, press }
  }
  type Made = Pick<Awaited<ReturnType<typeof make>>, 'id' | 'press'> & Prepared
  /** `by`: the press the submit names; by default the tip's own. */
  const send = (p: Made, by: string | null = p.press) => {
    const [seedOf, publicKey] =
      p.keyId === 0
        ? [SESSION_SEED, SESSION_PUBLIC]
        : [OTHER_SEED, OTHER_PUBLIC]
    const payload = voucherPayloadBytes({
      tab: p.tabContractId,
      networkId: networkIdOf(PASSPHRASE),
      reader: READER,
      writer: p.writer,
      keyId: p.keyId,
      publicKey: hexToBytes(publicKey),
      cumulative: BigInt(p.receipt.cumulativeAfter),
      receiptsRoot: hexToBytes(
        receiptsRootHex([...p.leafHashes, receiptLeafHex(p.receipt)])
      ),
    })
    return me.page.mutation(api.tabs.submitTip, {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature: bytesToHex(signEd25519(seedOf, payload)),
      ...(by === null ? {} : { pressId: by }),
    })
  }
  const release = (requestId: string, by: string | null, left?: string[]) =>
    me.page.mutation(api.tabs.releasePrepare, {
      requestId,
      ...(by === null ? {} : { pressId: by }),
      ...(left ? { leftPressId: left } : {}),
    })
  const question = async (requestId: string) =>
    (
      await me.page.mutation(api.tabs.checkTipRequests, {
        requestIds: [requestId],
      })
    )[0]

  /** Refused with this code, and nothing at all is written. */
  const refused = async (
    code: string,
    call: () => Promise<unknown>,
    data: object = {}
  ) => {
    const before = await rows()
    const error = await call().then(
      () => null,
      (e: { data?: unknown }) => e
    )
    expect(error?.data ?? 'no error').toMatchObject({ code, ...data })
    expect(await rows()).toEqual(before)
    return error?.data
  }
  /** Refused as crossed, with the number the next press goes with. */
  const crossed = async (call: () => Promise<unknown>) =>
    refused('TAB_TIP_CROSSED', call, { tipRevision: await number() })

  const rows = () =>
    t.run(async ({ db }) => ({
      tips: await db.query('tips').collect(),
      lines: await db.query('highlightTips').collect(),
      receipts: await db.query('tabReceipts').collect(),
      revisions: await db.query('tipRevisions').collect(),
      presses: await db.query('tipPresses').collect(),
      joins: await db.query('joinedPresses').collect(),
      owners: await db.query('tabPrepareOwners').collect(),
    }))
  const row = (p: Pick<Prepared, 'prepareId'>) =>
    t.run(async ({ db }) => (await db.get(p.prepareId))!)
  const pressRow = (p: Pick<Prepared, 'prepareId'>) =>
    t.run(
      async ({ db }) =>
        (await db.query('tipPresses').collect()).find(
          (x) => x.prepareId === p.prepareId
        )!
    )
  /** As an earlier release leaves a tip it prepared or accepted. */
  const forget = (p: Pick<Prepared, 'prepareId'>) =>
    t.run(async ({ db }) => {
      for (const x of await db.query('tipPresses').collect())
        if (x.prepareId === p.prepareId) await db.delete(x._id)
    })
  /** The article gets other words: its open tips are not "the same" any more.
   * The answer is what it had, to put that back. */
  const newWords = (
    contentHash = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  ) =>
    t.run(async ({ db }) => {
      const it = (await db.query('chainArticles').collect()).find(
        (x) => x.articleId === s.articleId
      )!
      await db.patch(it._id, { contentHash })
      return it.contentHash
    })
  const tips = () => receiptStatuses(t)

  /** The event's ledger closed `ago` before now. */
  const read = async (
    make: (o: object) => ReturnType<typeof ev.deposited>,
    ago = 0
  ) => {
    const closed = Date.now() - ago
    const event = {
      ...make({
        ledger: LEDGER + Math.floor((closed - T0) / SECOND / LEDGER_SECONDS),
      }),
      ledgerClosedAt: new Date(
        Math.floor(closed / SECOND) * SECOND
      ).toISOString(),
    }
    expect((await ingest(t, event)).byResult.done).toBe(1)
  }
  const started = (ago?: number) =>
    read((o) => ev.withdrawStarted(TEN, LEDGER + 3 * DAY_LEDGERS, o), ago)
  const cancelled = (ago?: number) =>
    read((o) => ev.withdrawCancelled(TEN, o), ago)
  /** A whole withdrawal: the page slept through it. */
  const withdrawal = async () => {
    await pass(10 * SECOND)
    await started()
    await pass(10 * SECOND)
    await cancelled()
    await pass(2 * SECOND)
  }

  return {
    ...{ t, s, number, newId, pass, ask, make, send, release, question },
    ...{ refused, crossed, rows, row, pressRow, forget, newWords, tips },
    target,
    ...{ started, cancelled, withdrawal, read, signIn },
    get page() {
      return me.page
    },
    me: () => `${s.readerId}|${me.sessionId}`,
    get sessionId() {
      return me.sessionId
    },
    /** The session ends, and the reader signs in again. */
    signInAgain: async () => {
      const was = me.sessionId
      await t.run((ctx) => ctx.db.delete(was))
      me = await signIn()
    },
  }
}
type World = Awaited<ReturnType<typeof world>>

const KINDS = ['article', 'line'] as const

type Tip = { id: string; press: string | null }
type Made = Awaited<ReturnType<World['make']>>
/** What the next press sends whose button offers this tip again. */
const offers = (tip: Tip, first = tip.press ?? tip.id) => ({
  left: tip.press === null ? [] : [tip.press],
  first,
})
const ways = (id: string) => [{ id }, { replaces: id }]
/** Prepared by the server of an earlier release: it neither reads nor
 * writes what is kept of the presses, and takes any id. */
const byOldServer = async (w: World, { id, ...o }: Ask = {}) => {
  const TABLES = ['tipPresses', 'joinedPresses', 'tipRevisions'] as const
  /** Takes all of them out, and puts `back` in. */
  const swap = (back: Awaited<ReturnType<typeof kept>> | null) =>
    w.t.run(async ({ db }) => {
      for (const table of TABLES) {
        for (const x of await db.query(table).collect()) await db.delete(x._id)
        for (const { _id, _creationTime, ...x } of back?.[table] ?? [])
          await db.insert(table, x as never)
      }
    })
  const kept = () =>
    w.t.run(async ({ db }) => ({
      tipPresses: await db.query('tipPresses').collect(),
      joinedPresses: await db.query('joinedPresses').collect(),
      tipRevisions: await db.query('tipRevisions').collect(),
    }))
  const before = await kept()
  await swap(null)
  const p = await w.make({ ...o, press: null })
  await swap(before)
  if (id === undefined) return p
  await w.t.run(async ({ db }) => {
    await db.patch(p.prepareId, { requestId: id })
    const [earlier] = (await db.query('tips').collect()).filter(
      (x) => x.replacedByRequestId === p.id
    )
    if (earlier) await db.patch(earlier._id, { replacedByRequestId: id })
  })
  return { ...p, id }
}
const renew = (w: World) =>
  w.t.run((ctx) =>
    renewRevisions(ctx as never, { now: Date.now(), restored: false })
  )

describe('a line on a page the writer has since changed', () => {
  const askLine = async (w: World, highlight: typeof HIGHLIGHT) =>
    w.page.mutation(api.tabs.prepareTip, {
      requestId: await w.newId(),
      articleId: w.s.articleId,
      amountCents: 10,
      keyId: 0,
      pressId: newPress(),
      seenRevision: await w.number(),
      leftPressId: [],
      highlight,
    })

  it('refuses the old words without a write and accepts the new words on a fresh press', async () => {
    const w = await world()
    const text = HIGHLIGHT.text.replace('quick', 'quiet')
    await w.newWords()
    await w.t.run(({ db }) =>
      db.patch(w.s.articleId, {
        content: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: HIGHLIGHT_PREFIX + text }],
            },
          ],
        },
      })
    )
    await w.refused('TAB_WORDS_CHANGED', () => w.ask({ kind: 'line' }))
    await w.refused('INVALID_PREPARE', () =>
      w.ask({ kind: 'line', press: null })
    )
    expect(await askLine(w, { ...HIGHLIGHT, text })).toHaveProperty('prepareId')
  })

  it('keeps invalid bounds and empty text out of the changed-words answer', async () => {
    const w = await world()
    for (const highlight of [
      { ...HIGHLIGHT, startOffset: -1 },
      { ...HIGHLIGHT, endOffset: 999 },
      { ...HIGHLIGHT, text: ' ' },
      {
        ...HIGHLIGHT,
        startContainerPath: 'text.999',
        endContainerPath: 'text.1000',
      },
    ])
      await w.refused('INVALID_PREPARE', () => askLine(w, highlight))
  })
})

describe('the number', () => {
  it('begins with a fixed value, also for a reader without a balance', async () => {
    const w = await world()
    expect(await w.number()).toBe(START)
    const newcomer = await w.signIn(w.s.otherAuthorId)
    expect(
      (await newcomer.page.query(api.balance.tipRevision, {}))!.revision
    ).toBe(START)
    expect((await w.rows()).revisions).toEqual([])
  })

  it.each(KINDS)(
    'changes with a prepared and with an accepted tip (%s), and the answer says so',
    async (kind) => {
      const w = await world()
      const p = await w.make({ kind })
      expect(p.revision).toEqual({ from: START, to: await w.number() })
      expect(p.revision.to).toMatch(/^0{16}:[0-9a-z]{16}$/)
      const sent = await w.send(p)
      expect(sent.revision).toEqual({
        from: p.revision.to,
        to: await w.number(),
      })
      expect(new Set([START, p.revision.to, sent.revision!.to]).size).toBe(3)
    }
  )

  it.each([
    ['cancelled', (o: object) => ev.withdrawCancelled(TEN, o)],
    ['paid out', (o: object) => ev.withdrawn(TEN, o)],
  ])('changes with the end of a withdrawal: %s', async (_how, end) => {
    const w = await world()
    await w.pass(MINUTE)
    await w.started()
    expect(await w.number()).toBe(START)
    await w.pass(MINUTE)
    await w.read(end)
    expect(await w.number()).not.toBe(START)
  })

  it('is a small read of its own, and the balance is not read again for a prepared tip', async () => {
    const w = await world({ transactionLimits: true })
    const me = w.t.withIdentity({ subject: w.me() })
    const metered = async (what: 'session' | 'tipRevision') =>
      me.query(async (ctx) => {
        const answer = await ctx.runQuery(api.balance[what], {})
        const m = await ctx.meta.getTransactionMetrics()
        return { answer, bytes: m.bytesRead.used }
      })
    const before = await metered('session')
    expect(before.answer).toMatchObject({ comparesTips: true })
    for (const kind of KINDS) await w.make({ kind })
    expect(await metered('session')).toEqual(before)
    for (const cents of [11, 12, 13]) {
      await w.send(await w.make({ cents }))
      await w.pass(SECOND)
    }
    const { answer, bytes } = await metered('tipRevision')
    expect(answer).toMatchObject({ revision: await w.number() })
    expect(bytes).toBeLessThan(1000)
  })

  it('names the reader and the session it is for, and is nobody’s when signed out', async () => {
    const w = await world()
    const [userId, sessionId] = w.me().split('|')
    const read = () => w.page.query(api.balance.tipRevision, {})
    expect(await read()).toEqual({ userId, sessionId, revision: START })
    expect(await w.t.query(api.balance.tipRevision, {})).toBeNull()
    const newcomer = await w.signIn(w.s.otherAuthorId)
    expect(await newcomer.page.query(api.balance.session, {})).toMatchObject({
      comparesTips: true,
    })
    await w.t.run(({ db }) => db.delete(sessionId as Id<'authSessions'>))
    await expect(read()).rejects.toThrow('SESSION_RETIRED')
  })

  it('stays with an end that is no news: read again, or older than the last one', async () => {
    const w = await world()
    await w.withdrawal()
    const known = await w.number()
    const { account, ended } = await w.t.run(async ({ db }) => ({
      account: (await db.query('tabAccounts').first())!,
      ended: (await db.query('tabClosings').first())!.ledgerCloseTime,
    }))
    for (const at of [ended, ended - 100])
      await w.t.run((ctx) =>
        noteClosingEnd(ctx as never, account, at, Date.now())
      )
    expect(await w.number()).toBe(known)
    await w.t.run((ctx) =>
      noteClosingEnd(ctx as never, account, ended + 1, Date.now())
    )
    expect(await w.number()).not.toBe(known)
  })

  it('stays with a release, a prepare that runs out, a deposit and a refusal', async () => {
    const w = await world()
    const p = await w.make()
    const known = await w.number()
    await w.pass(MINUTE)
    await w.read((o) => ev.deposited(READER, XLM, TEN + XLM, o))
    expect(await w.number()).toBe(known)
    expect(await w.release(p.id, p.press)).toBe(true)
    expect(await w.number()).toBe(known)
    const q = await w.make()
    const next = await w.number()
    await w.pass(TAB_PREPARE_TTL_MS + 1)
    await w.refused('TAB_PREPARE_EXPIRED', () => w.send(q))
    await w.refused('TAB_PREPARE_EXPIRED', () => w.ask(q))
    expect(await w.number()).toBe(next)
  })

  it('belongs to one reader', async () => {
    const w = await world()
    const other = await w.signIn(w.s.authorId)
    const theirs = async () =>
      (await other.page.query(api.balance.tipRevision, {}))!.revision
    await w.send(await w.make())
    expect(await theirs()).toBe(START)
    expect((await w.rows()).revisions).toHaveLength(1)
  })
})

describe('a press that saw a number', () => {
  /** What a page that sleeps or is in another tab does not hear of. */
  const BETWEEN: Record<string, (w: World) => Promise<unknown>> = {
    'a tip was prepared': (w) => w.make({ kind: 'other' }),
    'a line was prepared': (w) => w.make({ kind: 'line' }),
    'a page of an earlier release prepared one': (w) =>
      w.make({ kind: 'other', press: null }),
    'a tip was prepared and closed again': async (w) => {
      const p = await w.make({ kind: 'other' })
      expect(await w.release(p.id, p.press)).toBe(true)
    },
    'a whole tip went out': async (w) => w.send(await w.make()),
    'a withdrawal ended': (w) => w.withdrawal(),
  }
  it.each(Object.entries(BETWEEN))(
    'is no tip when, after its finger, %s; the next press is one',
    async (_what, happens) => {
      const w = await world()
      const seen = await w.number()
      await happens(w)
      const sent = (await w.tips()).length
      await w.crossed(() => w.ask({ seen }))
      // The refusal is an answer: the same press asks in vain again.
      await w.crossed(() => w.ask({ seen }))
      await w.send(await w.make())
      expect(await w.tips()).toHaveLength(sent + 1)
    }
  )

  it('is no tip when an open one was accepted after its finger', async () => {
    const w = await world()
    const p = await w.make({ kind: 'other' })
    const seen = await w.number()
    await w.send(p)
    await w.crossed(() => w.ask({ seen }))
  })

  it('is a tip of its own beside an open one that its page knows', async () => {
    const w = await world()
    const p = await w.make({ kind: 'other' })
    const q = await w.make()
    expect(q.otherOpen).toEqual([p.id])
    await w.send(p)
    await w.send(q)
    expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
  })

  it.each([
    ['of the same words', 'article'],
    ['of another article', 'other'],
  ] as const)(
    'of two at the same moment %s, one is a tip',
    async (_what, kind) => {
      const w = await world()
      const seen = await w.number()
      const both = await Promise.allSettled([
        w.make({ seen }),
        w.make({ seen, kind }),
      ])
      expect(both.map((x) => x.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ])
      expect((await w.rows()).presses).toHaveLength(1)
    }
  )

  it('of an earlier release is not compared, and its tip counts for others', async () => {
    const w = await world()
    await w.make({ kind: 'other' })
    const old = await w.make({ press: null })
    expect(old).not.toHaveProperty('revision')
    expect(old).not.toHaveProperty('otherOpen')
    expect(await w.pressRow(old)).toMatchObject({ seen: 'none' })
    expect((await w.send(old)).status).toBe('ACCEPTED')
  })

  it.each([
    ['released', (w: World, id: string) => w.release(id, null)],
    ['over its time', (w: World) => w.pass(TAB_PREPARE_TTL_MS + 1)],
    [
      'over its time and its margin',
      (w: World) => w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1),
    ],
  ] as const)(
    'of an earlier release replaces its tip that is %s: a tip of its own, so a press from before it is none',
    async (_how, end) => {
      const w = await world()
      const left = await w.make({ press: null })
      await w.pass(SECOND)
      const other = await w.make({ kind: 'other' })
      await w.pass(MINUTE)
      await end(w, left.id)
      // A finger goes down on a new page, and then the old page's next press
      // is prepared: it goes under the id it had left.
      const seen = await w.number()
      await w.pass(SECOND)
      const at = Date.now()
      const next = await w.make({ press: null, replaces: left.id })
      expect(await w.number()).not.toBe(seen)
      await w.crossed(() => w.ask({ seen, kind: 'line' }))
      const [first, last] = [await w.pressRow(left), await w.pressRow(next)]
      expect(last.step).toEqual({ from: seen, to: await w.number() })
      expect(last.beforeAt).toBe((await w.pressRow(other)).steppedAt)
      // The moments of the tip it replaced stay.
      expect([last.steppedAt, last.firstAt]).toEqual([
        first.steppedAt,
        first.firstAt,
      ])
      // A press that waited hears of it, and when the number changed.
      await w.pass(SECOND)
      const waited = await w.make({ seen: null, kind: 'line' })
      expect(waited.otherChangeAgoMs).toBe(Date.now() - at)
      expect(waited.otherOpen).toContain(next.id)
      await w.send(next)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('of an earlier release replaces its ended tip after one of another device: a press that waited hears when that one was', async () => {
    const w = await world()
    const left = await w.make({ press: null })
    expect(await w.release(left.id, null)).toBe(true)
    await w.pass(MINUTE)
    // The finger goes down on a page that knows no number yet.
    const down = Date.now()
    await w.pass(SECOND)
    const phone = await w.make({ kind: 'other' })
    await w.send(phone)
    const sent = Date.now()
    await w.pass(SECOND)
    const next = await w.make({ press: null, replaces: left.id })
    await w.pass(SECOND)
    const p = await w.make({ id: next.id, seen: null })
    expect(p.prepareId).toBe(next.prepareId)
    expect(p.otherChangeAgoMs).toBe(Date.now() - sent)
    // So its page signs nothing.
    expect(p.otherChangeAgoMs).toBeLessThan(Date.now() - down)
  })

  it('of an earlier release replaces a tip that keeps no press: a press that waited goes on hearing of it', async () => {
    const w = await world()
    // Prepared by the server of that release.
    const p = await w.make({ press: null, kind: 'other' })
    await w.forget(p)
    await w.pass(SECOND)
    const waited = await w.make({ seen: null })
    expect(waited.otherOpen).toEqual([p.id])
    await w.pass(SECOND)
    const seen = await w.number()
    const next = await w.make({ press: null, kind: 'other', replaces: p.id })
    // Nothing says what that press saw, so a press from before it is late.
    expect(await w.number()).not.toBe(seen)
    const { steppedAt, firstAt } = await w.pressRow(next)
    const { createdAt } = await w.row(p)
    expect([steppedAt, firstAt]).toEqual([createdAt, createdAt])
    expect((await w.make({ ...waited, seen: null })).otherOpen).toEqual([
      next.id,
    ])
  })

  it('of an earlier release keeps the number while the tip it replaces can still be sent', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    await w.pass(TAB_PREPARE_TTL_MS)
    const seen = await w.number()
    const q = await w.make({ press: null, replaces: p.id })
    expect(await w.number()).toBe(seen)
    const { _id, _creationTime, prepareId, ...kept } = await w.pressRow(p)
    expect(await w.pressRow(q)).toMatchObject(kept)
    void [_id, _creationTime, prepareId]
    // A ready press from before it is one too: the named limit of old pages.
    await w.make({ seen, kind: 'line' })
  })

  it('leaves how it was asked, for the count of old pages', async () => {
    const w = await world()
    const known = await w.make()
    const press = newPress()
    const unknown = await w.make({ press, seen: null, kind: 'other' })
    expect((await w.pressRow(known)).seen).toBe('number')
    expect((await w.pressRow(unknown)).seen).toBe('null')
    // A press that takes it over leaves the kind of the call that made it.
    await w.ask({ id: unknown.id, left: [press], kind: 'other' })
    expect((await w.pressRow(unknown)).seen).toBe('null')
  })
})

describe('the same press again', () => {
  it('gets its own prepared tip after a lost answer, also after a later tip', async () => {
    const w = await world()
    const p = await w.make()
    // In the same millisecond it would count against the press.
    await w.pass(1)
    const later = await w.make({ kind: 'other' })
    const known = await w.number()
    await w.pass(MINUTE)
    const again = await w.make({ ...p, seen: START, left: null })
    expect(again).toMatchObject({
      prepareId: p.prepareId,
      receipt: p.receipt,
      revision: p.revision,
      otherChangeAgoMs: null,
      // The later one was compared with this one.
      otherOpen: [],
    })
    expect(await w.number()).toBe(known)
    expect((await w.rows()).presses).toHaveLength(2)
    await w.send(again)
    await w.send(later)
    expect(await w.tips()).toHaveLength(2)
  })

  it('goes on under a new id with the step and the moments it had', async () => {
    const w = await world()
    await w.make({ kind: 'line' })
    await w.pass(7 * SECOND)
    const p = await w.make({ seen: null })
    // Not compared a second time: a later tip was compared with it.
    await w.pass(MINUTE)
    await w.make({ kind: 'other' })
    const known = await w.number()
    const q = await w.make({ press: p.press, seen: null, replaces: p.id })
    expect(q.prepareId).not.toBe(p.prepareId)
    expect(q.revision).toEqual(p.revision)
    expect(q.otherChangeAgoMs).toBe(MINUTE + 7 * SECOND)
    expect(q.otherOpen).toEqual(p.otherOpen)
    expect(q.otherOpen).toHaveLength(1)
    expect(await w.number()).toBe(known)
    const [first, second] = [await w.pressRow(p), await w.pressRow(q)]
    const { _id, _creationTime, prepareId, ...kept } = first
    expect(second).toMatchObject(kept)
    void [_id, _creationTime, prepareId]
    await w.refused('TAB_PREPARE_NOT_FOUND', () => w.send(p))
    expect((await w.send(q)).status).toBe('ACCEPTED')
  })

  const ENDS: Record<
    string,
    (
      w: World,
      p: Answer & { id: string; press: string | null }
    ) => Promise<unknown>
  > = {
    'another page closed it': async (w, p) =>
      expect(await w.release(p.id, newPress(), [p.press!])).toBe(true),
    'its time ran out': (w) => w.pass(TAB_PREPARE_TTL_MS + 1),
    'its session ended': (w) => w.signInAgain(),
  }
  it.each(Object.entries(ENDS))(
    'after %s: one tip while nothing changed since, else none',
    async (_how, end) => {
      for (const changed of [false, true]) {
        const w = await world()
        const p = await w.make()
        await end(w, p)
        if (changed) await w.make({ kind: 'other' })
        const same = { press: p.press, seen: START }
        const under = (o: Ask) => () => w.ask({ ...same, ...o })
        if (changed) {
          await w.crossed(under({ id: p.id }))
          await w.crossed(under({ replaces: p.id }))
          continue
        }
        await w.refused('TAB_PREPARE_EXPIRED', under({ id: p.id }), {
          tipRevision: await w.number(),
        })
        const q = await w.make({ ...same, replaces: p.id })
        expect(q.revision).toEqual(p.revision)
        await w.send(q)
        expect(await w.tips()).toEqual(['ACCEPTED'])
      }
    }
  )

  it('with a new key: its first tip counts as ended', async () => {
    const w = await world()
    const p = await w.make()
    const same = { press: p.press, seen: START, key: 1 }
    await w.refused('TAB_PREPARE_EXPIRED', () => w.ask({ ...same, id: p.id }))
    const q = await w.make({ ...same, replaces: p.id })
    expect(q.keyId).toBe(1)
    expect((await w.row(p)).status).toBe('EXPIRED')
    await w.make({ kind: 'other' })
    // Another tip since: the one for the first key would still go on.
    await w.crossed(() => w.ask({ ...same, key: 0, replaces: q.id }))
    await w.send(q)
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('names the tip it replaced already: nothing to replace, and compared', async () => {
    const w = await world()
    const p = await w.make({ seen: null })
    await w.pass(MINUTE)
    const q = await w.make({ press: p.press, seen: null, replaces: p.id })
    expect(await w.release(q.id, q.press)).toBe(true)
    await w.pass(MINUTE)
    // Its page lost the answer, and the row that followed is closed.
    const known = await w.number()
    const r = await w.make({ press: p.press, seen: null, replaces: p.id })
    expect(r.revision).toEqual({ from: known, to: await w.number() })
    const [first, last] = [await w.pressRow(p), await w.pressRow(r)]
    expect([last.steppedAt, last.firstAt]).toEqual([
      first.steppedAt,
      first.firstAt,
    ])
    expect((await w.row(q)).replacedByRequestId).toBeUndefined()
    const late = { press: p.press, seen: START, replaces: p.id }
    // Its own tip still stands, under an id that this call does not bring.
    await w.refused('TAB_TIP_PENDING', () => w.ask(late), {
      earlierRequestId: r.id,
    })
    expect(await w.release(r.id, r.press)).toBe(true)
    await w.crossed(() => w.ask(late))
  })
})

describe('another press under the same id', () => {
  it('changes nothing without the name of the press that has it', async () => {
    const w = await world()
    const p = await w.make()
    for (const left of [null, [], [newPress()]]) {
      const by = { press: newPress(), left }
      const code = 'TAB_ANOTHER_PRESS'
      await w.refused(code, () => w.ask({ ...by, id: p.id }))
      await w.refused(code, () => w.ask({ ...by, replaces: p.id }))
      await w.refused(code, () => w.ask({ ...by, id: p.id, seen: null }))
      const before = await w.rows()
      expect(await w.release(p.id, by.press, left ?? undefined)).toBe(
        'another-press'
      )
      expect(await w.rows()).toEqual(before)
    }
    await w.refused('TAB_ANOTHER_PRESS', () => w.send(p, newPress()))
    expect((await w.send(p)).status).toBe('ACCEPTED')
  })

  it('of a page of an earlier release neither: that one is on its way, and its release hears no word', async () => {
    const w = await world()
    const p = await w.make()
    for (const o of ways(p.id))
      await w.refused('TAB_TIP_PENDING', () => w.ask({ ...o, press: null }), {
        earlierRequestId: p.id,
      })
    const before = await w.rows()
    // Such a page reads every other word as "closed".
    expect(await w.release(p.id, null)).toBe(false)
    expect(await w.rows()).toEqual(before)
    await w.refused('TAB_ANOTHER_PRESS', () => w.send(p, null))
  })

  it.each(['its own id', 'a new id'])(
    'takes the tip over by name (%s): one tip, and the first press has none',
    async (how) => {
      const w = await world()
      const p = await w.make()
      const known = await w.number()
      const q = await w.make({
        ...(how === 'its own id' ? { id: p.id } : { replaces: p.id }),
        left: [newPress(), p.press!],
      })
      expect(q.revision).toEqual({ from: known, to: await w.number() })
      expect(q.revision.to).not.toBe(known)
      expect((await w.pressRow(q)).pressId).toBe(q.press)
      // The first press's calls arrive now.
      if (how === 'its own id') {
        const code = 'TAB_ANOTHER_PRESS'
        await w.refused(code, () => w.ask({ ...p, seen: START }))
        await w.refused(code, () => w.send(p))
        expect(await w.release(p.id, p.press)).toBe('another-press')
      } else {
        await w.refused('TAB_ANOTHER_PRESS', () => w.ask({ ...p, seen: START }))
        await w.refused('TAB_PREPARE_NOT_FOUND', () => w.send(p))
        // Closed is what a page reads as "not sent".
        expect(await w.release(p.id, p.press)).toBe(false)
      }
      // The second press's answer was lost: it is a repeat.
      expect(await w.make({ ...q, seen: START })).toMatchObject({
        prepareId: q.prepareId,
        revision: q.revision,
      })
      await w.send(q)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('passes when the tip it takes over is all that changed', async () => {
    const w = await world()
    const p = await w.make()
    // The finger went down before that prepare arrived.
    const over = { seen: START, left: [p.press!] }
    const q = await w.make({ ...over, id: p.id })
    // A third one with the same number: another press stands between.
    await w.crossed(() => w.ask({ seen: START, left: [q.press!], id: p.id }))
    await w.crossed(() =>
      w.ask({ seen: START, left: [q.press!], replaces: p.id })
    )
    await w.send(q)
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('does not pass when more has changed, or it saw an older number', async () => {
    const w = await world()
    await w.make({ kind: 'line' })
    const from = await w.number()
    const p = await w.make()
    await w.crossed(() => w.ask({ seen: START, left: [p.press!], id: p.id }))
    await w.make({ kind: 'other' })
    await w.crossed(() => w.ask({ seen: from, left: [p.press!], id: p.id }))
    await w.crossed(() =>
      w.ask({ seen: from, left: [p.press!], replaces: p.id })
    )
  })

  it('a tip that names no press is named by every list, also an empty one', async () => {
    for (const forgotten of [false, true]) {
      const w = await world()
      const p = await w.make({ press: null })
      if (forgotten) await w.forget(p)
      const press = newPress()
      const late = { press, left: null }
      const code = 'TAB_ANOTHER_PRESS'
      await w.refused(code, () => w.ask({ ...late, id: p.id }))
      await w.refused(code, () => w.ask({ ...late, replaces: p.id }))
      expect(await w.release(p.id, press)).toBe('another-press')
      const q = await w.make({ press, left: [], id: p.id })
      expect(await w.make({ press, left: [], id: p.id })).toMatchObject({
        revision: q.revision,
      })
      expect((await w.rows()).presses).toHaveLength(1)
      await w.send(q)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  })

  it('closes such a tip with an empty list too', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    expect(await w.release(p.id, newPress(), [])).toBe(true)
    expect((await w.row(p)).status).toBe('EXPIRED')
  })

  it("the gift's prepare brings no list, so a late one takes nothing back", async () => {
    const w = await world()
    const gift = (requestId: string, pressId: string, seen: string | null) =>
      w.page.mutation(internal.practiceStore.prepareFirstTip, {
        userId: w.s.readerId,
        keyId: 0,
        requestId,
        articleId: w.s.articleId,
        amountCents: 10,
        pressId,
        seenRevision: seen,
      })
    const press = newPress()
    const id = `none-${press}`
    const first = (await gift(id, press, null)) as Answer
    expect(first).toMatchObject({ otherChangeAgoMs: null, otherOpen: [] })
    const q = await w.make({ id, left: [press] })
    await w.refused('TAB_ANOTHER_PRESS', () => gift(id, press, null))
    await w.send(q)
    for (const by of [press, q.press!])
      expect(await gift(id, by, null)).toMatchObject({ accepted: true })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it("the gift's prepare goes on with a tip that is offered again", async () => {
    const w = await world()
    const gift = async (press: string, first: string, replaces?: string) =>
      (await w.page.mutation(internal.practiceStore.prepareFirstTip, {
        userId: w.s.readerId,
        keyId: 0,
        requestId: await w.newId(),
        articleId: w.s.articleId,
        amountCents: 10,
        pressId: press,
        firstPressId: first,
        seenRevision: null,
        ...(replaces ? { replacesRequestId: replaces } : {}),
      })) as Answer
    // Two tabs offer it. No call under its first ids ever arrived.
    const [first, press] = [newPress(), newPress()]
    const lost = await w.newId()
    const p = await gift(press, first, lost)
    await w.send({ ...p, id: '', press })
    expect(
      await w.ask({ left: [], first: lost, replaces: lost })
    ).toMatchObject({ accepted: true })
    const on = { left: [first], first }
    for (const o of [{ id: `none-${first}` }, { replaces: `none-${first}` }])
      expect(await w.ask({ ...on, ...o })).toMatchObject({ accepted: true })
    expect(await gift(newPress(), first)).toMatchObject({ accepted: true })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('a press is named in full or not at all', async () => {
    const w = await world()
    const pressId = newPress()
    const seenRevision = START
    const base = { ...w.target('article'), amountCents: 10, keyId: 0 }
    for (const names of [
      { pressId },
      { seenRevision },
      { seenRevision: null },
      { leftPressId: [] },
      { seenRevision, leftPressId: [pressId] },
      { seenRevision, pressId: '' },
      { seenRevision, pressId: `none-${pressId}` },
      { seenRevision, pressId: pressId.toUpperCase() },
      { seenRevision, pressId, leftPressId: [''] },
      { seenRevision, pressId, leftPressId: [`${pressId} `] },
      {
        seenRevision,
        pressId,
        leftPressId: Array.from({ length: 9 }, newPress),
      },
    ]) {
      const requestId = await w.newId()
      await w.refused('INVALID_PREPARE', () =>
        w.page.mutation(api.tabs.prepareTip, { ...base, ...names, requestId })
      )
    }
    const eight = Array.from({ length: 8 }, newPress)
    expect((await w.make({ left: eight })).receipt.seq).toBe(1)
    const p = { id: 'x', by: 'no press' }
    await w.refused('INVALID_PREPARE', () => w.release(p.id, p.by))
    await w.refused('INVALID_PREPARE', () =>
      w.page.mutation(api.tabs.releasePrepare, {
        requestId: p.id,
        leftPressId: [],
      })
    )
  })
})

/** A tab that still runs an earlier release shares the list of left ids. It
 * names no press, and knows none of the words this release has for one: it
 * reads each as "You were not charged.". */
describe('a page of an earlier release finds the id of a press that names itself', () => {
  const plain = (id: string) => ways(id).map((o) => ({ ...o, press: null }))

  it.each(KINDS)(
    'whose tip was accepted: it gets that one as ever, and its submit the receipt (%s)',
    async (kind) => {
      const w = await world()
      const p = await w.make({ kind })
      const sent = await w.send(p)
      // Another tip since then, and other numbers.
      await w.make({ kind: 'other' })
      await renew(w)
      await w.refused(
        'TAB_TIP_PENDING',
        () => w.ask({ replaces: p.id, press: null, kind }),
        { earlierRequestId: p.id }
      )
      const again = await w.make({ id: p.id, press: null, kind })
      const { prepareId, receipt, leafHashes } = p
      expect(again).toMatchObject({ prepareId, receipt, leafHashes })
      expect(await w.send(again)).toEqual({ ...sent, alreadyAccepted: true })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each([
    ['released', (w: World, p: Made) => w.release(p.id, p.press)],
    ['over its time', (w: World) => w.pass(TAB_PREPARE_TTL_MS + 1)],
    [
      'over its time and its margin',
      (w: World) => w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1),
    ],
  ] as const)(
    'whose tip is %s: that one has ended, and the next one keeps its first press',
    async (_how, end) => {
      for (const kind of KINDS) {
        const w = await world()
        const p = await w.make({ kind })
        await end(w, p)
        const ask = { press: null, kind }
        await w.refused('TAB_PREPARE_EXPIRED', () =>
          w.ask({ ...ask, id: p.id })
        )
        const next = await w.make({ ...ask, replaces: p.id })
        const { pressId, firstPressId } = await w.pressRow(next)
        expect([pressId, firstPressId]).toEqual([undefined, p.press])
        await w.send(next)
        // The button of the newer page still offers its tip.
        for (const o of ways(p.id))
          expect(await w.ask({ ...o, ...offers(p), kind })).toMatchObject({
            accepted: true,
            requestId: next.id,
          })
        expect(await w.tips()).toEqual(['ACCEPTED'])
      }
    }
  )

  it.each([
    ['closed by the end of a withdrawal', async () => {}, 'EXPIRED'],
    [
      'from before a withdrawal that closed only the newer ones',
      async (w: World) => {
        for (let i = 0; i < 30; i++) await w.make({ cents: 20 + i })
      },
      'PREPARED',
    ],
    [
      'released before a withdrawal',
      (w: World, p: Made) => w.release(p.id, p.press),
      'EXPIRED',
    ],
    [
      'over its time before a withdrawal',
      (w: World) => w.pass(TAB_PREPARE_TTL_MS + 1),
      'PREPARED',
    ],
  ] as const)(
    'whose tip is %s: it ends there, and only a new press tips',
    async (_how, before, status) => {
      const w = await world({ transactionLimits: true })
      const p = await w.make()
      await before(w, p)
      await w.withdrawal()
      expect((await w.row(p)).status).toBe(status)
      for (const o of plain(p.id))
        for (const key of [0, 1])
          await w.refused('TAB_STALE_PREPARE', () => w.ask({ ...o, key }))
      expect(await w.tips()).toEqual([])
    }
  )

  it('whose own tip was released before a withdrawal: as ever, it is not renewed either', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    expect(await w.release(p.id, null)).toBe(true)
    await w.withdrawal()
    const [own, renewal] = plain(p.id)
    await w.refused('TAB_PREPARE_EXPIRED', () => w.ask(own))
    await w.refused('TAB_STALE_PREPARE', () => w.ask(renewal))
    expect(await w.tips()).toEqual([])
  })

  it.each(KINDS)(
    'brings its own accepted tip after the number was renewed: told of it under both ids, and of no other tip under either (%s)',
    async (kind) => {
      const w = await world()
      const ask = { press: null, kind }
      const p = await w.make(ask)
      const sent = await w.send(p)
      const [own, renewal] = plain(p.id)
      await renew(w)
      // Under its own id as ever, and its submit gets the receipt.
      const again = await w.make({ ...own, kind })
      expect(again).toMatchObject({ prepareId: p.prepareId, existing: true })
      expect(await w.send(again)).toEqual({ ...sent, alreadyAccepted: true })
      await w.refused('TAB_TIP_PENDING', () => w.ask({ ...renewal, kind }), {
        earlierRequestId: p.id,
      })
      // Also under an id that nobody knows, for the same words and amount,
      // and where the page brings that tip for others: it hears of this one
      // before it could read that nothing was charged.
      const others = KINDS.filter((other) => other !== kind)
      for (const o of [
        ask,
        { ...renewal, kind, cents: 20 },
        ...others.map((other) => ({ ...renewal, kind: other })),
      ])
        await w.refused('TAB_TIP_PENDING', () => w.ask({ ...o, press: null }), {
          earlierRequestId: p.id,
        })
      // Nothing is told of it for another amount or other words.
      const { articleId } = w.s
      const reader = as(w.t, w.s.authorId)
      for (const call of [
        () => w.ask({ ...ask, cents: 20 }),
        ...others.map((other) => () => w.ask({ ...ask, kind: other })),
        // Nor to another reader.
        () =>
          reader.mutation(api.tabs.prepareTip, {
            ...{ articleId, amountCents: 10, keyId: 0 },
            ...{ requestId: newPress(), replacesRequestId: p.id },
          }),
      ]) {
        const told = await call().then(
          () => null,
          (error: { data?: unknown }) => error.data
        )
        expect(told).toEqual({
          code: 'TAB_CONTRACT_MISMATCH',
          message: 'This page is of an earlier release.',
          reason: 'page_old',
        })
      }
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('brings its own open tip and, as the replaced one, a tip of a press that was accepted: it hears of that one', async () => {
    const w = await world()
    const p = await w.make()
    await w.send(p)
    const q = await w.make({ press: null })
    await w.refused(
      'TAB_TIP_PENDING',
      () => w.ask({ id: q.id, press: null, replaces: p.id }),
      { earlierRequestId: p.id }
    )
  })

  it('renewed by that page before a withdrawal, and the same call once more after it: that tip has ended, and only a new press tips', async () => {
    const w = await world()
    const p = await w.make()
    expect(await w.release(p.id, p.press)).toBe(true)
    // Its answer is lost, so the page makes the call again, with both ids.
    const next = await w.make({ press: null, replaces: p.id })
    await w.withdrawal()
    const call = { id: next.id, press: null, replaces: p.id }
    await w.refused('TAB_PREPARE_EXPIRED', () => w.ask(call))
    // What such a page does then by itself.
    await w.refused('TAB_STALE_PREPARE', () =>
      w.ask({ press: null, replaces: next.id })
    )
    expect(await w.tips()).toEqual([])
    await w.send(await w.make({ press: null }))
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('of a session that ended: nobody can send it, and it is not renewed', async () => {
    const w = await world()
    const p = await w.make()
    await w.signInAgain()
    for (const o of plain(p.id))
      await w.refused('TAB_PREPARE_EXPIRED', () => w.ask(o))
  })

  it.each(['a press that names itself', 'an earlier release'])(
    'in another session, where the tip of %s can still be sent: that is said first',
    async (whose) => {
      const w = await world()
      const p = await w.make(
        whose === 'an earlier release' ? { press: null } : {}
      )
      const other = await w.signIn()
      for (const { id, replaces } of plain(p.id) as Ask[])
        await w.refused(
          'TAB_TIP_PENDING',
          () =>
            other.page.mutation(api.tabs.prepareTip, {
              ...{ requestId: id ?? newPress(), ...w.target('article') },
              ...{ amountCents: 10, keyId: 0 },
              ...(replaces ? { replacesRequestId: replaces } : {}),
            }),
          { earlierRequestId: p.id }
        )
      await w.send(p)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('its own tip it gets and renews as ever', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    expect((await w.make({ id: p.id, press: null })).prepareId).toBe(
      p.prepareId
    )
    const next = await w.make({ replaces: p.id, press: null })
    expect(await w.row(p)).toMatchObject({
      status: 'EXPIRED',
      replacedByRequestId: next.id,
    })
    await w.send(next)
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it.each(['the same words', 'other words'])(
    'whose tip can still be sent (%s): it hears of that one, then gets its receipt',
    async (words) => {
      const w = await world()
      const p = await w.make()
      const was = words === 'other words' ? await w.newWords() : null
      const pending = { earlierRequestId: p.id }
      for (const o of plain(p.id))
        await w.refused('TAB_TIP_PENDING', () => w.ask(o), pending)
      // A submit asks for the words that were signed.
      if (was) await w.newWords(was)
      // Under a new id of its own too.
      await w.refused('TAB_TIP_PENDING', () => w.ask({ press: null }), pending)
      const sent = await w.send(p)
      const again = await w.make({ id: p.id, press: null })
      expect(await w.send(again)).toMatchObject({ receiptId: sent.receiptId })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  describe.each(['a press that names itself', 'an earlier release'])(
    'with another key than the tip of %s',
    (whose) => {
      const made = (w: World) =>
        w.make(whose === 'an earlier release' ? { press: null } : {})

      it('that can still be sent, or was accepted: it hears of that one', async () => {
        const w = await world()
        const p = await made(w)
        for (const end of ['open', 'accepted']) {
          if (end === 'accepted') await w.send(p)
          for (const o of plain(p.id))
            await w.refused('TAB_TIP_PENDING', () => w.ask({ ...o, key: 1 }), {
              earlierRequestId: p.id,
            })
        }
        expect(await w.tips()).toEqual(['ACCEPTED'])
      })

      it('that is of words that the article no longer has, and then has again: it hears of that one, and there is one tip', async () => {
        const w = await world()
        const p = await made(w)
        const was = await w.newWords()
        for (const o of plain(p.id))
          await w.refused('TAB_TIP_PENDING', () => w.ask({ ...o, key: 1 }), {
            earlierRequestId: p.id,
          })
        await w.newWords(was)
        await w.send(p)
        expect(await w.tips()).toEqual(['ACCEPTED'])
      })

      it('that has ended: the next one is a tip, and keeps the first press', async () => {
        const w = await world()
        const p = await made(w)
        expect(await w.release(p.id, p.press)).toBe(true)
        await w.refused('TAB_PREPARE_EXPIRED', () =>
          w.ask({ id: p.id, press: null, key: 1 })
        )
        const next = await w.make({ replaces: p.id, press: null, key: 1 })
        expect((await w.pressRow(next)).firstPressId).toBe(p.press ?? p.id)
        // A page would read that as the same tip, prepared again.
        expect((await w.row(p)).replacedByRequestId).toBeUndefined()
        await w.send(next)
        for (const o of ways(p.id))
          expect(await w.ask({ ...o, ...offers(p) })).toMatchObject({
            accepted: true,
            requestId: next.id,
          })
        expect(await w.tips()).toEqual(['ACCEPTED'])
      })
    }
  )

  it('of a writer with another address since: its own tip stops the next one only while it can be sent', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    await w.t.run(({ db }) =>
      db.patch(p.prepareId, { expectedAuthorAddress: READER })
    )
    const renewal = { replaces: p.id, press: null }
    await w.refused('TAB_TIP_PENDING', () => w.ask(renewal), {
      earlierRequestId: p.id,
    })
    expect(await w.release(p.id, null)).toBe(true)
    const next = await w.make(renewal)
    expect((await w.pressRow(next)).firstPressId).toBe(p.id)
    expect((await w.row(p)).replacedByRequestId).toBeUndefined()
  })

  it.each(['accepted', 'open'])(
    'beside a tip of the same first press that is %s: that is said before all of this',
    async (other) => {
      const w = await world()
      const p = await w.make()
      await w.release(p.id, p.press)
      const q = await w.make({ ...offers(p), replaces: await w.newId() })
      if (other === 'accepted') await w.send(q)
      for (const o of plain(p.id))
        await w.refused('TAB_TIP_PENDING', () => w.ask(o))
    }
  )

  /** Every state such a tip can be in. */
  const STATES: Record<string, (w: World, p: Made) => Promise<unknown>> = {
    open: async () => {},
    released: (w, p) => w.release(p.id, p.press),
    'over its time': (w) => w.pass(TAB_PREPARE_TTL_MS + 1),
    'over its margin': (w) =>
      w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1),
    'ended by a withdrawal': (w) => w.withdrawal(),
    'of an ended session': (w) => w.signInAgain(),
    accepted: (w, p) => w.send(p),
    'not accepted in the end': (w, p) => receiptIs(w, p, 'UNPAID'),
    'with a receipt that is not clear': (w, p) => receiptIs(w, p, 'ACTIVE'),
    replaced: (w, p) => w.make({ press: p.press, replaces: p.id }),
    'taken over': (w, p) => w.make({ id: p.id, ...offers(p) }),
    'lost with a restore': (w, p) =>
      w.t.run(({ db }) => db.delete(p.prepareId)),
  }
  const receiptIs = async (w: World, p: Made, state: 'UNPAID' | 'ACTIVE') => {
    await w.send(p)
    await w.t.run(async ({ db }) => {
      const [receipt] = await db.query('tabReceipts').collect()
      await db.patch(receipt!._id, { status: 'UNPAID' })
      await db.patch(p.prepareId, { status: 'UNPAID' })
      const [voucher] = await db.query('tabVouchers').collect()
      await db.patch(voucher!._id, { state })
    })
  }

  /** All that such a page is told of a tip. Before one is added: does the
   * release before this one have words for it (`TIP_OUTCOMES`)? Without them
   * its page says "You were not charged.". Three more are said as before, and
   * of no tip that was accepted: `INVALID_PREPARE` for another choice or a
   * malformed call, `SESSION_RETIRED` and `CHAIN_CONFIG_MISSING`. */
  const KNOWN = [
    ...['TAB_CONTRACT_MISMATCH', 'TAB_PAIR_CLOSED', 'TAB_PREPARE_EXPIRED'],
    ...['TAB_STALE_PREPARE', 'TAB_TIP_PENDING'],
  ]
  /** Each way it can ask for one, and what else it can hear there, now as in
   * that release. */
  const ASKS = {
    'its own prepare': [],
    'the prepare of a gift': [],
    'a hold': ['HOLD_INVALID', 'PRACTICE_PAUSED'],
    'a save': ['SAVED_TIP_INVALID', 'PRACTICE_NOT_PASSKEY'],
  }
  const PREPARES = ['its own prepare', 'the prepare of a gift']
  const ACCEPTED = [
    ...['accepted', 'not accepted in the end'],
    'with a receipt that is not clear',
  ]

  it.each(Object.keys(STATES))(
    'hears no word that such a page does not know: a tip that is %s',
    async (state) => {
      vi.stubEnv('FIRST_TIP_HOLD_ENABLED', 'true')
      vi.stubEnv('FIRST_TIP_SAVED_ENABLED', 'true')
      let refused = 0
      for (const by of ['a press', 'an earlier release'])
        for (const since of ['nothing', 'another tip', 'a renewal']) {
          const w = await world()
          const p = await w.make(by === 'a press' ? {} : { press: null })
          await STATES[state]!(w, p)
          if (since === 'another tip') await w.make({ kind: 'other' })
          if (since === 'a renewal') await renew(w)
          const ids = [p.id, await w.newId(), newPress(), `none-${newPress()}`]
          const before = await w.rows()
          for (const [ask, more] of Object.entries(ASKS))
            for (const requestId of ids)
              for (const replaces of [undefined, p.id])
                for (const keyId of [0, 1]) {
                  const code = await errorCode(
                    asks(w, ask as keyof typeof ASKS, {
                      ...{ requestId, keyId, amountCents: 10 },
                      ...{ articleId: w.s.articleId },
                      ...(replaces ? { replacesRequestId: replaces } : {}),
                    })
                  )
                  if (code === 'made') continue
                  refused++
                  // Every other word is said of a tip that was not charged.
                  const isOfAccepted =
                    ACCEPTED.includes(state) &&
                    PREPARES.includes(ask) &&
                    [requestId, replaces].includes(p.id)
                  expect(
                    isOfAccepted ? ['TAB_TIP_PENDING'] : [...KNOWN, ...more],
                    `${ask}, by ${by}, since ${since}, key ${keyId}, ${replaces ? 'replaced' : 'own'}`
                  ).toContain(code)
                }
          expect(await w.rows()).toEqual(before)
        }
      expect(refused).toBeGreaterThan(0)
      expect(TIP_OUTCOMES).toMatchObject(
        Object.fromEntries(KNOWN.map((code) => [code, 'refused']))
      )
    }
  )
  /** Whatever it makes is put back, and is told as `made`. */
  const asks = (
    w: World,
    how: keyof typeof ASKS,
    {
      keyId,
      ...tip
    }: { keyId: number } & Pick<Doc<'tips'>, 'articleId'> & {
        requestId: string
        amountCents: number
        replacesRequestId?: string
      }
  ) =>
    w.t.withIdentity({ subject: w.me() }).mutation(async (ctx) => {
      const userId = w.s.readerId
      const { replacesRequestId: _, ...first } = tip
      const device = {
        ...{ devicePublicKey: SESSION_PUBLIC, extractable: false },
        forAccount: userId,
      }
      if (how === 'its own prepare')
        await ctx.runMutation(api.tabs.prepareTip, { ...tip, keyId })
      else if (how === 'the prepare of a gift')
        await ctx.runMutation(internal.practiceStore.prepareFirstTip, {
          ...tip,
          keyId,
          userId,
        })
      else if (how === 'a hold')
        await ctx.runMutation(api.firstTips.hold, { ...first, ...device })
      else await ctx.runMutation(api.savedTips.save, { ...tip, ...device })
      throw new ConvexError({ code: 'made' })
    })
})

describe('a press that saw no number', () => {
  it('hears how long ago another press changed it, and never its own changes', async () => {
    const w = await world()
    const first = await w.make({ seen: null, kind: 'line' })
    expect(first.otherChangeAgoMs).toBeNull()
    await w.pass(3 * SECOND)
    const press = newPress()
    const p = await w.make({ press, seen: null })
    expect(p.otherChangeAgoMs).toBe(3 * SECOND)
    // Its own change is not another press's: 3 s and 4 s ago is the first one.
    await w.pass(4 * SECOND)
    const q = await w.make({ press, seen: null, kind: 'other' })
    expect(q.otherChangeAgoMs).toBe(7 * SECOND)
    // A repeat works it out from the same moment, whatever came since.
    await w.pass(5 * SECOND)
    await w.make({ kind: 'line', cents: 11 })
    expect((await w.make({ ...p, seen: null })).otherChangeAgoMs).toBe(
      12 * SECOND
    )
  })

  it('an accepted tip and the end of a withdrawal count for every press', async () => {
    const w = await world()
    const p = await w.make({ seen: null })
    await w.pass(SECOND)
    await w.send(p)
    await w.pass(2 * SECOND)
    expect(
      (await w.make({ press: p.press, seen: null, kind: 'other' }))
        .otherChangeAgoMs
    ).toBe(2 * SECOND)
    await w.pass(10 * SECOND)
    await w.started()
    await w.pass(10 * SECOND)
    await w.cancelled()
    await w.pass(6 * SECOND)
    expect((await w.make({ seen: null })).otherChangeAgoMs).toBe(6 * SECOND)
  })

  it('takes a tip over with the moment before it, also when it asks again', async () => {
    const w = await world()
    await w.make({ kind: 'line' })
    await w.pass(30 * SECOND)
    const p = await w.make()
    await w.pass(5 * SECOND)
    const q = await w.make({ seen: null, left: [p.press!], id: p.id })
    expect(q.otherChangeAgoMs).toBe(35 * SECOND)
    await w.pass(SECOND)
    const again = await w.make({ ...q, seen: null, left: [p.press!] })
    expect(again.otherChangeAgoMs).toBe(36 * SECOND)
    // Changed since: that change is the one that counts.
    await w.make({ kind: 'other' })
    await w.pass(2 * SECOND)
    const r = await w.make({ seen: null, left: [q.press!], id: p.id })
    expect(r.otherChangeAgoMs).toBe(2 * SECOND)
  })

  it('the moment of a change never goes back with the clock', async () => {
    const w = await world()
    await w.pass(MINUTE)
    const p = await w.make({ seen: null })
    vi.setSystemTime(Date.now() - 30 * SECOND)
    const q = await w.make({ seen: null, kind: 'other' })
    expect(q.otherChangeAgoMs).toBe(0)
    expect((await w.pressRow(q)).steppedAt).toBe(
      (await w.pressRow(p)).steppedAt
    )
  })

  it.each(KINDS)(
    'hears of every other tip (%s) that can still be sent',
    async (kind) => {
      const w = await world()
      const other = kind === 'line' ? 'line' : 'other'
      const open = await w.make({ kind: other })
      const phone = await w.make({ kind: other, cents: 11, key: 1 })
      const closed = await w.make({ kind: other, cents: 12 })
      expect(await w.release(closed.id, closed.press)).toBe(true)
      const p = await w.make({ seen: null })
      expect([...p.otherOpen].sort()).toEqual([open.id, phone.id].sort())
    }
  )

  it('hears of no tip that nobody can send any more', async () => {
    const w = await world()
    const old = await w.make({ kind: 'other' })
    await w.pass(TAB_PREPARE_TTL_MS)
    expect((await w.make({ seen: null })).otherOpen).toEqual([old.id])
    await w.pass(1)
    expect((await w.make({ seen: null, cents: 11 })).otherOpen).toHaveLength(1)
    await w.signInAgain()
    expect((await w.make({ seen: null, cents: 12 })).otherOpen).toEqual([])
  })

  it('hears of one whose session goes on though its passkey was changed: its submit is taken', async () => {
    const w = await world()
    const open = await w.make({ kind: 'other' })
    const [, sessionId] = w.me().split('|') as [string, Id<'authSessions'>]
    await w.t.run(async ({ db }) => {
      const parentId = await db.insert('passkeyCredentials', {
        ...{ userId: w.s.readerId, credentialId: 'gone', publicKey: 'k' },
        ...{ publicKeyRaw: 'k', userHandle: 'h', rpId: 'r', counter: 0 },
        ...{ backupEligible: false, backedUp: false, aaguid: 'a' },
        ...{ account: null, createdAt: Date.now(), lastUsedAt: 0 },
      } as never)
      await db.insert('passkeySessionBindings', {
        ...{ sessionId, userId: w.s.readerId, parentId },
        ...{ credentialId: 'gone', generation: 0, verifiedAt: Date.now() },
        expiresAt: (await db.get(sessionId))!.expirationTime,
      })
      await db.delete(parentId)
    })
    expect((await w.make({ seen: null })).otherOpen).toEqual([open.id])
    expect((await w.send(open)).status).toBe('ACCEPTED')
  })

  it('a repeat hears what stood at its own step, not what stands now', async () => {
    const w = await world()
    const ended = await w.make({ kind: 'line' })
    const before = await w.make({ kind: 'other' })
    // With the other key: two of one key to one writer follow each other.
    const sent = await w.make({ kind: 'line', key: 1, cents: 11 })
    const gone = await w.make({ kind: 'line', cents: 12 })
    await w.pass(SECOND)
    await w.send(gone)
    await w.pass(SECOND)
    const p = await w.make({ seen: null })
    const all = [ended.id, before.id, sent.id].sort()
    expect([...p.otherOpen].sort()).toEqual(all)
    await w.pass(SECOND)
    // One ends unsent, one is accepted, and a later one is prepared.
    expect(await w.release(ended.id, ended.press)).toBe(true)
    await w.send(sent)
    await w.make({ kind: 'line', cents: 13 })
    const again = await w.make({ ...p, seen: null })
    expect([...again.otherOpen].sort()).toEqual([before.id, sent.id].sort())
    // Long after, the accepted one is still named.
    await w.pass(3 * MINUTE)
    const q = await w.make({ press: p.press, seen: null, replaces: p.id })
    expect([...q.otherOpen].sort()).toEqual([before.id, sent.id].sort())
  })

  it('goes by the moment of the press, not of its latest prepare', async () => {
    const w = await world()
    const first = await w.make({ kind: 'other' })
    await w.pass(4 * MINUTE - SECOND)
    const next = await w.make({
      ...{ press: first.press, replaces: first.id },
      ...{ kind: 'other', seen: START },
    })
    await w.pass(4 * MINUTE)
    // Its step was at 0:00, its present row is of 3:59.
    const p = await w.make({ seen: null })
    expect(p.otherOpen).toEqual([next.id])
    await w.pass(30 * SECOND)
    await w.send(next)
    expect((await w.make({ ...p, seen: null })).otherOpen).toEqual([next.id])
  })

  it('counts an accepted tip that keeps no step by its receipt', async () => {
    const w = await world()
    const old = await w.make({ kind: 'other', press: null })
    await w.forget(old)
    const p = await w.make({ seen: null })
    expect(p.otherOpen).toEqual([old.id])
    await w.pass(SECOND)
    await w.send(old)
    expect((await w.make({ ...p, seen: null })).otherOpen).toEqual([old.id])
    await w.pass(SECOND)
    // Accepted before this press's step: no tip that is still open.
    expect((await w.make({ seen: null, kind: 'line' })).otherOpen).toEqual([
      p.id,
    ])
  })
})

describe('an id whose tip was accepted', () => {
  it('answers the same tip after its writer took another name, with the name as it is now', async () => {
    const w = await world()
    const p = await w.make()
    const sent = await w.send(p)
    const asked = async () => {
      const told = []
      // The press itself, and a later one that offers this tip again.
      for (const by of [
        { press: p.press },
        { press: newPress(), ...offers(p) },
      ]) {
        const answer = await w.ask({ id: p.id, ...by })
        if (!('accepted' in answer)) throw new Error('prepared again')
        const { receiptId, writerName } = answer.receipt
        told.push([answer.requestId, receiptId, writerName])
      }
      return told
    }
    const answer = (writerName: string) =>
      Array(2).fill([p.id, sent.receiptId, writerName])
    const before = await w.rows()
    expect(await asked()).toEqual(answer('writer'))
    await w.t.run(({ db }) => db.patch(w.s.authorId, { name: 'Name Now' }))
    expect(await asked()).toEqual(answer('Name Now'))
    expect(await w.rows()).toEqual(before)
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('answers the press itself, and one that names it, with the receipt', async () => {
    const w = await world()
    const p = await w.make()
    const sent = await w.send(p)
    // Another tip since then, and the page's number is old: no comparison.
    await w.make({ kind: 'other' })
    const answer = {
      accepted: true,
      requestId: p.id,
      receipt: {
        receiptId: sent.receiptId,
        articleId: w.s.articleId,
        amountCents: 10,
      },
      revision: sent.revision,
    }
    const before = await w.rows()
    const by = { press: newPress(), left: [p.press!], first: p.press! }
    const id = await w.newId()
    for (const seen of [START, null])
      for (const o of [
        { id: p.id, press: p.press },
        { id: p.id, ...by },
        { id, replaces: p.id, press: p.press },
        { id, replaces: p.id, ...by },
        // Its key may have ended since.
        { id: p.id, ...by, key: 1 },
        { id, replaces: p.id, ...by, key: 1 },
      ])
        expect(await w.ask({ ...o, seen })).toMatchObject(answer)
    // The new id made no tip. Once, it is noted whose it is.
    const { joins, ...rows } = await w.rows()
    expect({ ...rows, joins: [] }).toEqual(before)
    expect(joins).toMatchObject([{ firstPressId: p.press, otherPressId: id }])
    // The next press is a tip of its own, under a new id.
    await w.send(await w.make())
    expect(await w.tips()).toHaveLength(2)
  })

  it('answers a press that brings it without the name, and for no other choice', async () => {
    const w = await world()
    const p = await w.make()
    await w.send(p)
    for (const left of [null, [], [newPress()]])
      for (const o of [{ id: p.id }, { replaces: p.id }])
        expect(await w.ask({ ...o, left })).toMatchObject({
          accepted: true,
          requestId: p.id,
        })
    await w.refused('INVALID_PREPARE', () =>
      w.ask({ id: p.id, press: p.press, kind: 'other' })
    )
  })

  it('is told only where the receipt is clear', async () => {
    const w = await world()
    const p = await w.make()
    await w.send(p)
    const by = { press: newPress(), left: [p.press!] }
    const set = (status: Doc<'tabReceipts'>['status'], pair: object) =>
      w.t.run(async ({ db }) => {
        const receipt = (await db.query('tabReceipts').first())!
        await db.patch(receipt._id, { status })
        await db.patch(p.prepareId, { status })
        const voucher = (await db.query('tabVouchers').first())!
        await db.patch(voucher._id, pair)
      })
    await set('UNPAID', { state: 'UNPAID' })
    for (const o of [{ id: p.id }, { replaces: p.id }])
      await w.refused('TAB_NOT_ACCEPTED', () => w.ask({ ...by, ...o }))
    await set('UNPAID', { state: 'ACTIVE' })
    for (const o of [{ id: p.id }, { replaces: p.id }])
      await w.refused('TAB_TIP_PENDING', () => w.ask({ ...by, ...o }))
  })

  it('of an earlier release: no step is made up', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    await w.forget(p)
    const sent = await w.send(p)
    expect(sent.revision).toBeNull()
    expect(await w.number()).not.toBe(START)
    expect(await w.send(p)).toMatchObject({
      alreadyAccepted: true,
      revision: null,
    })
    expect(await w.ask({ id: p.id, left: [] })).toMatchObject({
      accepted: true,
      revision: null,
    })
    expect((await w.rows()).presses).toEqual([])
  })
})

describe('the first press of a tip that is offered again', () => {
  it.each(KINDS)(
    'is one tip (%s) in two tabs that both go on with it',
    async (kind) => {
      const w = await world()
      const p = await w.make({ kind })
      const on = { kind, ...offers(p) }
      // One takes it over while it is open, and then needs a new id for it.
      const q = await w.make({ ...on, id: p.id })
      const again = { kind, press: q.press, first: on.first, replaces: p.id }
      const r = await w.make(again)
      const sent = await w.send(r)
      const before = await w.rows()
      for (const o of [...ways(p.id), ...ways(p.id)])
        for (const seen of [START, null, await w.number()])
          expect(await w.ask({ ...on, ...o, seen })).toMatchObject({
            accepted: true,
            requestId: r.id,
            receipt: { receiptId: sent.receiptId, amountCents: 10 },
            revision: sent.revision,
          })
      const { joins: _, ...rows } = await w.rows()
      expect(before).toMatchObject(rows)
      // The next press on a button that offers nothing is a tip of its own.
      await w.send(await w.make({ kind }))
      expect(await w.tips()).toHaveLength(2)
    }
  )

  it.each(['an id with a text', 'an id without one'])(
    'is known by its name where it never arrived (%s)',
    async (how) => {
      const w = await world()
      const press = newPress()
      const id = how === 'an id without one' ? `none-${press}` : await w.newId()
      const on = { ...offers({ id, press }), replaces: id }
      const q = await w.make(on)
      expect((await w.pressRow(q)).firstPressId).toBe(press)
      await w.refused('TAB_ANOTHER_PRESS', () => w.ask(on))
      await w.send(q)
      expect(await w.ask(on)).toMatchObject({ requestId: q.id })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('an id without a text names its press by itself', async () => {
    const w = await world()
    const press = newPress()
    const id = `none-${press}`
    await w.send(await w.make({ left: [press], first: press }))
    // A page of an earlier release wrote the offer back, and left the name out.
    const on = { left: [], first: id, replaces: id }
    expect(await w.ask(on)).toMatchObject({ accepted: true })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('is found by its name under such an id, though the press brings another one', async () => {
    const w = await world()
    const press = newPress()
    // A server of an earlier release made it: this one takes no such id
    // without its press.
    const p = await byOldServer(w, { id: `none-${press}` })
    await w.send(p)
    await renew(w)
    // Two calls since, and none of them arrived.
    const on = { left: [newPress(), press], first: press }
    expect(await w.ask({ ...on, replaces: await w.newId() })).toMatchObject({
      accepted: true,
      requestId: p.id,
    })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it.each(['takes it over', 'replaces it'])(
    'is that press for a tip under such an id, also for one that %s',
    async (how) => {
      const w = await world()
      const press = newPress()
      const p = await byOldServer(w, { id: `none-${press}` })
      const on = { left: [press], first: p.id }
      const q = await w.make({
        ...on,
        ...(how === 'takes it over' ? { id: p.id } : { replaces: p.id }),
      })
      expect((await w.pressRow(q)).firstPressId).toBe(press)
      expect((await w.rows()).joins).toEqual([])
    }
  )

  it.each(['this release', 'an earlier release'])(
    'stays with the tip that a page of %s goes on with',
    async (page) => {
      const w = await world()
      const p = await w.make({ press: null })
      const q = await w.make({
        ...(page === 'this release' ? offers(p) : { press: null }),
        replaces: p.id,
      })
      const r = await w.make({ ...offers(q, p.id), replaces: q.id })
      for (const tip of [p, q, r])
        expect((await w.pressRow(tip)).firstPressId).toBe(p.id)
      await w.send(r)
      for (const o of ways(p.id))
        expect(await w.ask({ ...offers(p), ...o })).toMatchObject({
          accepted: true,
          requestId: r.id,
        })
    }
  )

  it('a page of an earlier release made the tip for it, and renewed it', async () => {
    const w = await world()
    const [press, id] = [newPress(), await w.newId()]
    await byOldServer(w, { id })
    const q = await w.make({ press: null, replaces: id })
    await w.send(q)
    for (const o of ways(id))
      expect(await w.ask({ ...offers({ id, press }), ...o })).toMatchObject({
        requestId: q.id,
      })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it.each(['the second one', 'both'])(
    'is not lost where a server of an earlier release made %s',
    async (which) => {
      const w = await world()
      const p = await w.make()
      const q = await w.make({ press: p.press, replaces: p.id })
      await w.forget(q)
      if (which === 'both') await w.forget(p)
      await w.send(q, null)
      await renew(w)
      const on = { ...offers(p), seen: null }
      for (const o of ways(p.id))
        expect(await w.ask({ ...on, ...o })).toMatchObject({
          accepted: true,
          requestId: q.id,
          revision: null,
        })
      // The next one is a tip of its own.
      await w.send(await w.make())
      expect(await w.tips()).toHaveLength(2)
    }
  )

  it.each(['the same words', 'other words'])(
    'two offers of one tip lead to the same end: %s since',
    async (words) => {
      const w = await world()
      const p = await byOldServer(w)
      const q = await byOldServer(w, { replaces: p.id })
      expect(await w.release(q.id, null)).toBe(true)
      if (words === 'other words') await w.newWords()
      const r = await w.make({ ...offers(p), replaces: p.id })
      expect(await w.ask({ ...r, ...offers(p), replaces: p.id })).toMatchObject(
        {
          existing: true,
        }
      )
      // Joined once, and with what one of them alone does not lead to.
      expect((await w.rows()).joins).toMatchObject([
        { userId: w.s.readerId, firstPressId: p.id, otherPressId: q.id },
      ])
      // What a page hears of that tip by its id stays as it was.
      expect((await w.row(q)).replacedByRequestId).toBeUndefined()
      expect(await w.question(q.id)).toEqual({
        requestId: q.id,
        state: 'closed',
      })
      await w.refused('TAB_ANOTHER_PRESS', () =>
        w.ask({ ...offers(q), replaces: q.id })
      )
      expect(await w.release(q.id, null)).toBe(false)
      await w.send(r)
      for (const o of ways(q.id))
        expect(await w.ask({ ...offers(q), ...o })).toMatchObject({
          accepted: true,
          requestId: r.id,
        })
      expect(await w.release(q.id, null)).toBe(false)
      expect(await w.tips()).toEqual(['ACCEPTED'])
      // Nothing of it holds the next tip back.
      await w.send(await w.make())
      expect(await w.tips()).toHaveLength(2)
    }
  )

  it('leads to an open tip too that the press took over', async () => {
    const w = await world()
    const p = await w.make()
    expect(await w.release(p.id, p.press)).toBe(true)
    const old = await w.make({ press: null })
    const q = await w.make({ id: old.id, left: [], first: p.press! })
    // Asked again after a lost answer: nothing is written twice.
    await w.ask({ ...q, left: [], first: p.press! })
    expect((await w.rows()).joins).toMatchObject([
      { firstPressId: old.id, otherPressId: p.press },
    ])
    await w.send(q)
    // Closed is what a page reads as "not charged".
    expect(await w.release(p.id, p.press)).toBe(false)
    for (const o of ways(p.id))
      expect(await w.ask({ ...offers(p), ...o })).toMatchObject({
        accepted: true,
        requestId: old.id,
      })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  /** An open tip of a page of an earlier release, and a newer one that ended
   * under the other words. The answer: both kinds of words. */
  const twoTips = async (w: World, make: () => Promise<Made>) => {
    const older = await w.make({ press: null })
    const words = await w.newWords()
    const newer = await make()
    expect(await w.release(newer.id, newer.press)).toBe(true)
    const other = await w.newWords(words)
    return { older, newer, words, other }
  }

  it.each(['a press', 'an earlier release'])(
    'a page of an earlier release does not go on beside it: the newer tip is of %s',
    async (whose) => {
      const w = await world()
      const { older, newer, other } = await twoTips(w, () =>
        w.make(whose === 'a press' ? {} : { press: null })
      )
      const q = await w.make({ id: older.id, ...offers(newer) })
      const on = { press: null, replaces: newer.id }
      // Open: that page hears which one it is.
      await w.refused('TAB_TIP_PENDING', () => w.ask(on), {
        earlierRequestId: older.id,
      })
      await w.send(q)
      await w.newWords(other)
      await w.refused('TAB_TIP_PENDING', () => w.ask(on))
      expect(await w.tips()).toHaveLength(1)
    }
  )

  it.each(['a press', 'an earlier release', 'the server of one'])(
    'is found in both directions after a step back: the newer tip is of %s',
    async (whose) => {
      const w = await world()
      const { older, newer, other } = await twoTips(w, () =>
        whose === 'the server of one'
          ? byOldServer(w)
          : w.make(whose === 'a press' ? {} : { press: null })
      )
      // One tab goes on with the older one by the name of the newer.
      const q = await w.make({ id: older.id, ...offers(newer) })
      expect(await w.release(q.id, q.press)).toBe(true)
      // The older server goes on with the newest tip that it knows.
      await w.newWords(other)
      const r = await byOldServer(w, { replaces: newer.id })
      await w.send(r)
      await renew(w)
      for (const tip of [older, newer])
        expect(await w.ask({ ...offers(tip), replaces: tip.id })).toMatchObject(
          { accepted: true, requestId: r.id }
        )
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each(['open', 'accepted'])(
    'a name that never had a tip leads to it too, once a call has brought both: the tip was %s',
    async (how) => {
      const w = await world()
      const press = newPress()
      // No call under the press's own id arrived. Its next one was answered
      // by a server of an earlier release, which does not know its name.
      const p = await byOldServer(w, { id: await w.newId() })
      if (how === 'accepted') await w.send(p)
      await renew(w)
      const on = { left: [press], first: press }
      const by = newPress()
      const said = await w.ask({ ...on, replaces: p.id, press: by })
      expect('accepted' in said).toBe(how === 'accepted')
      if (!('accepted' in said)) await w.send({ ...said, id: '', press: by })
      for (const o of ways(`none-${press}`))
        expect(await w.ask({ ...on, ...o })).toMatchObject({ accepted: true })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each(['the same id', 'a new id beside it'])(
    'an id that never had a tip leads to it: a page of an earlier release asks again under %s',
    async (how) => {
      const w = await world()
      // That page's call was lost, and the id stands in the shared list.
      const id = newPress()
      const q = await w.make({ left: [], first: id, replaces: id })
      const o =
        how === 'the same id'
          ? { press: null, id }
          : { press: null, replaces: id }
      await w.refused('TAB_TIP_PENDING', () => w.ask(o), {
        earlierRequestId: q.id,
      })
      await w.send(q)
      await w.refused('TAB_TIP_PENDING', () => w.ask(o))
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each(['goes first', 'goes second'])(
    'the same between two tabs, where a page of an earlier release left the name out: the tab with the name %s',
    async (order) => {
      const w = await world()
      const press = newPress()
      const id = await w.newId()
      const named = { left: [press], first: press, replaces: id }
      const nameless = { left: [], first: id, replaces: id }
      const [one, other] =
        order === 'goes first' ? [named, nameless] : [nameless, named]
      const q = await w.make(one)
      await w.refused('TAB_ANOTHER_PRESS', () => w.ask(other))
      await w.send(q)
      for (const o of [other, { ...other, id, replaces: undefined }])
        expect(await w.ask(o)).toMatchObject({
          accepted: true,
          requestId: q.id,
        })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each(['accepted', 'ended'])(
    'an id that a call brought without a tip leads to it from then on: that one was %s',
    async (how) => {
      const w = await world()
      const p = await w.make()
      if (how === 'accepted') await w.send(p)
      else expect(await w.release(p.id, p.press)).toBe(true)
      // Two calls whose answers were lost. The second made a tip, or none.
      const lost = await w.newId()
      const next = await w.newId()
      const by = newPress()
      const o = { ...offers(p), id: next, replaces: lost, press: by }
      const said = await w.ask(o)
      if (!('accepted' in said)) await w.send({ ...said, id: next, press: by })
      for (const id of [lost, next])
        expect(
          await w.ask({ left: [], first: id, replaces: id })
        ).toMatchObject({ accepted: true })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each(['both', 'the newest alone'])(
    'an offer with two ids that never had a tip: the next press brings %s',
    async (what) => {
      const w = await world()
      const press = newPress()
      const older = await w.newId()
      await renew(w)
      const both = what === 'both'
      await w.send(
        await w.make({
          ...offers({ id: older, press }),
          id: await w.newId(),
          replaces: both ? older : undefined,
        })
      )
      // Another tab has the older one, and no name for it. It cannot be known
      // from the newest alone: so a page brings both.
      const said = await w.ask({ left: [], first: older, replaces: older })
      expect('accepted' in said).toBe(both)
    }
  )

  it.each([
    'a later press replaces it, and is sent',
    'its own press has a tip under it, and is sent',
    'its own press replaces it, and hears of the tip',
    'its own press asks under it, and hears of the tip',
  ])(
    'an id without a text is its press in every place, for one that goes on with another tip: %s',
    async (how) => {
      const w = await world()
      const p = await w.make()
      const heard = how.includes('hears')
      if (heard) await w.send(p)
      else expect(await w.release(p.id, p.press)).toBe(true)
      const own = newPress()
      const none = `none-${own}`
      const press = how.startsWith('its own') ? own : newPress()
      const o = { ...offers(p), press, seen: null }
      const id = how.includes('under it') ? none : await w.newId()
      const said = await w.ask({
        ...o,
        id,
        ...(id === none ? {} : { replaces: none }),
      })
      expect('accepted' in said).toBe(heard)
      if (!('accepted' in said)) await w.send({ ...said, id, press })
      for (const { joins } of [await w.rows()])
        for (const { firstPressId, otherPressId } of joins)
          expect([firstPressId, otherPressId].join()).not.toContain('none-')
      // Another tab knows that press alone, by its name or by the id.
      for (const on of [
        { left: [own], first: own },
        { left: [], first: none, replaces: none },
      ])
        expect(await w.ask(on)).toMatchObject({ accepted: true })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('an id that was joined before it had a tip leads both ways once it has one', async () => {
    const w = await world()
    const press = newPress()
    const lost = await w.newId()
    const on = offers({ id: lost, press })
    const q = await w.make({ ...on, replaces: lost })
    expect(await w.release(q.id, q.press)).toBe(true)
    // Another tab makes a tip under it, and has no name for it.
    const r = await w.make({ left: [q.press!], first: lost, id: lost })
    const others = [on, offers(q, press), { left: [], first: lost }]
    for (const o of others) await w.refused('TAB_ANOTHER_PRESS', () => w.ask(o))
    await w.send(r)
    for (const o of others)
      expect(await w.ask(o)).toMatchObject({ accepted: true, requestId: lost })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it.each(['the same words', 'other words'])(
    'a page of an earlier release hears of it before the end of its own tip, with %s',
    async (words) => {
      const w = await world()
      const p = await w.make({ press: null })
      expect(await w.release(p.id, null)).toBe(true)
      const was = await w.newWords()
      if (words === 'the same words') await w.newWords(was)
      const q = await w.make({ ...offers(p), replaces: p.id })
      // Told of the end, it would ask under one more id, and a page that is
      // loaded in between keeps that one alone.
      const again = [
        { press: null, id: p.id },
        { press: null, replaces: p.id },
      ]
      for (const o of again)
        await w.refused('TAB_TIP_PENDING', () => w.ask(o), {
          earlierRequestId: q.id,
        })
      await w.send(q)
      for (const o of again) await w.refused('TAB_TIP_PENDING', () => w.ask(o))
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('an ordinary press joins nothing, and one that renews its own lost id joins that one', async () => {
    const w = await world()
    await w.send(await w.make())
    await w.send(await w.make({ press: null, kind: 'other' }))
    const alone = newPress()
    // This id is that press already.
    const none = await w.make({ press: alone, replaces: `none-${alone}` })
    await w.send(await w.make({ press: alone, replaces: none.id }))
    expect((await w.rows()).joins).toEqual([])
    const press = newPress()
    const lost = await w.newId()
    const q = await w.make({ press, replaces: lost, kind: 'line' })
    expect((await w.rows()).joins).toMatchObject([
      { firstPressId: press, otherPressId: lost },
    ])
    await w.send(q)
    // Whoever knows that id alone finds what became of it.
    expect(
      await w.ask({ ...offers({ id: lost, press: null }), kind: 'line' })
    ).toMatchObject({ accepted: true, requestId: q.id })
  })

  it.each(KINDS)(
    'a page that knows only the lost id of a renewed press sends no second tip: %s',
    async (kind) => {
      const w = await world()
      const lost = await w.newId()
      const press = newPress()
      const p = await w.make({ press, replaces: lost, kind })
      await w.send(p)
      // An older page wrote the lost id back without a name; another tab
      // offers that one again, under the id itself and under a new one.
      for (const way of ways(lost)) {
        const next = await w.ask({
          ...way,
          ...offers({ id: lost, press: null }),
          kind,
        })
        if (!('accepted' in next))
          await w.send({ ...next, id: lost, press: null })
        expect(next).toMatchObject({ accepted: true, requestId: p.id })
      }
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('leads on over several names, and joins each of them once', async () => {
    const w = await world()
    const [a, b, c] = [
      await byOldServer(w),
      await byOldServer(w, { cents: 11 }),
      await byOldServer(w, { cents: 12 }),
    ].map(({ id, press }) => ({ id, press }))
    // Three tips of one choice: each made after the one before had ended.
    await w.t.run(async ({ db }) => {
      for (const x of await db.query('tips').collect())
        await db.patch(x._id, {
          status: 'EXPIRED',
          amountCents: 10,
          amountUsd: 0.1,
        })
    })
    const q = await w.make({ ...offers(b!, a!.id), replaces: b!.id })
    expect(await w.release(q.id, q.press)).toBe(true)
    const r = await w.make({ ...offers(c!, b!.id), replaces: c!.id })
    const { joins } = await w.rows()
    expect(joins).toHaveLength(2)
    await w.send(r)
    for (const tip of [a!, b!, c!])
      expect(await w.ask({ ...offers(tip), id: tip.id })).toMatchObject({
        accepted: true,
        requestId: r.id,
      })
    expect((await w.rows()).joins).toEqual(joins)
  })

  it('names of another reader join nothing here', async () => {
    const w = await world()
    const p = await w.make()
    await w.send(p)
    const press = newPress()
    await w.t.run(({ db }) =>
      db.insert('joinedPresses', {
        userId: w.s.otherAuthorId,
        firstPressId: p.press!,
        otherPressId: press,
      })
    )
    expect(await w.make({ left: [press], first: press })).toMatchObject({
      existing: false,
    })
  })

  it.each(['released', 'open', 'out of time'])(
    'goes on under other words and with another key: the earlier tip was %s',
    async (how) => {
      for (const change of ['other words', 'another key'] as const) {
        const w = await world()
        const p = await w.make()
        if (how === 'released')
          expect(await w.release(p.id, p.press)).toBe(true)
        if (how === 'out of time') await w.pass(TAB_PREPARE_TTL_MS + 1)
        if (change === 'other words') await w.newWords()
        const on = {
          ...{ ...offers(p), replaces: p.id },
          ...(change === 'another key' ? { key: 1 } : {}),
        }
        const q = await w.make(on)
        // A page asks about the earlier id, and goes on with its own.
        expect(await w.row(p)).toMatchObject({ status: 'EXPIRED' })
        expect((await w.row(p)).replacedByRequestId).toBeUndefined()
        expect(await w.question(p.id)).toEqual({
          requestId: p.id,
          state: 'closed',
        })
        expect(await w.ask({ ...on, ...q })).toMatchObject({ existing: true })
        await w.send(q)
        expect(
          await w.ask({ ...offers(p), replaces: p.id, key: 0 })
        ).toMatchObject({ accepted: true, requestId: q.id })
        expect(await w.tips()).toEqual(['ACCEPTED'])
      }
    }
  )

  it.each(['its own press', 'another press'])(
    'one more is refused while that of %s can still be sent, whatever the words are now',
    async (whose) => {
      const w = await world()
      const p = await w.make()
      const q = await w.make({
        ...(whose === 'its own press' ? { press: p.press } : offers(p)),
        replaces: p.id,
      })
      await w.newWords()
      const [code, data] =
        whose === 'its own press'
          ? ['TAB_TIP_PENDING', { earlierRequestId: q.id }]
          : ['TAB_ANOTHER_PRESS', {}]
      const on = offers(p)
      for (const o of [...ways(p.id), { id: await w.newId() }])
        await w.refused(code as string, () => w.ask({ ...on, ...o }), data)
      // It can be sent for five minutes.
      await w.pass(TAB_PREPARE_TTL_MS + 1)
      await w.send(await w.make({ ...on, replaces: p.id }))
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('goes on with an ended tip without the name of its press, and keeps the first one', async () => {
    const w = await world()
    const p = await w.make()
    expect(await w.release(p.id, p.press)).toBe(true)
    const q = await w.make({ left: [], replaces: p.id })
    expect((await w.pressRow(q)).firstPressId).toBe(p.press)
    await w.send(q)
    expect(await w.ask({ ...offers(p), replaces: p.id })).toMatchObject({
      requestId: q.id,
    })
  })

  it.each(['accepted', 'ended'])(
    'a press that does not name it is known by its own name from then on: the tip was %s',
    async (how) => {
      const w = await world()
      const p = await w.make()
      if (how === 'accepted') await w.send(p)
      else expect(await w.release(p.id, p.press)).toBe(true)
      const press = newPress()
      const said = await w.ask({ press, left: [], replaces: p.id })
      expect('accepted' in said).toBe(how === 'accepted')
      if (!('accepted' in said)) await w.send({ ...said, id: '', press })
      expect(
        await w.ask({ left: [press], first: press, replaces: await w.newId() })
      ).toMatchObject({ accepted: true })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('a closed tip of another first press under the offered id is no tip of this one', async () => {
    const w = await world()
    const p = await w.make()
    expect(await w.release(p.id, p.press)).toBe(true)
    const q = await w.make({ ...offers(p, newPress()), replaces: p.id })
    await w.send(q)
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('is asked for the present choice and reader only', async () => {
    const w = await world()
    const p = await w.make({ kind: 'other' })
    await w.send(p)
    const on = offers(p)
    expect(await w.make(on)).toMatchObject({ existing: false })
    expect(await w.make({ ...on, kind: 'line' })).toMatchObject({
      existing: false,
    })
    expect(await w.make({ ...on, kind: 'other', cents: 11 })).toMatchObject({
      existing: false,
    })
    expect(await w.ask({ ...on, kind: 'other' })).toMatchObject({
      accepted: true,
    })
  })

  describe('a release', () => {
    it.each(['a page of this release', 'a page of an earlier release'])(
      'closes no tip that ran out where another one was sent (%s)',
      async (page) => {
        const w = await world()
        const p = await w.make(
          page === 'a page of this release' ? {} : { press: null }
        )
        await w.pass(TAB_PREPARE_TTL_MS + 1)
        await w.newWords()
        const q = await w.make({ ...offers(p), seen: null })
        // Nobody has closed it: only its time is over.
        expect((await w.row(p)).status).toBe('PREPARED')
        expect(await w.release(p.id, p.press)).toBe(false)
        await w.send(q)
        expect(await w.release(p.id, p.press)).toBe(false)
        expect(await w.ask({ ...offers(p), id: p.id })).toMatchObject({
          accepted: true,
          requestId: q.id,
        })
      }
    )

    it.each([
      ['open', false],
      ['released', true],
      ['accepted', false],
      ['not accepted in the end', false],
    ] as const)(
      'of a replaced tip, with the one that took its place %s: %s',
      async (how, closed) => {
        const w = await world()
        const p = await w.make()
        const q = await w.make({ press: p.press, replaces: p.id })
        if (how === 'released')
          expect(await w.release(q.id, q.press)).toBe(true)
        if (how === 'accepted' || how === 'not accepted in the end')
          await w.send(q)
        if (how === 'not accepted in the end') await unpaid(w, q)
        expect(await w.release(p.id, p.press)).toBe(closed)
        // The one that takes its place is not touched.
        if (how === 'open') expect((await w.row(q)).status).toBe('PREPARED')
      }
    )
  })

  /** The writer's pair ended without the money of this tip. */
  const unpaid = (w: World, p: Pick<Prepared, 'prepareId'>) =>
    w.t.run(async ({ db }) => {
      const receipt = (await db.query('tabReceipts').first())!
      await db.patch(receipt._id, { status: 'UNPAID' })
      await db.patch(p.prepareId, { status: 'UNPAID' })
      const voucher = (await db.query('tabVouchers').first())!
      await db.patch(voucher._id, { state: 'UNPAID' })
    })

  it('says nothing where the receipt of one is not clear, however old it is', async () => {
    const w = await world()
    const p = await w.make()
    const q = await w.make({ press: p.press, replaces: p.id })
    await w.send(q)
    await w.t.run(async ({ db }) => {
      await db.delete((await db.query('tabReceipts').first())!._id)
    })
    for (const ms of [0, TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1]) {
      await w.pass(ms)
      for (const o of [...ways(p.id), ...ways(q.id), {}])
        await w.refused('TAB_TIP_PENDING', () => w.ask({ ...offers(p), ...o }))
    }
    // A press of its own is not held back by it.
    expect(await w.make()).toMatchObject({ existing: false })
  })

  it('ends where the newest one was not accepted in the end', async () => {
    const w = await world()
    const p = await w.make()
    const q = await w.make({ press: p.press, replaces: p.id })
    await w.send(q)
    await unpaid(w, q)
    for (const o of [...ways(p.id), ...ways(q.id), {}])
      await w.refused('TAB_NOT_ACCEPTED', () => w.ask({ ...offers(p), ...o }))
    // A pair that ended unpaid takes no more tips from that key.
    await w.send(await w.make({ key: 1 }))
    expect((await w.tips()).sort()).toEqual(['ACCEPTED', 'UNPAID'])
  })

  it('goes on where one that is not the newest was not accepted in the end', async () => {
    const w = await world()
    const { older, newer } = await twoTips(w, () => w.make())
    const q = await w.make({ id: older.id, ...offers(newer) })
    await w.send(q)
    await unpaid(w, q)
    for (const tip of [older, newer]) {
      const r = await w.make({ ...offers(tip), replaces: tip.id, key: 1 })
      expect(await w.release(r.id, r.press)).toBe(false)
      expect((await w.row(r)).status).toBe('EXPIRED')
    }
    expect((await w.row(older)).replacedByRequestId).toBeUndefined()
  })

  it('concludes nothing from a link that leads nowhere', async () => {
    const w = await world()
    const p = await w.make()
    const q = await w.make({ press: p.press, replaces: p.id })
    expect(await w.release(q.id, q.press)).toBe(true)
    await w.t.run(({ db }) => db.delete(q.prepareId))
    for (const o of [...ways(p.id), {}])
      await w.refused('TAB_TIP_PENDING', () => w.ask({ ...offers(p), ...o }))
    expect(await w.release(p.id, p.press)).toBe(false)
  })

  it.each(['this release', 'an earlier release'])(
    'reads twenty tips and names of it, and says no more than "checking" beyond them: a server of %s made them',
    async (server) => {
      const w = await world({ transactionLimits: true })
      const old = server === 'an earlier release'
      const first = old ? await byOldServer(w) : await w.make()
      const next = (p: Tip) =>
        old
          ? byOldServer(w, { replaces: p.id })
          : w.make({ ...offers(p, first.press!), replaces: p.id })
      let last = first
      // Those of an earlier release have a name each, the others one name. The
      // id of the call itself counts too.
      const most = Math.floor((MOST_OF_ONE_PRESS - 1) / (old ? 2 : 1))
      const count = old ? most : most - 1
      for (let i = 1; i < count; i++) {
        await w.pass(SECOND)
        last = await next(last)
      }
      const more = await next(last)
      const on = offers(first)
      const seen = await w.number()
      const late = { ...on, replaces: first.id, seen }
      await w.refused('TAB_TIP_PENDING', () => w.ask(late))
      expect(await w.release(first.id, first.press)).toBe(false)
      // As if the last one had never been.
      await w.forget(more)
      await w.t.run(async ({ db }) => {
        await db.delete(more.prepareId)
        await db.patch(last.prepareId, {
          status: 'PREPARED',
          replacedByRequestId: undefined,
        })
        await db.insert('tabPrepareOwners', {
          prepareId: last.prepareId,
          sessionId: w.me().split('|')[1] as Id<'authSessions'>,
        })
      })
      const sent = await w.send(last)
      for (const o of ways(first.id))
        expect(await w.ask({ ...on, ...o, seen })).toMatchObject({
          accepted: true,
          requestId: last.id,
          receipt: { receiptId: sent.receiptId },
        })
    },
    20_000
  )

  it('says of a replaced tip what a page of an earlier release knows', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    const q = await w.make({ press: null, replaces: p.id })
    // Under its own id, or as the one that it replaces.
    const both = ways(p.id).map((o) => ({ ...o, press: null }))
    for (const o of both)
      await w.refused('TAB_TIP_PENDING', () => w.ask(o), {
        earlierRequestId: q.id,
      })
    // The one that took its place is that page's own.
    expect(
      await w.ask({ id: q.id, press: null, replaces: p.id })
    ).toMatchObject({ existing: true })
    await w.send(q)
    for (const o of both) await w.refused('TAB_TIP_PENDING', () => w.ask(o))
    expect(await w.ask({ id: q.id, press: null })).toMatchObject({
      existing: true,
    })
  })

  it('is a press or a request id, and comes with a press', async () => {
    const w = await world()
    for (const replaces of ['', 'a b', 'a'.repeat(101)])
      await w.refused('INVALID_PREPARE', () => w.ask({ replaces }))
    const ask = async (names: object) =>
      w.page.mutation(api.tabs.prepareTip, {
        ...{ ...w.target('article'), amountCents: 10, keyId: 0 },
        ...{ requestId: await w.newId(), ...names },
      })
    const pressId = newPress()
    const seenRevision = START
    for (const names of [
      { firstPressId: pressId },
      { seenRevision, firstPressId: pressId },
      { seenRevision, pressId, firstPressId: '' },
      { seenRevision, pressId, firstPressId: `${pressId} ` },
      { seenRevision, pressId, firstPressId: 'x'.repeat(101) },
    ])
      await w.refused('INVALID_PREPARE', () => ask(names))
    let cents = 20
    for (const firstPressId of [newPress(), await w.newId(), 'an_id-of-1'])
      expect(
        await ask({
          ...{ seenRevision: null, pressId: newPress(), firstPressId },
          amountCents: cents++,
        })
      ).toMatchObject({ existing: false })
  })
})

describe('the submit', () => {
  it('belongs to the press that has the tip, also once it is accepted', async () => {
    const w = await world()
    const p = await w.make()
    const q = await w.make({ id: p.id, left: [p.press!] })
    // The first press signed the same receipt.
    await w.refused('TAB_ANOTHER_PRESS', () => w.send(p))
    await w.refused('TAB_ANOTHER_PRESS', () => w.send(p, null))
    const sent = await w.send(q)
    await w.refused('TAB_ANOTHER_PRESS', () => w.send(p))
    // Without a name: a page of this release leaves it out for an earlier
    // backend. One tip has one voucher.
    for (const by of [q.press, null])
      expect(await w.send(p, by)).toEqual({ ...sent, alreadyAccepted: true })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('a tip of an earlier release is not accepted for a press that names itself', async () => {
    const w = await world()
    const p = await w.make({ press: null })
    await w.refused('TAB_ANOTHER_PRESS', () => w.send(p, newPress()))
    const sent = await w.send(p)
    // The same voucher once more: its receipt.
    expect(await w.send(p, newPress())).toEqual({
      ...sent,
      alreadyAccepted: true,
    })
  })

  it('gives its receipt during and after a withdrawal', async () => {
    const w = await world()
    const p = await w.make()
    const sent = { ...(await w.send(p)), alreadyAccepted: true }
    await w.pass(10 * SECOND)
    await w.started()
    expect(await w.send(p)).toEqual(sent)
    await w.pass(10 * SECOND)
    await w.cancelled()
    expect(await w.send(p)).toEqual(sent)
  })
})

describe('a tip beside another one of the same words', () => {
  it.each(['released', 'over its time', 'accepted'])(
    'replaces the one it names, and leaves a newer one alone that is %s',
    async (how) => {
      const w = await world()
      const mine = await w.make()
      expect(await w.release(mine.id, mine.press)).toBe(true)
      const newer = await w.make()
      if (how === 'released')
        expect(await w.release(newer.id, newer.press)).toBe(true)
      if (how === 'over its time')
        await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1)
      if (how === 'accepted') await w.send(newer)
      const before = await w.row(newer)
      const q = await w.make({ replaces: mine.id, left: [mine.press!] })
      expect((await w.row(mine)).replacedByRequestId).toBe(q.id)
      expect(await w.row(newer)).toEqual(before)
      const sent = (await w.tips()).length
      await w.send(q)
      expect(await w.tips()).toHaveLength(sent + 1)
    }
  )

  it('is refused while that one can still be sent, and names it', async () => {
    const w = await world()
    const mine = await w.make()
    expect(await w.release(mine.id, mine.press)).toBe(true)
    const open = await w.make()
    const data = { earlierRequestId: open.id }
    await w.refused(
      'TAB_TIP_PENDING',
      () => w.ask({ replaces: mine.id, left: [mine.press!] }),
      data
    )
    await w.refused('TAB_TIP_PENDING', () => w.ask({ key: 1 }), data)
    await w.refused('TAB_TIP_PENDING', () => w.ask({ press: null }), data)
  })

  describe.each([
    ['of this release', undefined],
    ['of an earlier release', null],
  ])('asked by a page %s', (_page, press) => {
    it.each(KINDS)(
      'closes one whose session ended (%s), and is a tip at once',
      async (kind) => {
        const w = await world()
        const old = await w.make({ kind })
        const before = w.page
        await w.signInAgain()
        const q = await w.make({ kind, press })
        expect(await w.row(old)).toMatchObject({
          status: 'EXPIRED',
          failureReason: 'TAB_NOT_ACCEPTED',
        })
        expect((await w.row(old)).replacedByRequestId).toBeUndefined()
        // Its page signs in that moment: too late, and for nobody else.
        const { prepareId, receipt } = old
        const signature = '00'.repeat(64)
        expect(
          await errorCode(
            before.mutation(api.tabs.submitTip, {
              ...{ prepareId, receipt, signature, pressId: old.press! },
            })
          )
        ).toBe('SESSION_RETIRED')
        await w.refused('TAB_PREPARE_NOT_FOUND', () => w.send(old))
        await w.send(q)
        expect(await w.tips()).toEqual(['ACCEPTED'])
      }
    )

    it('closes one whose time is over', async () => {
      const w = await world()
      const old = await w.make()
      await w.pass(TAB_PREPARE_TTL_MS)
      await w.refused('TAB_TIP_PENDING', () => w.ask({ press }), {
        earlierRequestId: old.id,
      })
      await w.pass(1)
      const q = await w.make({ press })
      expect((await w.row(old)).status).toBe('EXPIRED')
      await w.send(q)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    })

    it('leaves one of a session that goes on, also in another browser', async () => {
      const w = await world()
      const old = await w.make()
      const phone = (await w.signIn()).page
      const same = async () => ({
        requestId: press === null ? newPress() : await w.newId(),
        ...w.target('article'),
        ...{ amountCents: 10, keyId: 0 },
        ...(press === null
          ? {}
          : { pressId: newPress(), seenRevision: await w.number() }),
      })
      const args = await same()
      await w.refused(
        'TAB_TIP_PENDING',
        () => phone.mutation(api.tabs.prepareTip, args),
        { earlierRequestId: old.id }
      )
      // Its token is made new meanwhile: the session is the same one.
      const [, sessionId] = w.me().split('|') as [string, Id<'authSessions'>]
      await w.t.run(({ db }) =>
        db.insert('authRefreshTokens', {
          sessionId,
          expirationTime: Date.now() + 30 * 86_400_000,
        })
      )
      const next = await same()
      await w.refused('TAB_TIP_PENDING', () =>
        phone.mutation(api.tabs.prepareTip, next)
      )
      expect((await w.send(old)).status).toBe('ACCEPTED')
    })

    it('takes none for ended that has a receipt', async () => {
      const w = await world()
      const old = await w.make()
      await w.send(old)
      // As a copy would have it: the receipt is there, the tip is as before.
      await w.t.run(({ db }) =>
        db.patch(old.prepareId, { status: 'PREPARED', tabReceiptId: undefined })
      )
      await w.pass(TAB_PREPARE_TTL_MS + 1)
      await w.refused('TAB_TIP_PENDING', () => w.ask({ press }))
    })
  })

  it('an accepted tip of an ended session is not touched by the next one', async () => {
    const w = await world()
    const old = await w.make()
    await w.send(old)
    await w.signInAgain()
    const before = await w.row(old)
    await w.send(await w.make())
    expect(await w.row(old)).toEqual(before)
    expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
  })

  it('a replaced id with no tip of its own is nothing to replace', async () => {
    const w = await world()
    const q = await w.make({ replaces: await w.newId(), left: [newPress()] })
    await w.send(q)
    // Of other words it is a fault of the page.
    const other = await w.make({ kind: 'other' })
    await w.refused('TAB_TIP_PENDING', () =>
      w.ask({ replaces: other.id, left: [other.press!] })
    )
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })
})

describe('a withdrawal', () => {
  it('ends every press from before it, on a page that never saw it', async () => {
    const w = await world()
    const signed = await w.make()
    const seen = await w.number()
    await w.withdrawal()
    await w.refused('TAB_PREPARE_NOT_FOUND', () => w.send(signed))
    await w.crossed(() => w.ask({ ...signed, seen: START }))
    await w.crossed(() =>
      w.ask({ press: signed.press, seen, replaces: signed.id })
    )
    await w.crossed(() => w.ask({ seen }))
    // Without a number the page hears of it, younger than its finger.
    const late = await w.make({ seen: null, kind: 'other' })
    expect(late.otherChangeAgoMs).toBe(2 * SECOND)
    // The next press of the same tip goes, under the left id or a new one.
    await w.send(await w.make({ replaces: signed.id, left: [signed.press!] }))
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it('of two readers read in one go: each gets a new number, under the present text', async () => {
    const w = await world()
    await w.make()
    const { text } = await w.t.run((ctx) =>
      renewRevisions(ctx as never, { now: Date.now(), restored: false })
    )
    const other = await w.signIn(w.s.otherAuthorId)
    const numbers = async () => [
      await w.number(),
      (await other.page.query(api.balance.tipRevision, {}))!.revision,
    ]
    const before = await numbers()
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...mine } = (await ctx.db
        .query('tabAccounts')
        .first())!
      const theirs = await ctx.db.insert('tabAccounts', {
        ...mine,
        userId: w.s.otherAuthorId,
      })
      const budget = newDebitBudget()
      for (const id of [_id, theirs])
        await noteClosingEnd(
          ctx as never,
          (await ctx.db.get(id))!,
          Math.floor(Date.now() / SECOND),
          Date.now(),
          budget
        )
    })
    const after = await numbers()
    expect(after.map((n) => n.split(':')[0])).toEqual([text, text])
    expect(new Set([...before, ...after]).size).toBe(4)
  })

  /** What the refusal says beside its code. */
  const why = (call: () => Promise<unknown>) =>
    call().then(
      () => 'no error',
      (e: { data: { code: string; because?: string } }) => [
        e.data.code,
        e.data.because,
      ]
    )

  it('that ended a tip is named in every answer about that tip', async () => {
    const w = await world()
    const p = await w.make()
    const seen = await w.number()
    const line = await w.make({ kind: 'line', press: null })
    await w.withdrawal()
    const by = 'withdrawal'
    expect(await why(() => w.send(p))).toEqual(['TAB_PREPARE_NOT_FOUND', by])
    expect(await why(() => w.send(line))).toEqual(['TAB_PREPARE_NOT_FOUND', by])
    for (const again of [
      { ...p, seen },
      { press: p.press, seen, replaces: p.id },
    ])
      expect(await why(() => w.ask(again))).toEqual(['TAB_TIP_CROSSED', by])
    for (const { id } of [p, line])
      expect(await w.question(id)).toEqual({
        requestId: id,
        state: 'closed',
        because: by,
      })
    // Nothing is said of its end while its receipt may be missing here.
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    expect(await w.question(p.id)).toEqual({
      requestId: p.id,
      state: 'unknown',
      why: 'not-yet',
    })
  })

  it('is named beside more open tips than its end closes', async () => {
    const w = await world()
    const p = await w.make()
    for (let i = 0; i < 30; i++) await w.make({ cents: 20 + i })
    await w.withdrawal()
    expect(await why(() => w.send(p))).toEqual([
      'TAB_PREPARE_NOT_FOUND',
      'withdrawal',
    ])
    expect(
      await why(() => w.ask({ press: p.press, seen: START, replaces: p.id }))
    ).toEqual(['TAB_STALE_PREPARE', 'withdrawal'])
  })

  it('is named for no other tip', async () => {
    const w = await world()
    const sent = await w.make()
    await w.send(sent)
    const released = await w.make({ cents: 11 })
    await w.release(released.id, released.press)
    // Prepared by an earlier release: nothing here tells what closed it.
    const old = await w.make({ cents: 12, press: null })
    await w.forget(old)
    const seen = await w.number()
    await w.pass(10 * SECOND)
    await w.started()
    const open = await w.make({ kind: 'other' }).catch(() => null)
    expect(open).toBeNull()
    expect(await why(() => w.send(old))).toEqual(['TAB_CLOSING', undefined])
    await w.pass(10 * SECOND)
    await w.cancelled()
    for (const p of [released, old]) {
      expect((await w.row(p)).status).toBe('EXPIRED')
      expect(await why(() => w.send(p))).toEqual([
        'TAB_PREPARE_NOT_FOUND',
        undefined,
      ])
      expect(await w.question(p.id)).toEqual({
        requestId: p.id,
        state: 'closed',
      })
    }
    // Accepted before it, and a press that had no tip yet.
    expect(await w.send(sent)).toMatchObject({ alreadyAccepted: true })
    expect(await w.question(sent.id)).not.toHaveProperty('because')
    expect(await why(() => w.ask({ seen }))).toEqual([
      'TAB_TIP_CROSSED',
      undefined,
    ])
    // Ended by its own time, after the withdrawal.
    const late = await w.make({ cents: 13 })
    await w.pass(TAB_PREPARE_TTL_MS + 2 * MINUTE)
    expect(await why(() => w.send(late))).toEqual([
      'TAB_PREPARE_EXPIRED',
      undefined,
    ])
    expect(await w.question(late.id)).toEqual({
      requestId: late.id,
      state: 'closed',
    })
  })

  /** Its ledger closed, and the index has not read it. */
  const unread = async (w: World) => {
    await w.pass(20 * SECOND)
    return async () => {
      await w.started(15 * SECOND)
      await w.cancelled(10 * SECOND)
    }
  }

  it.each(['open', 'closed by another page', 'replaced already'])(
    'a press that asks again before the end is read keeps its moment (its tip is %s)',
    async (how) => {
      const w = await world()
      await w.pass(MINUTE)
      const p = await w.make({ seen: null })
      if (how === 'closed by another page')
        expect(await w.release(p.id, newPress(), [p.press!])).toBe(true)
      if (how === 'replaced already')
        await w
          .make({ press: p.press, seen: null, replaces: p.id })
          .then((q) => w.release(q.id, q.press))
      await w.pass(MINUTE)
      const read = await unread(w)
      const q = await w.make({ press: p.press, seen: null, replaces: p.id })
      await read()
      expect((await w.row(q)).status).toBe('EXPIRED')
      await w.refused('TAB_PREPARE_NOT_FOUND', () => w.send(q))
      expect(await w.tips()).toEqual([])
    }
  )

  it('a new press after it keeps the tip it took over', async () => {
    for (const over of ['id', 'replaces'] as const) {
      const w = await world()
      await w.pass(MINUTE)
      const p = await w.make()
      const read = await unread(w)
      // Pressed after its ledger: only the index is late.
      const q = await w.make({ [over]: p.id, left: [p.press!] })
      await read()
      await w.send(q)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  })

  it('beside more open tips than its end closes: a press gets no other one', async () => {
    const w = await world({ transactionLimits: true })
    const p = await w.make()
    for (let i = 0; i < 30; i++) await w.make({ cents: 20 + i })
    await w.withdrawal()
    expect((await w.row(p)).status).toBe('PREPARED')
    await w.refused('TAB_PREPARE_NOT_FOUND', () => w.send(p))
    await w.refused('TAB_STALE_PREPARE', () =>
      w.ask({ press: p.press, seen: START, replaces: p.id })
    )
  })

  it.each(['this release', 'an earlier release'])(
    'beside more open tips than its end closes: a new press on a page of %s takes the place of one that nobody can send',
    async (page) => {
      const w = await world({ transactionLimits: true })
      const p = await w.make()
      for (let i = 0; i < 30; i++) await w.make({ cents: 20 + i })
      await w.withdrawal()
      expect((await w.row(p)).status).toBe('PREPARED')
      const next = { press: page === 'this release' ? newPress() : null }
      const q = await w.make(next)
      expect((await w.row(p)).status).toBe('EXPIRED')
      // Its own page still hears what ended it.
      expect(await why(() => w.send(p))).toEqual([
        'TAB_PREPARE_NOT_FOUND',
        'withdrawal',
      ])
      expect(await w.question(p.id)).toMatchObject({ because: 'withdrawal' })
      // One from after the withdrawal stands.
      await w.refused('TAB_TIP_PENDING', () => w.ask(), {
        earlierRequestId: q.id,
      })
      await w.send(q)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )
})

describe('the word that a saved first tip was sent', () => {
  /** The reader's saved first tip, which Quilltip sent by itself a minute ago:
   * this accepted one. Its reader has not read that yet. */
  const sentByItself = async (w: World, kind: (typeof KINDS)[number]) => {
    const p = await w.make({ kind })
    await w.send(p)
    const savedId = await w.t.run(async ({ db }) => {
      const now = Date.now()
      const tip = (await db.get(p.prepareId))!
      const receipt = (await db.query('tabReceipts').first())!
      const { network, chainEpoch, writerAddress, amount } = receipt
      const { articleKey, clientRef, contentHash } = receipt
      return db.insert('savedTips', {
        ...{ userId: w.s.readerId, requestId: p.id, status: 'sent' },
        ...{ articleId: tip.articleId, amountCents: tip.amountCents },
        ...(kind === 'line' ? { highlight: HIGHLIGHT } : {}),
        ...{ network, chainEpoch, writerAddress, amount },
        ...{ articleKey, clientRef, contentHash },
        ...{ highlightId: receipt.highlightId ?? null, textHash: '' },
        ...{ articleTitle: '', writerName: '', articleUpdatedAt: now },
        ...{ reader: READER, tabContractId: p.tabContractId },
        ...{ devicePublicKey: SESSION_PUBLIC, credentialId: 'key' },
        ...{ sessionId: w.sessionId, tries: 0, nextTryAt: now },
        ...{ priceUsd: 0.1, priceSource: 'test', priceFetchedAt: now },
        ...{ createdAt: now, signedAt: now, expiresAt: now + 7 * DAY },
        ...{ sentAt: now, updatedAt: now },
        ...{ tipRowId: tip._id, receiptId: receipt._id },
      })
    })
    await w.pass(MINUTE)
    return { id: p.id, savedId }
  }
  type Saved = Awaited<ReturnType<typeof sentByItself>>
  const savedRow = (w: World, { savedId }: Saved) =>
    w.t.run(async ({ db }) => (await db.get(savedId))!)
  /** Any page of this reader says so. */
  const told = (w: World, { id }: Saved) =>
    w.page.mutation(api.savedTips.seen, { requestId: id })
  /** The same, while a press is on its way. */
  const toldMeanwhile = async (w: World, saved: Saved) => {
    await w.pass(3 * SECOND)
    await told(w, saved)
    // It is written now. After several commits in one millisecond the kit gives
    // a function the next whole one, so it can be 1 ms ahead of the clock here.
    const { seenAt } = await savedRow(w, saved)
    expect([0, 1]).toContain(seenAt! - Date.now())
    await w.pass(3 * SECOND)
  }
  /** One more tip than the saved one, with the next press. */
  const nextIsOneTip = async (w: World, kind: Kind) => {
    const next = await w.make({ kind })
    expect(next.sameSavedTip).toBeUndefined()
    await w.send(next)
    expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
  }

  const PRESSED = [
    ['the same article', 'article', 'article'],
    ['the same line', 'line', 'line'],
    ['another article', 'article', 'other'],
    ['a line of that article', 'article', 'line'],
  ] as const
  it.each(PRESSED)(
    'comes before the prepare of a press for %s that went down before it: no tip, and the next press is one',
    async (_what, kind, pressed) => {
      const w = await world()
      const saved = await sentByItself(w, kind)
      const seen = await w.number()
      await toldMeanwhile(w, saved)
      const answer = await w.crossed(() => w.ask({ seen, kind: pressed }))
      if (pressed === kind)
        expect(answer).toHaveProperty('earlierTipSent', true)
      else expect(answer).not.toHaveProperty('earlierTipSent')
      await nextIsOneTip(w, pressed)
    }
  )

  it('names the accepted choice only while its acceptance is the current number', async () => {
    const w = await world()
    const p = await w.make({ kind: 'line' })
    const seen = await w.number()
    await w.send(p)
    const ask = (cents = 10) =>
      w.crossed(() => w.ask({ seen, kind: 'line', cents }))
    expect(await ask()).toHaveProperty('earlierTipSent', true)
    expect(await ask(11)).not.toHaveProperty('earlierTipSent')
    await w.pass(MINUTE)
    await w.make()
    expect(await ask()).not.toHaveProperty('earlierTipSent')
  })

  it('names the last accepted choice, and not one that was accepted before it, to the same late press', async () => {
    const w = await world()
    const first = await w.make({ kind: 'line' })
    const seen = await w.number()
    await w.send(first)
    await w.pass(3 * SECOND)
    await w.send(await w.make({ kind: 'article' }))
    expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
    const late = (kind: Kind) => w.crossed(() => w.ask({ seen, kind }))
    expect(await late('line')).not.toHaveProperty('earlierTipSent')
    expect(await late('article')).toHaveProperty('earlierTipSent', true)
  })

  it.each([
    'renewal',
    'renewal in the same millisecond',
    'withdrawal',
    'tie',
    'unpaid',
    'missing receipt',
    'other amount',
    'other words',
  ])('a saved tip is no proof for a stopped press after %s', async (reason) => {
    const w = await world()
    const saved = await sentByItself(w, 'line')
    const seen = await w.number()
    await toldMeanwhile(w, saved)
    const { receiptId, tipRowId, seenAt } = await savedRow(w, saved)
    if (reason.startsWith('renewal')) await renew(w)
    if (reason === 'renewal in the same millisecond')
      await w.t.run(async ({ db }) => {
        const row = (await db.query('tipRenewals').first())!
        await db.patch(row._id, { renewedAt: seenAt })
      })
    if (reason === 'withdrawal') await w.withdrawal()
    if (reason === 'other words')
      await w.t.run(async ({ db }) => {
        const tip = (await db.query('highlightTips').first())!
        await db.patch(tip._id, { highlightText: 'Different words' })
      })
    if (reason === 'tie')
      await w.t.run(async ({ db }) => {
        const row = (await db.query('tipRevisions').first())!
        await db.patch(row._id, { otherChangedAt: seenAt })
      })
    if (reason === 'unpaid')
      await w.t.run(async ({ db }) => {
        await db.patch(receiptId!, { status: 'UNPAID' })
        await db.patch(tipRowId!, { status: 'UNPAID' })
        const voucher = (await db.query('tabVouchers').first())!
        await db.patch(voucher._id, { state: 'UNPAID' })
      })
    if (reason === 'missing receipt')
      await w.t.run(({ db }) => db.delete(receiptId!))
    const cents = reason === 'other amount' ? 11 : 10
    const ask = () => w.ask({ seen, kind: 'line', cents })
    if (reason === 'missing receipt') {
      // An older rule answers first, for six minutes from the tip: what became
      // of it is not clear (`hasUncertainChoice`).
      expect(await w.refused('TAB_TIP_PENDING', ask)).not.toHaveProperty(
        'earlierTipSent'
      )
      await w.pass(10 * MINUTE)
    }
    expect(await w.crossed(ask)).not.toHaveProperty('earlierTipSent')
  })

  it.each(KINDS)(
    'the same for the prepare that a gift makes for its press: %s',
    async (kind) => {
      const w = await world()
      const saved = await sentByItself(w, kind)
      const seen = await w.number()
      const requestId = await w.newId()
      await toldMeanwhile(w, saved)
      await w.crossed(() =>
        w.page.mutation(internal.practiceStore.prepareFirstTip, {
          ...{ userId: w.s.readerId, keyId: 0, requestId, amountCents: 10 },
          ...{ ...w.target(kind), pressId: newPress(), seenRevision: seen },
        })
      )
      await nextIsOneTip(w, kind)
    }
  )

  it.each([
    ['that was ready', false],
    ['that waited', true],
  ])(
    'the same for a press %s on a page that knew no number: its page hears of it and signs nothing, and the next press is a tip',
    async (_how, waited) => {
      const w = await world()
      const saved = await sentByItself(w, 'article')
      const clocks = (wall: number) => ({ steady: null, wall })
      const isTip = (down: number, answer: Answer) =>
        !stopsPress(
          { seen: null, waited, down: clocks(down), step: null },
          answer,
          clocks(Date.now())
        )
      const down = Date.now()
      await toldMeanwhile(w, saved)
      const late = await w.make({ seen: null })
      expect(isTip(down, late)).toBe(false)
      expect(late.otherChangeAgoMs).toBe(3 * SECOND)
      expect(late.otherOpen).toEqual([])
      expect(await w.release(late.id, late.press)).toBe(true)

      await w.pass(SECOND)
      const after = Date.now()
      await w.pass(SECOND)
      const next = await w.make({ seen: null })
      expect(isTip(after, next)).toBe(true)
      await w.send(next)
      expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
    }
  )

  it.each(KINDS)(
    'the same for a second press for a tip that was stopped, under its id: %s',
    async (kind) => {
      const w = await world()
      const saved = await sentByItself(w, kind)
      const first = await w.make({ kind })
      expect(first.sameSavedTip).toBe(saved.id)
      expect(await w.release(first.id, first.press)).toBe(true)
      const seen = await w.number()
      await toldMeanwhile(w, saved)
      const goesOn = { left: [first.press!], first: first.press! }
      await w.crossed(() => w.ask({ id: first.id, seen, kind, ...goesOn }))
      await nextIsOneTip(w, kind)
    }
  )

  it('a press that was stopped before it hears the same again after it, also under a new id; once its prepare is closed it is no tip either', async () => {
    const w = await world()
    const saved = await sentByItself(w, 'article')
    const seen = await w.number()
    const { id, press } = await w.make({ seen })
    await toldMeanwhile(w, saved)
    expect((await w.make({ id, press, seen })).sameSavedTip).toBe(saved.id)
    const renewed = await w.make({ press, seen, replaces: id })
    expect(renewed.sameSavedTip).toBe(saved.id)
    expect(await w.release(renewed.id, press)).toBe(true)
    await w.crossed(() => w.ask({ press, seen, replaces: renewed.id }))
    await nextIsOneTip(w, 'article')
  })

  it('stops no tip that was prepared before it: that one is accepted, once', async () => {
    const w = await world()
    const saved = await sentByItself(w, 'article')
    const p = await w.make({ kind: 'other' })
    expect(p.otherOpen).toEqual([saved.id])
    await toldMeanwhile(w, saved)
    expect(await w.send(p)).toMatchObject({ alreadyAccepted: false })
    expect(await w.send(p)).toMatchObject({ alreadyAccepted: true })
    expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
  })

  it('counts once: said again it changes no number, and a press between the two is a tip', async () => {
    const w = await world()
    const saved = await sentByItself(w, 'article')
    await toldMeanwhile(w, saved)
    const seen = await w.number()
    const row = await savedRow(w, saved)
    await told(w, saved)
    expect(await w.number()).toBe(seen)
    expect(await savedRow(w, saved)).toEqual(row)
    await w.send(await w.make({ seen }))
    expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
  })

  const ENDS: Record<string, (w: World, saved: Saved) => Promise<unknown>> = {
    'has ended unsent': (w, { savedId }) =>
      w.t.run(({ db }) =>
        db.patch(savedId, { status: 'ended', reason: 'expired' })
      ),
    'ends unsent with this very call': (w, { savedId }) =>
      w.t.run(({ db }) =>
        db.patch(savedId, { status: 'saved', expiresAt: Date.now() })
      ),
    'was sent and closed unpaid since': (w) =>
      w.t.run(async ({ db }) => {
        const receipt = (await db.query('tabReceipts').first())!
        await db.patch(receipt._id, { status: 'UNPAID' })
        await db.patch(receipt.tipRowId, { status: 'UNPAID' })
        const voucher = (await db.query('tabVouchers').first())!
        await db.patch(voucher._id, { state: 'UNPAID' })
      }),
  }
  it.each(Object.entries(ENDS))(
    'is none for a tip that %s: read, and the number stays',
    async (_what, end) => {
      const w = await world()
      const saved = await sentByItself(w, 'article')
      await end(w, saved)
      const seen = await w.number()
      await toldMeanwhile(w, saved)
      expect(await w.number()).toBe(seen)
    }
  )
})

describe('a request id', () => {
  const PAGE_OLD = { reason: 'page_old' }

  it('has the form a page gives it, and says which text it was made under', async () => {
    const id = newPress()
    for (const good of [id, `none-${id}`, `${START_TEXT}-${id}`])
      expect(isPageId(good)).toBe(true)
    for (const bad of [
      `-${id}`,
      `None-${id}`,
      `${START_TEXT}0-${id}`,
      `${START_TEXT.slice(1)}-${id}`,
      `${START_TEXT}${id}`,
      `${id}-${id}`,
      `none-${id}\n`,
    ])
      expect(isPageId(bad)).toBe(false)
  })

  it('makes a tip only under the present text, or alone with its press', async () => {
    const w = await world()
    const press = newPress()
    const other = 'k3v9q0c7x2m8b1zt'
    // A page of an earlier release hears it by a code that it knows.
    const old = async (o: Ask) =>
      o.press === null
        ? w.refused('TAB_CONTRACT_MISMATCH', () => w.ask(o), PAGE_OLD)
        : w.refused('TAB_OLD_ID', () => w.ask(o), {
            tipRevision: await w.number(),
          })
    const check = async (text: string) => {
      await old({ id: `${other}-${newPress()}`, press })
      await old({ id: newPress(), press })
      await old({ id: `none-${press}`, press })
      await old({ id: `none-${newPress()}`, press, seen: null })
      await old({ id: `none-${press}`, press: null })
      const id = `${text}-${newPress()}`
      await w.make({ id, press, seen: null })
      expect(await w.release(id, press)).toBe(true)
      const alone = newPress()
      const none = { id: `none-${alone}`, press: alone, seen: null }
      await w.make(none)
      expect(await w.release(none.id, alone)).toBe(true)
    }
    await check(START_TEXT)
    // The plain id of an earlier release goes until the first renewal.
    await w.make({ press: null, kind: 'other' })
    const { text } = await w.t.run((ctx) =>
      renewRevisions(ctx as never, { now: Date.now(), restored: false })
    )
    await check(text)
    await old({ press: null })
    await old({ id: `${START_TEXT}-${newPress()}`, press: null })
  })

  it('that a later release made is none for a page of an earlier one', async () => {
    const w = await world()
    const press = newPress()
    // That page found the id in the shared list. No call under it arrived.
    const id = await w.newId()
    for (const o of [{ id }, { id: `none-${press}` }])
      await w.refused(
        'TAB_CONTRACT_MISMATCH',
        () => w.ask({ ...o, press: null }),
        PAGE_OLD
      )
    // The tab that knows the tip goes on with it.
    await w.send(await w.make({ left: [press], first: press, replaces: id }))
    expect(await w.tips()).toEqual(['ACCEPTED'])
    // A tip that is there is that page's own, as before.
    const p = await byOldServer(w, { id: await w.newId(), kind: 'other' })
    expect(await w.ask({ id: p.id, press: null, kind: 'other' })).toMatchObject(
      { existing: true }
    )
  })

  it('refused as old, the press goes once under a new one, and names the old', async () => {
    const w = await world()
    const p = await w.make()
    const lost = await w.number()
    await w.t.run((ctx) =>
      renewRevisions(ctx as never, { now: Date.now(), restored: false })
    )
    // Its own tip is one of the earlier text: a repeat gets no answer from it.
    await w.refused('TAB_OLD_ID', () => w.ask({ ...p, seen: START }))
    // A press from before is no tip under a new id either.
    await w.crossed(() =>
      w.ask({ seen: lost, replaces: p.id, left: [p.press!] })
    )
    const q = await w.make({ replaces: p.id, left: [p.press!] })
    await w.send(q)
    expect(await w.tips()).toEqual(['ACCEPTED'])
    // An old id with no tip at all is nothing to replace.
    const none = `${START_TEXT}-${newPress()}`
    await w.refused('TAB_OLD_ID', () => w.ask({ id: none }))
    await w.send(await w.make({ replaces: none, left: [newPress()] }))
    expect(await w.tips()).toHaveLength(2)
  })

  it('of an accepted tip gives its receipt, whatever was renewed since', async () => {
    const w = await world()
    const p = await w.make()
    const { receiptId } = await w.send(p)
    for (const restored of [false, true]) {
      await w.t.run((ctx) =>
        renewRevisions(ctx as never, { now: Date.now(), restored })
      )
      expect(await w.ask({ id: p.id, press: p.press })).toMatchObject({
        accepted: true,
        receipt: { receiptId },
      })
      expect(await w.question(p.id)).toMatchObject({ state: 'accepted' })
    }
  })
})

/** Every table as it is now. The answer puts it back, as a restore does: what
 * came later is gone. */
async function copyOf(w: World) {
  const names = Object.keys(schema.tables) as never[]
  const read = () =>
    w.t.run(async ({ db }) => {
      const all: { _id: Id<'tips'> }[] = []
      for (const name of names) all.push(...(await db.query(name).collect()))
      return all
    })
  const copy = new Map((await read()).map((row) => [row._id, row]))
  const { owners } = await w.rows()
  return async () => {
    const now = await read()
    await w.t.run(async ({ db }) => {
      for (const { _id } of now) {
        const was = copy.get(_id)
        if (was) await db.replace(_id, was as never)
        else await db.delete(_id)
      }
    })
    // A row that was deleted since cannot come back under its id in this kit.
    // Nothing names the owner of a prepare by its id.
    await w.t.run(async ({ db }) => {
      const ids = new Set(now.map(({ _id }) => _id))
      for (const { _id, _creationTime, ...row } of owners)
        if (!ids.has(_id as never)) await db.insert('tabPrepareOwners', row)
    })
    expect(await read()).toHaveLength(copy.size)
  }
}

describe('the database is put back to a copy', () => {
  /** The last step of a restore, before tips go on. */
  const renewed = (w: World) =>
    w.t.run((ctx) =>
      renewRevisions(ctx as never, { now: Date.now(), restored: true })
    )

  it('a press from before it, on a page with the number of the copy, is no tip', async () => {
    const w = await world()
    const seen = await w.number()
    const id = await w.newId()
    const putBack = await copyOf(w)
    await w.send(await w.make())
    await w.pass(10 * MINUTE)
    await putBack()
    await w.pass(1)
    // Without the renewal this page would pass: the copy has its number.
    expect(await w.number()).toBe(seen)
    await renewed(w)
    await w.refused('TAB_OLD_ID', () => w.ask({ seen, id }))
    await w.crossed(() => w.ask({ seen, replaces: id }))
    await w.crossed(() => w.ask({ seen }))
    await w.send(await w.make())
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it.each([true, false])(
    'a tip the copy has lost is never made again (it was accepted: %s)',
    async (accepted) => {
      const w = await world()
      const putBack = await copyOf(w)
      const p = await w.make()
      if (accepted) await w.send(p)
      await putBack()
      await w.pass(10 * MINUTE)
      await renewed(w)
      const same = { id: p.id, press: p.press }
      const by = { left: [p.press!] }
      // Sent again as signed, prepared again, and with the key of a balance
      // that was opened since. The present number changes nothing about it.
      await w.refused('TAB_PREPARE_NOT_FOUND', () => w.send(p))
      for (const seen of [START, null, await w.number()])
        for (const key of [0, 1]) {
          await w.refused('TAB_OLD_ID', () => w.ask({ ...same, seen, key }))
          await w.refused('TAB_OLD_ID', () =>
            w.ask({ id: p.id, ...by, seen, key })
          )
        }
      // The press itself, under the new id that this refusal asks for.
      const late = { press: p.press, replaces: p.id }
      await w.crossed(() => w.ask({ ...late, seen: START }))
      // With no number its page hears that something came after its finger.
      await w.pass(SECOND)
      const told = await w.make({ ...late, seen: null })
      expect(told.otherChangeAgoMs).toBe(SECOND)
      expect(await w.release(told.id, told.press)).toBe(true)
      expect(await w.question(p.id)).toMatchObject({ why: 'not-here' })
      expect(await w.tips()).toEqual([])
      // A later press that names it is one tip.
      await w.send(await w.make({ replaces: p.id, ...by }))
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each([
    ['open, by a press of its own', 'open'],
    ['accepted, by a press of its own', 'accepted'],
    ['open, by the same press', 'same'],
  ])(
    'a lost tip that another tab goes on with is no second one for a page that knows its lost id alone: %s',
    async (_, how) => {
      const w = await world()
      const putBack = await copyOf(w)
      const lost = await w.make()
      await w.send(lost)
      await putBack()
      await w.pass(10 * MINUTE)
      await renewed(w)
      await w.pass(SECOND)
      const other = await w.make({
        ...(how === 'same' ? { press: lost.press, seen: null } : offers(lost)),
        replaces: lost.id,
      })
      if (how === 'accepted') await w.send(other)
      // This page says that nobody can tell, and its button is free. The other
      // tab's id is not known here.
      expect(await w.question(lost.id)).toMatchObject({ why: 'not-here' })
      for (const press of [offers({ id: lost.id, press: null }), offers(lost)])
        for (const way of ways(lost.id))
          for (const seen of [null, await w.number()]) {
            const next = () => w.ask({ ...press, ...way, seen })
            if (how === 'accepted')
              expect(await next()).toMatchObject({
                accepted: true,
                requestId: other.id,
              })
            // A press that is named here is taken over under its own id only.
            else if (how === 'same' && press.left.length)
              await w.refused('TAB_TIP_PENDING', next, {
                earlierRequestId: other.id,
              })
            else await w.refused('TAB_ANOTHER_PRESS', next)
          }
      if (how !== 'accepted') await w.send(other)
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it('no question is ever answered "not sent" for a tip the copy may have lost', async () => {
    const w = await world()
    const open = await w.make({ kind: 'line' })
    const later = await w.make({ kind: 'other' })
    const plain = await w.make({ press: null })
    const putBack = await copyOf(w)
    // After the copy: one more tip, and one that was open is accepted.
    const press = newPress()
    const lost = await w.make({
      press,
      seen: null,
      id: `none-${press}`,
      cents: 11,
    })
    await w.send(lost)
    await putBack()
    const told = (id: string) => w.question(id).then((x) => ({ ...x }))

    // While tips are off, this copy cannot say that it is one.
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    for (const p of [open, later, plain, lost])
      expect(await told(p.id)).toEqual({
        requestId: p.id,
        state: 'unknown',
        why: 'not-yet',
      })
    expect(await w.release(later.id, later.press)).toBe(false)
    expect((await w.row(later)).status).toBe('EXPIRED')

    await renewed(w)
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    await w.pass(3 * SECOND)
    for (const p of [open, later, plain])
      expect(await told(p.id)).toEqual({
        requestId: p.id,
        state: 'unknown',
        why: 'not-here',
      })
    // An id made with no number has no text: the page compares its own press.
    expect(await told(lost.id)).toEqual({
      requestId: lost.id,
      state: 'unknown',
      why: 'not-here',
      restoredAgoMs: 3 * SECOND,
    })
    expect(await w.release(open.id, open.press)).toBe(false)
    expect(await w.release(plain.id, null)).toBe(false)
    expect((await w.row(plain)).status).toBe('EXPIRED')
    // A tip made after it has today's answers.
    const next = await w.make()
    expect(await told(next.id)).toMatchObject({ state: 'open' })
    expect(await w.release(next.id, next.press)).toBe(true)
    expect(await told(next.id)).toMatchObject({ state: 'closed' })
    expect(await told(await w.newId())).toMatchObject({ state: 'none' })

    // An older release ran for a while, days later: the lost ones stay lost.
    await w.t.run((ctx) =>
      renewRevisions(ctx as never, { now: Date.now(), restored: false })
    )
    for (const p of [open, lost])
      expect(await told(p.id)).toMatchObject({ why: 'not-here' })
    expect(await told(next.id)).toMatchObject({ state: 'closed' })
  })

  /** What a page loaded later concludes of a tip that an earlier load signed,
   * with the server's own answer for each name of it. */
  const concluded = async (w: World, p: Made, expiresAt: number) => {
    const entry = {
      ...{ requestId: p.id, userId: w.s.readerId, articleId: w.s.articleId },
      ...{ passage: null, amountCents: 10, estimate: '0' },
      ...{ createdAt: expiresAt - TAB_PREPARE_TTL_MS, meta: {} },
      signBase: { keyId: 0, writer: p.writer, cumulative: '0', expiresAt },
      submit: { prepareId: p.prepareId, receipt: p.receipt, signature: '' },
    } as unknown as OutboxEntry
    const keys = leftoverKeys(entry)
    expect(keys).toEqual([p.id, `${PREPARE_KEY}${p.prepareId}`])
    const answers: RequestAnswer[] = await w.page.mutation(
      api.tabs.checkTipRequests,
      { requestIds: [p.id], prepareIds: [p.prepareId] }
    )
    const states = answers.map((a) => a.state)
    const told = new Map(answers.map((a) => [a.requestId, a]))
    return { states, step: leftoverStep(entry, keys, told) }
  }

  it.each([
    ['prepared and signed after the copy', 'none', 'the id of a page'],
    ['prepared and signed after the copy', 'none', 'the id of an earlier page'],
    ['prepared before the copy', 'closed', 'the id of a page'],
    ['prepared before the copy', 'closed', 'the id of an earlier page'],
  ])(
    'a tip %s, and accepted after it: the copy says "%s", and the page never reads that as "not sent" (%s)',
    async (when, state, whose) => {
      const w = await world()
      const make = () =>
        w.make({ press: whose === 'the id of a page' ? newPress() : null })
      let p = when === 'prepared before the copy' ? await make() : null
      const putBack = await copyOf(w)
      p ??= await make()
      await w.send(p)
      await putBack()
      await w.pass(10 * MINUTE)
      // Without the last step of a restore the page would say it: "You were
      // not charged.", of a tip that the network can still settle.
      const unsaid = await concluded(w, p, p.expiresAt)
      expect(unsaid.states).toEqual([state, state])
      expect(unsaid.step).toMatchObject({
        do: 'end',
        job: { status: 'failed', code: EXPIRED_CONFIRMED },
      })
      await renewed(w)
      // Tips are still held back: the page says nothing yet.
      vi.stubEnv('SETTLEMENT_ENABLED', 'false')
      expect(await concluded(w, p, p.expiresAt)).toEqual({
        states: ['unknown', 'unknown'],
        step: { do: 'wait' },
      })
      // With tips on, it says that nobody can tell.
      vi.stubEnv('SETTLEMENT_ENABLED', 'true')
      expect(await concluded(w, p, p.expiresAt)).toEqual({
        states: ['unknown', 'unknown'],
        step: {
          do: 'end',
          job: { status: 'failed', code: OUTCOME_LOST },
          sameId: false,
        },
      })
    }
  )

  it.each([undefined, 'article'] as const)(
    'the list of recent tips (of: %s) leaves out one that only seems not sent',
    async (of) => {
      const w = await world()
      const list = async () => {
        const { articleId } = w.target('article')
        const found = await w.page.query(
          api.tabs.recentTipOutcomes,
          of ? { articleId } : {}
        )
        return Object.fromEntries(
          found!.outcomes.map((o) => [o.requestId, o.state])
        )
      }
      const sent = await w.make({ cents: 11 })
      await w.send(sent)
      const closed = await w.make({ cents: 12 })
      expect(await w.release(closed.id, closed.press)).toBe(true)
      const plain = await w.make({ cents: 13, press: null })
      expect(await w.release(plain.id, null)).toBe(true)
      const unread = await w.make({ cents: 14 })
      await w.send(unread)
      await w.t.run(async ({ db }) => {
        const receipts = await db.query('tabReceipts').collect()
        // Its receipt cannot be read: nothing is concluded, then as now.
        await db.delete(
          receipts.find((r) => r.tipRowId === unread.prepareId)!._id
        )
      })
      const open = await w.make({ cents: 15 })
      const held = newPress()
      const hold = (createdAt: number, requestId: string) =>
        w.t.run(({ db }) =>
          db.insert('firstTipHolds', {
            ...{ userId: w.s.readerId, requestId, status: 'failed' },
            ...{ failure: 'HOLD_EXPIRED', devicePublicKey: SESSION_PUBLIC },
            ...{ reader: READER, network: 'TESTNET', chainEpoch: 'e' },
            ...{ tabContractId: 't', articleId: w.s.articleId },
            ...{ writerAddress: 'w', amountCents: 16, amount: '1' },
            ...{ priceUsd: 1, priceSource: 'test', priceFetchedAt: createdAt },
            ...{ clientRef: '01'.repeat(32), contentHash: '02'.repeat(32) },
            ...{ articleKey: '03'.repeat(32), highlightId: null },
            ...{ day: '2026-12-02', expiresAt: createdAt + MINUTE },
            ...{ createdAt, updatedAt: createdAt },
          } as never)
        )
      await hold(Date.now(), held)
      const uncertain = { [sent.id]: 'accepted', [unread.id]: 'uncertain' }
      const known = { ...uncertain, [open.id]: 'pending' }
      const ended = { [closed.id]: 'failed', [plain.id]: 'failed' }
      const all = { ...known, ...ended, [held]: 'failed' }
      expect(await list()).toEqual(all)

      // Tips are off: this copy cannot say that it is one.
      vi.stubEnv('SETTLEMENT_ENABLED', 'false')
      expect(await list()).toEqual(known)
      vi.stubEnv('SETTLEMENT_ENABLED', 'true')
      expect(await list()).toEqual(all)

      await w.pass(SECOND)
      await renewed(w)
      expect(await list()).toEqual(known)
      await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1)
      expect(await list()).toEqual(uncertain)
      // What ends after it is told as ever.
      const next = await w.make({ cents: 17 })
      expect(await w.release(next.id, next.press)).toBe(true)
      const later = newPress()
      await hold(Date.now(), later)
      expect(await list()).toEqual({
        ...uncertain,
        ...{ [next.id]: 'failed', [later]: 'failed' },
      })
    }
  )

  it('a pause without one: the true answers come back with the tips', async () => {
    const w = await world()
    const open = await w.make()
    const closed = await w.make({ kind: 'other' })
    expect(await w.release(closed.id, closed.press)).toBe(true)
    vi.stubEnv('SETTLEMENT_ENABLED', 'false')
    for (const p of [open, closed])
      expect(await w.question(p.id)).toMatchObject({ why: 'not-yet' })
    vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    expect(await w.question(open.id)).toMatchObject({ state: 'open' })
    expect(await w.question(closed.id)).toMatchObject({ state: 'closed' })
    expect(await w.question(await w.newId())).toMatchObject({ state: 'none' })
  })
})

describe('new tips are held back, and the press names itself', () => {
  const held = () => vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')

  it.each(KINDS)(
    'a new tip is refused as not charged and leaves nothing: %s',
    async (kind) => {
      const w = await world()
      const ended = await w.make({ kind })
      expect(await w.release(ended.id, ended.press)).toBe(true)
      held()
      const busy = (o: Ask) =>
        w.refused('TAB_NOT_READY', () => w.ask({ kind, ...o }))
      await busy({ cents: 11 })
      await busy({ cents: 11, seen: null })
      // One that goes on with a tip that has ended, under any id of it.
      for (const way of ways(ended.id).slice(1))
        await busy({ ...way, ...offers(ended) })
      await busy(offers(ended))
      // It would join two names: it does not, for it is refused.
      const unknown = await w.newId()
      await busy({ ...offers(ended), replaces: unknown })
    }
  )

  it.each(KINDS)('a tip that was begun goes on: %s', async (kind) => {
    const w = await world()
    const p = await w.make({ kind })
    held()
    expect(await w.make({ ...p, kind })).toMatchObject({
      existing: true,
      prepareId: p.prepareId,
    })
    await w.send(p)
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it.each(KINDS)(
    'what the press may not know is said first, as without the pause: %s',
    async (kind) => {
      const w = await world()
      const seen = await w.number()
      const first = await w.make({ kind })
      const other = await w.make({ kind, cents: 11 })
      await w.send(first)
      held()
      const ask = (o: Ask) => () => w.ask({ kind, ...o })
      // Its own tip under a name it knows: accepted, never "not charged".
      for (const o of [offers(first), { ...offers(first), replaces: first.id }])
        expect(await w.ask({ kind, ...o })).toMatchObject({
          accepted: true,
          requestId: first.id,
        })
      await w.crossed(ask({ seen, cents: 12 }))
      await w.refused(
        'TAB_OLD_ID',
        ask({ id: `${'z'.repeat(16)}-${newPress()}`, cents: 12 })
      )
      await w.refused(
        'TAB_ANOTHER_PRESS',
        ask({ id: other.id, cents: 11, press: newPress() })
      )
      // The same words and amount as a tip it does not go on with.
      await w.refused('TAB_TIP_PENDING', ask({}), {
        earlierRequestId: first.id,
      })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )
})

describe('the command after an older release ran for a while', () => {
  const run = (w: World, args: { apply?: boolean } = { apply: true }) =>
    w.t.mutation(internal.tabs.renewNumbers, args)
  const held = (value = 'true') => vi.stubEnv('TAB_NEW_TIPS_PAUSED', value)
  const NONE = { open: 0, more: false, lastEndsAt: null }
  const DONE = { complete: true, renewed: true, ...NONE }
  const NOT_YET = { complete: false, renewed: false }
  /** Until then this tip may be accepted. */
  const endOf = async (w: World, p: Made) =>
    new Date(
      (await w.row(p)).createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS
    ).toISOString()
  /** The answer of a run that writes nothing. */
  const nothingBy = async (w: World, args?: { apply?: boolean }) => {
    const before = await wholeStore(w.t)
    const answer = await run(w, args)
    expect(await wholeStore(w.t)).toEqual(before)
    return answer
  }

  it('works only while new tips are held back, and writes with "apply" only', async () => {
    const w = await world()
    for (const args of [{}, { apply: true }]) {
      expect(await errorCode(run(w, args))).toBe('TIPS_ARE_ON')
      // This one also stops a tip that is signed already.
      vi.stubEnv('SETTLEMENT_ENABLED', 'false')
      expect(await errorCode(run(w, args))).toBe('TIPS_ARE_ON')
      vi.stubEnv('SETTLEMENT_ENABLED', 'true')
    }
    held()
    expect(await nothingBy(w, {})).toEqual({ ...NOT_YET, ...NONE })
    const seen = await w.number()
    expect(seen).toBe(START)
    expect(await run(w)).toEqual(DONE)
    held('')
    expect(await w.number()).toMatch(/^[0-9a-z]{16}:0$/)
    expect(await w.number()).not.toBe(seen)
    await w.crossed(() => w.ask({ seen }))
    // For a press with no number it is another press's change.
    await w.pass(4 * SECOND)
    expect((await w.make({ seen: null })).otherChangeAgoMs).toBe(4 * SECOND)
  })

  const BY = {
    'a press that names itself': (w: World, kind: Kind) => w.make({ kind }),
    'a page of an earlier release': (w: World, kind: Kind) =>
      w.make({ kind, press: null }),
    'an earlier release': (w: World, kind: Kind) => byOldServer(w, { kind }),
  }
  const open = KINDS.flatMap((kind) =>
    Object.entries(BY).map(([by, make]) => ({ kind, by, make }))
  )

  it.each(open)(
    'waits for a tip that can still be accepted ($kind, by $by), and then no old page is told a wrong word',
    async ({ kind, make }) => {
      const w = await world()
      const p = await make(w, kind)
      const last = { open: 1, more: false, lastEndsAt: await endOf(w, p) }
      held()
      await w.pass(MINUTE)
      for (const args of [{}, { apply: true }])
        expect(await nothingBy(w, args)).toEqual({ ...NOT_YET, ...last })
      // The signed tip was still on its way.
      await w.send(p)
      expect(await run(w)).toEqual(DONE)
      // For its next press an old page hears of that tip. For another amount
      // it hears that it was not charged: true, for nothing of it is left.
      await w.refused('TAB_TIP_PENDING', () => w.ask({ kind, press: null }), {
        earlierRequestId: p.id,
      })
      await w.refused(
        'TAB_CONTRACT_MISMATCH',
        () => w.ask({ kind, press: null, cents: 11 }),
        { reason: 'page_old' }
      )
      expect(await w.send(p)).toMatchObject({ alreadyAccepted: true })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each(open)(
    'waits to the last moment of a tip that is never sent ($kind, by $by)',
    async ({ kind, make }) => {
      const w = await world()
      const p = await make(w, kind)
      held()
      await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS - SECOND)
      expect(await nothingBy(w)).toMatchObject({ ...NOT_YET, open: 1 })
      await w.pass(2 * SECOND)
      expect(await run(w)).toEqual(DONE)
      expect(await w.send(p).catch((e) => e.data.code)).toMatch(/^TAB_PREPARE_/)
      await w.refused(
        'TAB_CONTRACT_MISMATCH',
        () => w.ask({ kind, press: null }),
        { reason: 'page_old' }
      )
      expect(await w.tips()).toEqual([])
    }
  )

  it('says when the last of them ends, of both kinds and every reader', async () => {
    const w = await world()
    await w.make({ kind: 'line' })
    await w.pass(20 * SECOND)
    await w.make()
    await w.pass(20 * SECOND)
    const last = await w.make({ kind: 'line', cents: 11 })
    const lastEndsAt = await endOf(w, last)
    await w.t.run(({ db }) =>
      db.patch(last.prepareId, { tipperId: w.s.otherAuthorId } as never)
    )
    held()
    expect(await nothingBy(w)).toEqual({
      ...NOT_YET,
      ...{ open: 3, more: false, lastEndsAt },
    })
  })

  it('waits for no tip that has ended, and for none from a wallet', async () => {
    const w = await world()
    const p = await w.make()
    const wallet = await w.make({ kind: 'other' })
    await w.t.run(({ db }) =>
      db.patch(wallet.prepareId, { channel: 'direct' } as never)
    )
    held()
    expect(await nothingBy(w)).toMatchObject({ ...NOT_YET, open: 1 })
    expect(await w.release(p.id, p.press)).toBe(true)
    expect(await run(w)).toEqual(DONE)
  })

  /** More rows like the one of this tip. `pressed`: with its press beside it,
   * as this release leaves a tip. */
  const more = (
    w: World,
    p: Made,
    count: number,
    {
      pressed = false,
      ...as
    }: { pressed?: boolean; channel?: 'direct'; highlightText?: string } = {}
  ) =>
    w.t.run(async ({ db }) => {
      const { _id, _creationTime, ...row } = (await db.get(p.prepareId))!
      const table = 'highlightId' in row ? 'highlightTips' : 'tips'
      const kept = (await db.query('tipPresses').collect()).find(
        (x) => x.prepareId === _id
      )
      for (let i = 0; i < count; i++) {
        const id = await db.insert(table, { ...row, ...as } as never)
        if (!pressed) continue
        const { _id: _, _creationTime: __, ...press } = kept!
        await db.insert('tipPresses', { ...press, prepareId: id as never })
      }
    })
  const WALLET = { channel: 'direct' } as const

  it.each([false, true])(
    'reads the longest lines up to what one transaction may read, and says that there are more (after a renewal: %s)',
    async (after) => {
      const w = await world({ transactionLimits: true })
      const p = await w.make({ kind: 'line' })
      expect(await w.release(p.id, p.press)).toBe(true)
      held()
      if (after) {
        await w.pass(SECOND)
        expect(await run(w)).toEqual(DONE)
      }
      await w.pass(SECOND)
      const status = after ? 'EXPIRED' : 'PREPARED'
      await w.t.run(({ db }) => db.patch(p.prepareId, { status }))
      const highlightText = LONGEST
      for (let i = 0; i < 12; i++)
        await more(w, p, 100, { ...WALLET, highlightText })
      // Before: it waits until they are over. After: it renews once more.
      expect(await run(w, {})).toEqual({
        ...{ ...NOT_YET, ...NONE },
        more: !after,
      })
      await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + SECOND)
      expect(await run(w)).toEqual(DONE)
    }
  )

  it.each(
    KINDS.flatMap((kind) =>
      [MOST_RENEWAL_TIPS + 1, 1_000].map((count) => ({ kind, count }))
    )
  )(
    'reads past $count tips from a wallet, and waits for the one from a balance ($kind)',
    async ({ kind, count }) => {
      const w = await world({ transactionLimits: true })
      const p = await w.make({ kind })
      // The newest are read first, so the open one comes last.
      await more(w, p, count, WALLET)
      held()
      expect(await nothingBy(w)).toEqual({
        ...NOT_YET,
        ...{ open: 1, more: false, lastEndsAt: await endOf(w, p) },
      })
      expect(await w.release(p.id, p.press)).toBe(true)
      expect(await run(w)).toEqual(DONE)
    }
  )

  it('reads so many rows of both kinds, and with one more it waits until they are over', async () => {
    const w = await world({ transactionLimits: true })
    const both = [await w.make(), await w.make({ kind: 'line' })]
    for (const p of both) await more(w, p, MOST_TIP_ROWS, WALLET)
    const is = (p: Made, status: 'EXPIRED' | 'PREPARED') =>
      w.t.run(({ db }) => db.patch(p.prepareId, { status, channel: 'direct' }))
    for (const p of both) await is(p, 'EXPIRED')
    held()
    expect(await run(w, {})).toEqual({ ...NOT_YET, ...NONE })
    for (const p of both) {
      await is(p, 'PREPARED')
      expect(await run(w)).toEqual({ ...NOT_YET, ...NONE, more: true })
      await is(p, 'EXPIRED')
    }
    for (const p of both) await is(p, 'PREPARED')
    expect(await run(w)).toEqual({ ...NOT_YET, ...NONE, more: true })
    await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + SECOND)
    expect(await run(w)).toEqual(DONE)
  })

  it.each(KINDS)(
    'looks at so many tips from a balance, and says when there are more (%s)',
    async (kind) => {
      const w = await world({ transactionLimits: true })
      const p = await w.make({ kind })
      await more(w, p, MOST_RENEWAL_TIPS - 1)
      held()
      const open = MOST_RENEWAL_TIPS
      expect(await nothingBy(w)).toMatchObject({
        ...NOT_YET,
        ...{ open, more: false },
      })
      await more(w, p, 1)
      expect(await nothingBy(w)).toMatchObject({
        ...NOT_YET,
        ...{ open, more: true },
      })
      await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + SECOND)
      expect(await run(w)).toEqual(DONE)
    }
  )

  describe('a run after it is complete', () => {
    const STANDS = { complete: true, renewed: false, ...NONE }
    const renewed = async () => {
      const w = await world({ transactionLimits: true })
      await w.send(await byOldServer(w))
      await w.pass(SECOND)
      held()
      expect(await run(w)).toEqual(DONE)
      await w.pass(MINUTE)
      return w
    }

    it('changes nothing, also after tips of this release', async () => {
      const w = await renewed()
      for (const args of [{}, { apply: true }])
        expect(await nothingBy(w, args)).toEqual(STANDS)
      held('')
      await w.send(await w.make({ cents: 11 }))
      await w.send(await w.make({ kind: 'line' }))
      const q = await w.make({ kind: 'other' })
      expect(await w.release(q.id, q.press)).toBe(true)
      held()
      for (const args of [{}, { apply: true }])
        expect(await nothingBy(w, args)).toEqual(STANDS)
    })

    it.each(
      KINDS.flatMap((kind) =>
        (['prepared', 'accepted'] as const).map((what) => ({ kind, what }))
      )
    )(
      'renews again after an older release $what a tip ($kind)',
      async ({ kind, what }) => {
        const w = await renewed()
        held('')
        const tip = { kind, cents: 11 }
        if (what === 'prepared') {
          const p = await w.make(tip)
          expect(await w.release(p.id, p.press)).toBe(true)
          await w.forget(p)
        } else {
          const p = await w.make(tip)
          await w.send(p)
          const kept = await w.pressRow(p)
          await w.t.run(({ db }) =>
            db.patch(kept._id, { acceptance: undefined })
          )
        }
        await w.pass(SECOND)
        held()
        expect(await nothingBy(w, {})).toEqual({ ...NOT_YET, ...NONE })
        const before = await w.number()
        expect(await run(w)).toEqual(DONE)
        expect(await w.number()).not.toBe(before)
        expect(await nothingBy(w)).toEqual(STANDS)
      }
    )

    it.each(KINDS)(
      'renews again where the tips since then are too many, those from a wallet aside (%s)',
      async (kind) => {
        const w = await renewed()
        held('')
        const p = await w.make({ kind, cents: 11 })
        expect(await w.release(p.id, p.press)).toBe(true)
        held()
        await more(w, p, 1_000, WALLET)
        await more(w, p, MOST_RENEWAL_TIPS - 1, { pressed: true })
        expect(await nothingBy(w)).toEqual(STANDS)
        await more(w, p, 1, { pressed: true })
        expect(await nothingBy(w, {})).toEqual({ ...NOT_YET, ...NONE })
        await w.pass(SECOND)
        expect(await run(w)).toEqual(DONE)
        expect(await nothingBy(w)).toEqual(STANDS)
      }
    )

    it.each([
      ['cancelled', (o: object) => ev.withdrawCancelled(TEN, o)],
      ['paid out', (o: object) => ev.withdrawn(TEN, o)],
    ])(
      'renews again after an older release read the end of a withdrawal: %s',
      async (_how, end) => {
        const w = await renewed()
        held('')
        const seen = await w.number()
        const rows = () =>
          w.t.run(({ db }) => db.query('tipRevisions').collect())
        const [now] = await rows()
        if (!now) throw new Error('the reader has no number')
        const { _id, _creationTime, ...was } = now
        await w.started()
        await w.pass(MINUTE)
        await w.read(end)
        // That release changes no number, so nothing tells an open page.
        await w.t.run(({ db }) => db.replace(_id, was))
        expect(await w.number()).toBe(seen)
        await w.pass(SECOND)
        held()
        expect(await nothingBy(w, {})).toEqual({ ...NOT_YET, ...NONE })
        expect(await run(w)).toEqual(DONE)
        await w.pass(SECOND)
        expect(await nothingBy(w)).toEqual(STANDS)
        // A press that waited through the withdrawal is no tip after it.
        held('')
        await w.crossed(() => w.ask({ seen }))
      }
    )
  })

  it('keeps when the last restore was, and the texts since then', async () => {
    const w = await world()
    const renew = (restored: boolean) =>
      w.t.run(async (ctx) => {
        const now = Date.now()
        return {
          now,
          ...(await renewRevisions(ctx as never, { now, restored })),
        }
      })
    const stored = () => w.t.run(({ db }) => db.query('tipRenewals').collect())
    const first = await renew(false)
    expect(await stored()).toMatchObject([{ texts: [first.text] }])
    expect((await stored())[0]).not.toHaveProperty('restoredAt')
    await w.pass(MINUTE)
    const second = await renew(true)
    await w.pass(MINUTE)
    const third = await renew(false)
    const [row, ...more] = await stored()
    expect(more).toEqual([])
    expect(row).toMatchObject({
      text: third.text,
      renewedAt: third.now,
      restoredAt: second.now,
      texts: [second.text, third.text],
    })
    const texts = [first, second, third].map((x) => x.text)
    expect(new Set([START_TEXT, ...texts]).size).toBe(4)
  })
})

describe('pages of an earlier release make no new tip any more', () => {
  const end = (w: World, args: { ended?: boolean } = { ended: true }) =>
    w.t.mutation(internal.tabs.endOldPages, args)
  const stored = async (w: World) =>
    (await w.t.run(({ db }) => db.query('tipRenewals').collect()))[0]
  /** The press of such a page, with nothing left of it. */
  const gone = (w: World, o: Ask) =>
    w.refused('TAB_CONTRACT_MISMATCH', () => w.ask({ ...o, press: null }), {
      reason: 'page_old',
    })
  /** The same, where a tip that the reader made is named in its place. */
  const names = (w: World, p: { id: string }, o: Ask) =>
    w.refused('TAB_TIP_PENDING', () => w.ask({ ...o, press: null }), {
      earlierRequestId: p.id,
    })
  const NOBODY = { old: 0, new: 0, more: false }

  it('is told to the command, which otherwise writes nothing, and it keeps its time', async () => {
    const w = await world()
    const before = await wholeStore(w.t)
    const off = { since: null, changed: false }
    expect(await end(w, {})).toEqual({ ...off, lastDay: NOBODY })
    expect(await end(w, { ended: false })).toEqual({ ...off, lastDay: null })
    expect(await wholeStore(w.t)).toEqual(before)
    const on = await end(w)
    const since = new Date((await stored(w))!.oldPagesEndedAt!).toISOString()
    expect(on).toEqual({ since, changed: true, lastDay: null })
    await w.pass(MINUTE)
    const then = await wholeStore(w.t)
    for (const args of [{}, { ended: true }])
      expect(await end(w, args)).toMatchObject({ since, changed: false })
    expect(await wholeStore(w.t)).toEqual(then)
    expect(await end(w, { ended: false })).toMatchObject({
      ...{ since: null, changed: true },
    })
    await w.make({ press: null })
    await w.pass(MINUTE)
    expect((await end(w)).since! > since).toBe(true)
    await gone(w, { cents: 11 })
  })

  it.each(KINDS)(
    'a press of theirs is refused and leaves nothing, one of a newer page is a tip: %s',
    async (kind) => {
      const w = await world()
      await end(w)
      await gone(w, { kind })
      // An id of a newer page that it found on the list they share.
      await gone(w, { kind, id: await w.newId() })
      await gone(w, { kind, replaces: newPress() })
      await w.send(await w.make({ kind }))
      // One that was pressed before its page had a number is of a newer page.
      await w.send(await w.make({ kind, cents: 11, seen: null }))
      expect(await w.tips()).toEqual(['ACCEPTED', 'ACCEPTED'])
    }
  )

  it.each(KINDS)('what they began before goes on: %s', async (kind) => {
    const w = await world()
    const p = await w.make({ kind, press: null })
    const released = await w.make({ kind, press: null, cents: 11 })
    await end(w)
    // Asked again, signed, sent, and asked again after that.
    for (const again of [1, 2]) {
      expect(await w.make({ ...p, kind }), `${again}`).toMatchObject({
        ...{ existing: true, prepareId: p.prepareId },
      })
      expect(await w.send(p)).toMatchObject({ alreadyAccepted: again === 2 })
    }
    expect(await w.question(p.id)).toMatchObject({ state: 'accepted' })
    // Released, it is over: no other one comes in its place.
    expect(await w.release(released.id, null)).toBe(true)
    await w.refused('TAB_PREPARE_EXPIRED', () =>
      w.ask({ kind, press: null, cents: 11, id: released.id })
    )
    await gone(w, { kind, cents: 11, replaces: released.id })
    expect(await w.tips()).toEqual(['ACCEPTED'])
  })

  it.each(KINDS)(
    'a tip that such a page has to prepare anew does not go on: checking while the first can be accepted, then refused (%s)',
    async (kind) => {
      const w = await world()
      const p = await w.make({ kind, press: null })
      await end(w)
      // What that page sends once its prepare is too old to sign.
      const anew = () => ({ kind, id: newPress(), replaces: p.id })
      await names(w, p, anew())
      await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS)
      await names(w, p, anew())
      await w.pass(1)
      await gone(w, anew())
      expect(await w.question(p.id)).toMatchObject({ state: 'closed' })
      expect(await w.tips()).toEqual([])
      // The reader's page, loaded again: one tip.
      await w.send(await w.make({ kind }))
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  it.each(KINDS)(
    'a tip that their reader may mean is named first, for the refusal says "not charged": %s',
    async (kind) => {
      const w = await world()
      const lost = await w.newId()
      const p = await w.make({ kind, replaces: lost, first: newPress() })
      await end(w)
      // Under its own id, under one that only a join leads on from, and under
      // one that nobody knows.
      const [own, replaced] = ways(p.id)
      for (const way of [own, replaced, ...ways(lost), {}])
        await names(w, p, { kind, ...way })
      await w.send(p)
      for (const way of [replaced, {}]) await names(w, p, { kind, ...way })
      for (const way of ways(lost))
        await w.refused('TAB_TIP_PENDING', () =>
          w.ask({ kind, press: null, ...way })
        )
      // Its own id gets the receipt, as ever.
      expect(await w.make({ kind, press: null, ...own })).toMatchObject({
        prepareId: p.prepareId,
      })
      await gone(w, { kind, cents: 11 })
      // One that nobody can send any more is not in the way.
      const over = await w.make({ kind, cents: 11 })
      await names(w, over, { kind, cents: 11 })
      expect(await w.release(over.id, over.press)).toBe(true)
      await gone(w, { kind, cents: 11 })
      expect(await w.tips()).toEqual(['ACCEPTED'])
    }
  )

  const REFUSALS = {
    'their tips were ended': end,
    'the numbers were renewed': renew,
  }
  const refusals = KINDS.flatMap((kind) =>
    Object.entries(REFUSALS).map(([since, begins]) => ({ kind, since, begins }))
  )
  it.each(refusals)(
    'hear of the tip that a newer page made for the same wish, and only without one that they are old: $since ($kind)',
    async ({ kind, begins }) => {
      const w = await world()
      const wish = (cents: number) => ({ kind, cents })
      const sent = await w.make(wish(10))
      await w.send(sent)
      const open = await w.make(wish(11))
      const over = await w.make(wish(12))
      expect(await w.release(over.id, over.press)).toBe(true)
      await begins(w)
      // Of another reader's tip nothing is told.
      const reader = as(w.t, w.s.authorId)
      await w.refused(
        'TAB_CONTRACT_MISMATCH',
        () =>
          reader.mutation(api.tabs.prepareTip, {
            ...{ articleId: w.s.articleId, amountCents: 10, keyId: 0 },
            ...{ ...w.target(kind), requestId: newPress() },
          }),
        { reason: 'page_old' }
      )
      const before = await wholeStore(w.t)
      const ids = async () => [
        ...[newPress(), await w.newId(), `none-${newPress()}`],
        `k3v9q0c7x2m8b1zt-${newPress()}`,
      ]
      for (const id of await ids()) {
        await names(w, sent, { ...wish(10), id })
        await names(w, open, { ...wish(11), id })
        for (const cents of [12, 13]) await gone(w, { ...wish(cents), id })
        // And for the tip that the call replaces, whatever its words.
        await names(w, sent, { ...wish(13), id, replaces: sent.id })
        await gone(w, { ...wish(13), id, replaces: over.id })
      }
      // A press that names itself hears that its id is old, as ever.
      const tipRevision = await w.number()
      for (const cents of [10, 11, 12, 13])
        await w.refused(
          'TAB_OLD_ID',
          () => w.ask({ ...wish(cents), id: `k3v9q0c7x2m8b1zt-${newPress()}` }),
          { tipRevision }
        )
      expect(await wholeStore(w.t)).toEqual(before)
    }
  )

  it.each(KINDS)(
    'ask again under the id of their own tip after a renewal: named while it can be accepted, and old once it has ended (%s)',
    async (kind) => {
      const w = await world()
      const p = await w.make({ kind, press: null })
      await renew(w)
      const own = { kind, id: p.id }
      await names(w, p, own)
      await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS)
      await names(w, p, own)
      await w.pass(1)
      await gone(w, own)
      expect(await w.release(p.id, null)).toBe(true)
      await gone(w, own)
      expect(await w.tips()).toEqual([])
    }
  )

  it('is said before a pause of new tips, so an operator sees each of the two', async () => {
    const w = await world()
    const paused = (value: string) => vi.stubEnv('TAB_NEW_TIPS_PAUSED', value)
    const busy = (press?: null) =>
      w.refused('TAB_NOT_READY', () => w.ask({ press }))
    paused('true')
    await busy()
    await busy(null)
    await end(w)
    await busy()
    await gone(w, {})
    paused('')
    await gone(w, {})
    await w.make()
  })

  it('changes no number, and is no renewal of them', async () => {
    const w = await world()
    // An older release took a tip before the pages were ended.
    const p = await byOldServer(w)
    const seen = await w.number()
    await w.pass(MINUTE)
    await end(w)
    expect(await w.number()).toBe(seen)
    await w.pass(SECOND)
    // So it counts as no change for a press that had no number either.
    const { otherChangeAgoMs } = await w.make({ seen: null, cents: 11 })
    expect(otherChangeAgoMs).toBeNull()
    await w.send(p)
    await w.pass(TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + SECOND)
    const since = (await stored(w))!.oldPagesEndedAt
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', 'true')
    const renewNumbers = (apply: boolean) =>
      w.t.mutation(internal.tabs.renewNumbers, { apply })
    expect(await renewNumbers(false)).toMatchObject({ complete: false })
    expect(await renewNumbers(true)).toMatchObject({ renewed: true })
    // Nor does a renewal let them tip again, also one after a restore.
    for (const restored of [null, false, true]) {
      if (restored !== null)
        await w.t.run((ctx) =>
          renewRevisions(ctx as never, { now: Date.now(), restored })
        )
      expect(await stored(w)).toMatchObject({ oldPagesEndedAt: since })
      expect((await stored(w))!.texts).not.toContain(START_TEXT)
    }
    vi.stubEnv('TAB_NEW_TIPS_PAUSED', '')
    await gone(w, { cents: 12 })
    // And ending them once more, or not, leaves the renewal as it is.
    const { oldPagesEndedAt, ...renewal } = (await stored(w))!
    expect(await end(w, { ended: false })).toMatchObject({ changed: true })
    expect(await stored(w)).toEqual(renewal)
    // After a renewal that lets none of them tip: their ids are old ones.
    await gone(w, { cents: 12 })
    expect(await end(w)).toMatchObject({ changed: true })
    expect(await stored(w)).toMatchObject(renewal)
  })

  it('the first tip of a newcomer on such a page is none; on a newer page it is one', async () => {
    const w = await world()
    await end(w)
    const first = async (press?: string) => {
      const { articleId } = w.s
      return w.page.mutation(internal.practiceStore.prepareFirstTip, {
        ...{ articleId, amountCents: 10, userId: w.s.readerId, keyId: 0 },
        requestId: press ? `none-${press}` : newPress(),
        ...(press ? { pressId: press, seenRevision: null } : {}),
      })
    }
    await w.refused('TAB_CONTRACT_MISMATCH', () => first(), {
      reason: 'page_old',
    })
    expect(await first(newPress())).toMatchObject({ existing: false })
  })

  describe('the count before it', () => {
    it('is of the last day, by whether the page named a number', async () => {
      const w = await world()
      const wallet = await w.make({ press: null, cents: 9 })
      await w.t.run(({ db }) =>
        db.patch(wallet.prepareId, { channel: 'direct' })
      )
      await w.make({ press: null, cents: 8 })
      await w.pass(DAY + SECOND)
      expect((await end(w, {})).lastDay).toEqual(NOBODY)
      for (const kind of KINDS) {
        await w.make({ kind, press: null })
        await w.make({ kind, cents: 11, seen: null })
        await w.make({ kind, cents: 12 })
      }
      expect((await end(w, {})).lastDay).toEqual({ ...NOBODY, old: 2, new: 4 })
      // Prepared by an earlier release, for one of its pages.
      await byOldServer(w, { cents: 13 })
      // The server's own, from a tip that was saved or held.
      const own = await w.make({ cents: 14 })
      const { _id } = (await w.pressRow(own))!
      await w.t.run(({ db }) => db.patch(_id, { seen: 'server' }))
      expect((await end(w, {})).lastDay).toEqual({ ...NOBODY, old: 3, new: 4 })
    })

    it('looks at so many tips of each kind, and says when there are more', async () => {
      const w = await world({ transactionLimits: true })
      const both = [
        await w.make({ press: null }),
        await w.make({ press: null, kind: 'line' }),
      ]
      const more = (p: Made, count: number) =>
        w.t.run(async ({ db }) => {
          const { _id, _creationTime, ...row } = (await db.get(p.prepareId))!
          const table = 'highlightId' in row ? 'highlightTips' : 'tips'
          for (let i = 0; i < count; i++) await db.insert(table, row as never)
        })
      for (const p of both) await more(p, MOST_OF_A_DAY - 1)
      const all = { old: 2 * MOST_OF_A_DAY, new: 0 }
      expect((await end(w, {})).lastDay).toEqual({ ...all, more: false })
      await more(both[1]!, 1)
      expect((await end(w, {})).lastDay).toEqual({ ...all, more: true })
    })

    it('counts the longest lines up to what one transaction may read', async () => {
      const w = await world({ transactionLimits: true })
      const p = await w.make({ press: null, kind: 'line' })
      for (let i = 0; i < 12; i++)
        await w.t.run(async ({ db }) => {
          const { _id, _creationTime, ...row } = (await db.get(p.prepareId))!
          for (let j = 0; j < 100; j++)
            await db.insert('highlightTips', {
              ...row,
              highlightText: LONGEST,
            } as never)
        })
      const { lastDay } = await end(w, {})
      expect(lastDay).toMatchObject({ new: 0, more: true })
      expect(lastDay!.old).toBeGreaterThan(500)
      expect(await end(w)).toMatchObject({ changed: true, lastDay: null })
    })
  })
})

describe('the check before and after a release without tip numbers', () => {
  const look = (w: World, args: { before?: string } = {}) =>
    w.t.mutation(internal.tabs.checkWayBack, args)
  /** The answer of the check, which writes nothing. */
  const check = async (w: World, args?: { before?: string }) => {
    const was = await wholeStore(w.t)
    const answer = await look(w, args)
    expect(await wholeStore(w.t)).toEqual(was)
    return answer
  }
  const paused = (value = 'true') => vi.stubEnv('TAB_NEW_TIPS_PAUSED', value)
  const iso = (time: number) => new Date(time).toISOString()
  const NO_JOINS = {
    ...{ count: 0, more: false, newestAt: null },
    ...{ asked: 0, answered: 0, noTip: 0, silent: 0 },
  }
  const NO_TIPS = { open: 0, more: false, lastEndsAt: null }
  /** Two names of one press, as a prepare joins them. */
  const join = (w: World, one: string, other: string, userId = w.s.readerId) =>
    w.t.run(({ db }) =>
      db.insert('joinedPresses', {
        ...{ userId, firstPressId: one, otherPressId: other },
      })
    )
  /** A tip that goes on with an id whose own prepare never came: nothing but a
   * join leads from that id to it. */
  const joined = async (w: World, o: Ask = {}) => {
    const lost = await w.newId()
    const p = await w.make({ ...o, replaces: lost, first: newPress() })
    return { p, lost }
  }

  it('answers with numbers, times and yes or no: before anything happened', async () => {
    const w = await world()
    const { at, ...answer } = await check(w)
    expect(Math.abs(Date.parse(at) - Date.now())).toBeLessThan(SECOND)
    expect(answer).toEqual({
      ...{ paused: false, joins: NO_JOINS, olderTips: null },
      cutoff: { since: null, holds: false },
      openPrepares: NO_TIPS,
      renewal: { at: null, count: 0, complete: false },
    })
  })

  it('and names no reader, tip, address or amount after all of it', async () => {
    const w = await world()
    await joined(w, { kind: 'line', cents: 73 })
    await w.t.mutation(internal.tabs.endOldPages, { ended: true })
    await renew(w)
    await w.pass(SECOND)
    const told: unknown[] = []
    const walk = (x: unknown) => {
      if (x && typeof x === 'object') Object.values(x).forEach(walk)
      else told.push(x)
    }
    walk(await check(w))
    const texts = told.filter((x) => typeof x === 'string')
    expect(texts).toHaveLength(5)
    for (const text of texts) expect(iso(Date.parse(text))).toBe(text)
    expect(told).not.toContain(73)
  })

  it('says whether new tips are held back', async () => {
    const w = await world()
    paused()
    expect(await check(w)).toMatchObject({ paused: true })
    paused('')
    expect(await check(w)).toMatchObject({ paused: false })
  })

  it('says since when old pages are ended, and whether the rule refuses them', async () => {
    const w = await world()
    const end = (ended: boolean) =>
      w.t.mutation(internal.tabs.endOldPages, { ended })
    const { since } = await end(true)
    await w.pass(MINUTE)
    // Neither a renewal nor a restore ends that.
    await renew(w)
    expect(since).not.toBeNull()
    expect(await check(w)).toMatchObject({ cutoff: { since, holds: true } })
    await w.refused('TAB_CONTRACT_MISMATCH', () => w.ask({ press: null }))
    await end(false)
    expect((await check(w)).cutoff).toEqual({ since: null, holds: false })
  })

  it('counts the tips that can still be accepted', async () => {
    const w = await world()
    const p = await w.make()
    await w.pass(MINUTE)
    const q = await w.make({ kind: 'line', press: null })
    const { createdAt } = await w.row(q)
    const last = iso(createdAt + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS)
    expect((await check(w)).openPrepares).toEqual({
      ...{ open: 2, more: false, lastEndsAt: last },
    })
    await w.send(p)
    expect((await check(w)).openPrepares).toMatchObject({ open: 1 })
    await w.release(q.id, null)
    expect((await check(w)).openPrepares).toEqual(NO_TIPS)
  })

  it('says whether the numbers are renewed: complete only while they stand and no tip is open', async () => {
    const w = await world()
    const renewal = async () => (await check(w)).renewal
    paused()
    await w.t.mutation(internal.tabs.renewNumbers, { apply: true })
    const [row] = await w.t.run(({ db }) => db.query('tipRenewals').collect())
    const at = iso(row!.renewedAt!)
    await w.pass(SECOND)
    expect(await renewal()).toEqual({ at, count: 1, complete: true })
    paused('')
    const p = await w.make()
    expect(await renewal()).toEqual({ at, count: 1, complete: false })
    await w.send(p)
    expect(await renewal()).toEqual({ at, count: 1, complete: true })
    // An older release took one: every page holds the number from before it.
    const own = await w.make({ cents: 11 })
    await w.send(own)
    await w.forget(own)
    expect(await renewal()).toEqual({ at, count: 1, complete: false })
    await w.pass(SECOND)
    await renew(w)
    expect(await renewal()).toMatchObject({ count: 2, complete: true })
  })

  it.each(KINDS)(
    'finds a joined tip as its button does, and the same one after the other release: %s',
    async (kind) => {
      const w = await world()
      const { p, lost } = await joined(w, { kind })
      await w.send(p)
      await w.pass(SECOND)
      const [row] = (await w.rows()).joins
      const newestAt = iso(row!._creationTime)
      const first = await check(w)
      const ONE = { ...NO_JOINS, count: 1, newestAt, asked: 1, answered: 1 }
      expect(first.joins).toEqual(ONE)
      // Which is what the button of that id then hears.
      await w.refused('TAB_TIP_PENDING', () =>
        w.ask({ kind, press: null, replaces: lost })
      )
      // Later joins are none of the first look's.
      await w.pass(MINUTE)
      await joined(w, { kind, cents: 11 })
      await w.pass(SECOND)
      const [, later] = (await w.rows()).joins
      expect((await check(w)).joins).toMatchObject({
        ...{ count: 2, answered: 2, newestAt: iso(later!._creationTime) },
      })
      expect((await check(w, { before: first.at })).joins).toEqual(ONE)
      // The older release lost them.
      await w.t.run(({ db }) => db.delete(row!._id))
      expect((await check(w, { before: first.at })).joins).toEqual(NO_JOINS)
    }
  )

  describe('what the other release began since the first look', () => {
    /** The first look; then time passes. */
    const first = async (w: World) => {
      await w.pass(SECOND)
      const { at } = await check(w)
      await w.pass(MINUTE)
      return async () => (await check(w, { before: at })).olderTips
    }
    /** A tip that names nothing of its press, as that release leaves it. */
    const older = async (w: World, o: Ask = {}) => {
      const p = await w.make({ ...o, press: null })
      await w.forget(p)
      return p
    }
    /** A first tip that was saved, and sent as this one. */
    const save = (w: World, p?: Made) =>
      w.t.run(async ({ db }) => {
        const now = Date.now()
        const amount = { amount: '1', priceUsd: 0.1, priceSource: 'test' }
        await db.insert('savedTips', {
          ...{ userId: w.s.readerId, requestId: p?.id ?? newPress() },
          ...{ articleId: w.s.articleId, articleTitle: '', writerName: '' },
          ...{ reader: READER, writerAddress: READER, network: 'TESTNET' },
          ...{
            chainEpoch: 'one',
            tabContractId: 'tab',
            sessionId: w.sessionId,
          },
          ...{ devicePublicKey: SESSION_PUBLIC, credentialId: 'key' },
          ...{ ...amount, amountCents: 10, priceFetchedAt: now },
          ...{ clientRef: '', contentHash: '', articleKey: '', textHash: '' },
          ...{ highlightId: null, articleUpdatedAt: now, tries: 0 },
          ...{ expiresAt: now + DAY, nextTryAt: now, createdAt: now },
          ...{ updatedAt: now, status: p ? 'sent' : 'saved' },
          ...(p && { tipRowId: p.prepareId }),
        })
      })

    it('is nothing while only this one made tips', async () => {
      const w = await world()
      for (const kind of KINDS) await older(w, { kind, cents: 9 })
      await save(w)
      const since = await first(w)
      expect(await since()).toEqual({ count: 0, more: false })
      for (const kind of KINDS) {
        await w.send(await w.make({ kind }))
        await w.make({ kind, cents: 11, press: null })
      }
      expect(await since()).toEqual({ count: 0, more: false })
    })

    it.each(KINDS)(
      'is each tip that has nothing of its press, but none from a wallet: %s',
      async (kind) => {
        const w = await world()
        const since = await first(w)
        const p = await older(w, { kind })
        expect(await since()).toEqual({ count: 1, more: false })
        await w.send(p)
        await older(w, { kind, cents: 11 })
        expect(await since()).toEqual({ count: 2, more: false })
        await w.t.run(({ db }) => db.patch(p.prepareId, { channel: 'direct' }))
        expect(await since()).toEqual({ count: 1, more: false })
      }
    )

    it('is no first tip that was saved before, whichever release sent it', async () => {
      const w = await world()
      // The tip itself comes later: here its row is put behind the look.
      const p = await older(w)
      await w.send(p)
      await save(w, p)
      await w.pass(SECOND)
      const { at } = await check(w)
      await w.pass(MINUTE)
      const since = async () => (await check(w, { before: at })).olderTips
      const again = async (o: object) => {
        const { _id, _creationTime, ...row } = await w.row(p)
        await w.t.run(async ({ db }) => {
          await db.delete(_id)
          const tipRowId = await db.insert('tips', { ...row, ...o } as never)
          const saved = (await db.query('savedTips').first())!
          await db.patch(saved._id, { tipRowId })
          p.prepareId = tipRowId
        })
      }
      await again({})
      expect(await since()).toEqual({ count: 0, more: false })
      // Another tip under the id of a saved one is not the saved one.
      await w.t.run(async ({ db }) => {
        const saved = (await db.query('savedTips').first())!
        await db.patch(saved._id, { tipRowId: undefined })
      })
      expect(await since()).toEqual({ count: 1, more: false })
    })

    it('is a first tip that was saved since then, once, also when it is sent', async () => {
      const w = await world()
      const since = await first(w)
      await save(w)
      expect(await since()).toEqual({ count: 1, more: false })
      const p = await older(w)
      await w.send(p)
      await save(w, p)
      expect(await since()).toEqual({ count: 2, more: false })
    })

    it('reads so many of each, and says when there can be others', async () => {
      const w = await world({ transactionLimits: true })
      const since = await first(w)
      const both = [await older(w), await older(w, { kind: 'line' })]
      const more = (p: Made, count: number) =>
        w.t.run(async ({ db }) => {
          const { _id, _creationTime, ...row } = (await db.get(p.prepareId))!
          const table = 'highlightId' in row ? 'highlightTips' : 'tips'
          for (let i = 0; i < count; i++) await db.insert(table, row as never)
        })
      for (const p of both) await more(p, MOST_RENEWAL_TIPS - 1)
      const all = 2 * MOST_RENEWAL_TIPS
      expect(await since()).toEqual({ count: all, more: false })
      for (let i = 1; i < MOST_SAVED_SINCE; i++) await save(w)
      const most = all + MOST_SAVED_SINCE
      expect(await since()).toEqual({ count: most - 1, more: false })
      await save(w)
      expect(await since()).toEqual({ count: most, more: true })
    })

    it.each(KINDS)(
      'says when there are more tips than it reads: %s',
      async (kind) => {
        const w = await world({ transactionLimits: true })
        const since = await first(w)
        const p = await older(w, { kind })
        await w.t.run(async ({ db }) => {
          const { _id, _creationTime, ...row } = (await db.get(p.prepareId))!
          const table = 'highlightId' in row ? 'highlightTips' : 'tips'
          for (let i = 0; i < MOST_RENEWAL_TIPS; i++)
            await db.insert(table, row as never)
        })
        expect(await since()).toEqual({ count: MOST_RENEWAL_TIPS, more: true })
      }
    )

    /** A page offers a tip that it prepared and never signed. The other
     * release runs, `during` it something happens, and this one runs again. */
    const stay = async (w: World, during: () => Promise<unknown>) => {
      await joined(w, { cents: 30 }).then(({ p }) => w.send(p))
      const p = await w.make()
      await w.pass(SECOND)
      paused()
      const one = await check(w)
      await w.pass(MINUTE)
      await during()
      await w.pass(8 * MINUTE)
      const { olderTips, ...two } = await check(w, { before: one.at })
      expect(two.joins).toEqual(one.joins)
      expect(two.cutoff).toEqual(one.cutoff)
      expect(
        await w.t.mutation(internal.tabs.renewNumbers, { apply: true })
      ).toMatchObject({ complete: true })
      paused('')
      // The page's next press goes on with its tip.
      await w.send(await w.make({ ...offers(p), replaces: p.id }))
      const { receipts } = await w.rows()
      const sent = receipts.filter((x) => x.amountCents === 10)
      return { olderTips, debits: sent.length }
    }

    it('is nothing while the pause held, and the next press is one tip', async () => {
      expect(await stay(await world(), async () => {})).toEqual({
        ...{ olderTips: { count: 0, more: false }, debits: 1 },
      })
    })

    it('is the only sign that the pause was off for a moment, when the next press is a second tip', async () => {
      const w = await world()
      const during = async () => {
        // The offered tip can no longer be accepted.
        await w.pass(8 * MINUTE)
        paused('')
        const [was] = (await w.rows()).revisions
        await w.send(await older(w))
        const { _id, _creationTime, ...number } = was!
        await w.t.run(({ db }) => db.replace(_id, number))
        paused()
      }
      expect(await stay(w, during)).toEqual({
        ...{ olderTips: { count: 1, more: false }, debits: 2 },
      })
    })
  })

  it('finds a tip from before by its press, when the other release accepted it', async () => {
    const w = await world()
    const p = await w.make()
    await w.pass(SECOND)
    paused()
    const { at } = await check(w)
    await w.pass(MINUTE)
    await w.send(p)
    const { _id } = await w.pressRow(p)
    await w.t.run(({ db }) => db.patch(_id, { acceptance: undefined }))
    await w.pass(MINUTE)
    expect(await check(w, { before: at })).toMatchObject({
      ...{ olderTips: { count: 0, more: false }, joins: NO_JOINS },
    })
    expect(
      await w.t.mutation(internal.tabs.renewNumbers, { apply: true })
    ).toMatchObject({ complete: true, renewed: true })
    paused('')
    expect(await w.ask({ ...offers(p), replaces: p.id })).toMatchObject({
      ...{ accepted: true, requestId: p.id },
    })
  })

  it('takes no word that is no time', async () => {
    const w = await world()
    expect(await errorCode(look(w, { before: 'yesterday' }))).toBe(
      'INVALID_TIME'
    )
  })

  it.each(['the first', 'the other', 'both'])(
    'asks a join from the name with no tip of its own: a tip has %s',
    async (whose) => {
      const w = await world()
      const [one, other] = [newPress(), newPress()]
      const p = await w.make({ press: whose === 'the other' ? other : one })
      await w.send(p)
      if (whose === 'both') await w.send(await w.make({ press: other }))
      await join(w, one, other)
      await w.pass(SECOND)
      expect((await check(w)).joins).toMatchObject({ asked: 1, answered: 1 })
    }
  )

  it.each([
    ['the first', 'by_other'],
    ['the other', 'by_first'],
  ])(
    'calls a join silent that is there and is not read: a tip has %s',
    async (whose, index) => {
      const w = await world()
      const [one, other] = [newPress(), newPress()]
      await w.send(await w.make({ press: whose === 'the first' ? one : other }))
      await join(w, one, other)
      await w.pass(SECOND)
      const { before, after } = await w.t.run(async (ctx) => {
        const db = ctx.db as MutationCtx['db']
        /** That index finds none of the joins. */
        const query = (table: string) => {
          const all = db.query('joinedPresses')
          if (table !== 'joinedPresses') return db.query(table as never)
          return {
            withIndex: (name: string, range: never) =>
              name === index
                ? all.withIndex('by_creation_time', (q) =>
                    q.lt('_creationTime', 0)
                  )
                : all.withIndex(name as never, range),
          }
        }
        const blind = { ...ctx, db: { ...db, query } } as never
        return {
          before: await askJoins(ctx as never, Date.now()),
          after: await askJoins(blind, Date.now()),
        }
      })
      expect(before).toMatchObject({ asked: 1, answered: 1, silent: 0 })
      expect(after).toMatchObject({ asked: 1, answered: 0, silent: 1 })
    }
  )

  it('also finds a tip that an earlier release prepared, which only its id leads to', async () => {
    const w = await world()
    const p = await byOldServer(w)
    await w.send(p)
    await w.forget(p)
    await join(w, newPress(), p.id)
    await w.pass(SECOND)
    expect((await check(w)).joins).toMatchObject({ asked: 1, answered: 1 })
  })

  it('asks for the tips of one choice, where the other name has some of two', async () => {
    const w = await world()
    const press = newPress()
    for (const kind of KINDS) await w.send(await w.make({ kind, press }))
    await join(w, newPress(), press)
    await w.pass(SECOND)
    expect((await check(w)).joins).toMatchObject({ asked: 1, answered: 1 })
  })

  it('tells a join apart that has no tip yet, or only one of another reader or from a wallet', async () => {
    const w = await world()
    await join(w, newPress(), newPress())
    const p = await w.make()
    await join(w, newPress(), p.press!, w.s.otherAuthorId)
    await join(w, newPress(), p.id, w.s.otherAuthorId)
    const wallet = await w.make({ cents: 11 })
    await w.t.run(({ db }) => db.patch(wallet.prepareId, { channel: 'direct' }))
    await join(w, newPress(), wallet.press!)
    await w.pass(SECOND)
    expect((await check(w)).joins).toMatchObject({
      ...{ asked: 4, answered: 0, noTip: 4, silent: 0 },
    })
  })

  it('calls a join silent whose question would have to write one more', async () => {
    const w = await world()
    const { p } = await joined(w)
    await w.release(p.id, p.press)
    // Another tip took its place, and nothing joined the two.
    const q = await w.make()
    await w.t.run(({ db }) =>
      db.patch(p.prepareId, { status: 'EXPIRED', replacedByRequestId: q.id })
    )
    await w.pass(SECOND)
    expect((await check(w)).joins).toMatchObject({ answered: 0, silent: 1 })
  })

  it('gives no answer when the question itself fails', async () => {
    const w = await world()
    const { p } = await joined(w)
    const q = await w.make({ cents: 11 })
    await w.t.run(async ({ db }) => {
      await db.patch(p.prepareId, { replacedByRequestId: q.id })
      await db.patch(q.prepareId, { amountCents: 10 })
      const { _id, _creationTime, ...press } = (
        await db.query('tipPresses').collect()
      ).find((x) => x.prepareId === q.prepareId)!
      await db.insert('tipPresses', press)
    })
    await w.pass(SECOND)
    await expect(look(w)).rejects.toThrow(/unique/)
  })

  /** So many more joins, each of an id with nothing to a press that has as
   * many tips like this one as a question reads. */
  const manyTips = async (
    w: World,
    p: Made,
    count: number,
    as: object = {}
  ) => {
    const { _id, _creationTime, ...row } = await w.row(p)
    const { _id: _, _creationTime: __, ...press } = await w.pressRow(p)
    const table = 'highlightId' in row ? 'highlightTips' : 'tips'
    for (let i = 0; i < count; i++) {
      const firstPressId = newPress()
      await w.t.run(async ({ db }) => {
        // With its two names it is as many as are read.
        for (let j = 0; j < MOST_OF_ONE_PRESS - 2; j++) {
          const tip = { ...row, ...as, requestId: newPress() }
          const prepareId = (await db.insert(table, tip as never)) as never
          await db.insert('tipPresses', { ...press, prepareId, firstPressId })
        }
      })
      await join(w, newPress(), firstPressId)
    }
    await w.pass(SECOND)
  }

  it('counts so many joins and asks so many of them, the newest ones, also when each has as many tips as are read', async () => {
    const w = await world({ transactionLimits: true })
    const more = (count: number) =>
      w.t.run(async ({ db }) => {
        for (let i = 0; i < count; i++)
          await db.insert('joinedPresses', {
            ...{ userId: w.s.readerId, firstPressId: newPress() },
            otherPressId: newPress(),
          })
      })
    await more(MOST_JOINS - MOST_JOINS_ASKED)
    const p = await w.make()
    await w.send(p)
    await manyTips(w, p, MOST_JOINS_ASKED)
    const full = { count: MOST_JOINS, asked: MOST_JOINS_ASKED, silent: 0 }
    expect((await check(w)).joins).toMatchObject({
      ...{ ...full, more: false, answered: MOST_JOINS_ASKED },
    })
    await more(1)
    await w.pass(SECOND)
    expect((await check(w)).joins).toMatchObject({
      ...{ ...full, more: true, answered: MOST_JOINS_ASKED - 1, noTip: 1 },
    })
  })

  it('asks fewer where the longest lines come near what one transaction may read', async () => {
    const w = await world({ transactionLimits: true })
    const p = await w.make({ kind: 'line' })
    await w.send(p)
    const highlightText = LONGEST
    await manyTips(w, p, MOST_JOINS_ASKED, { highlightText })
    const { joins, openPrepares } = await look(w)
    expect(joins).toMatchObject({ count: MOST_JOINS_ASKED, silent: 0 })
    expect(joins.asked).toBe(joins.answered)
    expect(joins.asked).toBeGreaterThan(5)
    expect(joins.asked).toBeLessThan(MOST_JOINS_ASKED)
    expect(openPrepares).toEqual(NO_TIPS)
  })
})

describe('tips in a few minutes', () => {
  it.each(KINDS)(
    'at most a hundred of one kind (%s), and the refusal costs nothing',
    async (kind) => {
      const w = await world({ transactionLimits: true })
      const first = await w.make({ kind, cents: 1, seen: null })
      for (let cents = 2; cents <= 99; cents++) await w.make({ kind, cents })
      await w.pass(MINUTE)
      const last = await w.make({ kind, cents: 100, seen: null })
      // A full page may hide an open one.
      expect(last.otherOpen).toContain('more')
      await w.refused('TAB_NOT_READY', () => w.ask({ kind, cents: 101 }), {
        reason: 'too_many_prepares',
      })
      // Also one that would take the place of another.
      await w.refused('TAB_NOT_READY', () =>
        w.ask({ kind, cents: 1, press: first.press, replaces: first.id })
      )
      // What is prepared goes on, and the other kind is not counted.
      expect(
        await w.make({ ...last, kind, cents: 100, seen: null })
      ).toMatchObject({
        prepareId: last.prepareId,
      })
      await w.send(last)
      await w.make({ kind: kind === 'line' ? 'article' : 'line' })
      await w.pass(TAB_PREPARE_TTL_MS + 1)
      await w.make({ kind, cents: 101 })
    }
  )
})

describe('an account that is being removed', () => {
  // Waits for the table that the removal writes: `mayHaveRevision` then asks
  // it, at each of the places that change a number.
  it.skip('gets no number, also from a withdrawal that ends while it is suspended', async () => {
    const w = await world()
    await w.pass(MINUTE)
    await w.started()
    await w.t.run(async ({ db }) => {
      await db.insert(
        'accountRemovals' as never,
        {
          userId: w.s.readerId,
        } as never
      )
      for (const row of await db.query('tipRevisions').collect())
        await db.delete(row._id)
    })
    await w.pass(MINUTE)
    await w.cancelled()
    expect((await w.rows()).revisions).toEqual([])
  })
})
