/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`, scripts/articles/convex.config.mts).
// Which article opens Today: tips on in the current epoch, the words after
// the opening, the read past its first page, and what the reader finished.
import { convexTest } from 'convex-test'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import shared from '../../contracts/shared/test-vectors.json'
import { seedAddress } from '../chain/fixtures'
import {
  MIN_WORDS_AFTER_OPENING,
  openingOf,
} from '../../convex/lib/todayOpening'

const modules = import.meta.glob('../../convex/**/*.ts')
const EPOCH = 'testnet-today'
const NOW = 1000 * 24 * 60 * 60 * 1000 + 7 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

beforeEach(() => {
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  vi.stubEnv('NETWORK_PASSPHRASE', shared.network.passphrase)
  vi.stubEnv('CHAIN_EPOCH', EPOCH)
  vi.stubEnv('TAB_CONTRACT_ID', shared.tab_contract)
})

let next = 0
const addressOf = new Map<string, string>()
const address = (username: string) => {
  if (!addressOf.has(username))
    addressOf.set(username, seedAddress(60 + next++))
  return addressOf.get(username)!
}

const words = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) =>
    i === n - 1 ? `${tag}${i}.` : `${tag}${i}`
  ).join(' ')
const para = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})
/** Three 29-word paragraphs (the opening shows all 87), then `rest`. */
const doc = (rest: number[], tag: string) => ({
  type: 'doc',
  content: [29, 29, 29, ...rest].map((n, i) => para(words(n, `${tag}p${i}w`))),
})

async function writer(ctx: MutationCtx, username: string) {
  return ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    stellarAddress: address(username),
    stellarAddressVerifiedAt: 1,
    stellarAddressVerifiedNetwork: shared.network.passphrase,
    createdAt: 1,
    updatedAt: 1,
  })
}

async function chainRow(
  ctx: MutationCtx,
  articleId: Id<'articles'>,
  authorAddress: string,
  over: {
    chainEpoch?: string
    status?: 'PREPARED' | 'SUBMITTED' | 'REGISTERED' | 'FAILED'
  } = {}
) {
  return ctx.db.insert('chainArticles', {
    network: 'TESTNET',
    chainEpoch: over.chainEpoch ?? EPOCH,
    articleId,
    articleKey: articleId.padEnd(64, '0').slice(0, 64),
    authorAddress,
    contentHash: 'ab'.repeat(32),
    contentVersion: 1,
    splits: [],
    totals: {},
    status: over.status ?? 'REGISTERED',
    updatedAt: 1,
  })
}

async function piece(
  ctx: MutationCtx,
  username: string,
  slug: string,
  publishedAt: number,
  content: unknown,
  authorId?: Id<'users'>
) {
  const id = authorId ?? (await writer(ctx, username))
  const articleId = await ctx.db.insert('articles', {
    slug,
    title: `Title ${slug}`,
    content: content as never,
    published: true,
    publishedAt,
    authorId: id,
    authorUsername: username,
    createdAt: 1,
    updatedAt: 1,
  })
  return { articleId, authorId: id }
}

test('exactly MIN_WORDS_AFTER_OPENING words after the opening qualifies ("at least")', async () => {
  const exact = doc([100, 100], 'x')
  const o = openingOf(exact)!
  expect(o.totalWords - o.shownWords).toBe(MIN_WORDS_AFTER_OPENING)
  const t = convexTest(schema, modules)
  const { long } = await t.run(async (ctx) => {
    // Newest: tips off, long. Older: tips on, exactly 200 words after.
    await piece(ctx, 'newest', 'newest', NOW - 1 * 24 * HOUR, doc([300], 'n'))
    const long = await piece(ctx, 'exact', 'exact', NOW - 2 * 24 * HOUR, exact)
    await chainRow(ctx, long.articleId, address('exact'))
    return { long: long.articleId }
  })
  const result = await t.query(api.today.opening, { at: NOW })
  expect(result.opening!.articleId).toBe(long)
})

test('a registration in another chain epoch, or not yet REGISTERED, does not turn tips on', async () => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const a = await piece(
      ctx,
      'old',
      'old',
      NOW - 1 * 24 * HOUR,
      doc([300], 'a')
    )
    await chainRow(ctx, a.articleId, address('old'), {
      chainEpoch: 'an-old-epoch',
    })
    const b = await piece(
      ctx,
      'sub',
      'sub',
      NOW - 2 * 24 * HOUR,
      doc([300], 'b')
    )
    await chainRow(ctx, b.articleId, address('sub'), { status: 'SUBMITTED' })
    const c = await piece(ctx, 'ok', 'ok', NOW - 3 * 24 * HOUR, doc([300], 'c'))
    await chainRow(ctx, c.articleId, address('ok'))
    return [a.articleId, b.articleId, c.articleId]
  })
  for (let hour = 0; hour < 8; hour++) {
    const result = await t.query(api.today.opening, { at: NOW + hour * HOUR })
    expect(result.opening!.articleId).toBe(ids[2])
  }
})

test('tips turning off after the choice: the next uncached read opens another article', async () => {
  const t = convexTest(schema, modules)
  const { on, off, row } = await t.run(async (ctx) => {
    const off = await piece(
      ctx,
      'w-off',
      'off',
      NOW - 1 * 24 * HOUR,
      doc([300], 'f')
    )
    const on = await piece(
      ctx,
      'w-on',
      'on',
      NOW - 2 * 24 * HOUR,
      doc([300], 'o')
    )
    const row = await chainRow(ctx, on.articleId, address('w-on'))
    return { on: on.articleId, off: off.articleId, row }
  })
  const before = await t.query(api.today.opening, { at: NOW })
  expect(before.opening!.articleId).toBe(on)
  // The answer carries no tip state at all.
  expect(
    Object.keys(before.opening!).filter((k) => /tip|pay|amount/i.test(k))
  ).toEqual([])
  await t.run(async (ctx) => ctx.db.patch(row, { status: 'FAILED' }))
  const after = await t.query(api.today.opening, { at: NOW })
  expect(after.opening!.articleId).toBe(off)
})

test('a tippable article past the first page of candidates still opens Today', async () => {
  const t = convexTest(schema, modules)
  const { tippable, newest } = await t.run(async (ctx) => {
    let newest: Id<'articles'> | null = null
    // 13 writers with tips off, 4 recent articles each: 52 articles, more
    // than one page of 50.
    for (let w = 0; w < 13; w++) {
      const authorId = await writer(ctx, `off${w}`)
      for (let k = 0; k < 4; k++) {
        const { articleId } = await piece(
          ctx,
          `off${w}`,
          `off${w}-${k}`,
          NOW - 24 * HOUR - (w * 4 + k),
          doc([300], `o${w}${k}`),
          authorId
        )
        if (w === 0 && k === 0) newest = articleId
      }
    }
    const t1 = await piece(
      ctx,
      'on',
      'on',
      NOW - 3 * 24 * HOUR,
      doc([300], 'T')
    )
    await chainRow(ctx, t1.articleId, address('on'))
    return { tippable: t1.articleId, newest: newest! }
  })
  const opened = new Set<string>()
  for (let hour = 0; hour < 24; hour++)
    opened.add(
      (await t.query(api.today.opening, { at: NOW + hour * HOUR })).opening!
        .articleId
    )
  // The read goes on past the 52 recent articles with tips off until it
  // finds the one a reader can tip, and that one opens every hour.
  expect([...opened]).toEqual([tippable])
  expect(opened.has(newest)).toBe(false)
})

test('with none tippable, the newest article the reader has not finished opens', async () => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const out: Id<'articles'>[] = []
    for (let i = 0; i < 3; i++)
      out.push(
        (
          await piece(
            ctx,
            `n${i}`,
            `n${i}`,
            NOW - (i + 1) * 24 * HOUR,
            doc([300], `n${i}`)
          )
        ).articleId
      )
    return out
  })
  const result = await t.query(api.today.opening, {
    at: NOW,
    exclude: [ids[0]!],
  })
  expect(result.opening!.articleId).toBe(ids[1])
})

test('a finished article does not open while an unfinished one exists, even with its tips on', async () => {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    // Newest: tips on, finished. Then two unfinished with tips off.
    const done = await piece(
      ctx,
      'd',
      'done',
      NOW - 1 * 24 * HOUR,
      doc([300], 'd')
    )
    await chainRow(ctx, done.articleId, address('d'))
    const a = await piece(ctx, 'a', 'a', NOW - 2 * 24 * HOUR, doc([300], 'a'))
    const b = await piece(ctx, 'b', 'b', NOW - 3 * 24 * HOUR, doc([300], 'b'))
    return { done: done.articleId, a: a.articleId, b: b.articleId }
  })
  const result = await t.query(api.today.opening, {
    at: NOW,
    exclude: [ids.done],
  })
  // The newest unfinished article opens; the finished one is not listed.
  expect(result.opening!.articleId).toBe(ids.a)
  expect(result.more.map((m) => m.articleId)).not.toContain(ids.done)
  // With every candidate finished, the one with tips on opens.
  const all = await t.query(api.today.opening, {
    at: NOW,
    exclude: [ids.done, ids.a, ids.b],
  })
  expect(all.opening!.articleId).toBe(ids.done)
})
