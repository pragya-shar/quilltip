/// <reference types="vite/client" />
// The small copy of a profile photo (convex/photoCopies.ts, #405): it shows
// only for the photo it was made from, goes away with that photo, and is
// written once, never over a photo that changed meanwhile.
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'

const modules = import.meta.glob('../../convex/**/*.ts')
const STORAGE = 'https://some-deployment.convex.cloud'
const PHOTO = `${STORAGE}/api/storage/first`
const JPEG = btoa(String.fromCharCode(255, 216, 255, 224, 1, 2, 3))

beforeEach(() => {
  vi.stubEnv('CONVEX_CLOUD_URL', STORAGE)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

async function setup(avatar: string | undefined = PHOTO) {
  const t = convexTest(schema, modules)
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert('users', {
      email: 'noor@example.test',
      name: 'Noor',
      username: 'noor',
      usernameLower: 'noor',
      avatar,
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.insert('articles', {
      slug: 'light',
      title: 'The last keeper',
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'One.' }] },
        ],
      },
      published: true,
      publishedAt: 1,
      authorId: id,
      authorUsername: 'noor',
      authorAvatar: avatar,
      createdAt: 1,
      updatedAt: 1,
    })
    return id
  })
  /** What both pages get: the photo and its small copy. */
  const shown = async () => {
    const article = await t.query(api.articles.getArticleBySlug, {
      username: 'noor',
      slug: 'light',
    })
    const page = await t.query(api.writerPage.page, { username: 'noor' })
    const onArticle = article && {
      avatar: article.author.avatar ?? null,
      avatarSmall: article.author.avatarSmall,
    }
    const onPage = page && {
      avatar: page.writer.avatar,
      avatarSmall: page.writer.avatarSmall,
    }
    expect(onArticle).toEqual(onPage)
    return onPage
  }
  /** The copies' rows and every stored file, by type. */
  const kept = () =>
    t.run(async (ctx) => ({
      rows: await ctx.db.query('photoCopies').collect(),
      files: (await ctx.db.system.query('_storage').collect()).length,
    }))
  const store = (photo = PHOTO, id: Id<'users'> = userId) =>
    t.action(internal.photoCopies.store, { userId: id, photo, jpeg: JPEG })
  return {
    t,
    userId,
    shown,
    kept,
    store,
    me: testReader(t, userId),
  }
}

test('the pages get the photo alone until it has a copy, then both', async () => {
  const { shown, store, t } = await setup()
  expect(await shown()).toEqual({ avatar: PHOTO, avatarSmall: null })
  expect(await store()).toBe('saved')
  const after = await shown()
  expect(after!.avatar).toBe(PHOTO)
  expect(after!.avatarSmall).toMatch(/\/api\/storage\/.+/)
  expect(after!.avatarSmall).not.toBe(PHOTO)
  // The article's own row, with its copy of the address, is as it was.
  const article = await t.run((ctx) => ctx.db.query('articles').first())
  expect(article).toMatchObject({ authorAvatar: PHOTO, updatedAt: 1 })
})

test('a second run writes nothing and keeps the first copy', async () => {
  const { shown, store, kept } = await setup()
  await store()
  const first = await shown()
  expect(await store()).toBe('present')
  expect(await shown()).toEqual(first)
  expect(await kept()).toMatchObject({ rows: [{}], files: 1 })
})

test('a copy of a photo the account no longer has is not stored', async () => {
  const { shown, store, kept } = await setup()
  expect(await store(`${STORAGE}/api/storage/older`)).toBe('changed')
  expect(await shown()).toEqual({ avatar: PHOTO, avatarSmall: null })
  expect(await kept()).toEqual({ rows: [], files: 0 })
})

test('a removed photo takes its copy and the file with it', async () => {
  const { me, shown, store, kept } = await setup()
  await store()
  await me.mutation(api.users.clearAvatar, {})
  expect(await shown()).toEqual({ avatar: null, avatarSmall: null })
  expect(await kept()).toEqual({ rows: [], files: 0 })
})

test('no public answer gives the address a removed photo had', async () => {
  const { t, me } = await setup()
  const id = await t.run(
    async (ctx) => (await ctx.db.query('articles').first())!._id
  )
  const answers = async () => ({
    article: await t.query(api.articles.getArticleBySlug, {
      username: 'noor',
      slug: 'light',
    }),
    byId: await t.query(api.articles.getArticleById, { id }),
    list: await t.query(api.articles.listArticles, {}),
    scan: await t.query(api.articles.scanReadingRoomSearch, {
      search: 'keeper',
      author: 'noor',
      paginationOpts: { numItems: 10, cursor: null },
    }),
    search: await t.query(api.articles.loadReadingRoomSearchPage, {
      ids: [id],
    }),
    writer: await t.query(api.writerPage.page, { username: 'noor' }),
  })
  await me.mutation(api.users.clearAvatar, {})
  for (const [name, answer] of Object.entries(await answers())) {
    const text = JSON.stringify(answer)
    // Each answer holds the article, so an empty one cannot pass.
    expect(text, name).toMatch(new RegExp(`${id}|"light"`))
    expect(text, name).not.toContain(PHOTO)
  }
})

test('a changed photo takes the old copy and its file with it', async () => {
  const { t, me, userId, shown, store, kept } = await setup()
  await store()
  const next = await t.run(async (ctx) => {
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
  await me.mutation(api.uploads.updateUserAvatar, {
    storageId: next,
    fileName: 'new.jpg',
  })
  const after = await shown()
  expect(after!.avatar).toBe(await t.run((ctx) => ctx.storage.getUrl(next)))
  expect(after!.avatarSmall).toBeNull()
  // The new photo only.
  expect(await kept()).toEqual({ rows: [], files: 1 })
})

test('a copy never shows for another photo, whatever changed it, and a new one takes its place', async () => {
  const { t, userId, shown, store, kept } = await setup()
  await store()
  const other = `${STORAGE}/api/storage/second`
  await t.run((ctx) => ctx.db.patch(userId, { avatar: other }))
  expect(await shown()).toEqual({ avatar: other, avatarSmall: null })
  expect(await store(other)).toBe('saved')
  expect((await shown())!.avatarSmall).not.toBeNull()
  expect(await kept()).toMatchObject({ rows: [{ photo: other }], files: 1 })
})

test('a copy whose file is gone leaves the photo, does not stop its removal, and can be made again', async () => {
  const { t, me, shown, store, kept } = await setup()
  const loseFile = () =>
    t.run(async (ctx) => {
      const row = (await ctx.db.query('photoCopies').first())!
      await ctx.storage.delete(row.storageId)
    })
  await store()
  await loseFile()
  expect(await shown()).toEqual({ avatar: PHOTO, avatarSmall: null })
  expect(await store()).toBe('saved')
  expect(await kept()).toMatchObject({ rows: [{}], files: 1 })
  await loseFile()
  await me.mutation(api.users.clearAvatar, {})
  expect(await kept()).toEqual({ rows: [], files: 0 })
})

test('an account that is gone shows no copy and gets none', async () => {
  const { t, userId, shown, store, kept } = await setup()
  await store()
  await t.run((ctx) => ctx.db.delete(userId))
  // Both pages answer "not found", as without a copy.
  expect(await shown()).toBeNull()
  expect(await store()).toBe('changed')
  expect(await kept()).toMatchObject({ files: 1 })
})

test('only a small JPEG is taken', async () => {
  const { t, userId, kept } = await setup()
  const send = (jpeg: string) =>
    t.action(internal.photoCopies.store, { userId, photo: PHOTO, jpeg })
  await expect(send(btoa('<svg/>'))).rejects.toThrow('not a small JPEG')
  await expect(
    send(btoa(String.fromCharCode(255, 216, 255) + 'x'.repeat(64 * 1024)))
  ).rejects.toThrow('not a small JPEG')
  expect(await kept()).toEqual({ rows: [], files: 0 })
})

test('the count reads every account once and names the photos left to do', async () => {
  const { t, userId, store } = await setup()
  await t.run(async (ctx) => {
    for (let i = 0; i < 60; i++)
      await ctx.db.insert('users', {
        username: `reader_${i}`,
        // One more photo of ours, one from another host, the rest without.
        avatar:
          i === 58
            ? `${STORAGE}/api/storage/late`
            : i === 3
              ? 'https://elsewhere.example/a.png'
              : undefined,
        createdAt: 1,
        updatedAt: 1,
      })
  })
  const read = async () => {
    const sum = { photos: 0, copied: 0, elsewhere: 0, todo: [] as string[] }
    let cursor: string | null = null
    let pages = 0
    for (;;) {
      const page: {
        photos: number
        copied: number
        elsewhere: number
        todo: { userId: string; photo: string }[]
        cursor: string
        done: boolean
      } = await t.query(internal.photoCopies.page, { cursor })
      pages++
      sum.photos += page.photos
      sum.copied += page.copied
      sum.elsewhere += page.elsewhere
      sum.todo.push(...page.todo.map((row) => row.photo))
      if (page.done) return { ...sum, pages }
      cursor = page.cursor
    }
  }
  expect(await read()).toEqual({
    photos: 3,
    copied: 0,
    elsewhere: 1,
    todo: [PHOTO, `${STORAGE}/api/storage/late`],
    pages: 2,
  })
  await store(PHOTO, userId)
  expect(await read()).toMatchObject({
    photos: 3,
    copied: 1,
    todo: [`${STORAGE}/api/storage/late`],
  })
})
