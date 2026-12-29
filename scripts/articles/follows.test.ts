/// <reference types="vite/client" />
/**
 * Following a writer (`convex/follows.ts`) and Today's "New from …" row
 * (`today.followedNew`): the follow is the reader's own, idempotent, never
 * of oneself and at most 200; the row shows only a published
 * article the reader has not opened; Today's public read does not change.
 * The fixture runtime enforces the backend's read limit (`loopWorld`), so a
 * read past 16 MiB refuses here as it would on a deployment.
 */
import { describe, expect, test } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  documentJsonBytes,
  isDocumentTooLarge,
} from '../../convex/lib/write/document'
import type { MutationCtx } from '../../convex/_generated/server'
import { syncDeskRow } from '../../convex/lib/write/deskRow'
import { CONTENT } from '../counts/fixtures'
import {
  as,
  errorCode,
  loopWorld,
  moneyAndCounts,
  tip,
  type LoopWorld,
} from '../tips/loop-kit'

const follow = (
  w: LoopWorld,
  reader: Id<'users'>,
  writerId: Id<'users'>,
  on = true
) =>
  as(w.t, reader).mutation(api.follows.set, {
    writerId,
    on,
    forAccount: reader,
  })

const state = (w: LoopWorld, reader: Id<'users'>, writerId: Id<'users'>) =>
  as(w.t, reader).query(api.follows.state, { writerId })

const followedNew = (w: LoopWorld, reader: Id<'users'>, exclude?: string[]) =>
  as(w.t, reader).query(api.today.followedNew, { exclude })

const followRows = (w: LoopWorld) =>
  w.t.run((ctx) => ctx.db.query('follows').collect())

/** `count` more writers, as user ids. */
const moreWriters = (w: LoopWorld, count: number) =>
  w.t.run(async (ctx) => {
    const ids: Id<'users'>[] = []
    for (let i = 0; i < count; i++)
      ids.push(
        await ctx.db.insert('users', {
          email: `w${i}@example.test`,
          username: `w${i}`,
          createdAt: 1,
          updatedAt: 1,
        })
      )
    return ids
  })

describe('set and state', () => {
  test('follows and stops following, idempotent both ways', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    expect(await follow(w, reader, w.writer)).toEqual({ following: true })
    expect(await follow(w, reader, w.writer)).toEqual({ following: true })
    expect(await followRows(w)).toHaveLength(1)
    expect(await state(w, reader, w.writer)).toEqual({ following: true })
    expect(await follow(w, reader, w.writer, false)).toEqual({
      following: false,
    })
    expect(await follow(w, reader, w.writer, false)).toEqual({
      following: false,
    })
    expect(await followRows(w)).toEqual([])
    expect(await state(w, reader, w.writer)).toEqual({ following: false })
  })

  test('nobody follows themselves; signed out and unknown writers are refused', async () => {
    const w = await loopWorld(1)
    expect(await errorCode(follow(w, w.writer, w.writer))).toBe('FOLLOW_SELF')
    expect(
      await errorCode(
        w.t.mutation(api.follows.set, { writerId: w.writer, on: true })
      )
    ).toBe('NOT_SIGNED_IN')
    const [gone] = await moreWriters(w, 1)
    await w.t.run((ctx) => ctx.db.delete(gone!))
    expect(await errorCode(follow(w, w.readers[0]!, gone!))).toBe(
      'WRITER_NOT_FOUND'
    )
    expect(await followRows(w)).toEqual([])
  })

  // Bounds are written as numbers, so moving one fails a test.
  test('at most 200 writers, with a coded refusal at the cap', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, 200)
    await w.t.run(async (ctx) => {
      for (const writerId of writers.slice(1))
        await ctx.db.insert('follows', {
          readerId: reader,
          writerId,
          createdAt: 1,
        })
    })
    // One below the cap: the last follow is allowed.
    expect(await follow(w, reader, writers[0]!)).toEqual({ following: true })
    expect(await errorCode(follow(w, reader, w.writer))).toBe('FOLLOW_LIMIT')
    // At the cap, a repeat of a held follow still answers.
    expect(await follow(w, reader, writers[0]!)).toEqual({ following: true })
    expect(await followRows(w)).toHaveLength(200)
    // Stopping one makes room.
    await follow(w, reader, writers[0]!, false)
    expect(await follow(w, reader, w.writer)).toEqual({ following: true })
  })

  test('at the cap, stopping a follow or repeating one never refuses', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, 200)
    await w.t.run(async (ctx) => {
      for (const writerId of writers)
        await ctx.db.insert('follows', {
          readerId: reader,
          writerId,
          createdAt: 1,
        })
    })
    // Off first, at the cap.
    expect(await follow(w, reader, writers[0]!, false)).toEqual({
      following: false,
    })
    // Off for a writer not followed, below the cap after the stop.
    expect(await follow(w, reader, w.writer, false)).toEqual({
      following: false,
    })
    // Back at the cap: a repeat on of a held follow, then off again.
    expect(await follow(w, reader, writers[0]!)).toEqual({ following: true })
    expect(await followRows(w)).toHaveLength(200)
    expect(await follow(w, reader, writers[1]!)).toEqual({ following: true })
    expect(await follow(w, reader, writers[1]!, false)).toEqual({
      following: false,
    })
    // Only a new follow is refused.
    await follow(w, reader, writers[1]!)
    expect(await errorCode(follow(w, reader, w.writer))).toBe('FOLLOW_LIMIT')
  })

  test('off for an absent follow at exactly 200 never refuses', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, 200)
    await w.t.run(async (ctx) => {
      for (const writerId of writers)
        await ctx.db.insert('follows', {
          readerId: reader,
          writerId,
          createdAt: 1,
        })
    })
    expect(await followRows(w)).toHaveLength(200)
    expect(await follow(w, reader, w.writer, false)).toEqual({
      following: false,
    })
    expect(await followRows(w)).toHaveLength(200)
  })

  test('the cap counts only the caller’s own follows', async () => {
    const w = await loopWorld(2)
    const writers = await moreWriters(w, 200)
    await w.t.run(async (ctx) => {
      for (const writerId of writers)
        await ctx.db.insert('follows', {
          readerId: w.readers[1]!,
          writerId,
          createdAt: 1,
        })
    })
    expect(await follow(w, w.readers[0]!, w.writer)).toEqual({
      following: true,
    })
  })

  test('state answers only about the caller', async () => {
    const w = await loopWorld(2)
    await follow(w, w.readers[1]!, w.writer)
    expect(await state(w, w.readers[0]!, w.writer)).toEqual({
      following: false,
    })
    expect(await w.t.query(api.follows.state, { writerId: w.writer })).toEqual({
      following: false,
    })
    expect(await state(w, w.readers[1]!, w.writer)).toEqual({ following: true })
  })

  test('the count and money tables are unchanged by set', async () => {
    const w = await loopWorld(2)
    await tip(w, { reader: 0 })
    await tip(w, { reader: 1, sentence: 0 })
    const before = await moneyAndCounts(w)
    await follow(w, w.readers[0]!, w.writer)
    await follow(w, w.readers[0]!, w.writer, false)
    await follow(w, w.readers[1]!, w.writer)
    expect(await moneyAndCounts(w)).toEqual(before)
  })
})

describe('followedNew', () => {
  /** An article and its desk row, as the publish path writes them. */
  const article = (
    w: LoopWorld,
    authorId: Id<'users'>,
    slug: string,
    fields: {
      published: boolean
      publishedAt?: number
      title?: string
      content?: unknown
    }
  ) =>
    w.t.run(async (ctx) => {
      const id = await ctx.db.insert('articles', {
        title: `Title ${slug}`,
        slug,
        content: CONTENT,
        authorId,
        authorUsername: authorId === w.writer ? 'tomas' : 'mara',
        contentVersion: 1,
        createdAt: 1,
        updatedAt: 1,
        ...fields,
      })
      await syncDeskRow(ctx as unknown as MutationCtx, id)
      return id
    })

  /** Follows each writer, the first in the list as the newest follow. */
  const followAll = (
    w: LoopWorld,
    reader: Id<'users'>,
    writers: Id<'users'>[]
  ) =>
    w.t.run(async (ctx) => {
      for (const [i, writerId] of writers.entries())
        await ctx.db.insert('follows', {
          readerId: reader,
          writerId,
          createdAt: 1_000 - i,
        })
    })

  test('the newest published article of the followed writers', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    expect(await followedNew(w, reader)).toBeNull()
    await follow(w, reader, w.writer)
    expect(await followedNew(w, reader)).toEqual({
      articleId: w.articles[1],
      title: 'Title second',
      href: '/tomas/second',
      publishedAt: 20,
      newest: true,
      writer: { name: 'Tomás Reyes', username: 'tomas' },
    })
    await follow(w, reader, w.otherWriter)
    expect((await followedNew(w, reader))?.articleId).toBe(w.otherArticle)
  })

  test('never an excluded article', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await follow(w, reader, w.writer)
    await follow(w, reader, w.otherWriter)
    expect((await followedNew(w, reader, [w.otherArticle]))?.articleId).toBe(
      w.articles[1]
    )
    // That writer's newest article opened: their next one, said not newest.
    expect(
      await followedNew(w, reader, [w.otherArticle, w.articles[1]!])
    ).toMatchObject({ articleId: w.articles[0], newest: false })
  })

  test('everything opened: the last follow’s newest article, with the time of the follow', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await followAll(w, reader, [w.writer, w.otherWriter])
    const all = [w.otherArticle, ...w.articles]
    expect(await followedNew(w, reader, all)).toMatchObject({
      articleId: w.articles[1],
      newest: true,
      followedAt: 1_000,
    })
    // An unopened article by anyone followed comes before it, with no time.
    const answer = await followedNew(w, reader, w.articles)
    expect(answer?.articleId).toBe(w.otherArticle)
    expect(answer).not.toHaveProperty('followedAt')
  })

  test('looks at the 3 newest of a writer for one not opened', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await follow(w, reader, w.writer)
    const newer = [
      await article(w, w.writer, 'third', { published: true, publishedAt: 30 }),
      await article(w, w.writer, 'fourth', {
        published: true,
        publishedAt: 40,
      }),
    ]
    expect((await followedNew(w, reader, newer))?.articleId).toBe(w.articles[1])
    expect(
      await followedNew(w, reader, [...newer, w.articles[1]!])
    ).toMatchObject({ articleId: newer[1], followedAt: expect.any(Number) })
  })

  test('never an unpublished article', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await follow(w, reader, w.writer)
    await article(w, w.writer, 'draft', { published: false })
    // Published once, then taken back: it keeps its publishedAt.
    await article(w, w.writer, 'taken-back', {
      published: false,
      publishedAt: 99,
    })
    expect((await followedNew(w, reader))?.articleId).toBe(w.articles[1])
    await w.t.run(async (ctx) => {
      for (const id of w.articles) await ctx.db.patch(id, { published: false })
    })
    expect(await followedNew(w, reader)).toBeNull()
  })

  test('only the caller’s follows; signed out is null', async () => {
    const w = await loopWorld(2)
    await follow(w, w.readers[1]!, w.writer)
    expect(await followedNew(w, w.readers[0]!)).toBeNull()
    expect(await w.t.query(api.today.followedNew, {})).toBeNull()
  })

  test('reads only the newest 50 follows', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    // The writer with articles is the oldest follow, past the newest 50.
    await followAll(w, reader, [...(await moreWriters(w, 50)), w.writer])
    expect(await followedNew(w, reader)).toBeNull()
  })

  test('never an article that is not ready for listing', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await follow(w, reader, w.writer)
    await follow(w, reader, w.otherWriter)
    // The writer's newest publication has no real title: that writer gives
    // nothing, and the other writer's article shows.
    await article(w, w.writer, 'untitled', {
      published: true,
      publishedAt: 99,
      title: 'Untitled',
    })
    expect((await followedNew(w, reader))?.articleId).toBe(w.otherArticle)
  })

  test('a desk row that says published never shows an article taken back', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await follow(w, reader, w.writer)
    await follow(w, reader, w.otherWriter)
    const fresh = await article(w, w.writer, 'fresh', {
      published: true,
      publishedAt: 99,
    })
    // Taken back without its desk row: the row still says published.
    await w.t.run((ctx) => ctx.db.patch(fresh, { published: false }))
    expect((await followedNew(w, reader))?.articleId).toBe(w.otherArticle)
  })

  test('a writer without a desk row gives nothing', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await follow(w, reader, w.writer)
    await follow(w, reader, w.otherWriter)
    await w.t.run(async (ctx) => {
      const row = await ctx.db
        .query('deskRows')
        .withIndex('by_article', (q) => q.eq('articleId', w.otherArticle))
        .unique()
      await ctx.db.delete(row!._id)
    })
    // The other writer's article is newer, but only the writer has a row.
    expect((await followedNew(w, reader))?.articleId).toBe(w.articles[1])
  })

  test('reads at most 6 whole articles: past 6 candidates not ready, null', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, 7)
    // The 6 newest candidates have no real title; the 7th is ready.
    for (const [i, writerId] of writers.slice(0, 6).entries())
      await article(w, writerId, `untitled-${i}`, {
        published: true,
        publishedAt: 200 + i,
        title: 'Untitled',
      })
    await article(w, writers[6]!, 'ready', {
      published: true,
      publishedAt: 100,
    })
    await followAll(w, reader, writers)
    expect(await followedNew(w, reader)).toBeNull()
  })

  /** One paragraph as large as the publish size check allows. */
  const largestDoc = () => {
    const limit = 800 * 1024
    const shell = (text: string) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    })
    const text = 'word '.repeat(
      Math.floor((limit - documentJsonBytes(shell(''))) / 5)
    )
    const doc = shell(text)
    expect(isDocumentTooLarge(doc)).toBe(false)
    expect(documentJsonBytes(doc)).toBeGreaterThan(limit - 8)
    return doc
  }

  test('the sixth candidate still answers, after five newer ones that are not ready', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, 6)
    // All six are read whole, at the largest size the publish check allows.
    const content = largestDoc()
    for (const [i, writerId] of writers.slice(0, 5).entries())
      await article(w, writerId, `untitled-${i}`, {
        published: true,
        publishedAt: 200 + i,
        title: 'Untitled',
        content,
      })
    const ready = await article(w, writers[5]!, 'ready', {
      published: true,
      publishedAt: 100,
      content,
    })
    await followAll(w, reader, writers)
    expect((await followedNew(w, reader))?.articleId).toBe(ready)
  })

  test.each([40, 50])(
    '%i followed writers with the largest articles give the newest article',
    async (count) => {
      const w = await loopWorld(1)
      const reader = w.readers[0]!
      const writers = await moreWriters(w, count)
      const content = largestDoc()
      const articles: Id<'articles'>[] = []
      for (const [i, authorId] of writers.entries())
        articles.push(
          await article(w, authorId, `large-${i}`, {
            published: true,
            publishedAt: 100 + i,
            content,
          })
        )
      // Follow order runs against publication order: the newest article is
      // the oldest follow.
      await followAll(w, reader, writers)
      expect((await followedNew(w, reader))?.articleId).toBe(
        articles[count - 1]
      )
    }
  )

  test('50 followed writers with 352 KiB titles give the newest article', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, 50)
    // Articles from before the title limit: the 50 titles are 17 MiB.
    const title = 'T'.repeat(352 * 1024)
    const articles: Id<'articles'>[] = []
    for (const [i, authorId] of writers.entries())
      articles.push(
        await article(w, authorId, `long-${i}`, {
          published: true,
          publishedAt: 100 + i,
          title,
        })
      )
    await followAll(w, reader, writers)
    const answer = await followedNew(w, reader)
    expect(answer?.articleId).toBe(articles[49])
    // The answer is the article's own title, not the row's cut one.
    expect(answer?.title).toBe(title)
  })

  test('Today’s public read is the same with and without follows', async () => {
    const w = await loopWorld(1)
    const args = { at: 1_000_000, exclude: [] }
    const before = await w.t.query(api.today.opening, args)
    expect(before.opening?.articleId).toBe(w.otherArticle)
    await follow(w, w.readers[0]!, w.otherWriter)
    expect(await w.t.query(api.today.opening, args)).toEqual(before)
    expect(await as(w.t, w.readers[0]!).query(api.today.opening, args)).toEqual(
      before
    )
  })
})
