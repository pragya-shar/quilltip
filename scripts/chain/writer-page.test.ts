import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { walletNetworkPassphrase } from '../../convex/lib/walletVerification'
import { as, modules } from './tab-kit'

const doc = (text: string) => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text }] },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'A second paragraph follows here.' }],
    },
  ],
})

async function writer(
  t: ReturnType<typeof convexTest>,
  articles: {
    slug: string
    publishedAt?: number
    published?: boolean
    title?: string
  }[]
) {
  return t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      username: 'noor',
      name: '  Noor Qasim ',
      bio: 'Lighthouses and tides.',
      email: 'noor@example.test',
      stellarAddress: 'G'.padEnd(56, 'A'),
      articleCount: 9,
      createdAt: 1,
      updatedAt: 1,
    })
    const ids: Id<'articles'>[] = []
    for (const a of articles)
      ids.push(
        await ctx.db.insert('articles', {
          slug: a.slug,
          title: a.title ?? `The ${a.slug} story`,
          content: doc(
            `The keeper climbed the stairs of ${a.slug}. Then more.`
          ),
          published: a.published ?? true,
          publishedAt: a.publishedAt,
          authorId,
          authorUsername: 'noor',
          // An earlier count: the page tells the minutes of the text.
          readTime: 9,
          createdAt: a.publishedAt ?? 1,
          updatedAt: a.publishedAt ?? 1,
        })
      )
    return { authorId, ids }
  })
}

describe('the writer page read', () => {
  it('gives the writer and published articles only, newest first, and no unverified address, count or NFT field', async () => {
    const t = convexTest(schema, modules)
    await writer(t, [
      { slug: 'old', publishedAt: 1_000 },
      { slug: 'draft', published: false },
      { slug: 'new', publishedAt: 3_000 },
      { slug: 'mid', publishedAt: 2_000 },
    ])
    const page = await t.query(api.writerPage.page, { username: 'noor' })
    expect(page!.writer).toMatchObject({
      username: 'noor',
      name: 'Noor Qasim',
      bio: 'Lighthouses and tides.',
      avatar: null,
      // Linked but not proved on this network: no payout address.
      payTo: null,
    })
    expect(Object.keys(page!.writer).sort()).toEqual([
      'avatar',
      'avatarSmall',
      'bio',
      'name',
      'payTo',
      'userId',
      'username',
    ])
    expect(page!.articles.map((a) => a.slug)).toEqual(['new', 'mid', 'old'])
    expect(page!.articles[0]).toMatchObject({
      href: '/noor/new',
      first: 'The keeper climbed the stairs of new.',
      readMinutes: 1,
    })
    expect(page!.more).toBe(false)
  })

  it('gives the writer’s links with a published article only', async () => {
    const t = convexTest(schema, modules)
    const { authorId, ids } = await writer(t, [
      { slug: 'one', publishedAt: 1_000 },
    ])
    const links = ['https://noor.example/', 'https://social.example/@noor']
    const read = async () =>
      (await t.query(api.writerPage.page, { username: 'noor' }))!.writer
    await t.run((ctx) => ctx.db.patch(authorId, { links }))
    expect((await read()).links).toEqual(links)
    await t.run((ctx) => ctx.db.patch(ids[0]!, { published: false }))
    expect(await read()).not.toHaveProperty('links')
  })

  it('gives the verified payout address the article read gives, for the dock’s tip', async () => {
    const t = convexTest(schema, modules)
    const { authorId } = await writer(t, [{ slug: 'one', publishedAt: 1_000 }])
    await t.run((ctx) =>
      ctx.db.patch(authorId, {
        stellarAddressVerifiedAt: 2,
        stellarAddressVerifiedNetwork: walletNetworkPassphrase(),
      })
    )
    const page = await t.query(api.writerPage.page, { username: 'noor' })
    expect(page!.writer.payTo).toBe('G'.padEnd(56, 'A'))
  })

  it.each([
    ['nothing written', []],
    ['only a draft', [{ slug: 'draft', published: false }]],
  ])('gives no wallet address for an account with %s', async (_, articles) => {
    const t = convexTest(schema, modules)
    const { authorId } = await writer(t, articles)
    const address = 'G'.padEnd(56, 'A')
    await t.run((ctx) =>
      ctx.db.patch(authorId, {
        stellarAddressVerifiedAt: 2,
        stellarAddressVerifiedNetwork: walletNetworkPassphrase(),
      })
    )
    const page = await t.query(api.writerPage.page, { username: 'noor' })
    expect(page).toMatchObject({ writer: { payTo: null }, articles: [] })
    // The profile read by name never carries it, for a writer either.
    const profile = await t.query(api.users.getUserByUsername, {
      username: 'noor',
    })
    expect(profile?.username).toBe('noor')
    expect(JSON.stringify([page, profile])).not.toContain(address)
  })

  it('cuts the list at the limit and says there are more', async () => {
    const t = convexTest(schema, modules)
    await writer(
      t,
      Array.from({ length: 12 }, (_, i) => ({
        slug: `a${i}`,
        publishedAt: 1_000 + i,
      }))
    )
    const first = await t.query(api.writerPage.page, { username: 'noor' })
    expect(first!.articles).toHaveLength(10)
    expect(first!.more).toBe(true)
    const all = await t.query(api.writerPage.page, {
      username: 'noor',
      limit: 20,
    })
    expect(all!.articles).toHaveLength(12)
    expect(all!.more).toBe(false)
    // A limit past the bound is the bound; below one is one.
    const one = await t.query(api.writerPage.page, {
      username: 'noor',
      limit: 0,
    })
    expect(one!.articles).toHaveLength(1)
  })

  it('lists an old draft published last first, however many came after it', async () => {
    const t = convexTest(schema, modules)
    // Created first (inserted first), published last.
    await writer(t, [
      { slug: 'old-draft', publishedAt: 9_000 },
      ...Array.from({ length: 11 }, (_, i) => ({
        slug: `a${i}`,
        publishedAt: 1_000 + i,
      })),
    ])
    const page = await t.query(api.writerPage.page, { username: 'noor' })
    expect(page!.articles).toHaveLength(10)
    expect(page!.articles[0]!.slug).toBe('old-draft')
    expect(page!.more).toBe(true)
  })

  it('is null for an unknown handle', async () => {
    const t = convexTest(schema, modules)
    await writer(t, [])
    expect(
      await t.query(api.writerPage.page, { username: 'nobody' })
    ).toBeNull()
  })

  it('tells the writer, and only the writer, that the page is theirs', async () => {
    const t = convexTest(schema, modules)
    const { authorId } = await writer(t, [])
    const other = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'reader',
        email: 'reader@example.test',
        createdAt: 1,
        updatedAt: 1,
      })
    )
    expect(
      await as(t, authorId).query(api.writerPage.isOwn, { userId: authorId })
    ).toBe(true)
    expect(
      await as(t, other).query(api.writerPage.isOwn, { userId: authorId })
    ).toBe(false)
    expect(await t.query(api.writerPage.isOwn, { userId: authorId })).toBe(
      false
    )
  })
})
