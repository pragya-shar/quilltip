/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { tablesRead } from '../chain/fixtures/tablesRead'
import {
  STATIC_SITEMAP_PATHS,
  buildSitemap,
  privateRobotsRules,
} from '../../lib/seo/sitemapEntries'

const modules = import.meta.glob('../../convex/**/*.ts')

test('sitemap data lists published articles only, under current usernames', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const writer = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'new-handle',
      createdAt: 1,
      updatedAt: 1,
    })
    const base = {
      content: {},
      authorId: writer,
      authorUsername: 'old-handle',
      createdAt: 1,
    }
    await ctx.db.insert('articles', {
      ...base,
      title: 'Out in the world',
      slug: 'out-in-the-world',
      published: true,
      publishedAt: 10,
      updatedAt: 20,
    })
    await ctx.db.insert('articles', {
      ...base,
      title: 'Still a draft',
      slug: 'still-a-draft',
      published: false,
      updatedAt: 30,
    })
  })

  const result = await t.query(api.articles.listSitemapEntries, {
    paginationOpts: { numItems: 100, cursor: null },
  })
  expect(result.page).toEqual([
    { username: 'new-handle', slug: 'out-in-the-world', lastModified: 20 },
  ])
  expect(result.isDone).toBe(true)
})

test('sitemap data takes one question for each page, and refuses any other before it reads', async () => {
  const t = convexTest(schema, modules)
  const ask = (paginationOpts: object) =>
    t.query(api.articles.listSitemapEntries, {
      paginationOpts: paginationOpts as { numItems: 100; cursor: null },
    })
  const page = { numItems: 100, cursor: null }
  for (const other of [
    { ...page, numItems: 99 },
    { ...page, numItems: 1 },
    { ...page, numItems: 101 },
    { ...page, id: 1 },
    { ...page, endCursor: 'later' },
    { ...page, maximumRowsRead: 5 },
  ])
    expect(
      await tablesRead(() => expect(ask(other)).rejects.toThrow(/validator/i))
    ).toEqual([])
  expect(await tablesRead(() => ask(page))).toEqual(['articles'])
})

test('sitemap falls back to static public pages without data', () => {
  const urls = buildSitemap(null, false).map((entry) => entry.url)
  expect(urls).toHaveLength(STATIC_SITEMAP_PATHS.length)
  expect(urls).toContain('https://www.quilltip.me')
  // /articles redirects to Today: a redirect is never listed.
  expect(urls).not.toContain('https://www.quilltip.me/articles')
  // The older practice page stays open by its links, but is not listed.
  expect(urls).not.toContain('https://www.quilltip.me/wallet/practice')
})

test('sitemap URLs are absolute and encoded', () => {
  const urls = buildSitemap(
    [
      { username: 'a b', slug: 'c/d', lastModified: 1 },
      { username: 'a b', slug: 'e', lastModified: 2 },
    ],
    false
  ).map((entry) => entry.url)
  expect(urls).toContain('https://www.quilltip.me/a%20b/c%2Fd')
  // Each writer appears once, however many articles they have.
  expect(
    urls.filter((url) => url === 'https://www.quilltip.me/a%20b')
  ).toHaveLength(1)
})

test('robots rules block private routes without blocking similar writer names', () => {
  const rules = privateRobotsRules(['/write'])
  expect(rules).toEqual(['/write$', '/write/'])
  const blocks = (path: string) =>
    rules.some((rule) =>
      rule.endsWith('$') ? path === rule.slice(0, -1) : path.startsWith(rule)
    )
  expect(blocks('/write')).toBe(true)
  expect(blocks('/write/new')).toBe(true)
  expect(blocks('/writer')).toBe(false)
  expect(blocks('/writer/my-article')).toBe(false)
})
