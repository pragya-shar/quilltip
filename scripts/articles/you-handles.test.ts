/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')
const appPages = Object.keys(import.meta.glob('../../app/**/page.tsx'))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** Every first path segment the application serves a page at. */
const ROUTE_SEGMENTS = [
  ...new Set(
    appPages
      .map(
        (file) =>
          file
            .replace('../../app/', '')
            .split('/')
            .filter((segment) => !/^\(.*\)$/.test(segment))[0]
      )
      .filter(
        (segment): segment is string =>
          !!segment && segment !== 'page.tsx' && !segment.startsWith('[')
      )
  ),
].sort()

async function setup() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const me = await ctx.db.insert('users', {
      email: 'kim@example.test',
      name: 'Kim Moreau',
      username: 'kim',
      usernameLower: 'kim',
      createdAt: 1,
      updatedAt: 1,
    })
    const other = await ctx.db.insert('users', {
      email: 'noor@example.test',
      name: 'Noor',
      username: 'noor',
      usernameLower: 'noor',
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

test('the app serves pages at you and shelf, so the list below is real', () => {
  expect(ROUTE_SEGMENTS).toContain('you')
  expect(ROUTE_SEGMENTS).toContain('shelf')
})

test.each(ROUTE_SEGMENTS)(
  'the server refuses the route segment %s as a handle, in any case',
  async (segment) => {
    const { t, ids, me } = await setup()
    for (const handle of [segment, segment.toUpperCase()]) {
      const check = await me.query(api.handles.checkHandle, { handle })
      expect(check.status).toBe('invalid')
      await expect(
        me.mutation(api.handles.changeHandle, { handle })
      ).rejects.toThrow()
    }
    const after = await t.run((ctx) => ctx.db.get(ids.me))
    expect(after?.username).toBe('kim')
  }
)

test('a handle change and a profile save touch only the caller', async () => {
  const { t, ids, me } = await setup()
  await me.mutation(api.handles.changeHandle, { handle: 'kim_moreau' })
  await me.mutation(api.users.updateProfile, {
    name: 'Kim M.',
    bio: 'Rivers and winters.',
  })
  const [mine, theirs] = await t.run(async (ctx) => [
    await ctx.db.get(ids.me),
    await ctx.db.get(ids.other),
  ])
  expect(mine).toMatchObject({
    username: 'kim_moreau',
    name: 'Kim M.',
    bio: 'Rivers and winters.',
  })
  expect(theirs).toMatchObject({ username: 'noor', name: 'Noor' })
  expect(theirs?.bio).toBeUndefined()
})

test('signed out, nothing can be written', async () => {
  const { t } = await setup()
  await expect(
    t.mutation(api.handles.changeHandle, { handle: 'someone' })
  ).rejects.toThrow()
  await expect(
    t.mutation(api.users.updateProfile, { name: 'Someone' })
  ).rejects.toThrow()
})

test('the server checks the profile fields itself', async () => {
  const { me } = await setup()
  await expect(
    me.mutation(api.users.updateProfile, { name: '   ' })
  ).rejects.toThrow('Enter the name readers will see.')
  await expect(
    me.mutation(api.users.updateProfile, { bio: 'x'.repeat(501) })
  ).rejects.toThrow()
  await expect(
    me.mutation(api.handles.changeHandle, { handle: 'noor' })
  ).rejects.toThrow('That handle is taken.')
})
