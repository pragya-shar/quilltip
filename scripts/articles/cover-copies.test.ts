/// <reference types="vite/client" />
// The smaller copy of an article's cover (convex/coverCopies.ts): it shows
// only on a published article and only for the cover it was made from, goes
// away with that cover or that article, and is written once, never over a
// cover that changed meanwhile.
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { smallCover } from '../../convex/lib/coverCopy'
import schema from '../../convex/schema'

const modules = import.meta.glob('../../convex/**/*.ts')
const STORAGE = 'https://some-deployment.convex.cloud'
const COVER = `${STORAGE}/api/storage/first`
const OTHER = `${STORAGE}/api/storage/second`
const JPEG = btoa(String.fromCharCode(255, 216, 255, 224, 1, 2, 3))
const text = (words: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }],
})

beforeEach(() => {
  vi.stubEnv('CONVEX_CLOUD_URL', STORAGE)
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', STORAGE)
  // The runs a write schedules (share checks) never start.
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function setup({
  coverImage = COVER,
  published = true,
}: { coverImage?: string; published?: boolean } = {}) {
  const t = convexTest(schema, modules)
  const { userId, articleId } = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      email: 'noor@example.test',
      name: 'Noor',
      username: 'noor',
      usernameLower: 'noor',
      createdAt: 1,
      updatedAt: 1,
    })
    const articleId = await ctx.db.insert('articles', {
      slug: 'light',
      title: 'The last keeper',
      content: text('One.'),
      published,
      ...(published ? { publishedAt: 1 } : {}),
      coverImage,
      authorId: userId,
      authorUsername: 'noor',
      authorName: 'Noor',
      createdAt: 1,
      updatedAt: 1,
    })
    return { userId, articleId }
  })
  const read = () =>
    t.query(api.articles.getArticleBySlug, { username: 'noor', slug: 'light' })
  /** What the article page gets: the cover and its smaller copy. */
  const shown = async () => {
    const article = await read()
    return (
      article && {
        coverImage: article.coverImage ?? null,
        coverSmall: article.coverSmall,
      }
    )
  }
  return {
    t,
    userId,
    articleId,
    read,
    shown,
    row: () => t.run((ctx) => ctx.db.get(articleId)),
    /** The copies' rows and the count of every stored file. */
    kept: () =>
      t.run(async (ctx) => ({
        rows: await ctx.db.query('coverCopies').collect(),
        files: (await ctx.db.system.query('_storage').collect()).length,
      })),
    store: (cover = COVER, id: Id<'articles'> = articleId) =>
      t.action(internal.coverCopies.store, {
        articleId: id,
        cover,
        jpeg: JPEG,
      }),
    setCover: (cover: string | undefined) =>
      t.run((ctx) => ctx.db.patch(articleId, { coverImage: cover })),
    loseFile: () =>
      t.run(async (ctx) => {
        const copy = (await ctx.db.query('coverCopies').first())!
        await ctx.storage.delete(copy.storageId)
      }),
    me: testReader(t, userId),
  }
}
type World = Awaited<ReturnType<typeof setup>>

/** A file the writer uploaded for this article. */
const upload = ({ t, userId }: World) =>
  t.run(async (ctx) => {
    const storageId = await ctx.storage.store(
      new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' })
    )
    await ctx.db.insert('uploadOwners', {
      storageId,
      userId,
      fileType: 'image/jpeg',
    })
    return storageId
  })
const hide = async ({ t, articleId, row }: World) => {
  const { title, updatedAt } = (await row())!
  return t.mutation(internal.articles.hideReviewedArticles, {
    articles: [
      { id: articleId, expectedTitle: title, expectedUpdatedAt: updatedAt },
    ],
    dryRun: false,
  })
}

/** As a title that is no title is taken down: only then can it be deleted. */
const unpublish = ({ t, articleId }: World) =>
  t.run((ctx) =>
    ctx.db.patch(articleId, { published: false, publishedAt: undefined })
  )

test('the page gets the cover alone until it has a copy, then both, and the article’s row stays as it was', async () => {
  const w = await setup()
  const before = await w.row()
  expect(await w.shown()).toEqual({ coverImage: COVER, coverSmall: null })
  expect(await w.store()).toBe('saved')
  const after = (await w.shown())!
  expect(after.coverImage).toBe(COVER)
  expect(after.coverSmall).toMatch(/\/api\/storage\/.+/)
  expect(after.coverSmall).not.toBe(COVER)
  expect(await w.row()).toEqual(before)
})

test('a second run writes nothing and keeps the first copy', async () => {
  const w = await setup()
  await w.store()
  const first = await w.shown()
  expect(await w.store()).toBe('present')
  expect(await w.shown()).toEqual(first)
  expect(await w.kept()).toMatchObject({ rows: [{}], files: 1 })
})

test('a copy of a cover the article no longer has is not stored, nor one for an article that is gone', async () => {
  const w = await setup()
  expect(await w.store(OTHER)).toBe('changed')
  await w.setCover(undefined)
  expect(await w.store()).toBe('changed')
  await w.t.run((ctx) => ctx.db.delete(w.articleId))
  expect(await w.store()).toBe('changed')
  expect(await w.kept()).toEqual({ rows: [], files: 0 })
})

test('a draft’s cover gets no copy, and is not named to the script', async () => {
  const w = await setup({ published: false })
  expect(await w.store()).toBe('changed')
  expect(await w.kept()).toEqual({ rows: [], files: 0 })
  expect(
    await w.t.query(internal.coverCopies.page, { cursor: null })
  ).toMatchObject({ covers: 0, todo: [] })
})

test('an article that is taken down keeps its copy, and no public answer gives its address', async () => {
  const w = await setup()
  await w.store()
  const address = (await w.shown())!.coverSmall!
  const answers = async () => ({
    article: await w.read(),
    byId: await w.t.query(api.articles.getArticleById, { id: w.articleId }),
    own: await w.me.query(api.articles.getArticleById, { id: w.articleId }),
    list: await w.t.query(api.articles.listArticles, {}),
    search: await w.t.query(api.articles.loadReadingRoomSearchPage, {
      ids: [w.articleId],
    }),
    writer: await w.t.query(api.writerPage.page, { username: 'noor' }),
  })
  /** What any read that asks for the copy gets, whichever read it is. */
  const asked = () =>
    w.t.run(async (ctx) => smallCover(ctx, (await ctx.db.get(w.articleId))!))
  // The control: while it is published the page's answer holds the address.
  expect(JSON.stringify((await answers()).article)).toContain(address)
  expect(await asked()).toBe(address)
  await hide(w)
  expect((await w.row())!.published).toBe(false)
  for (const [name, answer] of Object.entries(await answers()))
    expect(JSON.stringify(answer), name).not.toContain(address)
  expect(await asked()).toBeNull()
  expect(await w.kept()).toMatchObject({ rows: [{ cover: COVER }], files: 1 })
})

test('an article published again with its cover shows the copy; without it, the copy and its file are gone', async () => {
  for (const removeCover of [false, true]) {
    const w = await setup()
    await w.store()
    await hide(w)
    const { updatedAt } = (await w.row())!
    await w.me.mutation(api.write.publish, {
      id: w.articleId,
      baseUpdatedAt: updatedAt,
      shown: { cover: COVER, tags: [] },
      removeCover,
    })
    const after = await w.shown()
    if (removeCover) {
      expect(after).toEqual({ coverImage: null, coverSmall: null })
      expect(await w.kept()).toEqual({ rows: [], files: 0 })
    } else {
      expect(after!.coverImage).toBe(COVER)
      expect(after!.coverSmall).toMatch(/\/api\/storage\/.+/)
      expect(await w.kept()).toMatchObject({ rows: [{}], files: 1 })
    }
  }
})

test('a changed cover takes the copy of the old one and its file with it', async () => {
  const w = await setup()
  await w.store()
  await hide(w)
  await w.me.mutation(api.uploads.updateArticleCoverImage, {
    articleId: w.articleId,
    storageId: await upload(w),
    fileName: 'new.jpg',
  })
  // The new cover only.
  expect(await w.kept()).toEqual({ rows: [], files: 1 })
})

test('a deleted article takes its copy and the file with it, and leaves the cover’s own file and another article’s copy', async () => {
  const w = await setup()
  const cover = (await w.t.run(async (ctx) =>
    ctx.storage.getUrl(await ctx.storage.store(new Blob(['cover'])))
  ))!
  const twin = await w.t.run(async (ctx) => {
    await ctx.db.patch(w.articleId, { coverImage: cover })
    const { _id, _creationTime, ...article } = (await ctx.db.get(w.articleId))!
    return ctx.db.insert('articles', { ...article, slug: 'twin' })
  })
  vi.stubEnv('CONVEX_CLOUD_URL', new URL(cover).origin)
  expect(await w.store(cover)).toBe('saved')
  expect(await w.store(cover, twin)).toBe('saved')
  expect(await w.kept()).toMatchObject({ files: 3 })
  await unpublish(w)
  await w.me.mutation(api.articles.deleteArticle, { id: w.articleId })
  expect(await w.kept()).toMatchObject({
    rows: [{ articleId: twin }],
    files: 2,
  })
})

test('a save that keeps the cover keeps its copy', async () => {
  const w = await setup()
  await w.store()
  await hide(w)
  await w.me.mutation(api.articles.updateArticle, {
    id: w.articleId,
    title: 'The last keeper of the light',
    content: text('One. Two.'),
  })
  expect((await w.row())!.title).toBe('The last keeper of the light')
  expect(await w.kept()).toMatchObject({ rows: [{ cover: COVER }], files: 1 })
})

test('a copy never shows for another cover, whatever changed it, and a new one takes its place', async () => {
  const w = await setup()
  await w.store()
  await w.setCover(OTHER)
  expect(await w.shown()).toEqual({ coverImage: OTHER, coverSmall: null })
  expect(await w.store(OTHER)).toBe('saved')
  expect((await w.shown())!.coverSmall).not.toBeNull()
  expect(await w.kept()).toMatchObject({ rows: [{ cover: OTHER }], files: 1 })
})

test('a cover from another host is not shown, and neither is a copy of it', async () => {
  const w = await setup()
  await w.store()
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://another-deployment.convex.cloud')
  expect(await w.shown()).toEqual({ coverImage: null, coverSmall: null })
})

test('a copy whose file is gone leaves the cover, does not stop its removal, and can be made again', async () => {
  const w = await setup()
  await w.store()
  await w.loseFile()
  expect(await w.shown()).toEqual({ coverImage: COVER, coverSmall: null })
  expect(await w.store()).toBe('saved')
  expect(await w.kept()).toMatchObject({ rows: [{}], files: 1 })
  await w.loseFile()
  await unpublish(w)
  await w.me.mutation(api.articles.deleteArticle, { id: w.articleId })
  expect(await w.kept()).toEqual({ rows: [], files: 0 })
})

test('only a JPEG of a cover’s size is taken', async () => {
  const w = await setup()
  const send = (jpeg: string) =>
    w.t.action(internal.coverCopies.store, {
      articleId: w.articleId,
      cover: COVER,
      jpeg,
    })
  const jpegOf = (bytes: number) =>
    btoa(String.fromCharCode(255, 216, 255) + 'x'.repeat(bytes - 3))
  await expect(send(btoa('<svg/>'))).rejects.toThrow('not a small JPEG')
  await expect(send(jpegOf(512 * 1024 + 1))).rejects.toThrow('not a small JPEG')
  expect(await w.kept()).toEqual({ rows: [], files: 0 })
  // A detailed picture is larger than a profile photo's copy may be.
  expect(await send(jpegOf(200 * 1024))).toBe('saved')
})

test('the count reads every published article once and names the covers left to do', async () => {
  const w = await setup()
  await w.t.run(async (ctx) => {
    for (let i = 0; i < 24; i++)
      await ctx.db.insert('articles', {
        slug: `part-${i}`,
        title: `Part ${i}`,
        content: text('Words.'),
        published: i !== 7,
        publishedAt: i + 2,
        authorId: w.userId,
        authorUsername: 'noor',
        // One more cover of ours, a draft's, one from another host, the rest
        // without.
        coverImage:
          i === 7 || i === 23
            ? `${STORAGE}/api/storage/part-${i}`
            : i === 3
              ? 'https://images.unsplash.com/photo-1?w=800'
              : undefined,
        createdAt: 1,
        updatedAt: 1,
      })
  })
  const read = async () => {
    const sum = { covers: 0, copied: 0, elsewhere: 0, todo: [] as string[] }
    let cursor: string | null = null
    let pages = 0
    for (;;) {
      const page: {
        covers: number
        copied: number
        elsewhere: number
        todo: { articleId: string; cover: string }[]
        cursor: string
        done: boolean
      } = await w.t.query(internal.coverCopies.page, { cursor })
      pages++
      sum.covers += page.covers
      sum.copied += page.copied
      sum.elsewhere += page.elsewhere
      sum.todo.push(...page.todo.map((row) => row.cover))
      if (page.done) return { ...sum, pages }
      cursor = page.cursor
    }
  }
  expect(await read()).toEqual({
    covers: 3,
    copied: 0,
    elsewhere: 1,
    todo: [COVER, `${STORAGE}/api/storage/part-23`],
    pages: 3,
  })
  await w.store()
  expect(await read()).toMatchObject({
    covers: 3,
    copied: 1,
    todo: [`${STORAGE}/api/storage/part-23`],
  })
})
