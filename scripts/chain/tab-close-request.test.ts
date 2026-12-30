/// <reference types="vite/client" />
/**
 * Closing a prepared tip by its request id (`tabs.releasePrepare`): what a
 * page loaded again after a press asks for, before it may call that tip "not
 * sent". The closing step and the submit meet on the server and exactly one
 * of them wins; the money follows the winner.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { pageOf } from './fixtures/pageCaller'
import {
  HIGHLIGHT,
  T0,
  account,
  as,
  errorCode,
  modules,
  prepare,
  seed,
  submit,
  withTabEnv,
  type T,
} from './tab-kit'

withTabEnv()

type Seeded = Awaited<ReturnType<typeof seed>>

/** Every row that holds money or a promise of it. */
const money = (t: T) =>
  t.run(async (ctx) => ({
    accounts: await ctx.db.query('tabAccounts').collect(),
    receipts: await ctx.db.query('tabReceipts').collect(),
    vouchers: await ctx.db.query('tabVouchers').collect(),
    earnings: await ctx.db.query('authorEarnings').collect(),
  }))

const close = (t: T, s: Seeded, requestId: string, userId = s.readerId) =>
  as(t, userId).mutation(api.tabs.releasePrepare, { requestId })

const stateOf = async (t: T, s: Seeded, requestId: string) =>
  (
    await as(t, s.readerId).mutation(api.tabs.checkTipRequests, {
      requestIds: [requestId],
    })
  )[0]!

/** The same reader, signed in a second time. */
async function secondSession(t: T, s: Seeded) {
  const sessionId = await t.run((ctx) =>
    ctx.db.insert('authSessions', {
      userId: s.readerId,
      expirationTime: Date.now() + 86_400_000,
    })
  )
  return pageOf(t, `${s.readerId}|${sessionId}`)
}

const TARGETS = [
  ['the article', undefined],
  ['a sentence', HIGHLIGHT],
] as const

describe('closing a prepared tip by its request id', () => {
  it.each(TARGETS)(
    'closes an open tip for %s: a later submit is refused and no money moves',
    async (_name, highlight) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const before = await money(t)
      const p = await prepare(t, s, { requestId: 'pressed', highlight })
      expect((await stateOf(t, s, 'pressed')).state).toBe('open')
      expect(await close(t, s, 'pressed')).toBe(true)
      expect(await stateOf(t, s, 'pressed')).toEqual({
        requestId: 'pressed',
        state: 'closed',
      })
      expect(await errorCode(submit(t, s, p))).toBe('TAB_PREPARE_NOT_FOUND')
      vi.setSystemTime(T0 + 60 * 60_000)
      expect(await errorCode(submit(t, s, p))).toBe('TAB_PREPARE_NOT_FOUND')
      vi.setSystemTime(T0)
      expect(await money(t)).toEqual(before)
      // Asked again, the answer is the same.
      expect(await close(t, s, 'pressed')).toBe(true)
    }
  )

  it.each(TARGETS)(
    'an accepted tip for %s stays accepted: closing answers no',
    async (_name, highlight) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const p = await prepare(t, s, { requestId: 'pressed', highlight })
      const accepted = await submit(t, s, p)
      const after = await money(t)
      expect(await close(t, s, 'pressed')).toBe(false)
      expect((await stateOf(t, s, 'pressed')).state).toBe('accepted')
      // The same voucher arriving a second time: its receipt, no second debit.
      expect((await submit(t, s, p)).receiptId).toBe(accepted.receiptId)
      expect(await money(t)).toEqual(after)
      expect(after.receipts).toHaveLength(1)
    }
  )

  it.each(
    TARGETS.flatMap(([name, highlight]) =>
      (['submit first', 'closing first'] as const).map(
        (order) => [order, name, highlight] as const
      )
    )
  )(
    'both on their way at once, %s, for %s: exactly one wins',
    async (order, _name, highlight) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      const p = await prepare(t, s, { requestId: 'pressed', highlight })
      const open = await money(t)
      const send = () => errorCode(submit(t, s, p))
      const stop = () => close(t, s, 'pressed')
      const [sent, closed] =
        order === 'submit first'
          ? await Promise.all([send(), stop()])
          : await Promise.all([stop(), send()]).then(([a, b]) => [b, a])
      const { state } = await stateOf(t, s, 'pressed')
      const now = await money(t)
      expect({ sent, closed, state, receipts: now.receipts.length }).toEqual(
        order === 'submit first'
          ? { sent: 'no error', closed: false, state: 'accepted', receipts: 1 }
          : {
              sent: 'TAB_PREPARE_NOT_FOUND',
              closed: true,
              state: 'closed',
              receipts: 0,
            }
      )
      if (closed) expect(now).toEqual(open)
    }
  )

  it('closes nothing for another reader, another session or an unknown id', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'pressed' })
    expect(await close(t, s, 'pressed', s.authorId)).toBe(false)
    expect(await close(t, s, 'never-pressed')).toBe(false)
    const other = await secondSession(t, s)
    expect(
      await other.mutation(api.tabs.releasePrepare, { requestId: 'pressed' })
    ).toBe(false)
    // With the row's own id, another session is refused by name, as before.
    expect(
      await errorCode(
        other.mutation(api.tabs.releasePrepare, {
          requestId: 'pressed',
          prepareId: p.prepareId,
        })
      )
    ).toBe('TAB_PREPARE_EXPIRED')
    expect(
      await errorCode(
        t.mutation(api.tabs.releasePrepare, { requestId: 'pressed' })
      )
    ).not.toBe('no error')
    expect((await stateOf(t, s, 'pressed')).state).toBe('open')
    expect((await submit(t, s, p)).receiptId).toBeTruthy()
    // Nor does a closed row tell another reader that it is closed.
    await prepare(t, s, { requestId: 'over', cents: 25 })
    expect(await close(t, s, 'over')).toBe(true)
    expect(await close(t, s, 'over', s.authorId)).toBe(false)
  })

  it('a closed id is over for good, and the same tip goes out under a new one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await prepare(t, s, { requestId: 'pressed' })
    expect(await errorCode(prepare(t, s, { requestId: 'again' }))).toBe(
      'TAB_TIP_PENDING'
    )
    expect(await close(t, s, 'pressed')).toBe(true)
    expect(await errorCode(prepare(t, s, { requestId: 'pressed' }))).toBe(
      'TAB_PREPARE_EXPIRED'
    )
    await submit(t, s, await prepare(t, s, { requestId: 'again' }))
    expect((await money(t)).receipts.map((r) => r.requestId)).toEqual(['again'])
  })

  it('a prepare that arrives after the answer "nothing" charges nothing, and the next press finds it', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const before = await money(t)
    expect((await stateOf(t, s, 'pressed')).state).toBe('none')
    expect(await close(t, s, 'pressed')).toBe(false)
    // The request of the page that is gone was still on its way.
    const late = await prepare(t, s, { requestId: 'pressed' })
    expect(await money(t)).toEqual(before)
    // Under another id the same tip would wait for it.
    expect(await errorCode(prepare(t, s, { requestId: 'other' }))).toBe(
      'TAB_TIP_PENDING'
    )
    const next = await prepare(t, s, { requestId: 'pressed' })
    expect(next).toMatchObject({ prepareId: late.prepareId, existing: true })
    await submit(t, s, next)
    const after = await money(t)
    expect(after.receipts).toHaveLength(1)
    expect(after.vouchers).toHaveLength(1)
    expect((await account(t)).reservedCents).toBe(10)
  })

  it('a tip prepared again under a second id is closed only when that id is', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    await prepare(t, s, { requestId: 'first' })
    // Another tip takes the pair's place, so the first is prepared again.
    await submit(t, s, await prepare(t, s, { requestId: 'between', cents: 25 }))
    const second = (await reader.mutation(api.tabs.prepareTip, {
      requestId: 'second',
      replacesRequestId: 'first',
      articleId: s.articleId,
      keyId: 0,
      amountCents: 10,
    })) as Awaited<ReturnType<typeof prepare>>
    // The first id reads closed. Its release does not say so while the tip
    // that replaced it can still be accepted.
    expect(await stateOf(t, s, 'first')).toEqual({
      requestId: 'first',
      state: 'closed',
      replacedByRequestId: 'second',
    })
    expect(await close(t, s, 'first')).toBe(false)
    expect((await stateOf(t, s, 'second')).state).toBe('open')
    expect(await close(t, s, 'second')).toBe(true)
    expect(await close(t, s, 'first')).toBe(true)
    expect(await errorCode(submit(t, s, second))).toBe('TAB_PREPARE_NOT_FOUND')
    expect((await money(t)).receipts.map((r) => r.requestId)).toEqual([
      'between',
    ])
  })
})
