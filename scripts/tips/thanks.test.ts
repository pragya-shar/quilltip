/// <reference types="vite/client" />
/**
 * A writer's thanks for a tip and the writer's notice (`convex/thanks.ts`):
 * only the receipt's writer thanks it, once; only the writer and the
 * reader who owns it learn whether it was thanked; the writer never learns
 * who tipped, and nothing writes a count or money table.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { SENTENCES } from '../counts/fixtures'
import {
  EPOCH,
  as,
  errorCode,
  loopWorld,
  moneyAndCounts,
  setStatus,
  tip,
  type LoopWorld,
} from './loop-kit'

beforeEach(() => {
  vi.stubEnv('CHAIN_EPOCH', EPOCH)
  return () => vi.unstubAllEnvs()
})

const say = (w: LoopWorld, who: Id<'users'>, receiptId: Id<'tabReceipts'>) =>
  as(w.t, who).mutation(api.thanks.say, { receiptId })

const forReceipts = (w: LoopWorld, who: Id<'users'>, receiptIds: string[]) =>
  as(w.t, who).query(api.thanks.forReceipts, { receiptIds })

const thanksRows = (w: LoopWorld) =>
  w.t.run((ctx) => ctx.db.query('tipThanks').collect())

/** Every id, username and name of the readers, as text. */
async function readerMarks(w: LoopWorld): Promise<string[]> {
  return w.t.run(async (ctx) => {
    const marks: string[] = []
    for (const id of w.readers) {
      const user = (await ctx.db.get(id))!
      marks.push(id, user.username, user.name ?? '', user.email ?? '')
    }
    return marks.filter(Boolean)
  })
}

describe('say', () => {
  test('the writer thanks a tip once; a second call changes nothing', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    const first = await say(w, w.writer, a.receiptId)
    const rows = await thanksRows(w)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      receiptId: a.receiptId,
      authorId: w.writer,
      readerUserId: w.readers[0],
    })
    expect(await say(w, w.writer, a.receiptId)).toEqual(first)
    expect(await thanksRows(w)).toEqual(rows)
  })

  test('a missing receipt gets the same refusal as another person’s', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    await w.t.run((ctx) => ctx.db.delete(a.receiptId))
    expect(await errorCode(say(w, w.writer, a.receiptId))).toBe(
      'THANKS_NOT_ALLOWED'
    )
    expect(await forReceipts(w, w.writer, [a.receiptId])).toEqual([])
  })

  test('the writer thanks a line tip, and the reader sees it', async () => {
    const w = await loopWorld(1)
    const line = await tip(w, { reader: 0, sentence: 1 })
    const { thankedAt } = await say(w, w.writer, line.receiptId)
    expect(await forReceipts(w, w.readers[0]!, [line.receiptId])).toEqual([
      {
        receiptId: line.receiptId,
        role: 'reader',
        thanked: true,
        writerName: 'Tomás Reyes',
        thankedAt,
      },
    ])
    // The same time as Today's notice has: seen in one is seen in both.
    expect(
      await w.t
        .withIdentity({ subject: `${w.readers[0]!}|session` })
        .query(api.thanks.received, {})
    ).toMatchObject({ newestAt: thankedAt })
  })

  test('another writer, the reader and a signed-out caller are refused', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    expect(await errorCode(say(w, w.otherWriter, a.receiptId))).toBe(
      'THANKS_NOT_ALLOWED'
    )
    expect(await errorCode(say(w, w.readers[0]!, a.receiptId))).toBe(
      'THANKS_NOT_ALLOWED'
    )
    expect(await errorCode(say(w, w.readers[1]!, a.receiptId))).toBe(
      'THANKS_NOT_ALLOWED'
    )
    expect(
      await errorCode(w.t.mutation(api.thanks.say, { receiptId: a.receiptId }))
    ).toBe('NOT_SIGNED_IN')
    expect(await thanksRows(w)).toEqual([])
  })

  test('a tip of an earlier epoch is refused', async () => {
    const w = await loopWorld(1)
    const old = await tip(w, { reader: 0, epoch: 'earlier' })
    expect(await errorCode(say(w, w.writer, old.receiptId))).toBe(
      'THANKS_NOT_CURRENT'
    )
    expect(await thanksRows(w)).toEqual([])
  })

  test('a tip that does not count is refused', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    await setStatus(w, a.receiptId, 'REJECTED')
    expect(await errorCode(say(w, w.writer, a.receiptId))).toBe(
      'THANKS_NOT_COUNTED'
    )
    expect(await thanksRows(w)).toEqual([])
  })

  test('the count and money tables are unchanged by say', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    await tip(w, { reader: 1, sentence: 0 })
    const before = await moneyAndCounts(w)
    await say(w, w.writer, a.receiptId)
    await say(w, w.writer, a.receiptId)
    expect(await moneyAndCounts(w)).toEqual(before)
  })
})

describe('forReceipts', () => {
  test('the reader sees the thanks and the writer’s name; the writer sees only thanked', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 0 })
    const { thankedAt } = await say(w, w.writer, a.receiptId)
    expect(
      await forReceipts(w, w.readers[0]!, [a.receiptId, b.receiptId])
    ).toEqual([
      {
        receiptId: a.receiptId,
        role: 'reader',
        thanked: true,
        writerName: 'Tomás Reyes',
        thankedAt,
      },
      {
        receiptId: b.receiptId,
        role: 'reader',
        thanked: false,
        writerName: null,
        thankedAt: null,
      },
    ])
    expect(await forReceipts(w, w.writer, [a.receiptId, b.receiptId])).toEqual([
      {
        receiptId: a.receiptId,
        role: 'writer',
        thanked: true,
        writerName: null,
        thankedAt: null,
      },
      {
        receiptId: b.receiptId,
        role: 'writer',
        thanked: false,
        writerName: null,
        thankedAt: null,
      },
    ])
  })

  test('another reader, another writer and a signed-out caller learn nothing', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    await say(w, w.writer, a.receiptId)
    expect(await forReceipts(w, w.readers[1]!, [a.receiptId])).toEqual([])
    expect(await forReceipts(w, w.otherWriter, [a.receiptId])).toEqual([])
    expect(
      await w.t.query(api.thanks.forReceipts, { receiptIds: [a.receiptId] })
    ).toEqual([])
  })

  test('ids that are not receipts are left out, and repeats answered once', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    expect(
      await forReceipts(w, w.readers[0]!, [
        'not-an-id',
        w.writer,
        a.receiptId,
        a.receiptId,
      ])
    ).toEqual([
      {
        receiptId: a.receiptId,
        role: 'reader',
        thanked: false,
        writerName: null,
        thankedAt: null,
      },
    ])
  })

  // Bounds are written as numbers, so moving one fails a test.
  test('more than 50 ids are refused', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    const ids = Array.from({ length: 51 }, () => a.receiptId)
    expect(await errorCode(forReceipts(w, w.readers[0]!, ids))).toBe(
      'TOO_MANY_RECEIPTS'
    )
    expect(await forReceipts(w, w.readers[0]!, ids.slice(0, 50))).toHaveLength(
      1
    )
  })

  test('the writer’s answers carry no trace of the reader', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    await say(w, w.writer, a.receiptId)
    const text = JSON.stringify(await forReceipts(w, w.writer, [a.receiptId]))
    for (const mark of await readerMarks(w)) expect(text).not.toContain(mark)
  })
})

describe('pending: the writer’s notice', () => {
  test('counts the tips not yet thanked, newest first, with the article', async () => {
    const w = await loopWorld(2)
    await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 1, articleId: w.articles[1] })
    const notice = await as(w.t, w.writer).query(api.thanks.pending, {})
    const accepted = await w.t.run((ctx) => ctx.db.get(b.receiptId))
    expect(notice).toEqual({
      count: 2,
      newestAt: accepted!.acceptedAt,
      article: { title: 'Title second', href: '/tomas/second' },
      passage: null,
    })
    const text = JSON.stringify(notice)
    for (const mark of await readerMarks(w)) expect(text).not.toContain(mark)
  })

  test('a thanked tip leaves the notice; with all thanked it is null', async () => {
    const w = await loopWorld(2)
    const a = await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 1, articleId: w.articles[1] })
    await say(w, w.writer, b.receiptId)
    const accepted = await w.t.run((ctx) => ctx.db.get(a.receiptId))
    expect(await as(w.t, w.writer).query(api.thanks.pending, {})).toEqual({
      count: 1,
      newestAt: accepted!.acceptedAt,
      article: { title: 'Title first', href: '/tomas/first' },
      passage: null,
    })
    await say(w, w.writer, a.receiptId)
    expect(await as(w.t, w.writer).query(api.thanks.pending, {})).toBeNull()
  })

  test('names the words the newest tip was for, and nobody who sent it', async () => {
    const w = await loopWorld(2)
    await tip(w, { reader: 0 })
    const line = await tip(w, { reader: 1, sentence: 1 })
    const listed = await as(w.t, w.writer).query(api.activity.mine, {
      role: 'writer',
      paginationOpts: { numItems: 1, cursor: null },
    })
    const notice = await as(w.t, w.writer).query(api.thanks.pending, {})
    expect(notice?.passage).toBe(SENTENCES[1]!.text)
    // The same words as its row in Balance.
    expect(notice?.passage).toBe(listed.page[0]?.passage)
    const text = JSON.stringify(notice)
    for (const mark of await readerMarks(w)) expect(text).not.toContain(mark)
    // Thanked, the notice goes to the earlier tip, for the whole article.
    await say(w, w.writer, line.receiptId)
    expect(
      (await as(w.t, w.writer).query(api.thanks.pending, {}))?.passage
    ).toBeNull()
  })

  test('tips that do not count, or of an earlier epoch, are left out', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    await tip(w, { reader: 0, epoch: 'earlier' })
    await setStatus(w, a.receiptId, 'REJECTED')
    expect(await as(w.t, w.writer).query(api.thanks.pending, {})).toBeNull()
  })

  test('the article link is null while the article is not published', async () => {
    const w = await loopWorld(1)
    await tip(w, { reader: 0 })
    await w.t.run((ctx) => ctx.db.patch(w.articles[0]!, { published: false }))
    expect(
      (await as(w.t, w.writer).query(api.thanks.pending, {}))?.article
    ).toEqual({ title: 'Title first', href: null })
  })

  test('only the writer’s own tips; signed out is null', async () => {
    const w = await loopWorld(1)
    await tip(w, { reader: 0 })
    expect(
      await as(w.t, w.otherWriter).query(api.thanks.pending, {})
    ).toBeNull()
    expect(
      await as(w.t, w.readers[0]!).query(api.thanks.pending, {})
    ).toBeNull()
    expect(await w.t.query(api.thanks.pending, {})).toBeNull()
  })

  test('reads only the newest 20 receipts', async () => {
    const w = await loopWorld(1)
    const tips = []
    for (let i = 0; i < 21; i++) tips.push(await tip(w, { reader: 0 }))
    // The oldest is not thanked, but it is past the newest 20.
    for (const each of tips.slice(1)) await say(w, w.writer, each.receiptId)
    expect(await as(w.t, w.writer).query(api.thanks.pending, {})).toBeNull()
  })

  test('takes the newest 20 receipts before it keeps the current epoch', async () => {
    const w = await loopWorld(1)
    // A current tip not thanked, then 20 newer receipts of another epoch.
    await tip(w, { reader: 0 })
    for (let i = 0; i < 20; i++) await tip(w, { reader: 0, epoch: 'earlier' })
    expect(await as(w.t, w.writer).query(api.thanks.pending, {})).toBeNull()
    // One fewer of the other epoch: the current tip is within the 20.
    const w2 = await loopWorld(1)
    await tip(w2, { reader: 0 })
    for (let i = 0; i < 19; i++) await tip(w2, { reader: 0, epoch: 'earlier' })
    expect(
      (await as(w2.t, w2.writer).query(api.thanks.pending, {}))?.count
    ).toBe(1)
  })
})

describe('thanks read the epoch alone', () => {
  test('a bad contract setting does not stop say or pending', async () => {
    vi.stubEnv('TAB_CONTRACT_ID', 'not-a-contract')
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    const b = await tip(w, { reader: 0 })
    expect(await say(w, w.writer, a.receiptId)).toHaveProperty('thankedAt')
    expect((await as(w.t, w.writer).query(api.thanks.pending, {}))?.count).toBe(
      1
    )
    expect(await say(w, w.writer, b.receiptId)).toHaveProperty('thankedAt')
  })
})

describe('a thanks shows only while the tip counts', () => {
  test('a thanked tip that stops counting reads not thanked, and thanked again when it counts again', async () => {
    const w = await loopWorld(1)
    const a = await tip(w, { reader: 0 })
    const first = await say(w, w.writer, a.receiptId)
    const answer = (role: 'reader' | 'writer', thanked: boolean) => [
      {
        receiptId: a.receiptId,
        role,
        thanked,
        writerName: thanked && role === 'reader' ? 'Tomás Reyes' : null,
        thankedAt: thanked && role === 'reader' ? first.thankedAt : null,
      },
    ]

    await setStatus(w, a.receiptId, 'REJECTED')
    expect(await forReceipts(w, w.readers[0]!, [a.receiptId])).toEqual(
      answer('reader', false)
    )
    expect(await forReceipts(w, w.writer, [a.receiptId])).toEqual(
      answer('writer', false)
    )
    expect(await errorCode(say(w, w.writer, a.receiptId))).toBe(
      'THANKS_NOT_COUNTED'
    )
    // The row is kept.
    expect(await thanksRows(w)).toHaveLength(1)

    await setStatus(w, a.receiptId, 'ACCEPTED')
    expect(await forReceipts(w, w.readers[0]!, [a.receiptId])).toEqual(
      answer('reader', true)
    )
    expect(await forReceipts(w, w.writer, [a.receiptId])).toEqual(
      answer('writer', true)
    )
    expect(await say(w, w.writer, a.receiptId)).toEqual(first)
    expect(await thanksRows(w)).toHaveLength(1)
  })
})
