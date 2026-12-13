/// <reference types="vite/client" />
/**
 * Following a writer (`convex/follows.ts`) and Today's "New from …" row
 * (`today.followedNew`): the follow is the reader's own, idempotent, never
 * of oneself and at most FOLLOW_LIMIT; the row shows only a published
 * article the reader has not opened; Today's public read does not change.
 */
import { describe, expect, test } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { FOLLOW_LIMIT } from '../../convex/follows'
import { FOLLOWED_SCAN } from '../../convex/today'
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
) => as(w.t, reader).mutation(api.follows.set, { writerId, on })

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

  test(`at most ${FOLLOW_LIMIT} writers, with a coded refusal at the cap`, async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, FOLLOW_LIMIT)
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
    expect(await followRows(w)).toHaveLength(FOLLOW_LIMIT)
    // Stopping one makes room.
    await follow(w, reader, writers[0]!, false)
    expect(await follow(w, reader, w.writer)).toEqual({ following: true })
  })

  test('at the cap, stopping a follow or repeating one never refuses', async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    const writers = await moreWriters(w, FOLLOW_LIMIT)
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
    expect(await followRows(w)).toHaveLength(FOLLOW_LIMIT)
    expect(await follow(w, reader, writers[1]!)).toEqual({ following: true })
    expect(await follow(w, reader, writers[1]!, false)).toEqual({
      following: false,
    })
    // Only a new follow is refused.
    await follow(w, reader, writers[1]!)
    expect(await errorCode(follow(w, reader, w.writer))).toBe('FOLLOW_LIMIT')
  })

  test('the cap counts only the caller’s own follows', async () => {
    const w = await loopWorld(2)
    const writers = await moreWriters(w, FOLLOW_LIMIT)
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
  const article = (
    w: LoopWorld,
    authorId: Id<'users'>,
    slug: string,
    fields: { published: boolean; publishedAt?: number }
  ) =>
    w.t.run((ctx) =>
      ctx.db.insert('articles', {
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
    )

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
    // A writer's newest article opened: that writer has nothing new.
    expect(
      await followedNew(w, reader, [w.otherArticle, w.articles[1]!])
    ).toBeNull()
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

  test(`reads only the newest ${FOLLOWED_SCAN} follows`, async () => {
    const w = await loopWorld(1)
    const reader = w.readers[0]!
    await w.t.run((ctx) =>
      ctx.db.insert('follows', {
        readerId: reader,
        writerId: w.writer,
        createdAt: 1,
      })
    )
    const writers = await moreWriters(w, FOLLOWED_SCAN)
    await w.t.run(async (ctx) => {
      for (const writerId of writers)
        await ctx.db.insert('follows', {
          readerId: reader,
          writerId,
          createdAt: 2,
        })
    })
    // The writer with articles is the oldest follow, past the newest 50.
    expect(await followedNew(w, reader)).toBeNull()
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
