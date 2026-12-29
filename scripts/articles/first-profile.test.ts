/// <reference types="vite/client" />
/**
 * The name and link a newcomer typed before signing up are saved only for
 * an account made minutes ago that still has its generated handle, by the
 * server's clock: whatever the browser kept, no other account takes them.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { FIRST_PROFILE_WINDOW_MS } from '../../lib/profile/handleRules'

const modules = import.meta.glob('../../convex/**/*.ts')
const START = Date.UTC(2026, 10, 30, 9, 0, 0)
const MINUTE = 60 * 1000

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})
afterEach(() => vi.useRealTimers())

async function account(username: string, name?: string) {
  const t = convexTest(schema, modules)
  const id = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'new@example.test',
      username,
      usernameLower: username.toLowerCase(),
      ...(name ? { name } : {}),
      createdAt: START,
      updatedAt: START,
    })
  )
  await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'kim@example.test',
      username: 'kim',
      usernameLower: 'kim',
      name: 'Kim',
      createdAt: START,
      updatedAt: START,
    })
  )
  const me = testReader(t, id)
  const row = () => t.run((ctx) => ctx.db.get(id))
  return { t, id, me, row }
}
const GENERATED = 'q6da1413b91a046bf95c'
const READER = 'reader_k7m2p'

test('the window is ten minutes', () => {
  expect(FIRST_PROFILE_WINDOW_MS).toBe(10 * MINUTE)
})

test('a fresh account with a generated handle: kept, once', async () => {
  const { id, me, row } = await account(GENERATED)
  vi.setSystemTime(START + 2 * MINUTE)
  expect(
    await me.mutation(api.handles.keepFirstProfile, {
      name: ' Noor Haddad ',
      handle: 'noor_haddad',
      forAccount: id,
    })
  ).toEqual({ kept: true, username: 'noor_haddad' })
  expect(await row()).toMatchObject({
    name: 'Noor Haddad',
    username: 'noor_haddad',
  })
  // A second call: the handle is no longer generated.
  expect(
    await me.mutation(api.handles.keepFirstProfile, {
      name: 'Someone Else',
      handle: 'someone_else',
      forAccount: id,
    })
  ).toEqual({ kept: false, reason: 'has-link' })
  expect(await row()).toMatchObject({
    name: 'Noor Haddad',
    username: 'noor_haddad',
  })
})

test("a passkey account's generated handle counts as generated", async () => {
  const { id, me } = await account(READER)
  expect(
    await me.mutation(api.handles.keepFirstProfile, {
      name: 'Noor',
      handle: 'noor',
      forAccount: id,
    })
  ).toEqual({ kept: true, username: 'noor' })
})

test('an account 11 minutes old: refused, nothing saved', async () => {
  const { id, me, row } = await account(GENERATED)
  vi.setSystemTime(START + 11 * MINUTE)
  expect(
    await me.mutation(api.handles.keepFirstProfile, {
      name: 'Noor Haddad',
      handle: 'noor_haddad',
      forAccount: id,
    })
  ).toEqual({ kept: false, reason: 'not-new' })
  const after = await row()
  expect(after?.name).toBeUndefined()
  expect(after?.username).toBe(GENERATED)
})

test('an account with a chosen link: refused, nothing saved, however new', async () => {
  const { id, me, row } = await account('old_link', 'Old Public Name')
  expect(
    await me.mutation(api.handles.keepFirstProfile, {
      name: 'Noor Haddad',
      handle: 'noor_haddad',
      forAccount: id,
    })
  ).toEqual({ kept: false, reason: 'has-link' })
  expect(await row()).toMatchObject({
    name: 'Old Public Name',
    username: 'old_link',
  })
})

test('a taken link, a bad link or a name of controls only: refused, nothing saved', async () => {
  const { id, me, row } = await account(GENERATED)
  for (const [args, reason] of [
    [{ name: 'Noor', handle: 'Kim' }, 'taken'],
    [{ name: 'Noor', handle: 'no spaces' }, 'link'],
    [{ name: 'Noor', handle: 'q0000000000000000000' }, 'link'],
    [{ name: '‮⁦‬', handle: 'noor' }, 'name'],
  ] as const)
    expect(
      await me.mutation(api.handles.keepFirstProfile, {
        ...args,
        forAccount: id,
      }),
      JSON.stringify(args)
    ).toEqual({ kept: false, reason })
  const after = await row()
  expect(after?.name).toBeUndefined()
  expect(after?.username).toBe(GENERATED)
})

test('signed out: refused as an error', async () => {
  const { t } = await account(GENERATED)
  await expect(
    t.mutation(api.handles.keepFirstProfile, { name: 'Noor', handle: 'noor' })
  ).rejects.toThrow('Not authenticated')
})
