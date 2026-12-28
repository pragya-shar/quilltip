/// <reference types="vite/client" />
// The step that takes a test account's articles out of the full-text index of
// search, and puts them back.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import { testReader } from '../chain/fixtures/liveCaller'
import { api, internal } from '../../convex/_generated/api'
import { publishDraft } from './publishDraft'

const modules = import.meta.glob('../../convex/**/*.ts')
const content = (words: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }],
})

/** Two writers, each with two published articles and a draft on the lamp. */
async function setup() {
  const t = convexTest(schema, modules)
  const writer = async (username: string) => {
    const id = await t.run((ctx) =>
      ctx.db.insert('users', {
        email: `${username}@example.test`,
        username,
        usernameLower: username,
        name: `Name ${username}`,
        stellarAddress: 'G' + 'A'.repeat(55),
        // The writer proved control of this address on testnet.
        stellarAddressVerifiedAt: 1,
        stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    const me = testReader(t, id)
    const articles: Id<'articles'>[] = []
    for (const title of ['Bread', 'Rivers', 'Draft']) {
      const article = await me.mutation(api.articles.saveDraft, {
        title: `${title} by ${username}`,
        content: content(`The lamp burned for ${username}. Nobody came.`),
        tags: ['stories', `tag-${username}`],
      })
      if (title !== 'Draft') await publishDraft(me, article)
      articles.push(article)
    }
    return { me, articles }
  }
  const kettle = await writer('kettle')
  const noor = await writer('noor')
  const mark = (isTestAccount: boolean) =>
    t.mutation(internal.testAccounts.setTestAccountByHandle, {
      handle: 'kettle',
      isTestAccount,
      apply: true,
    })
  await mark(true)
  return {
    t,
    kettle,
    noor,
    mark,
    step: (args: { handle?: string; inSearch: boolean; apply?: boolean }) =>
      t.mutation(internal.testAccounts.setArticlesInSearch, {
        handle: 'kettle',
        ...args,
      }),
    rows: () => t.run((ctx) => ctx.db.query('articles').collect()),
    /** Whose articles a search for "lamp" opens, one after the other. */
    opened: () =>
      t.run(async (ctx) =>
        (
          await ctx.db
            .query('articles')
            .withSearchIndex('search_listing', (s) =>
              s.search('searchContent', 'lamp').eq('published', true)
            )
            .collect()
        )
          .map((row) => row.authorUsername)
          .sort()
      ),
    /** What a search for "lamp" answers. */
    found: async () =>
      (await t.query(api.search.find, { q: 'lamp' })).articles
        .map((row) => row.title)
        .sort(),
  }
}
const NOOR = ['Bread by noor', 'Rivers by noor']
const KETTLE = ['Bread by kettle', 'Rivers by kettle']

test('a marked account leaves the index of search, and comes back as it was', async () => {
  const { kettle, step, rows, opened, found, mark } = await setup()
  const before = await rows()
  expect(await opened()).toEqual(['kettle', 'kettle', 'noor', 'noor'])
  expect(await found()).toEqual(NOOR)

  // A dry run says what it would do, and does nothing.
  const two = { matched: 1, articles: 2, changed: 2 }
  const none = { matched: 1, articles: 2, changed: 0 }
  expect(await step({ inSearch: false })).toEqual({ ...two, applied: false })
  expect(await rows()).toEqual(before)

  expect(await step({ inSearch: false, apply: true })).toEqual({
    ...two,
    applied: true,
  })
  expect(await opened()).toEqual(['noor', 'noor'])
  // The answer is the same.
  expect(await found()).toEqual(NOOR)
  // Of the marked account's published articles the text is gone, and nothing
  // else of any article changed.
  const out = kettle.articles.slice(0, 2)
  expect(await rows()).toEqual(
    before.map(({ searchContent, ...row }) =>
      out.includes(row._id) ? row : { ...row, searchContent }
    )
  )
  expect(await step({ inSearch: false })).toEqual({ ...none, applied: false })
  expect(await step({ inSearch: false, apply: true })).toEqual({
    ...none,
    applied: true,
  })

  // The way back: the text first, then the mark.
  expect(await step({ inSearch: true })).toEqual({ ...two, applied: false })
  expect(await opened()).toEqual(['noor', 'noor'])
  expect(await step({ inSearch: true, apply: true })).toEqual({
    ...two,
    applied: true,
  })
  expect(await rows()).toEqual(before)
  expect(await step({ inSearch: true })).toEqual({ ...none, applied: false })
  expect(await found()).toEqual(NOOR)
  await mark(false)
  expect(await found()).toEqual([...KETTLE, ...NOOR].sort())
})

test('an account without the mark, or not one exact match, is refused and nothing changes', async () => {
  const { step, rows, mark } = await setup()
  const before = await rows()
  for (const handle of ['noor', 'Kettle', ' kettle', 'kett', ''])
    for (const apply of [false, true])
      await expect(step({ handle, inSearch: false, apply })).rejects.toThrow(
        'nothing changed'
      )
  await mark(false)
  await expect(step({ inSearch: false, apply: true })).rejects.toThrow(
    'not marked as a test account; nothing changed'
  )
  expect(await rows()).toEqual(before)
})

test('if the mark went first, the articles still come back', async () => {
  const { step, found, mark } = await setup()
  await step({ inSearch: false, apply: true })
  await mark(false)
  expect(await found()).toEqual(NOOR)
  expect(await step({ inSearch: true, apply: true })).toMatchObject({
    changed: 2,
  })
  expect(await found()).toEqual([...KETTLE, ...NOOR].sort())
})

test('an article the marked account publishes later is counted again', async () => {
  const { kettle, step, opened } = await setup()
  await step({ inSearch: false, apply: true })
  await publishDraft(kettle.me, kettle.articles[2]!)
  expect(await opened()).toEqual(['kettle', 'noor', 'noor'])
  expect(await step({ inSearch: false })).toEqual({
    matched: 1,
    articles: 3,
    changed: 1,
    applied: false,
  })
})

test('the old rebuild of all search texts leaves marked accounts out', async () => {
  const { t, noor, step, rows, opened } = await setup()
  const before = await rows()
  await step({ inSearch: false, apply: true })
  // One of another writer has lost its text.
  await t.run((ctx) =>
    ctx.db.patch(noor.articles[0]!, { searchContent: undefined })
  )
  expect(await opened()).toEqual(['noor'])
  expect(
    await t.mutation(internal.articles.backfillArticleTagsAndSearchContent, {})
  ).toEqual({ updated: 3 })
  expect(await opened()).toEqual(['noor', 'noor'])
  // The tags of a marked account's articles are left alone too.
  const links = await t.run((ctx) => ctx.db.query('articleTagLinks').collect())
  expect(links.map((link) => link.tag).sort()).toEqual([
    ...Array(4).fill('stories'),
    ...Array(2).fill('tag-kettle'),
    ...Array(2).fill('tag-noor'),
  ])
  await step({ inSearch: true, apply: true })
  expect(await rows()).toEqual(before)
})
