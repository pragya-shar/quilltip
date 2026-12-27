/// <reference types="vite/client" />
/**
 * The supporter number (`convex/supporters.ts`): the reader's place among an
 * article's tippers, private to the reader who owns the receipt, and fixed
 * by their first counted tip.
 */
import { describe, expect, test } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import {
  as,
  loopWorld,
  moneyAndCounts,
  resync,
  setStatus,
  tip,
  type LoopWorld,
} from '../tips/loop-kit'

const numberOf = (w: LoopWorld, reader: number, requestId: string) =>
  as(w.t, w.readers[reader]!).query(api.supporters.mine, { requestId })

describe('the supporter number', () => {
  test('counts readers in the order of their first counted tip', async () => {
    const w = await loopWorld(3)
    const a = await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 1 })
    const c = await tip(w, { reader: 2 })
    expect(await numberOf(w, 0, a.requestId)).toEqual({ number: 1 })
    expect(await numberOf(w, 1, b.requestId)).toEqual({ number: 2 })
    expect(await numberOf(w, 2, c.requestId)).toEqual({ number: 3 })
  })

  test('is per article', async () => {
    const w = await loopWorld(2)
    await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 1 })
    const elsewhere = await tip(w, { reader: 1, articleId: w.articles[1] })
    expect(await numberOf(w, 1, b.requestId)).toEqual({ number: 2 })
    expect(await numberOf(w, 1, elsewhere.requestId)).toEqual({ number: 1 })
  })

  test('a repeat tip, a line tip and a repeated sync keep the number', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 1 })
    const again = await tip(w, { reader: 0 })
    const line = await tip(w, { reader: 0, sentence: 1 })
    await resync(w, a.receiptId)
    await resync(w, again.receiptId)
    await resync(w, b.receiptId)
    for (const each of [a, again, line])
      expect(await numberOf(w, 0, each.requestId)).toEqual({ number: 1 })
    expect(await numberOf(w, 1, b.requestId)).toEqual({ number: 2 })
  })

  test('an earlier reader whose tip fails moves no later number, and gets it back', async () => {
    const w = await loopWorld(3)
    const a = await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 1 })
    const c = await tip(w, { reader: 2 })
    await setStatus(w, a.receiptId, 'REJECTED')
    await resync(w, a.receiptId)
    // The failed reader's row counts no tip: no number for them.
    expect(await numberOf(w, 0, a.requestId)).toBeNull()
    expect(await numberOf(w, 1, b.requestId)).toEqual({ number: 2 })
    expect(await numberOf(w, 2, c.requestId)).toEqual({ number: 3 })
    // A new counted tip brings the same number back, on that tip. The
    // failed tip still has none: the answer is per receipt.
    const again = await tip(w, { reader: 0 })
    expect(await numberOf(w, 0, again.requestId)).toEqual({ number: 1 })
    expect(await numberOf(w, 0, a.requestId)).toBeNull()
    expect(await numberOf(w, 2, c.requestId)).toEqual({ number: 3 })
  })

  test('a receipt that does not count has no number, while the reader’s counted one keeps it', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 0 })
    const c = await tip(w, { reader: 1 })
    await setStatus(w, b.receiptId, 'REJECTED')
    expect(await numberOf(w, 0, b.requestId)).toBeNull()
    expect(await numberOf(w, 0, a.requestId)).toEqual({ number: 1 })
    expect(await numberOf(w, 1, c.requestId)).toEqual({ number: 2 })
  })

  test('a reader whose only tip later settles keeps the number', async () => {
    const w = await loopWorld(2)
    await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 1 })
    await setStatus(w, b.receiptId, 'SETTLED')
    expect(await numberOf(w, 1, b.requestId)).toEqual({ number: 2 })
  })
})

describe('test accounts are no supporters', () => {
  const mark = (w: LoopWorld, reader: number, isTestAccount: boolean) =>
    w.t.mutation(internal.testAccounts.setTestAccount, {
      userId: w.readers[reader]!,
      isTestAccount,
    })

  test('a test account’s own receipt has no number, and it moves no reader’s', async () => {
    const w = await loopWorld(4)
    const tips: { requestId: string }[] = []
    for (let reader = 0; reader < 4; reader++)
      tips.push(await tip(w, { reader }))
    const numbers = async () => {
      const all = []
      for (let reader = 0; reader < 4; reader++)
        all.push((await numberOf(w, reader, tips[reader]!.requestId))?.number)
      return all
    }
    expect(await numbers()).toEqual([1, 2, 3, 4])
    const before = await moneyAndCounts(w)
    await mark(w, 0, true)
    await mark(w, 2, true)
    expect(await numbers()).toEqual([undefined, 1, undefined, 2])
    await mark(w, 0, false)
    expect(await numbers()).toEqual([1, 2, undefined, 3])
    // Reading a number, and the mark, change no money and no count.
    expect(await moneyAndCounts(w)).toEqual(before)
  })
})

describe('only the reader who owns the receipt gets a number', () => {
  test('another reader, the writer and a signed-out caller get null', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    await tip(w, { reader: 1 })
    expect(await numberOf(w, 1, a.requestId)).toBeNull()
    expect(
      await as(w.t, w.writer).query(api.supporters.mine, {
        requestId: a.requestId,
      })
    ).toBeNull()
    expect(
      await w.t.query(api.supporters.mine, { requestId: a.requestId })
    ).toBeNull()
  })

  test('an unknown request id gets null', async () => {
    const w = await loopWorld(1)
    await tip(w, { reader: 0 })
    expect(await numberOf(w, 0, 'not-a-request')).toBeNull()
  })

  test('the receipt must be on the caller’s own account', async () => {
    const w = await loopWorld(2)
    // Both readers tipped, so both have a tipper row.
    await tip(w, { reader: 0 })
    await tip(w, { reader: 1 })
    // A receipt on reader 0's account whose tip row names reader 1.
    const mixed = await tip(w, { reader: 0 })
    await w.t.run((ctx) =>
      ctx.db.patch(mixed.rowId, { tipperId: w.readers[1]! } as never)
    )
    expect(await numberOf(w, 1, mixed.requestId)).toBeNull()
  })

  test('the caller must be the tip row’s tipper', async () => {
    const w = await loopWorld(2)
    await tip(w, { reader: 0 })
    await tip(w, { reader: 1 })
    // A receipt on reader 1's account whose tip row names reader 0.
    const mixed = await tip(w, { reader: 1 })
    await w.t.run((ctx) =>
      ctx.db.patch(mixed.rowId, { tipperId: w.readers[0]! } as never)
    )
    expect(await numberOf(w, 1, mixed.requestId)).toBeNull()
  })
})

describe('a receipt from before receipts carried the request id', () => {
  /** The tip row keeps its request id; its receipt has none. */
  const older = async (w: LoopWorld, spec: Parameters<typeof tip>[1]) => {
    const made = await tip(w, spec)
    await w.t.run((ctx) =>
      ctx.db.patch(made.receiptId, { requestId: undefined })
    )
    return made
  }

  test('its reader gets the number, for an article tip and a line tip', async () => {
    const w = await loopWorld(3)
    await tip(w, { reader: 0 })
    const b = await older(w, { reader: 1 })
    const c = await older(w, { reader: 2, sentence: 1 })
    expect(await numberOf(w, 1, b.requestId)).toEqual({ number: 2 })
    expect(await numberOf(w, 2, c.requestId)).toEqual({ number: 3 })
  })

  test('another reader, the writer and a signed-out caller get null', async () => {
    const w = await loopWorld(2)
    const a = await older(w, { reader: 0 })
    await tip(w, { reader: 1 })
    expect(await numberOf(w, 1, a.requestId)).toBeNull()
    const { requestId } = a
    expect(
      await as(w.t, w.writer).query(api.supporters.mine, { requestId })
    ).toBeNull()
    expect(await w.t.query(api.supporters.mine, { requestId })).toBeNull()
  })

  test('the caller owns the receipt’s account and is the tip row’s tipper', async () => {
    const w = await loopWorld(2)
    await tip(w, { reader: 0 })
    await tip(w, { reader: 1 })
    // On reader 0's account, with a tip row that names reader 1.
    const mixed = await older(w, { reader: 0 })
    await w.t.run((ctx) =>
      ctx.db.patch(mixed.rowId, { tipperId: w.readers[1]! } as never)
    )
    expect(await numberOf(w, 0, mixed.requestId)).toBeNull()
    expect(await numberOf(w, 1, mixed.requestId)).toBeNull()
  })

  test('a tip without a receipt, or with a deleted one, gets null', async () => {
    const w = await loopWorld(1)
    await tip(w, { reader: 0 })
    const open = await older(w, { reader: 0 })
    await w.t.run((ctx) =>
      ctx.db.patch(open.rowId, { tabReceiptId: undefined } as never)
    )
    expect(await numberOf(w, 0, open.requestId)).toBeNull()
    const gone = await older(w, { reader: 0 })
    await w.t.run((ctx) => ctx.db.delete(gone.receiptId))
    expect(await numberOf(w, 0, gone.requestId)).toBeNull()
  })
})

describe('the read is bounded', () => {
  // The bound is written as a number, so moving it fails this test.
  test('answers at 2000 tipper rows and gives null past them', async () => {
    const w = await loopWorld(2)
    const articleId = w.articles[0]!
    await w.t.run(async (ctx) => {
      for (let i = 0; i < 1999; i++)
        await ctx.db.insert('tipperMemberships', {
          scope: 'article',
          articleId,
          passageId: null,
          readerKey: `u:earlier${i}`,
          liveTips: 1,
        })
    })
    const a = await tip(w, { reader: 0 })
    expect(await numberOf(w, 0, a.requestId)).toEqual({ number: 2000 })
    const b = await tip(w, { reader: 1 })
    expect(await numberOf(w, 0, a.requestId)).toBeNull()
    expect(await numberOf(w, 1, b.requestId)).toBeNull()
  })
})

describe('the number writes nothing', () => {
  test('the count and money tables are unchanged after the read', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    await tip(w, { reader: 1 })
    const before = await moneyAndCounts(w)
    await numberOf(w, 0, a.requestId)
    await numberOf(w, 1, a.requestId)
    expect(await moneyAndCounts(w)).toEqual(before)
  })
})
