/// <reference types="vite/client" />
// The Quilltip Library is open only while its texts are credited: every place
// that speaks of it, over the real queries and the real step that writes the
// credits. Before that step each text names its account as the writer and as
// who is paid, so a page that promised anything else would be wrong.
import { convexTest } from 'convex-test'
import type { FunctionReference } from 'convex/server'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, test, vi } from 'vitest'

const backend = vi.hoisted(() => ({
  ask: null as unknown as (fn: unknown, args: unknown) => Promise<unknown>,
}))
vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: () => {}, push: () => {}, prefetch: () => {} }),
  usePathname: () => '/library',
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('convex/nextjs', () => ({
  fetchQuery: (fn: unknown, args: unknown) => backend.ask(fn, args),
}))
vi.mock('../../lib/seo/publicQuery', async (original) => ({
  ...(await original<typeof import('../../lib/seo/publicQuery')>()),
  publicQuery: (_limit: number, fn: unknown, args: unknown) =>
    backend.ask(fn, args),
}))
vi.mock('../../components/texts/texts.css', () => ({}))
// The reader's own rows read the server; this file asks about the page's rows.
vi.mock('../../components/today/ResumeRows', () => ({ ResumeRows: () => null }))

import LibraryPage, {
  generateMetadata,
} from '../../app/(app)/(public)/library/page'
import sitemap from '../../app/sitemap'
import { readSearch } from '../../components/search/data'
import { SearchResults } from '../../components/search/SearchResults'
import { readToday } from '../../components/today/data'
import { TodayView } from '../../components/today/TodayView'
import { internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import { LIBRARY_TEXTS, SAMPLE_PIECES } from '../../lib/library/texts'

const modules = import.meta.glob('../../convex/**/*.ts')
const ALL: readonly { handle: string; slug: string; title?: string }[] = [
  ...LIBRARY_TEXTS,
  ...SAMPLE_PIECES,
]
/** In the Library, and what its account is called. */
const TEXT = LIBRARY_TEXTS.find(({ slug }) => slug === 'the-royal-exchange')!
const ACCOUNT = `Account ${TEXT.handle}`

/** Every text at its address, then the newest: one that a person wrote. */
async function site() {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const accounts = new Map<string, Id<'users'>>()
    const account = (username: string) =>
      ctx.db.insert('users', {
        username,
        name: `Account ${username}`,
        createdAt: 1,
        updatedAt: 1,
      })
    const put = async (handle: string, slug: string, title: string) => {
      if (!accounts.has(handle)) accounts.set(handle, await account(handle))
      const paragraph = (text: string) => ({
        type: 'paragraph',
        content: [{ type: 'text', text }],
      })
      await ctx.db.insert('articles', {
        slug,
        title,
        content: {
          type: 'doc',
          content: [
            paragraph(`${title} came on every evening.`),
            paragraph('A second paragraph.'),
          ],
        },
        searchContent: `${title} evening`,
        published: true,
        publishedAt: accounts.size,
        authorId: accounts.get(handle)!,
        authorUsername: handle,
        createdAt: 1,
        updatedAt: 1,
      })
    }
    for (const text of ALL)
      await put(text.handle, text.slug, text.title ?? `Sample ${text.slug}`)
    await put('a_person', 'my-own-exchange', 'My own royal exchange')
    // Search has read everything: what it does not find is not here.
    await ctx.db.insert('readingRoomIndexState', {
      version: 1,
      cursor: null,
      complete: true,
    })
  })
  return t
}

let t: Awaited<ReturnType<typeof site>>
beforeEach(async () => {
  t = await site()
  backend.ask = (fn, args) => t.query(fn as FunctionReference<'query'>, args!)
})

const credits = (remove = false) =>
  t.mutation(internal.articleCredits.setCredits, { apply: true, remove })
/** Marks the accounts the texts stand under, as the operator does after. */
const mark = () =>
  t.run(async (ctx) => {
    for (const user of await ctx.db.query('users').collect())
      if (user.username !== 'a_person')
        await ctx.db.patch(user._id, { isTestAccount: true })
  })

const count = (html: string, part: string) => html.split(part).length - 1
async function search(q: string) {
  const data = await readSearch(q)
  if (data.status !== 'ready') throw new Error(data.status)
  return renderToStaticMarkup(createElement(SearchResults, data))
}
const today = async () =>
  renderToStaticMarkup(
    createElement(TodayView, { data: await readToday(1_800_000_000_000, []) })
  )
const page = async () => {
  try {
    return renderToStaticMarkup(await LibraryPage())
  } catch (error) {
    return (error as Error).message
  }
}
const listed = async () =>
  (await sitemap()).map(({ url }) => new URL(url).pathname)

const textHref = `href="/${TEXT.handle}/${TEXT.slug}"`

/** No place says a word of a Library. */
async function expectClosed() {
  expect(await today()).not.toContain('Library')
  expect(await page()).toBe('not found')
  expect(await generateMetadata()).toEqual({
    title: { absolute: 'Page not found · Quilltip' },
    robots: { index: false },
  })
  for (const q of ['royal exchange', 'addison', 'no such words'])
    expect(await search(q), q).not.toContain('Library')
  expect(await listed()).not.toContain('/library')
}

/** Every place leads to it, and search names each text once, by its author. */
async function expectOpen() {
  expect(count(await today(), 'href="/library"')).toBe(1)
  const html = await page()
  expect(html).toContain('Tips here go to Quilltip, not to the authors.')
  expect(count(html, 'Read more: ')).toBe(LIBRARY_TEXTS.length)
  expect((await generateMetadata()).title).toBe('Quilltip Library')
  expect(await listed()).toContain('/library')
  expect(await search('no such words')).toContain('href="/library"')

  const found = await search('royal exchange')
  expect(count(found, textHref)).toBe(1)
  expect(found.indexOf('From the Quilltip Library')).toBeLessThan(
    found.indexOf(textHref)
  )
  expect(found).toContain('Joseph Addison')
  expect(found).not.toContain(ACCOUNT)
  // What a person wrote is still an article, also after 42 other matches.
  for (const q of ['royal exchange', 'evening'])
    expect(await search(q), q).toContain('href="/a_person/my-own-exchange"')
  // A sample is nobody's article, and not one of the Library's texts.
  for (const { slug } of SAMPLE_PIECES)
    expect(await search(`Sample ${slug}`), slug).not.toContain(`/${slug}"`)
}

test('before the credits are written, nothing speaks of a Library', async () => {
  await expectClosed()
  // The text is found as on any other day: once, under its account.
  const found = await search('royal exchange')
  expect(count(found, textHref)).toBe(1)
  expect(found).toContain(ACCOUNT)
  // A dry run writes nothing, and opens nothing.
  await t.mutation(internal.articleCredits.setCredits, {})
  await expectClosed()
})

test('once they are written it is open, also before its accounts are marked', async () => {
  await credits()
  await expectOpen()
  await mark()
  await expectOpen()
})

test('once its accounts are marked, Today has one article and leads on to the Library', async () => {
  const says = async () => {
    const html = await today()
    return {
      library: html.includes('href="/library"'),
      last: html.indexOf('You are up to date.') < html.indexOf('/library'),
      moreToRead: html.includes('More to read'),
      promise: html.includes('New writing arrives through the day.'),
    }
  }
  const before = await says()
  expect(before).toMatchObject({ library: false, promise: true })
  await credits()
  expect(await says()).toEqual({ ...before, library: true, last: true })
  await mark()
  expect(await says()).toEqual({
    library: true,
    last: false,
    moreToRead: false,
    promise: false,
  })
  // The credits come off and the marks stay: one article, and no Library.
  await credits(true)
  expect(await says()).toMatchObject({ library: false, promise: true })
})

test.each([false, true])(
  'taking the credits off closes it again (accounts marked: %s)',
  async (marked) => {
    await credits()
    if (marked) await mark()
    await credits(true)
    await expectClosed()
  }
)

test('a read that failed is not a yes', async () => {
  await credits()
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  backend.ask = () => Promise.reject(new Error('the backend is away'))
  expect(await today()).not.toContain('Library')
  const html = await page()
  expect(html).toContain('This page could not be loaded right now.')
  expect(html).toContain('href="/library"')
  for (const { title, author } of LIBRARY_TEXTS) {
    expect(html).not.toContain(title)
    expect(html).not.toContain(author)
  }
  expect(html).not.toContain('Tips')
  expect(await generateMetadata()).toEqual({
    title: 'Page unavailable',
    robots: { index: false },
  })
  expect(await listed()).not.toContain('/library')
  quiet.mockRestore()
})
