/// <reference types="vite/client" />
/**
 * The reader's notice of a writer's thanks (`thanks.received`): only the
 * reader's own thanks, for tips of the current epoch that count now, the
 * newest whose article is public now. It names the reader's own receipt, and
 * no amount, count or reader id.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { RECEIVED_SCAN } from '../../convex/thanks'
import {
  EPOCH,
  as,
  loopWorld,
  setStatus,
  tip,
  type LoopWorld,
} from './loop-kit'

beforeEach(() => {
  vi.stubEnv('CHAIN_EPOCH', EPOCH)
  return () => vi.unstubAllEnvs()
})

const received = (w: LoopWorld, who: Id<'users'>) =>
  as(w.t, who).query(api.thanks.received, {})

/** The writer thanks the tip, said at `at`. */
async function thank(
  w: LoopWorld,
  receiptId: Id<'tabReceipts'>,
  at: number,
  writer: Id<'users'> = w.writer
) {
  await as(w.t, writer).mutation(api.thanks.say, { receiptId })
  await w.t.run(async (ctx) => {
    const row = await ctx.db
      .query('tipThanks')
      .withIndex('by_receipt', (q) => q.eq('receiptId', receiptId))
      .first()
    await ctx.db.patch(row!._id, { createdAt: at })
  })
}

describe('received: the reader’s notice', () => {
  test('signed out, and with no thanks, it is null', async () => {
    const w = await loopWorld(1)
    expect(await w.t.query(api.thanks.received, {})).toBeNull()
    await tip(w, { reader: 0 })
    expect(await received(w, w.readers[0]!)).toBeNull()
  })

  test('one thanks names the writer, the article and the reader’s own receipt, and nothing more', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    await thank(w, a.receiptId, 5_000)
    const answer = await received(w, w.readers[0]!)
    expect(answer).toEqual({
      newestAt: 5_000,
      receiptId: a.receiptId,
      writerName: 'Tomás Reyes',
      article: { title: 'Title first', href: '/tomas/first' },
    })
    const text = JSON.stringify(answer)
    for (const mark of [a.rowId, w.readers[0]!, '25', '2500000'])
      expect(text.replace(a.receiptId, '')).not.toContain(mark)
  })

  test('a thanks whose tip no longer counts is left out', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    await thank(w, a.receiptId, 5_000)
    await setStatus(w, a.receiptId, 'REJECTED')
    expect(await received(w, w.readers[0]!)).toBeNull()
    await setStatus(w, a.receiptId, 'ACCEPTED')
    expect(await received(w, w.readers[0]!)).toMatchObject({
      newestAt: 5_000,
    })
  })

  test('a thanks of an earlier epoch is left out', async () => {
    const w = await loopWorld(1)
    const old = await tip(w, { reader: 0, epoch: 'earlier' })
    // `say` refuses an earlier epoch: the row is one kept from that time.
    await w.t.run((ctx) =>
      ctx.db.insert('tipThanks', {
        receiptId: old.receiptId,
        authorId: w.writer,
        readerUserId: w.readers[0]!,
        createdAt: 9_000,
      })
    )
    expect(await received(w, w.readers[0]!)).toBeNull()
  })

  test('another reader’s thanks never shows', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    await thank(w, a.receiptId, 5_000)
    expect(await received(w, w.readers[1]!)).toBeNull()
    expect(await received(w, w.writer)).toBeNull()
  })

  test('the newest thanks that counts wins', async () => {
    const w = await loopWorld(1)
    const first = await tip(w, { reader: 0 })
    const second = await tip(w, {
      reader: 0,
      articleId: w.otherArticle,
      authorId: w.otherWriter,
    })
    const third = await tip(w, { reader: 0, articleId: w.articles[1]! })
    await thank(w, first.receiptId, 5_000)
    await thank(w, second.receiptId, 7_000, w.otherWriter)
    await thank(w, third.receiptId, 9_000)
    expect(await received(w, w.readers[0]!)).toEqual({
      newestAt: 9_000,
      receiptId: third.receiptId,
      writerName: 'Tomás Reyes',
      article: { title: 'Title second', href: '/tomas/second' },
    })
    // The newest no longer counts: the next one leads, by its own writer.
    await setStatus(w, third.receiptId, 'REJECTED')
    expect(await received(w, w.readers[0]!)).toEqual({
      newestAt: 7_000,
      receiptId: second.receiptId,
      writerName: 'Mara Ito',
      article: { title: 'Title elsewhere', href: '/mara/elsewhere' },
    })
  })

  test('a newest thanks whose article is unpublished or gone gives way to the next live one', async () => {
    const w = await loopWorld(1)
    const older = await tip(w, { reader: 0, articleId: w.articles[1]! })
    const newer = await tip(w, { reader: 0 })
    await thank(w, older.receiptId, 5_000)
    await thank(w, newer.receiptId, 9_000)
    const olderAnswer = {
      newestAt: 5_000,
      receiptId: older.receiptId,
      writerName: 'Tomás Reyes',
      article: { title: 'Title second', href: '/tomas/second' },
    }
    await w.t.run((ctx) => ctx.db.patch(w.articles[0]!, { published: false }))
    expect(await received(w, w.readers[0]!)).toEqual(olderAnswer)
    await w.t.run((ctx) => ctx.db.delete(w.articles[0]!))
    expect(await received(w, w.readers[0]!)).toEqual(olderAnswer)
    // No thanks with a live article: none.
    await w.t.run((ctx) => ctx.db.patch(w.articles[1]!, { published: false }))
    expect(await received(w, w.readers[0]!)).toBeNull()
  })

  test(`reads only the newest ${RECEIVED_SCAN} thanks`, async () => {
    const w = await loopWorld(1)
    // The oldest is the only one with a live article, one past the bound.
    const oldest = await tip(w, { reader: 0, articleId: w.articles[1]! })
    await thank(w, oldest.receiptId, 4_000)
    for (let i = 0; i < RECEIVED_SCAN; i++) {
      const a = await tip(w, { reader: 0 })
      await thank(w, a.receiptId, 5_000 + i)
    }
    await w.t.run((ctx) => ctx.db.patch(w.articles[0]!, { published: false }))
    expect(await received(w, w.readers[0]!)).toBeNull()
    // Within the bound, the same thanks is found.
    await w.t.run(async (ctx) => {
      const row = await ctx.db
        .query('tipThanks')
        .withIndex('by_receipt', (q) => q.eq('receiptId', oldest.receiptId))
        .first()
      await ctx.db.patch(row!._id, { createdAt: 5_000 + RECEIVED_SCAN - 1.5 })
    })
    expect(await received(w, w.readers[0]!)).toMatchObject({
      article: { href: '/tomas/second' },
    })
  })
})
