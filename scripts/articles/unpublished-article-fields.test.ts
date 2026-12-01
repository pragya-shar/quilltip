/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

// Highlight and collectible reads name the article only while it is
// published (#972). A highlight keeps the title, slug and author stored when
// it was made; a collectible stores no title, so its row names no article.

const modules = import.meta.glob('../../convex/**/*.ts')

const OWN = 'https://own-deployment-123.convex.cloud'
const firstCover = `${OWN}/api/storage/first-cover`

// Values the writer gives the article after it is unpublished. No read may
// return them, whoever asks.
const RENAMED = {
  title: 'Renamed while unpublished',
  slug: 'renamed-slug',
  excerpt: 'New private excerpt',
  coverImage: `${OWN}/api/storage/new-private-cover`,
  handle: 'renamed-writer',
}

beforeEach(() => vi.stubEnv('CONVEX_CLOUD_URL', OWN))
afterEach(() => vi.unstubAllEnvs())

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const writer = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'writer',
      createdAt: 1,
      updatedAt: 1,
    })
    const reader = await ctx.db.insert('users', {
      email: 'reader@example.test',
      username: 'reader',
      createdAt: 1,
      updatedAt: 1,
    })
    const article = await ctx.db.insert('articles', {
      slug: 'words',
      title: 'Words',
      excerpt: 'An excerpt',
      content: { type: 'doc', content: [] },
      coverImage: firstCover,
      tags: [],
      published: true,
      publishedAt: 1,
      authorId: writer,
      authorUsername: 'writer',
      createdAt: 1,
      updatedAt: 1,
    })
    const highlight = (highlightId: string, isPublic: boolean) =>
      ctx.db.insert('highlights', {
        articleId: article,
        userId: reader,
        articleTitle: 'Words',
        articleSlug: 'words',
        articleAuthor: 'writer',
        text: `passage ${highlightId}`,
        startOffset: 0,
        endOffset: 9,
        startContainerPath: '0',
        endContainerPath: '0',
        highlightId,
        isPublic,
        createdAt: 1,
        updatedAt: 1,
      })
    const shared = await highlight('h-shared', true)
    const kept = await highlight('h-kept', false)
    const removed = await highlight('h-removed', true)
    await ctx.db.patch(removed, { removedAt: 2 })
    // A v1 record: minted by the writer, owned by the reader.
    await ctx.db.insert('articleNFTs', {
      articleId: article,
      tokenId: '1',
      metadataUrl: 'https://example.test/1',
      mintedBy: writer,
      currentOwner: reader,
      contractVersion: 'v1',
      mintedAt: 1,
      updatedAt: 1,
    })
    return { writer, reader, article, shared, kept, removed }
  })
  const callers = {
    'signed out': t,
    'row owner': t.withIdentity({ subject: `${ids.reader}|session` }),
    writer: t.withIdentity({ subject: `${ids.writer}|session` }),
  }
  return { t, ids, callers }
}

type Setup = Awaited<ReturnType<typeof setup>>
type Caller = Setup['callers'][keyof Setup['callers']]
type Ids = Setup['ids']

/** Unpublish and rename everything a read could name, as an edit and a handle change would. */
async function unpublishAndRename(t: Setup['t'], ids: Ids) {
  await t.run(async (ctx) => {
    await ctx.db.patch(ids.article, {
      published: false,
      title: RENAMED.title,
      slug: RENAMED.slug,
      excerpt: RENAMED.excerpt,
      coverImage: RENAMED.coverImage,
      // handles.ts patches every article of a user whose handle changes.
      authorUsername: RENAMED.handle,
    })
    await ctx.db.patch(ids.writer, { username: RENAMED.handle })
  })
}

type Row = { article: Record<string, unknown> | null } & Record<string, unknown>

/** The six reads, each answering the rows that name the article. */
const READS: Record<string, (c: Caller, ids: Ids) => Promise<Row[]>> = {
  'highlights.getUserHighlights': async (c, ids) =>
    c.query(api.highlights.getUserHighlights, { userId: ids.reader }),
  'highlights.getUserHighlightsWithTips': async (c, ids) =>
    c.query(api.highlights.getUserHighlightsWithTips, { userId: ids.reader }),
  'nfts.getNFTsByOwner': async (c, ids) =>
    c.query(api.nfts.getNFTsByOwner, { ownerId: ids.reader }),
  'nfts.getNFTsByOwnerPaginated': async (c, ids) =>
    (await c.query(api.nfts.getNFTsByOwnerPaginated, { ownerId: ids.reader }))
      .nfts,
  'nfts.getUserMintedNFTs': async (c, ids) =>
    c.query(api.nfts.getUserMintedNFTs, { userId: ids.writer }),
  'nfts.getUserMintedNFTsPaginated': async (c, ids) =>
    (await c.query(api.nfts.getUserMintedNFTsPaginated, { userId: ids.writer }))
      .nfts,
}

const isHighlightRead = (name: string) => name.startsWith('highlights.')

/** What the published article gives each read; reads without excerpt or cover leave them out. */
function publishedArticle(name: string, article: Id<'articles'>) {
  const base = {
    id: article,
    title: 'Words',
    slug: 'words',
    authorUsername: 'writer',
  }
  if (isHighlightRead(name) || name === 'nfts.getUserMintedNFTs') return base
  return { ...base, excerpt: 'An excerpt', coverImage: firstCover }
}

/**
 * `minter` and `currentOwnerInfo` name a person through their public profile,
 * which shows the current handle wherever the profile is linked. Everything
 * else in the row must not carry the handle given after unpublishing.
 */
function withoutPeople(row: Row) {
  const rest: Record<string, unknown> = { ...row }
  delete rest.minter
  delete rest.currentOwnerInfo
  return rest
}

describe.each(Object.keys(READS))('%s', (name) => {
  const read = READS[name]!

  test('a published article is named with its current fields, for every caller', async () => {
    const { ids, callers } = await setup()
    for (const [who, caller] of Object.entries(callers)) {
      const rows = await read(caller, ids)
      expect(rows.length, who).toBeGreaterThan(0)
      for (const row of rows) {
        expect(row.article, who).toEqual(publishedArticle(name, ids.article))
      }
    }
  })

  test('an unpublished, renamed article is not named to anyone, and none of its new fields appears', async () => {
    const { t, ids, callers } = await setup()
    await unpublishAndRename(t, ids)
    for (const [who, caller] of Object.entries(callers)) {
      const rows = await read(caller, ids)
      expect(rows.length, who).toBeGreaterThan(0)
      for (const row of rows) {
        expect(row.article, who).toBeNull()
        const text = JSON.stringify(row)
        for (const value of [
          RENAMED.title,
          RENAMED.slug,
          RENAMED.excerpt,
          RENAMED.coverImage,
        ]) {
          expect(text, `${who}: ${value}`).not.toContain(value)
        }
        expect(JSON.stringify(withoutPeople(row)), who).not.toContain(
          RENAMED.handle
        )
        if (isHighlightRead(name)) {
          // The passage keeps what was stored when it was kept.
          expect(row, who).toMatchObject({
            articleTitle: 'Words',
            articleSlug: 'words',
            articleAuthor: 'writer',
          })
        }
      }
    }
  })
})

/** Highlight texts each caller sees, sorted. */
async function passages(
  callers: Setup['callers'],
  ids: Ids,
  query: 'getUserHighlights' | 'getUserHighlightsWithTips'
) {
  const seen: Record<string, string[]> = {}
  for (const [who, caller] of Object.entries(callers)) {
    const rows = await caller.query(api.highlights[query], {
      userId: ids.reader,
    })
    seen[who] = rows.map((row) => row.text).sort()
  }
  return seen
}

describe.each(['getUserHighlights', 'getUserHighlightsWithTips'] as const)(
  'highlights.%s keeps its visibility rules',
  (query) => {
    const expected = {
      'signed out': ['passage h-shared'],
      'row owner': ['passage h-kept', 'passage h-shared'],
      writer: ['passage h-shared'],
    }

    test('a private highlight is the owner’s alone and a removed one is nobody’s, while published', async () => {
      const { ids, callers } = await setup()
      expect(await passages(callers, ids, query)).toEqual(expected)
    })

    test('the same rows show after the article is unpublished', async () => {
      const { t, ids, callers } = await setup()
      await unpublishAndRename(t, ids)
      expect(await passages(callers, ids, query)).toEqual(expected)
    })
  }
)
