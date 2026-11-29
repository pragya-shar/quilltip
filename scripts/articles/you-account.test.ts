/// <reference types="vite/client" />
// The account functions You calls, on the server (convex-test, in memory):
// each acts on the signed-in caller only, a photo is set only through an
// upload the caller owns, and handles, names and lines keep their rules.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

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
    me: t.withIdentity({ subject: `${ids.me}|session` }),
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
