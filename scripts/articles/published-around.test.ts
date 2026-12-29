/// <reference types="vite/client" />
// Read next walks past the test accounts' articles without loading them. What
// it answers must be what it answered when it loaded every one of them.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { isArticleListingReady } from '../../convex/lib/articleListingReady'
import { syncReadingRoomArticle } from '../../convex/lib/readingRoomIndex'
import {
  loadTestAccountIds,
  placesOf,
  publishedAround,
} from '../../convex/lib/testAccounts'
import { extractTextFromTiptapJson } from '../../convex/lib/tiptapContent'

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type Backend = ReturnType<typeof newTest>

/** The same numbers for the same seed, from 0 up to 1. */
function dice(seed: number) {
  let state = seed
  const roll = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    chance: (p: number) => roll() < p,
    below: (n: number) => Math.floor(roll() * n),
    one: <T>(from: readonly T[]): T => from[Math.floor(roll() * from.length)]!,
  }
}

const writer = (
  ctx: MutationCtx,
  username: string,
  isTestAccount: boolean | undefined
) =>
  ctx.db.insert('users', {
    username,
    ...(isTestAccount === undefined ? {} : { isTestAccount }),
    createdAt: 1,
    updatedAt: 1,
  })

async function publish(
  ctx: MutationCtx,
  authorId: Id<'users'>,
  slug: string,
  over: Partial<Doc<'articles'>> = {}
) {
  const id = await ctx.db.insert('articles', {
    slug,
    title: `Title ${slug}`,
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: `Opening ${slug}. And more.` }],
        },
      ],
    },
    published: true,
    publishedAt: 1,
    authorId,
    authorUsername: 'copy',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  })
  await syncReadingRoomArticle(ctx, id, await ctx.db.get(id))
  return id
}

/**
 * Writers and articles of every kind the lists meet: test accounts, accounts
 * without a name or gone, drafts, texts that are not ready for a list, no
 * address, no publish time, and few different publish times, so many are equal.
 */
async function catalogue(t: Backend, seed: number, size: number) {
  const { chance, below, one } = dice(seed)
  const marked = one([0.2, 0.5, 0.9])
  return t.run(async (ctx) => {
    const writers: Id<'users'>[] = []
    for (let i = 0; i < 8; i++)
      writers.push(
        await writer(
          ctx,
          chance(0.12) ? one(['', ' ']) : `writer${i}`,
          chance(marked) ? true : one([false, undefined])
        )
      )
    const gone = await writer(ctx, 'gone', undefined)
    const times = one([2, 6, 40])
    const ids: Id<'articles'>[] = []
    for (let i = 0; i < size; i++)
      ids.push(
        await publish(ctx, chance(0.05) ? gone : one(writers), `a${i}`, {
          ...(chance(0.12) ? { slug: ' ' } : {}),
          ...(chance(0.1) ? { title: one(['Untitled', ' ']) } : {}),
          ...(chance(0.1) ? { published: false } : {}),
          publishedAt: chance(0.04) ? undefined : 1000 + below(times),
        })
      )
    await ctx.db.delete(gone)
    return ids
  })
}

/** Read next as it was while it loaded every article it passed over. */
async function loadingAll(ctx: QueryCtx, articleId: Id<'articles'>) {
  const next = []
  const authors = new Map<Id<'users'>, Doc<'users'> | null>()
  let scanned = 0
  let passed = 0
  const candidates = ctx.db
    .query('articles')
    .withIndex('by_published_date', (q) => q.eq('published', true))
    .order('desc')
  for await (const article of candidates) {
    if (++scanned > 50) break
    if (article._id === articleId || !isArticleListingReady(article)) continue
    if (!authors.has(article.authorId))
      authors.set(article.authorId, await ctx.db.get(article.authorId))
    const author = authors.get(article.authorId)
    if (author?.isTestAccount) {
      if (++passed > 200) break
      scanned--
      continue
    }
    if (!author?.username.trim() || !article.slug.trim()) continue
    const text = extractTextFromTiptapJson(article.content)
      .replace(/\s+/g, ' ')
      .trim()
    next.push({
      id: article._id,
      title: article.title,
      slug: article.slug,
      username: author.username,
      opening: text.match(/^[^.!?]+[.!?]/)![0],
    })
    if (next.length === 2) break
  }
  return next
}

/** The small rows as they are after a fault: one of each kind. */
const FAULTS = {
  'every small row in place': async () => {},
  'small rows missing': async (ctx: MutationCtx) => {
    const rows = await ctx.db.query('readingRoomArticles').collect()
    for (const [i, { _id }] of rows.entries())
      if (i % 2) await ctx.db.delete(_id)
  },
  'no small rows': async (ctx: MutationCtx) => {
    for (const row of await ctx.db.query('readingRoomArticles').collect())
      await ctx.db.delete(row._id)
  },
  'small rows there twice': async (ctx: MutationCtx) => {
    for (const { _id, _creationTime, ...row } of await ctx.db
      .query('readingRoomArticles')
      .collect())
      await ctx.db.insert('readingRoomArticles', row)
  },
  'small rows of another time': async (ctx: MutationCtx) => {
    const rows = await ctx.db.query('readingRoomArticles').collect()
    for (const [i, { _id, publishedAt }] of rows.entries())
      if (i % 2)
        await ctx.db.patch(_id, {
          publishedAt: i % 4 === 1 ? (publishedAt ?? 1000) + 1 : undefined,
        })
  },
  'small rows of articles taken down or gone since': async (
    ctx: MutationCtx
  ) => {
    const rows = await ctx.db.query('readingRoomArticles').collect()
    for (const [i, { articleId }] of rows.entries())
      if (i % 3 === 1) await ctx.db.patch(articleId, { published: false })
      else if (i % 3 === 2 && i % 2) await ctx.db.delete(articleId)
  },
} satisfies Record<string, (ctx: MutationCtx) => Promise<void>>

test.each(Object.entries(FAULTS))(
  'Read next answers as it did when it loaded every article: %s',
  async (_, fault) => {
    let answers = 0
    for (let seed = 1; seed <= 40; seed++) {
      const t = newTest()
      const ids = await catalogue(t, seed, 4 + (seed % 5) * 9)
      await t.run(fault)
      const { below } = dice(seed + 1000)
      for (let i = 0; i < 4; i++) {
        const articleId = ids[below(ids.length)]!
        const before = await t.run((ctx) => loadingAll(ctx, articleId))
        expect(
          await t.query(api.articles.getReadNextArticles, { articleId }),
          `catalogue ${seed}`
        ).toEqual(before)
        answers += before.length
      }
    }
    // Not a comparison of empty lists.
    expect(answers).toBeGreaterThan(100)
  }
)

test.each(Object.entries(FAULTS))(
  'The walk between the places gives every article of the others, in order: %s',
  async (_, fault) => {
    for (let seed = 1; seed <= 40; seed++) {
      const t = newTest()
      await catalogue(t, seed, 4 + (seed % 5) * 9)
      await t.run(fault)
      const { below, chance } = dice(seed + 2000)
      const spans = [
        {},
        { before: 1000 + below(8) },
        { before: 1000 + below(8), inclusive: true },
        {
          from: 1000 + below(4),
          before: 1002 + below(8),
          inclusive: chance(0.5),
        },
      ]
      await t.run(async (ctx) => {
        const hidden = await loadTestAccountIds(ctx)
        const places = await placesOf(ctx, hidden)
        for (const span of spans) {
          const { from, before, inclusive } = span as {
            from?: number
            before?: number
            inclusive?: boolean
          }
          const all = await ctx.db
            .query('articles')
            .withIndex('by_published_date', (q) => {
              const published = q.eq('published', true)
              const lower =
                from === undefined
                  ? published
                  : published.gte('publishedAt', from)
              if (before === undefined) return lower
              return inclusive
                ? lower.lte('publishedAt', before)
                : lower.lt('publishedAt', before)
            })
            .order('desc')
            .collect()
          const shown = all.filter(({ authorId }) => !hidden.has(authorId))
          const walked: Doc<'articles'>[] = []
          for await (const article of publishedAround(ctx, places, span))
            walked.push(article)
          expect(
            walked
              .filter(({ authorId }) => !hidden.has(authorId))
              .map(({ slug, _id }) => [slug, _id]),
            `catalogue ${seed}, ${JSON.stringify(span)}`
          ).toEqual(shown.map(({ slug, _id }) => [slug, _id]))
          // None that stands at a place, and each once, whatever the rows say.
          for (const { _creationTime, publishedAt } of walked)
            expect(places).not.toContainEqual(
              expect.objectContaining({ publishedAt, createdAt: _creationTime })
            )
          expect(new Set(walked.map(({ _id }) => _id)).size).toBe(walked.length)
        }
      })
    }
  }
)

/** `count` articles, newest first, spread over `writers` in turn. */
async function shelf(
  ctx: MutationCtx,
  writers: Id<'users'>[],
  count: number,
  newest: number
) {
  const ids = []
  for (let i = 0; i < count; i++)
    ids.push(
      await publish(ctx, writers[i % writers.length]!, `s${newest}-${i}`, {
        publishedAt: newest - i,
      })
    )
  return ids
}

/** One call's answer, and what it loaded. */
const readNext = (t: Backend, articleId: Id<'articles'>) =>
  t.query(async (ctx) => {
    const next = await ctx.runQuery(api.articles.getReadNextArticles, {
      articleId,
    })
    const { documentsRead, bytesRead, databaseQueries } =
      await ctx.meta.getTransactionMetrics()
    return {
      slugs: next.map(({ slug }) => slug),
      documents: documentsRead.used,
      bytes: bytesRead.used,
      queries: databaseQueries.used,
    }
  })

test("Read next loads no test account's article but the one being read", async () => {
  const t = newTest()
  const { marked, others } = await t.run(async (ctx) => {
    const testers = []
    for (let i = 0; i < 14; i++) testers.push(await writer(ctx, `t${i}`, true))
    const writers = [
      await writer(ctx, 'noor', undefined),
      await writer(ctx, 'mira', undefined),
    ]
    return {
      marked: await shelf(ctx, testers, 42, 9000),
      others: await shelf(ctx, writers, 2, 100),
    }
  })
  // 14 accounts, their 42 small rows, 2 articles and their 2 writers.
  const small = 14 + 42 + 2 + 2
  expect(await readNext(t, marked[7]!)).toMatchObject({
    slugs: ['s100-0', 's100-1'],
    documents: small + 1,
  })
  expect(await readNext(t, others[0]!)).toMatchObject({
    slugs: ['s100-1'],
    // The writer of the article being read is not asked for.
    documents: small - 1,
  })
})

test('with no test account, Read next loads what it always did', async () => {
  const t = newTest()
  const ids = await t.run(async (ctx) =>
    shelf(ctx, [await writer(ctx, 'noor', undefined)], 30, 100)
  )
  const before = await t.query(async (ctx) => {
    await loadingAll(ctx, ids[0]!)
    return ctx.meta.getTransactionMetrics()
  })
  const now = await readNext(t, ids[0]!)
  expect(now.slugs).toEqual(['s100-1', 's100-2'])
  expect(now.documents).toBe(4)
  expect(now.documents).toBe(before.documentsRead.used)
  expect(now.bytes).toBe(before.bytesRead.used)
})

test('with 4,000 articles of test accounts the walk ends, and keeps inside the limits of one call', async () => {
  const t = newTest()
  await t.run(async (ctx) => {
    const testers = []
    for (let i = 0; i < 14; i++) testers.push(await writer(ctx, `t${i}`, true))
    for (let i = 0; i < 4000; i++) {
      const authorId = testers[i % 14]!
      const publishedAt = 9000 - i
      const articleId = await ctx.db.insert('articles', {
        slug: `t-${i}`,
        title: `Title ${i}`,
        content: { type: 'doc', content: [] },
        excerpt: 'Of the lamp.',
        published: true,
        publishedAt,
        authorId,
        authorUsername: 'copy',
        createdAt: 1,
        updatedAt: 1,
      })
      await ctx.db.insert('readingRoomArticles', {
        articleId,
        authorId,
        authorUsername: 'copy',
        title: `Title ${i}`,
        grams: '',
        publishedAt,
        createdAt: (await ctx.db.get(articleId))!._creationTime,
      })
    }
  })
  const [own] = await t.run(async (ctx) =>
    shelf(ctx, [await writer(ctx, 'noor', undefined)], 1, 100)
  )
  const { slugs, documents, queries } = await readNext(t, own!)
  expect(slugs).toEqual([])
  expect(documents).toBeLessThan(1000)
  expect(queries).toBeLessThan(1000)
  // The whole walk, as a list that needs every article would take it.
  const walked = await t.query(async (ctx) => {
    const places = await placesOf(ctx, await loadTestAccountIds(ctx))
    let articles = 0
    for await (const { slug } of publishedAround(ctx, places))
      if (!slug.startsWith('t-')) articles++
    const { databaseQueries } = await ctx.meta.getTransactionMetrics()
    return { places: places.length, articles, queries: databaseQueries.used }
  })
  expect(walked).toMatchObject({ places: 200, articles: 1 })
  expect(walked.queries).toBeLessThan(1000)
  // The stand-in database looks through every row for each question, so this
  // case takes seconds of its own. What the walk costs is counted above.
}, 30_000)

test.each([1, 2, 5])(
  'with %i listed and 42 test articles, a shared read preserves both links and skips hidden texts',
  async (count) => {
    const t = newTest()
    const { shown, hidden } = await t.run(async (ctx) => {
      const testers = []
      for (let i = 0; i < 15; i++)
        testers.push(await writer(ctx, 'test' + i, true))
      const hidden = await shelf(ctx, testers, 42, 9000)
      const shown = await shelf(
        ctx,
        [await writer(ctx, 'noor', false)],
        count,
        100
      )
      for (const id of [...shown, ...hidden]) {
        const article = (await ctx.db.get(id))!
        await ctx.db.patch(id, {
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Opening ' + article.slug + '. ' + 'x'.repeat(9000),
                  },
                ],
              },
            ],
          },
          writerNotes: 'Private outline',
        })
      }
      return { shown, hidden }
    })
    const shared = await t.query(async (ctx) => {
      const items = await ctx.runQuery(api.articles.getReadNextArticles, {})
      const metrics = await ctx.meta.getTransactionMetrics()
      return {
        items,
        bytes: metrics.bytesRead.used,
        documents: metrics.documentsRead.used,
      }
    })
    expect(shared.items.map((r) => r.id)).toEqual(shown.slice(0, 3))
    expect(JSON.stringify(shared.items)).not.toContain('Private outline')
    let separate = 0
    const ids = [...shown, hidden[0]!, hidden[27]!]
    for (const articleId of ids) {
      const previous = await t.query(api.articles.getReadNextArticles, {
        articleId,
      })
      const visible = shared.items
        .filter((row) => row.id !== articleId)
        .slice(0, 2)
      expect(visible).toEqual(previous)
      separate += (await readNext(t, articleId)).bytes
    }
    console.info('Read next', {
      count,
      visits: ids.length,
      separate,
      shared: shared.bytes,
      sparse: ids.length * shared.bytes,
    })
    expect(shared.bytes).toBeLessThan(separate)
  }
)

test('the shared list follows current public status, account flags and the author’s latest handle', async () => {
  const t = newTest()
  const { by, ids } = await t.run(async (ctx) => {
    const by = await writer(ctx, 'mira', false)
    return { by, ids: await shelf(ctx, [by], 4, 100) }
  })
  const ask = () => t.query(api.articles.getReadNextArticles, {})
  expect((await ask()).map((row) => row.id)).toEqual(ids.slice(0, 3))
  await t.run(async (ctx) => {
    await ctx.db.patch(ids[0]!, { published: false })
    await ctx.db.patch(by, { username: 'mira-new' })
  })
  const changed = await ask()
  expect(changed.map((row) => row.id)).toEqual(ids.slice(1))
  expect(changed.every((row) => row.username === 'mira-new')).toBe(true)
  await t.run((ctx) => ctx.db.patch(by, { isTestAccount: true }))
  expect(await ask()).toEqual([])
})
