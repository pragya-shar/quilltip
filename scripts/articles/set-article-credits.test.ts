/// <reference types="vite/client" />
// The step that writes who wrote each text Quilltip put up itself.
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { describe, expect, test } from 'vitest'
import schema from '../../convex/schema'
import { creditOf } from '../../convex/lib/articleCredit'
import { slugifyArticleTitle } from '../../convex/lib/articleSlug'
import {
  LIBRARY_TEXTS,
  SAMPLE_PIECES,
  sourceNameOf,
} from '../../lib/library/texts'

const modules = import.meta.glob('../../convex/**/*.ts')
// By name: the generated list of functions is made at a release.
const setCredits = makeFunctionReference<
  'mutation',
  { apply?: boolean; remove?: boolean },
  {
    matched: number
    changed: number
    applied: boolean
    permanentCopies: number
    pendingCopies: number
  }
>('articleCredits:setCredits')
const ALL = [...LIBRARY_TEXTS, ...SAMPLE_PIECES]

/** Every article of the list under its account, but for `without`, and one
 * that a person wrote at the address of a library text. */
async function site(without?: string) {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const ids = new Map<string, string>()
    const article = async (handle: string, slug: string) => {
      const user =
        (await ctx.db
          .query('users')
          .withIndex('by_username', (q) => q.eq('username', handle))
          .first()) ??
        (await ctx.db.get(
          await ctx.db.insert('users', {
            username: handle,
            createdAt: 1,
            updatedAt: 1,
          })
        ))
      return ctx.db.insert('articles', {
        slug,
        title: slug,
        content: { type: 'doc', content: [] },
        published: true,
        publishedAt: 1,
        authorId: user!._id,
        authorUsername: handle,
        createdAt: 1,
        updatedAt: 1,
      })
    }
    for (const { handle, slug } of ALL)
      if (slug !== without) ids.set(slug, await article(handle, slug))
    ids.set('by-a-person', await article('a_person', LIBRARY_TEXTS[0]!.slug))
    return Object.fromEntries(ids)
  })
  const set = (args: { apply?: boolean; remove?: boolean }) =>
    t.mutation(setCredits, args)
  const rows = () => t.run((ctx) => ctx.db.query('articleCredits').collect())
  return { t, ids, set, rows }
}

// An article gets its address from its title. An address written by hand here
// matched nothing on the site, and the Library's link to it was dead.
test.each(LIBRARY_TEXTS)(
  '$author, $title: at the address its title gives',
  ({ title, slug }) => {
    expect(slug).toBe(slugifyArticleTitle(title))
  }
)

test('the list: 26 texts and 16 pieces, each at an address of its own', () => {
  expect(LIBRARY_TEXTS).toHaveLength(26)
  expect(SAMPLE_PIECES).toHaveLength(16)
  expect(new Set(ALL.map(({ slug }) => slug)).size).toBe(42)
  for (const text of LIBRARY_TEXTS) {
    expect(text.year, text.slug).toBeLessThan(1930)
    expect(new URL(text.sourceUrl).protocol).toBe('https:')
    expect(new URL(text.sourceUrl).hostname).toMatch(
      sourceNameOf(text.sourceUrl) === 'Wikisource'
        ? /^en\.wikisource\.org$/
        : /^www\.gutenberg\.org$/
    )
  }
  // The four that stand here whole.
  expect(
    LIBRARY_TEXTS.filter(({ shortened }) => !shortened)
      .map(({ title }) => title)
      .sort()
  ).toEqual([
    'A Piece of Chalk',
    'Darwin Among the Machines',
    "On Running After One's Hat",
    'The Rhythm of Life',
  ])
})

test('a dry run says what it would write, and writes nothing', async () => {
  const { set, rows } = await site()
  expect(await set({})).toEqual({
    matched: 42,
    changed: 42,
    applied: false,
    permanentCopies: 0,
    pendingCopies: 0,
  })
  expect(await rows()).toEqual([])
})

test('writes one credit for each, once, and takes them off again', async () => {
  const { t, ids, set, rows } = await site()
  const articles = () => t.run((ctx) => ctx.db.query('articles').collect())
  const before = await articles()
  expect(await set({ apply: true })).toEqual({
    matched: 42,
    changed: 42,
    applied: true,
    permanentCopies: 0,
    pendingCopies: 0,
  })
  expect(await rows()).toHaveLength(42)
  const credit = (slug: string) =>
    t.run((ctx) => creditOf(ctx, ids[slug] as never))
  expect(await credit('the-apple')).toEqual({
    kind: 'library',
    author: 'John Burroughs',
    work: 'The Apple',
    book: 'Winter Sunshine',
    year: 1875,
    shortened: true,
    sourceName: 'Project Gutenberg',
    sourceUrl: 'https://www.gutenberg.org/ebooks/4279',
  })
  expect(await credit('twenty-grams')).toEqual({ kind: 'sample' })
  // The same address under a person's account is theirs.
  expect(await credit('by-a-person')).toBeNull()
  // Again: nothing to do, and no second row.
  expect(await set({ apply: true })).toMatchObject({ changed: 0 })
  expect(await rows()).toHaveLength(42)
  expect(await set({ remove: true })).toEqual({
    matched: 42,
    changed: 42,
    applied: false,
    permanentCopies: 0,
    pendingCopies: 0,
  })
  expect(await rows()).toHaveLength(42)
  await set({ remove: true, apply: true })
  expect(await rows()).toEqual([])
  expect(await articles()).toEqual(before)
})

// A text that was taken down keeps its credit when it leaves the list. That one
// row would keep the Library's links alive with no page behind them.
test('closing also takes off the credit of a text that left the list', async () => {
  const { t, ids, set, rows } = await site()
  await set({ apply: true })
  await t.run((ctx) =>
    ctx.db.insert('articleCredits', {
      kind: 'sample',
      articleId: ids['by-a-person'] as never,
    })
  )
  // Opening again leaves it alone: the receipts of its tips name it.
  expect(await set({ apply: true })).toMatchObject({ changed: 0 })
  expect(await rows()).toHaveLength(43)
  expect(await set({ remove: true })).toMatchObject({
    matched: 42,
    changed: 43,
  })
  expect(await rows()).toHaveLength(43)
  await set({ remove: true, apply: true })
  expect(await rows()).toEqual([])
  expect(await set({ remove: true })).toMatchObject({ changed: 0 })
})

test('corrects a credit that says something else, and leaves one row', async () => {
  const { t, ids, set, rows } = await site()
  await set({ apply: true })
  await t.run(async (ctx) => {
    const articleId = ids['the-apple'] as never
    await ctx.db.insert('articleCredits', { kind: 'sample', articleId })
  })
  expect(await set({ apply: true })).toMatchObject({ changed: 1 })
  expect(await rows()).toHaveLength(42)
})

test('refuses the whole list when one address has no article', async () => {
  const { set, rows } = await site('the-apple')
  await expect(set({ apply: true })).rejects.toThrow(/the-apple/)
  expect(await rows()).toEqual([])
})

// A permanent copy names the account, and cannot be changed.
describe('one text with a permanent copy', () => {
  const copied = async () => {
    const all = await site()
    const copy = () =>
      all.t.run((ctx) =>
        ctx.db.patch(all.ids['the-apple'] as never, { arweaveTxId: 'a-copy' })
      )
    return { ...all, copy }
  }

  test('is counted in a dry run', async () => {
    const { set, copy } = await copied()
    await copy()
    expect(await set({})).toMatchObject({ matched: 42, permanentCopies: 1 })
  })

  test('stops the whole list', async () => {
    const { set, rows, copy } = await copied()
    await copy()
    await expect(set({ apply: true })).rejects.toThrow(/1 of them/)
    expect(await rows()).toEqual([])
  })

  test('does not stop the credits from coming off', async () => {
    const { set, rows, copy } = await copied()
    await set({ apply: true })
    await copy()
    await set({ remove: true, apply: true })
    expect(await rows()).toEqual([])
  })
})

// The upload runs on its own and may send at any moment until it has ended.
describe('one text whose permanent copy is on its way', () => {
  const onItsWay = async () => {
    const all = await site()
    const upload = (state: { arweaveStatus: string; arweaveTxId?: string }) =>
      all.t.run((ctx) => ctx.db.patch(all.ids['the-apple'] as never, state))
    await upload({ arweaveStatus: 'pending' })
    return { ...all, upload }
  }

  test('has a number of its own in a dry run', async () => {
    const { set } = await onItsWay()
    expect(await set({})).toMatchObject({
      matched: 42,
      permanentCopies: 0,
      pendingCopies: 1,
    })
  })

  test('stops the whole list until the upload has failed', async () => {
    const { set, rows, upload } = await onItsWay()
    await expect(set({ apply: true })).rejects.toThrow(/1 of them .*on its way/)
    expect(await rows()).toEqual([])
    await upload({ arweaveStatus: 'failed' })
    expect(await set({ apply: true })).toMatchObject({
      changed: 42,
      pendingCopies: 0,
    })
    expect(await rows()).toHaveLength(42)
  })

  test('stops it for good when the upload lands', async () => {
    const { set, rows, upload } = await onItsWay()
    await upload({ arweaveStatus: 'uploaded', arweaveTxId: 'a-copy' })
    await expect(set({ apply: true })).rejects.toThrow(/1 of them/)
    expect(await set({})).toMatchObject({
      permanentCopies: 1,
      pendingCopies: 0,
    })
    expect(await rows()).toEqual([])
  })

  test('does not stop the credits from coming off', async () => {
    const { set, rows, upload } = await onItsWay()
    await upload({ arweaveStatus: 'failed' })
    await set({ apply: true })
    await upload({ arweaveStatus: 'pending' })
    await set({ remove: true, apply: true })
    expect(await rows()).toEqual([])
  })
})
