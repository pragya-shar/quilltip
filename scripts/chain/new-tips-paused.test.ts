/// <reference types="vite/client" />
/**
 * An operator holds back new tips (`TAB_NEW_TIPS_PAUSED`). No new tip is
 * prepared, and what was begun goes on. A press is told "You were not
 * charged" only when no tip of the same words and amount was accepted or can
 * be; beside one it hears that this tip is checked, under whatever id it went
 * out. Real public functions; the clock is the fake one.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import {
  TAB_PREPARE_TTL_MS,
  TIP_CLOSED_MARGIN_MS,
} from '../../convex/lib/chain/tabLedger'
import { tipOutcome } from '../../system/money/tipOutcome'
import {
  HIGHLIGHT,
  T0,
  XLM,
  account,
  modules,
  receiptStatuses,
  seed,
  sign,
  withTabEnv,
  type Prepared,
} from './tab-kit'
import { pageOf } from './fixtures/pageCaller'
import { wholeStore } from './fixtures/wholeStore'

withTabEnv()

const MINUTE = 60_000
const ENDED = TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS
const paused = (value = 'true') => vi.stubEnv('TAB_NEW_TIPS_PAUSED', value)
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

async function world(passage: boolean) {
  const t = convexTest(schema, modules)
  const s = await seed(t)
  const session = async () => {
    const id = await t.run((ctx) =>
      ctx.db.insert('authSessions', {
        userId: s.readerId,
        expirationTime: Date.now() + 30 * 86_400_000,
      })
    )
    return pageOf(t, `${s.readerId}|${id}`)
  }
  const reader = await session()
  const make = async (
    requestId: string,
    {
      replaces,
      cents = 100,
      by = reader,
    }: { replaces?: string; cents?: number; by?: typeof reader } = {}
  ) =>
    (await by.mutation(api.tabs.prepareTip, {
      requestId,
      articleId: s.articleId,
      amountCents: cents,
      keyId: 0,
      ...(passage ? { highlight: HIGHLIGHT } : {}),
      ...(replaces ? { replacesRequestId: replaces } : {}),
    })) as Prepared
  const send = (p: Prepared, by = reader) =>
    by.mutation(api.tabs.submitTip, {
      prepareId: p.prepareId,
      receipt: p.receipt,
      signature: sign(p),
    })
  /** What a refused call says, and that it left everything as it was. */
  const refusal = async (call: () => Promise<unknown>) => {
    const before = await wholeStore(t)
    const said = await call().then(
      () => ({ code: 'no refusal' }),
      (error: { data?: unknown }) =>
        (typeof error.data === 'string'
          ? JSON.parse(error.data)
          : error.data) as { code: string; earlierRequestId?: string }
    )
    expect(await wholeStore(t)).toEqual(before)
    return said
  }
  const accepted = async () => {
    const all = await receiptStatuses(t)
    expect(all.every((status) => status === 'ACCEPTED')).toBe(true)
    return all.length
  }
  const row = (p: Prepared) => t.run(({ db }) => db.get(p.prepareId))
  return { t, s, session, reader, make, send, refusal, accepted, row }
}
const PAUSED = expect.objectContaining({ code: 'TAB_NOT_READY' })
/** The tip that is checked, by the id under which its page finds it. */
const checking = (earlierRequestId?: string) =>
  expect.objectContaining({
    code: 'TAB_TIP_PENDING',
    ...(earlierRequestId ? { earlierRequestId } : {}),
  })

describe('the operator asks whether new tips are held back', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    [' false ', false],
    ['true', true],
    ['TRUE', true],
    ['False', true],
    ['flase', true],
  ])('the setting %j: %j, as the next press finds it', async (value, held) => {
    const w = await world(true)
    if (value !== undefined) paused(value)
    const before = await wholeStore(w.t)
    const asked = Date.now()
    const said = await w.t.mutation(internal.tabs.newTipsPause, {})
    expect(said).toEqual({ at: expect.any(Number), paused: held })
    // The server's clock in these cases runs a little ahead.
    expect(said.at - asked).toBeGreaterThanOrEqual(0)
    expect(said.at - asked).toBeLessThan(1_000)
    expect(await wholeStore(w.t)).toEqual(before)
    if (held) expect(await w.refusal(() => w.make('one'))).toEqual(PAUSED)
    else await w.send(await w.make('one'))
    expect(await w.accepted()).toBe(held ? 0 : 1)
  })
})

describe.each([
  ['the article', false],
  ['a line', true],
])('new tips are held back: a tip on %s', (_name, passage) => {
  it.each([undefined, '', '  ', 'false', ' false '])(
    'the setting %j holds nothing back',
    async (value) => {
      const w = await world(passage)
      if (value !== undefined) paused(value)
      await w.send(await w.make('one'))
      expect(await w.accepted()).toBe(1)
    }
  )

  it.each(['true', ' true ', 'TRUE', '1', 'no', 'False', '0', 'off'])(
    'the setting %j holds back a new tip, and writes nothing',
    async (value) => {
      const w = await world(passage)
      paused(value)
      expect(await w.refusal(() => w.make('one'))).toEqual(PAUSED)
      expect(tipOutcome('TAB_NOT_READY')).toBe('refused')
      // Off again: the same press is one tip.
      paused('false')
      await w.send(await w.make('one'))
      expect(await w.accepted()).toBe(1)
    }
  )

  it('a tip prepared before goes on: the same prepare, its signature once, and what the page asks about it', async () => {
    const w = await world(passage)
    const first = await w.make('one')
    paused()
    const again = await w.make('one')
    expect(again).toMatchObject({ prepareId: first.prepareId, existing: true })
    expect(await w.send(again)).toMatchObject({ alreadyAccepted: false })
    expect(await w.send(first)).toMatchObject({ alreadyAccepted: true })
    expect(await w.make('one')).toMatchObject({ prepareId: first.prepareId })
    expect(await w.accepted()).toBe(1)
    const states = await w.reader.mutation(api.tabs.checkTipRequests, {
      requestIds: ['one'],
    })
    expect(JSON.stringify(states)).toContain('accepted')
  })

  it('a tip prepared before can be given up, and the next press hears of the pause', async () => {
    const w = await world(passage)
    const first = await w.make('one')
    paused()
    expect(
      await w.reader.mutation(api.tabs.releasePrepare, {
        requestId: 'one',
        prepareId: first.prepareId,
      })
    ).toBe(true)
    expect(await w.refusal(() => w.make('two'))).toEqual(PAUSED)
    expect(await w.refusal(() => w.make('two', { replaces: 'one' }))).toEqual(
      PAUSED
    )
    expect(await w.accepted()).toBe(0)
  })

  it('a tip of the same words and amount was accepted: no press of it is told "not charged", whatever it knows', async () => {
    const w = await world(passage)
    await w.send(await w.make('one'))
    paused()
    const presses = async () => {
      // In its place, with no word of it, and in the place of one that the
      // server never saw.
      for (const replaces of ['one', undefined, 'never-seen'])
        expect(await w.refusal(() => w.make('two', { replaces }))).toEqual(
          checking('one')
        )
    }
    await presses()
    later(ENDED + 1)
    await presses()
    // Nor is anything said before that of a price, a limit or a balance.
    await w.t.run(async ({ db }) => {
      await db.delete((await db.query('xlmPriceCache').first())!._id)
      const { _id } = (await db.query('tabAccounts').first())!
      await db.patch(_id, { confirmedBalance: '0' })
    })
    await presses()
    // Another amount is another tip: of that one it is true.
    expect(await w.refusal(() => w.make('two', { cents: 200 }))).toEqual(PAUSED)
    // It is named also where it is that other tip which is replaced.
    expect(
      await w.refusal(() => w.make('two', { cents: 200, replaces: 'one' }))
    ).toEqual(checking('one'))
    expect(await w.accepted()).toBe(1)
  })

  it('the same, where only the tip says so and its receipt is not found', async () => {
    const w = await world(passage)
    const tip = await w.make('one')
    await w.send(tip)
    await w.t.run(async ({ db }) => {
      const receipt = (await db.query('tabReceipts').first())!
      await db.patch(receipt._id, { clientRef: 'f'.repeat(64) })
      await db.patch(tip.prepareId, { status: 'EXPIRED' })
    })
    later(ENDED + 1_000)
    paused()
    expect(await w.refusal(() => w.make('two'))).toEqual(checking('one'))
  })

  it('the same, where the tip itself does not say so and only its receipt does', async () => {
    const w = await world(passage)
    const tip = await w.make('one')
    await w.send(tip)
    await w.t.run(({ db }) =>
      db.patch(tip.prepareId, {
        status: 'PREPARED',
        tabReceiptId: undefined,
      } as never)
    )
    paused()
    // The question that every prepare asks first about the last six minutes.
    expect(await w.refusal(() => w.make('two'))).toEqual(checking())
    later(ENDED + 1_000)
    for (const replaces of ['one', undefined])
      expect(await w.refusal(() => w.make('two', { replaces }))).toEqual(
        checking('one')
      )
  })

  it('an open tip whose number another one took can never be accepted: of that it is true', async () => {
    const w = await world(passage)
    const open = await w.make('one')
    await w.send(await w.make('other', { cents: 200 }))
    paused()
    for (const replaces of ['one', undefined])
      expect(await w.refusal(() => w.make('two', { replaces }))).toEqual(PAUSED)
    expect((await w.refusal(() => w.send(open))).code).toBe('TAB_STALE_PREPARE')
    expect((await w.row(open))?.status).toBe('PREPARED')
    expect(await w.accepted()).toBe(1)
  })

  it('a tip that another took the place of leads on: it is checked, not called uncharged', async () => {
    const w = await world(passage)
    await w.make('one')
    const next = await w.make('two', { replaces: 'one' })
    paused()
    await w.reader.mutation(api.tabs.releasePrepare, {
      requestId: 'two',
      prepareId: next.prepareId,
    })
    expect(await w.refusal(() => w.make('three'))).toEqual(checking('one'))
  })

  it.each([
    ['one that was accepted first of all', true],
    ['none accepted', false],
  ])(
    'twenty of the same tip are read, no more, and a longer list is not called uncharged: %s',
    async (_which, first) => {
      const w = await world(passage)
      if (first) await w.send(await w.make('accepted'))
      const ended = async (n: number) => {
        const requestId = `ended-${n}`
        const { prepareId } = await w.make(requestId)
        await w.reader.mutation(api.tabs.releasePrepare, {
          requestId,
          prepareId,
        })
      }
      for (let n = 1; n < 20; n++) await ended(n)
      paused()
      expect(await w.refusal(() => w.make('next'))).toEqual(
        first ? checking('accepted') : PAUSED
      )
      paused('false')
      await ended(20)
      paused()
      const said = await w.refusal(() => w.make('next'))
      expect(said).toEqual(checking())
      expect(said).not.toHaveProperty('earlierRequestId')
    }
  )

  it("another reader's tip is never named", async () => {
    const w = await world(passage)
    const { prepareId } = await w.make('one')
    await w.t.run(({ db }) => db.patch(prepareId, { tipperId: w.s.authorId }))
    paused()
    expect(await w.refusal(() => w.make('two', { replaces: 'one' }))).toEqual(
      PAUSED
    )
  })

  it.each([
    ['this page', false],
    ['another session', true],
  ])(
    'beside an open tip of %s a new press hears that it is checked, and that tip is accepted once',
    async (_who, elsewhere) => {
      const w = await world(passage)
      const by = elsewhere ? await w.session() : w.reader
      const open = await w.make('one', { by })
      paused()
      const presses = async () => {
        expect(await w.refusal(() => w.make('two'))).toEqual(checking('one'))
        expect(
          await w.refusal(() => w.make('two', { replaces: 'zero' }))
        ).toEqual(checking('one'))
        // By its own id: a new tip never takes its place while it can go out.
        expect(
          await w.refusal(() => w.make('two', { replaces: 'one' }))
        ).toEqual(checking('one'))
      }
      await presses()
      later(TAB_PREPARE_TTL_MS)
      await presses()
      expect(await w.send(open, by)).toMatchObject({ alreadyAccepted: false })
      expect(await w.accepted()).toBe(1)
      expect((await account(w.t)).outstanding).toBe(String(XLM))
      // Its own page asks once more, and is still not told "not charged".
      await presses()
    }
  )

  it('without the pause a page takes the place of its own open tip, as ever', async () => {
    const w = await world(passage)
    const open = await w.make('one')
    const next = await w.make('two', { replaces: 'one' })
    expect(next.prepareId).not.toBe(open.prepareId)
    expect((await w.row(open))?.status).toBe('EXPIRED')
    await w.send(next)
    expect(await w.accepted()).toBe(1)
  })

  it.each([undefined, 'one'])(
    'an open tip that nobody sent counts as open for six minutes, then a press that replaces %s hears of the pause',
    async (replaces) => {
      const w = await world(passage)
      const open = await w.make('one')
      const made = (await w.row(open))!.createdAt
      paused()
      // The test server's clock runs up to some milliseconds ahead.
      vi.setSystemTime(made + ENDED - 10)
      expect(await w.refusal(() => w.make('two', { replaces }))).toEqual(
        checking('one')
      )
      vi.setSystemTime(made + ENDED + 1)
      expect(await w.refusal(() => w.make('two', { replaces }))).toEqual(PAUSED)
      // It is not closed by a press that was refused, and is not accepted.
      expect((await w.row(open))?.status).toBe('PREPARED')
      expect((await w.refusal(() => w.send(open))).code).toBe(
        'TAB_PREPARE_EXPIRED'
      )
      expect(await w.accepted()).toBe(0)
    }
  )

  it.each([1, 7, 16])(
    'a page that held a request the server never saw sends it %i minutes later, after the same tip was accepted under another id: one tip',
    async (minutes) => {
      const run = async (hold: boolean) => {
        const w = await world(passage)
        await w.send(await w.make('one'))
        if (hold) paused()
        vi.setSystemTime(T0 + minutes * MINUTE)
        await w.t.run(async ({ db }) => {
          const price = (await db.query('xlmPriceCache').first())!
          await db.patch(price._id, { fetchedAt: Date.now() })
          const config = (await db.query('chainConfig').first())!
          await db.patch(config._id, { tabStateReadAt: Date.now() })
          const cursor = (await db.query('chainCursor').first())!
          await db.patch(cursor._id, { updatedAt: Date.now() })
        })
        if (hold)
          expect(await w.refusal(() => w.make('kept-by-the-page'))).toEqual(
            checking('one')
          )
        else await w.send(await w.make('kept-by-the-page'))
        return w.accepted()
      }
      expect(await run(true)).toBe(1)
      vi.setSystemTime(T0)
      paused('false')
      // What the pause is for: this server knows no joined ids.
      expect(await run(false)).toBe(2)
    }
  )

  it("the gift's own tip: refused while new ones are held back, and the same one when it was made before", async () => {
    const w = await world(passage)
    const gift = () =>
      w.reader.mutation(internal.practiceStore.prepareFirstTip, {
        requestId: 'first',
        articleId: w.s.articleId,
        amountCents: 100,
        userId: w.s.readerId,
        keyId: 0,
        ...(passage ? { highlight: HIGHLIGHT } : {}),
      })
    paused()
    expect(await w.refusal(gift)).toEqual(PAUSED)
    paused('false')
    const made = await gift()
    if (!('prepareId' in made)) throw new Error('no tip was prepared')
    paused()
    expect(await gift()).toMatchObject({ prepareId: made.prepareId })
    await w.send((await w.make('first')) as Prepared)
    expect(await w.accepted()).toBe(1)
  })
})
