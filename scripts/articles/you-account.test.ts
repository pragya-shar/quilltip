/// <reference types="vite/client" />
// The account functions You calls, on the server (convex-test, in memory):
// each acts on the signed-in caller only, a photo is set only through an
// upload the caller owns, and handles, names and lines keep their rules.
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { updateUserAvatar } from '../../convex/uploads'

const modules = import.meta.glob('../../convex/**/*.ts')

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const me = await ctx.db.insert('users', {
      email: 'kim@example.test',
      name: 'Kim',
      username: 'ada_r',
      usernameLower: 'ada_r',
      avatar: 'https://example.convex.cloud/api/storage/kept',
      createdAt: 1,
      updatedAt: 1,
    })
    const other = await ctx.db.insert('users', {
      email: 'noor@example.test',
      name: 'Noor',
      username: 'noor',
      usernameLower: 'noor',
      bio: 'Noor bio',
      createdAt: 1,
      updatedAt: 1,
    })
    return { me, other }
  })
  return {
    t,
    ids,
    me: testReader(t, ids.me),
  }
}

test('every account function refuses an account chosen by the caller', async () => {
  const { t, ids, me } = await setup()
  const target = { userId: ids.other }
  const calls: [string, () => Promise<unknown>][] = [
    [
      'users.updateProfile',
      () =>
        me.mutation(api.users.updateProfile, {
          name: 'X',
          ...target,
        } as never),
    ],
    [
      'users.clearAvatar',
      () => me.mutation(api.users.clearAvatar, target as never),
    ],
    [
      'users.getCurrentUser',
      () => me.query(api.users.getCurrentUser, target as never),
    ],
    [
      'handles.changeHandle',
      () =>
        me.mutation(api.handles.changeHandle, {
          handle: 'zed_q',
          ...target,
        } as never),
    ],
    [
      'handles.checkHandle',
      () =>
        me.query(api.handles.checkHandle, {
          handle: 'zed_q',
          ...target,
        } as never),
    ],
    [
      'feedback.submit',
      () =>
        me.mutation(api.feedback.submit, {
          category: 'other',
          message: 'Please delete my Quilltip account.',
          ...target,
        } as never),
    ],
  ]
  for (const [name, call] of calls) {
    const refused = await call().then(
      () => false,
      (error: unknown) => /extra field|validator/i.test(String(error))
    )
    expect(refused, name).toBe(true)
  }
  const theirs = await t.run((ctx) => ctx.db.get(ids.other))
  expect(theirs).toMatchObject({ name: 'Noor', username: 'noor' })
})

test('a photo is set only through an upload the caller owns', async () => {
  const { t, ids, me } = await setup()
  // An address of any kind is refused: the profile takes no avatar.
  for (const avatar of [
    'https://tracker.convex.site/pixel.png',
    'javascript:alert(1)',
    'https://example.convex.cloud/api/storage/someone-else',
  ])
    await expect(
      me.mutation(api.users.updateProfile, { avatar } as never)
    ).rejects.toThrow(/extra field|validator/i)
  // Another account's upload is refused too.
  const storageId = await t.run(async (ctx) => {
    const id = await ctx.storage.store(new Blob([PNG], { type: 'image/png' }))
    await ctx.db.insert('uploadOwners', {
      storageId: id,
      userId: ids.other,
      fileType: 'image/png',
      referencesTracked: true,
    })
    return id
  })
  await expect(
    me.mutation(api.uploads.updateUserAvatar, { storageId, fileName: 'x.png' })
  ).rejects.toThrow('Upload ownership could not be verified')
  const mine = await t.run((ctx) => ctx.db.get(ids.me))
  expect(mine?.avatar).toBe('https://example.convex.cloud/api/storage/kept')
})

test('a handle is ASCII letters, digits and underscores: look-alikes are refused', async () => {
  const { me } = await setup()
  for (const handle of [
    'аda_x', // Cyrillic a
    'ada​x', // zero-width space
    'ｋｉｍ', // full-width
    'adā_x', // a with macron
    'ada-x',
    'ada.x',
    '_adax',
    'ab',
    'a'.repeat(31),
    'ada‮x', // right-to-left override
  ]) {
    const check = await me.query(api.handles.checkHandle, { handle })
    expect(check.status, JSON.stringify(handle)).toBe('invalid')
    await expect(
      me.mutation(api.handles.changeHandle, { handle })
    ).rejects.toThrow()
  }
})

test('an owned avatar checks the generated address before writing profile or upload metadata', async () => {
  const { t, ids, me } = await setup()
  const storageId = await t.run(async (ctx) => {
    const id = await ctx.storage.store(new Blob([PNG], { type: 'image/png' }))
    await ctx.db.insert('uploadOwners', {
      storageId: id,
      userId: ids.me,
      fileType: 'image/png',
      referencesTracked: true,
    })
    return id
  })
  const { _handler } = updateUserAvatar as unknown as {
    _handler(
      ctx: MutationCtx,
      args: { storageId: Id<'_storage'>; fileName: string }
    ): Promise<{ avatarUrl: string | null }>
  }
  const mockStorageUrl = (url: string) =>
    me.run((ctx) =>
      _handler(
        {
          ...ctx,
          storage: { ...ctx.storage, getUrl: async () => url },
        },
        { storageId, fileName: 'avatar.png' }
      )
    )
  const address =
    `https://example.convex.cloud/api/storage/${storageId}`.padEnd(512, 'x')
  await expect(mockStorageUrl(address + 'x')).rejects.toThrow(
    'Profile photo address can be up to 512 characters.'
  )
  const before = await t.run(async (ctx) => ({
    avatar: (await ctx.db.get(ids.me))?.avatar,
    uploads: await ctx.db.query('fileUploads').collect(),
  }))
  expect(before).toEqual({
    avatar: 'https://example.convex.cloud/api/storage/kept',
    uploads: [],
  })

  expect(await mockStorageUrl(` ${address} `)).toEqual({ avatarUrl: address })
  expect((await t.run((ctx) => ctx.db.get(ids.me)))?.avatar).toBe(address)
})

test('a chosen handle never has the shape of a made-up one', async () => {
  const { me } = await setup()
  for (const handle of ['q0123456789abcdef012', 'Q0123456789ABCDEF012']) {
    const check = await me.query(api.handles.checkHandle, { handle })
    expect(check.status, handle).toBe('invalid')
    await expect(
      me.mutation(api.handles.changeHandle, { handle })
    ).rejects.toThrow()
  }
  // A handle that only starts with q is fine.
  const saved = await me.mutation(api.handles.changeHandle, {
    handle: 'quiet_reader',
  })
  expect(saved.username).toBe('quiet_reader')
})

test('a name and a line keep no control or direction characters', async () => {
  const { t, ids, me } = await setup()
  await me.mutation(api.users.updateProfile, {
    name: 'Kim‮gnp.exe\u0000‏',
    bio: ' line one\u0007‮ and more ⁦',
  })
  const row = await t.run((ctx) => ctx.db.get(ids.me))
  expect(row?.name).toBe('Kimgnp.exe')
  expect(row?.bio).toBe('line one and more')
  // Only such characters: nothing is left of the name, which is refused.
  await expect(
    me.mutation(api.users.updateProfile, { name: '‮\u0000' })
  ).rejects.toThrow()
})

test('a legacy profile value stays untouched when another field changes', async () => {
  const { t, ids, me } = await setup()
  const name = 'x'.repeat(51)
  await t.run((ctx) => ctx.db.patch(ids.me, { name }))
  await me.mutation(api.users.updateProfile, { name, bio: 'Edited bio' })
  expect(await t.run((ctx) => ctx.db.get(ids.me))).toMatchObject({
    name,
    bio: 'Edited bio',
  })
})

test('new article snapshots bound legacy presentation and leave the source as stored', async () => {
  const { t, ids, me } = await setup()
  await t.run((ctx) =>
    ctx.db.patch(ids.me, {
      name: 'x'.repeat(51),
      avatar: 'x'.repeat(513),
    })
  )
  const id = await me.mutation(api.articles.saveDraft, {
    title: 'Profile limit fixture',
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  })
  await t.run(async (ctx) => {
    const article = await ctx.db.get(id)
    expect(article?.authorName).toBe('x'.repeat(50))
    expect(article?.authorAvatar).toBeUndefined()
    expect(article?.authorUsername).toBe('ada_r')
    expect((await ctx.db.get(ids.me))?.name).toHaveLength(51)
  })
})

test('a deletion request is stored with its own page path', async () => {
  const { t, ids, me } = await setup()
  await me.mutation(api.feedback.submit, {
    category: 'other',
    message: 'Please delete my Quilltip account.',
    pagePath: '/you/delete',
  })
  const rows = await t.run((ctx) => ctx.db.query('feedback').collect())
  expect(rows.map((row) => [row.userId, row.pagePath])).toEqual([
    [ids.me, '/you/delete'],
  ])
})

async function addPasskey(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  stage: 'pending' | 'deployed' | 'failed'
) {
  await t.run(async (ctx) => {
    await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: `cred-${stage}`,
      publicKey: 'pk',
      publicKeyRaw: '04',
      userHandle: 'handle',
      rpId: 'localhost',
      counter: 0,
      backupEligible: false,
      backedUp: false,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: 'CPASSKEYACCOUNT',
        salt: '00',
        deployer: 'GDEPLOYER',
        network: 'testnet',
        stage,
        attempts: 0,
        updatedAt: 1,
      },
      createdAt: 1,
      lastUsedAt: 1,
    })
  })
}

test('getCurrentUser says whether the caller has a passkey account; no public read says it', async () => {
  const { t, ids, me } = await setup()
  const mine = await me.query(api.users.getCurrentUser, {})
  expect(mine?._id).toBe(ids.me)
  expect(mine?.passkeyAccount).toBe(false)
  expect(mine).not.toHaveProperty('hashedPassword')

  // A passkey account on its way counts; one that failed does not.
  await addPasskey(t, ids.other, 'failed')
  const noor = testReader(t, ids.other)
  expect((await noor.query(api.users.getCurrentUser, {}))?.passkeyAccount).toBe(
    false
  )
  await addPasskey(t, ids.me, 'pending')
  expect((await me.query(api.users.getCurrentUser, {}))?.passkeyAccount).toBe(
    true
  )
  // The caller's answer is about the caller only.
  expect((await noor.query(api.users.getCurrentUser, {}))?.passkeyAccount).toBe(
    false
  )

  // Signed out: nothing.
  expect(await t.query(api.users.getCurrentUser, {})).toBeNull()
  // The public profile read never carries it, for anyone who asks.
  for (const asker of [t, noor]) {
    const shown = await asker.query(api.users.getUserByUsername, {
      username: 'ada_r',
    })
    expect(shown?.name).toBe('Kim')
    expect(shown).not.toHaveProperty('passkeyAccount')
  }
})
