/// <reference types="vite/client" />
/**
 * `counts.mySharedLines`: each of the caller's shared lines that brought
 * tips back, with the caller's own code, the line as the article has it now
 * (null when changed or gone, found as `shares.resolve` finds it), and the
 * article's title, writer and address. Own rows only, from two readers, at
 * most `MAX_SHARED_LINES` rows and `MAX_SHARED_LINE_ARTICLES` articles; no
 * amounts, times or names of those who tipped.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { MAX_SHARED_LINE_ARTICLES, MAX_SHARED_LINES } from '../../convex/counts'
import { CONTENT, doc, modules } from './fixtures'

const LINE = 'The tide decides the rest.'

async function world() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const user = (username: string, name?: string) =>
      ctx.db.insert('users', {
        email: `${username}@example.test`,
        username,
        ...(name ? { name } : {}),
        createdAt: 1,
        updatedAt: 1,
      })
    return {
      writer: await user('writer', 'Wen Writer'),
      sharer: await user('sharer'),
      other: await user('other'),
    }
  })
  const article = (
    slug: string,
    o: { published?: boolean; content?: unknown } = {}
  ) =>
    t.run((ctx) =>
      ctx.db.insert('articles', {
        title: `Title ${slug}`,
        slug,
        content: o.content ?? CONTENT,
        authorId: ids.writer,
        authorUsername: 'writer',
        published: o.published ?? true,
        publishedAt: 1,
        contentVersion: 1,
        createdAt: 1,
        updatedAt: 1,
      } as never)
    )
  /** A personal link of `by` to a line, and its row in the daily copy. */
  const shared = async (
    articleId: Id<'articles'>,
    o: {
      code: string
      passageId?: string
      quote?: string | null
      readers?: number
      by?: Id<'users'>
      link?: boolean
    }
  ) => {
    const passageId = o.passageId ?? `p-${o.code}`
    const by = o.by ?? ids.sharer
    await t.run(async (ctx) => {
      if (o.link !== false)
        await ctx.db.insert('shares', {
          code: o.code,
          kind: 'personal',
          articleId,
          passageId,
          sentenceStart: 1,
          sentenceEnd: 1,
          quote: o.quote === undefined ? LINE : o.quote,
          contentVersion: 1,
          createdBy: by,
          createdAt: 1,
          checkedAt: 1,
        } as never)
      await ctx.db.insert('shareLineSnapshots', {
        sharerId: by,
        articleId,
        passageId,
        readers: o.readers ?? 2,
        day: '2026-11-28',
      })
    })
    return passageId
  }
  const as = (id: Id<'users'>) => testReader(t, id)
  return { t, ids, article, shared, as }
}

describe('counts.mySharedLines', () => {
  test('a row has the code, the current line, the title, the writer and the address', async () => {
    const w = await world()
    const a = await w.article('ferry')
    await w.shared(a, { code: 'abcdefgh', readers: 3 })
    const rows = await w.as(w.ids.sharer).query(api.counts.mySharedLines, {})
    expect(rows).toEqual([
      {
        articleId: a,
        passageId: 'p-abcdefgh',
        readers: 3,
        code: 'abcdefgh',
        line: LINE,
        articleTitle: 'Title ferry',
        writerName: 'Wen Writer',
        href: '/writer/ferry',
      },
    ])
    // No amount, time or person who tipped.
    expect(JSON.stringify(rows)).not.toMatch(
      /cents|dollars|At"|tipper|reader"/i
    )
  })

  test('the line is null when it changed or is gone, and when the row was cleared', async () => {
    const w = await world()
    const a = await w.article('ferry')
    await w.shared(a, {
      code: 'abcdefgj',
      quote: 'A line the writer took out.',
    })
    await w.shared(a, { code: 'abcdefgk', quote: null })
    const rows = await w.as(w.ids.sharer).query(api.counts.mySharedLines, {})
    expect(rows.map((r) => [r.code, r.line])).toEqual(
      expect.arrayContaining([
        ['abcdefgj', null],
        ['abcdefgk', null],
      ])
    )
    expect(rows).toHaveLength(2)
  })

  test('a line found twice is changed: no line', async () => {
    const w = await world()
    const a = await w.article('twice', {
      content: doc(`${LINE} One.`, `Two. ${LINE}`),
    })
    await w.shared(a, { code: 'abcdefgm' })
    const [row] = await w.as(w.ids.sharer).query(api.counts.mySharedLines, {})
    expect(row!.line).toBeNull()
  })

  test('own rows only, from two readers; signed out none', async () => {
    const w = await world()
    const a = await w.article('ferry')
    await w.shared(a, { code: 'abcdefgn', readers: 1 })
    await w.shared(a, { code: 'abcdefgp', by: w.ids.other })
    expect(
      await w.as(w.ids.sharer).query(api.counts.mySharedLines, {})
    ).toEqual([])
    expect(
      (await w.as(w.ids.other).query(api.counts.mySharedLines, {})).map(
        (r) => r.code
      )
    ).toEqual(['abcdefgp'])
    expect(await w.t.query(api.counts.mySharedLines, {})).toEqual([])
  })

  test('an unpublished article and a row with no own link are left out', async () => {
    const w = await world()
    const hidden = await w.article('draft', { published: false })
    const open = await w.article('open')
    await w.shared(hidden, { code: 'abcdefgq' })
    await w.shared(open, { code: 'abcdefgr', link: false })
    await w.shared(open, { code: 'abcdefgs', passageId: 'p-kept' })
    const rows = await w.as(w.ids.sharer).query(api.counts.mySharedLines, {})
    expect(rows.map((r) => r.code)).toEqual(['abcdefgs'])
    expect(JSON.stringify(rows)).not.toContain('draft')
  })

  test(`at most ${MAX_SHARED_LINE_ARTICLES} articles and ${MAX_SHARED_LINES} rows, the most-read first`, async () => {
    const w = await world()
    const articles: Id<'articles'>[] = []
    for (let i = 0; i < MAX_SHARED_LINE_ARTICLES + 3; i++)
      articles.push(await w.article(`a${i}`))
    // One line per article, more readers on the earlier ones.
    for (const [i, a] of articles.entries())
      await w.shared(a, {
        code: `aaaa${String(i).padStart(4, '2')}`.replace(/[01]/g, 'z'),
        passageId: `p-${i}`,
        readers: 100 - i,
      })
    const rows = await w.as(w.ids.sharer).query(api.counts.mySharedLines, {})
    expect(rows).toHaveLength(MAX_SHARED_LINE_ARTICLES)
    expect(rows.map((r) => r.readers)).toEqual(
      articles.slice(0, MAX_SHARED_LINE_ARTICLES).map((_, i) => 100 - i)
    )
    // Many lines of one article: bounded by rows, not articles.
    const w2 = await world()
    const one = await w2.article('one')
    for (let i = 0; i < MAX_SHARED_LINES + 5; i++)
      await w2.shared(one, {
        code: `bbbb${String(i).padStart(4, '2')}`.replace(/[01]/g, 'z'),
        passageId: `p-${String(i).padStart(3, '0')}`,
      })
    expect(
      await w2.as(w2.ids.sharer).query(api.counts.mySharedLines, {})
    ).toHaveLength(MAX_SHARED_LINES)
  })
})
