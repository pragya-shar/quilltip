/// <reference types="vite/client" />
/**
 * Four mutations that take an article id, and `uploads.deleteFile`, answer a
 * caller who does not own the article or file the same way as a caller who
 * names one that does not exist: the same error class, the same text and the
 * same data, and no table changes. The owner's call works as before.
 */
import { signedInFixture } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')

const NOW = Date.UTC(2026, 11, 21, 6, 0, 0)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

const body = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const author = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'writer',
      createdAt: 1,
      updatedAt: 1,
    })
    const other = await ctx.db.insert('users', {
      email: 'reader@example.test',
      username: 'reader',
      createdAt: 1,
      updatedAt: 1,
    })
    const article = await ctx.db.insert('articles', {
      title: 'Words to keep',
      slug: 'words-to-keep',
      content: body('Words to keep, as they were written.'),
      authorId: author,
      authorUsername: 'writer',
      published: false,
      createdAt: 1,
      updatedAt: 1,
    })
    const gone = await ctx.db.insert('articles', {
      title: 'Gone',
      slug: 'gone',
      content: body('Gone.'),
      authorId: author,
      authorUsername: 'writer',
      published: false,
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.delete(gone)
    const storeImage = async (userId: Id<'users'>) => {
      const storageId = await ctx.storage.store(
        new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
      )
      await ctx.db.insert('uploadOwners', {
        storageId,
        userId,
        fileType: 'image/jpeg',
      })
      return storageId
    }
    return {
      author,
      other,
      article,
      gone,
      authorImage: await storeImage(author),
      otherImage: await storeImage(other),
    }
  })
  return {
    t,
    ids,
    author: await signedInFixture(t, ids.author),
    other: await signedInFixture(t, ids.other),
  }
}

type World = Awaited<ReturnType<typeof setup>>
type Caller = World['author']

const tables = Object.keys(schema.tables)

function everything(t: World['t']) {
  return t.run(async (ctx) => {
    const rows: Record<string, unknown[]> = {}
    for (const table of tables) {
      rows[table] = await ctx.db
        .query(table as 'articles')
        .collect()
        .then((all) => all as unknown[])
    }
    rows._scheduled_functions = await ctx.db.system
      .query('_scheduled_functions')
      .collect()
    rows._storage = await ctx.db.system.query('_storage').collect()
    return rows
  })
}

async function answerOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(Error)
  const { constructor, message } = error as Error
  return {
    class: constructor.name,
    message,
    data: (error as { data?: unknown }).data ?? null,
  }
}

const calls: Array<{
  name: string
  text: string
  call: (
    caller: Caller,
    id: Id<'articles'>,
    image: Id<'_storage'>
  ) => Promise<unknown>
}> = [
  {
    name: 'articles.updateArticle',
    text: 'Article not found',
    call: (caller, id) =>
      caller.mutation(api.articles.updateArticle, {
        id,
        title: 'A changed title',
      }),
  },
  {
    name: 'articles.deleteArticle',
    text: 'Article not found',
    call: (caller, id) => caller.mutation(api.articles.deleteArticle, { id }),
  },
  {
    name: 'articles.saveDraft',
    text: 'Draft not found',
    call: (caller, id) =>
      caller.mutation(api.articles.saveDraft, {
        id,
        title: 'A changed title',
        content: body('Changed words.'),
      }),
  },
  {
    name: 'uploads.updateArticleCoverImage',
    text: 'Article not found',
    call: (caller, id, image) =>
      caller.mutation(api.uploads.updateArticleCoverImage, {
        articleId: id,
        storageId: image,
        fileName: 'cover.jpg',
      }),
  },
]

describe.each(calls)('$name', ({ text, call }) => {
  test('another author and a missing id get the same answer, and nothing is written', async () => {
    const { t, ids, other } = await setup()
    const before = await everything(t)
    const notMine = await answerOf(call(other, ids.article, ids.otherImage))
    const missing = await answerOf(call(other, ids.gone, ids.otherImage))
    expect(notMine).toEqual(missing)
    expect(notMine).toEqual({ class: 'Error', message: text, data: null })
    expect(await everything(t)).toEqual(before)
  })

  test("the author's own missing id gets the same answer too", async () => {
    const { t, ids, author } = await setup()
    const before = await everything(t)
    expect(await answerOf(call(author, ids.gone, ids.authorImage))).toEqual({
      class: 'Error',
      message: text,
      data: null,
    })
    expect(await everything(t)).toEqual(before)
  })
})

describe('the owner', () => {
  async function changedTables(
    w: World,
    run: () => Promise<unknown>
  ): Promise<{ result: unknown; changed: string[] }> {
    const before = await everything(w.t)
    vi.advanceTimersByTime(5)
    const result = await run()
    const after = await everything(w.t)
    const changed = Object.keys(after).filter(
      (table) => JSON.stringify(after[table]) !== JSON.stringify(before[table])
    )
    return { result, changed }
  }

  test('updateArticle changes the title', async () => {
    const w = await setup()
    const { result, changed } = await changedTables(w, () =>
      calls[0]!.call(w.author, w.ids.article, w.ids.authorImage)
    )
    expect(result).toBe(w.ids.article)
    expect(changed).toEqual(['articles', 'deskRows'])
    expect(await w.t.run((ctx) => ctx.db.get(w.ids.article))).toMatchObject({
      title: 'A changed title',
      slug: 'a-changed-title',
      published: false,
      updatedAt: NOW + 5,
    })
  })

  test('deleteArticle deletes the draft', async () => {
    const w = await setup()
    const { result, changed } = await changedTables(w, () =>
      calls[1]!.call(w.author, w.ids.article, w.ids.authorImage)
    )
    expect(result).toEqual({ success: true })
    expect(changed).toEqual(['articles'])
    expect(await w.t.run((ctx) => ctx.db.get(w.ids.article))).toBeNull()
  })

  test('saveDraft saves the title and the words', async () => {
    const w = await setup()
    const { result, changed } = await changedTables(w, () =>
      calls[2]!.call(w.author, w.ids.article, w.ids.authorImage)
    )
    expect(result).toBe(w.ids.article)
    expect(changed).toEqual(['articles', 'deskRows'])
    expect(await w.t.run((ctx) => ctx.db.get(w.ids.article))).toMatchObject({
      title: 'A changed title',
      content: body('Changed words.'),
      published: false,
      updatedAt: NOW + 5,
    })
  })

  test('updateArticleCoverImage sets the cover and records the upload', async () => {
    const w = await setup()
    const { result, changed } = await changedTables(w, () =>
      calls[3]!.call(w.author, w.ids.article, w.ids.authorImage)
    )
    const imageUrl = await w.t.run((ctx) =>
      ctx.storage.getUrl(w.ids.authorImage)
    )
    expect(result).toEqual({ imageUrl })
    expect(changed).toEqual(['articles', 'deskRows', 'fileUploads'])
    expect(await w.t.run((ctx) => ctx.db.get(w.ids.article))).toMatchObject({
      coverImage: imageUrl,
      updatedAt: NOW + 5,
    })
    expect(
      await w.t.run((ctx) => ctx.db.query('fileUploads').collect())
    ).toMatchObject([
      {
        storageId: w.ids.authorImage,
        fileName: 'cover.jpg',
        fileType: 'image/jpeg',
        fileSize: 3,
        uploadType: 'cover_image',
        uploadedBy: w.ids.author,
        articleId: w.ids.article,
        createdAt: NOW + 5,
      },
    ])
  })
})

describe('uploads.deleteFile', () => {
  async function withFiles() {
    const w = await setup()
    const files = await w.t.run(async (ctx) => {
      const storageId = await ctx.storage.store(
        new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
      )
      await ctx.db.insert('uploadOwners', {
        storageId,
        userId: w.ids.author,
        fileType: 'image/jpeg',
        referencesTracked: true,
      })
      const row = {
        storageId,
        fileName: 'picture.jpg',
        fileType: 'image/jpeg',
        fileSize: 3,
        uploadType: 'article_image' as const,
        uploadedBy: w.ids.author,
        createdAt: 1,
      }
      const file = await ctx.db.insert('fileUploads', row)
      const gone = await ctx.db.insert('fileUploads', row)
      await ctx.db.delete(gone)
      return { storageId, file, gone }
    })
    return { ...w, files }
  }

  test('another person and a missing id get the same answer, and nothing is written', async () => {
    const { t, other, files } = await withFiles()
    const before = await everything(t)
    const notMine = await answerOf(
      other.mutation(api.uploads.deleteFile, { fileId: files.file })
    )
    const missing = await answerOf(
      other.mutation(api.uploads.deleteFile, { fileId: files.gone })
    )
    expect(notMine).toEqual(missing)
    expect(notMine).toEqual({
      class: 'Error',
      message: 'File not found',
      data: null,
    })
    expect(await everything(t)).toEqual(before)
  })

  test("the owner's own missing id gets the same answer too", async () => {
    const { t, author, files } = await withFiles()
    const before = await everything(t)
    expect(
      await answerOf(
        author.mutation(api.uploads.deleteFile, { fileId: files.gone })
      )
    ).toEqual({ class: 'Error', message: 'File not found', data: null })
    expect(await everything(t)).toEqual(before)
  })

  test('the owner deletes the file, its stored bytes and its owner row', async () => {
    const { t, author, files } = await withFiles()
    const before = await everything(t)
    expect(
      await author.mutation(api.uploads.deleteFile, { fileId: files.file })
    ).toEqual({ success: true })
    const after = await everything(t)
    const changed = Object.keys(after).filter(
      (table) => JSON.stringify(after[table]) !== JSON.stringify(before[table])
    )
    expect(changed.sort()).toEqual(['_storage', 'fileUploads', 'uploadOwners'])
    expect(await t.run((ctx) => ctx.db.get(files.file))).toBeNull()
    expect(await t.run((ctx) => ctx.storage.getUrl(files.storageId))).toBeNull()
  })
})
