/// <reference types="vite/client" />
// The file of a changed or removed profile photo goes with the photo
// (deleteOldPhoto, convex/lib/uploadReferences.ts), and stays whenever
// something else can still show it or that cannot be told. The last test is
// the count of the files left from before (convex/photoFiles.ts).
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { syncArticleUploadReferences } from '../../convex/lib/uploadReferences'
import schema from '../../convex/schema'

const modules = import.meta.glob('../../convex/**/*.ts')

const user = (username: string) => ({
  email: `${username}@example.test`,
  name: username,
  username,
  usernameLower: username,
  createdAt: 1,
  updatedAt: 1,
})

/** A stored file with its owner, as an upload leaves it. `mark` makes its
 * bytes its own: the test storage names a file's address after them. */
async function upload(
  ctx: MutationCtx,
  userId: Id<'users'>,
  mark: number,
  owner: Partial<Doc<'uploadOwners'>> = {}
) {
  const storageId = await ctx.storage.store(
    new Blob([new Uint8Array([255, 216, 255, mark])], { type: 'image/jpeg' })
  )
  const url = (await ctx.storage.getUrl(storageId))!
  await ctx.db.insert('uploadOwners', {
    storageId,
    userId,
    fileType: 'image/jpeg',
    url,
    referencesTracked: true,
    ...owner,
  })
  return { storageId, url }
}

async function setup() {
  const t = convexTest(schema, modules)
  const { userId, other } = await t.run(async (ctx) => ({
    userId: await ctx.db.insert('users', user('noor')),
    other: await ctx.db.insert('users', user('kim')),
  }))
  const me = testReader(t, userId)
  const choose = (storageId: Id<'_storage'>) =>
    me.mutation(api.uploads.updateUserAvatar, {
      storageId,
      fileName: 'photo.jpg',
    })
  const photo = await t.run((ctx) => upload(ctx, userId, 1))
  await choose(photo.storageId)
  /** What is left of one file: the file itself, its owner, its records. */
  const left = (storageId = photo.storageId) =>
    t.run(async (ctx) => ({
      file: (await ctx.db.system.get(storageId)) !== null,
      owner:
        (await ctx.db
          .query('uploadOwners')
          .withIndex('by_storage', (q) => q.eq('storageId', storageId))
          .first()) !== null,
      records: (
        await ctx.db
          .query('fileUploads')
          .withIndex('by_storage', (q) => q.eq('storageId', storageId))
          .collect()
      ).length,
    }))
  const avatar = () =>
    t.run(async (ctx) => (await ctx.db.get(userId))!.avatar ?? null)
  return { t, me, userId, other, choose, photo, left, avatar }
}
const ALL = { file: true, owner: true, records: 1 }
const NOTHING = { file: false, owner: false, records: 0 }

test('a removed photo takes its file and the records of it', async () => {
  const { me, left, avatar, t, photo } = await setup()
  expect(await left()).toEqual(ALL)
  await me.mutation(api.users.clearAvatar, {})
  expect(await avatar()).toBeNull()
  expect(await left()).toEqual(NOTHING)
  expect(await t.run((ctx) => ctx.storage.getUrl(photo.storageId))).toBeNull()
})

test('a changed photo takes the file it replaces, and only that one', async () => {
  const { t, userId, choose, left, avatar } = await setup()
  const next = await t.run((ctx) => upload(ctx, userId, 2))
  await choose(next.storageId)
  expect(await avatar()).toBe(next.url)
  expect(await left()).toEqual(NOTHING)
  expect(await left(next.storageId)).toEqual(ALL)
})

test('the photo stays when the same one is chosen again', async () => {
  const { photo, choose, left, avatar } = await setup()
  await choose(photo.storageId)
  expect(await avatar()).toBe(photo.url)
  expect(await left()).toEqual({ ...ALL, records: 2 })
})

test('a photo that an article shows keeps its file', async () => {
  const { t, me, photo, left, avatar, userId } = await setup()
  await t.run(async (ctx) => {
    const article = {
      content: {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: photo.url } }],
      },
    }
    const id = await ctx.db.insert('articles', {
      slug: 'light',
      title: 'The last keeper',
      ...article,
      published: false,
      authorId: userId,
      authorUsername: 'noor',
      createdAt: 1,
      updatedAt: 1,
    })
    await syncArticleUploadReferences(ctx, id, null, article)
  })
  await me.mutation(api.users.clearAvatar, {})
  expect(await avatar()).toBeNull()
  expect(await left()).toEqual(ALL)
})

test('a photo that another account is recorded as showing keeps its file', async () => {
  const { t, me, photo, other, left } = await setup()
  await t.run((ctx) =>
    ctx.db.insert('uploadReferences', {
      storageId: photo.storageId,
      userId: other,
    })
  )
  await me.mutation(api.users.clearAvatar, {})
  expect(await left()).toEqual(ALL)
})

test('the file stays when its uses cannot be told', async () => {
  // Each change makes one thing uncertain; the photo itself always goes.
  const doubts: Record<
    string,
    (
      ctx: MutationCtx,
      owner: Doc<'uploadOwners'>,
      other: Id<'users'>
    ) => Promise<unknown>
  > = {
    // Such a file has no recorded use, whatever shows it.
    'uploaded before uses were recorded': async (ctx, owner) => {
      await ctx.db.patch(owner._id, { referencesTracked: undefined })
      for (const use of await ctx.db.query('uploadReferences').collect())
        await ctx.db.delete(use._id)
    },
    'no owner recorded': (ctx, owner) => ctx.db.delete(owner._id),
    'another account uploaded it': (ctx, owner, other) =>
      ctx.db.patch(owner._id, { userId: other }),
    'it was also stored for an article': (ctx, owner) =>
      ctx.db.insert('fileUploads', {
        storageId: owner.storageId,
        fileName: 'cover.jpg',
        fileType: 'image/jpeg',
        fileSize: 3,
        uploadType: 'article_image',
        uploadedBy: owner.userId,
        createdAt: 1,
      }),
    'no record says what it was stored for': async (ctx) => {
      for (const record of await ctx.db.query('fileUploads').collect())
        await ctx.db.delete(record._id)
    },
  }
  for (const [why, doubt] of Object.entries(doubts)) {
    const { t, me, other, left, avatar } = await setup()
    await t.run(async (ctx) =>
      doubt(ctx, (await ctx.db.query('uploadOwners').first())!, other)
    )
    await me.mutation(api.users.clearAvatar, {})
    expect(await avatar(), why).toBeNull()
    expect((await left()).file, why).toBe(true)
  }
})

test('an address that is no stored file, or a file already gone, does not stop the change', async () => {
  const { t, me, userId, photo, left, avatar } = await setup()
  await t.run((ctx) => ctx.storage.delete(photo.storageId))
  await me.mutation(api.users.clearAvatar, {})
  expect(await avatar()).toBeNull()
  expect(await left()).toEqual(NOTHING)
  for (const address of ['https://example.test/face.png', 'not an address']) {
    await t.run((ctx) => ctx.db.patch(userId, { avatar: address }))
    await me.mutation(api.users.clearAvatar, {})
    expect(await avatar()).toBeNull()
  }
})

test('the count reads every record and says what shows a file', async () => {
  const { t, photo, userId } = await setup()
  const old = await t.run(async (ctx) => {
    const { storageId, url } = await upload(ctx, userId, 2, {
      referencesTracked: undefined,
    })
    await ctx.db.insert('fileUploads', {
      storageId,
      fileName: 'old.png',
      fileType: 'image/png',
      fileSize: 3,
      uploadType: 'avatar',
      uploadedBy: userId,
      createdAt: 1,
    })
    await ctx.db.insert('articles', {
      slug: 'light',
      title: 'The last keeper',
      content: {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: url } }],
      },
      coverImage: 'https://example.test/cover.jpg',
      published: false,
      authorId: userId,
      authorUsername: 'noor',
      createdAt: 1,
      updatedAt: 1,
    })
    return { storageId, url }
  })
  const first = { cursor: null }
  const files = await t.query(internal.photoFiles.files, first)
  expect(files.done).toBe(true)
  expect(files.files).toEqual([
    {
      file: photo.storageId,
      address: photo.url,
      bytes: 4,
      used: true,
      recorded: true,
    },
    {
      file: old.storageId,
      address: old.url,
      bytes: 4,
      used: false,
      recorded: false,
    },
  ])
  expect(
    (await t.query(internal.photoFiles.accounts, first)).addresses
  ).toEqual([photo.url])
  expect(
    (await t.query(internal.photoFiles.articles, first)).addresses.sort()
  ).toEqual([old.url, 'https://example.test/cover.jpg'].sort())
})
