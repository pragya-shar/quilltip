/// <reference types="vite/client" />
// The one step that marks an account by its handle, for accounts that have
// no email address.
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)

const DAY = 24 * 60 * 60 * 1000
const NOW = 1000 * DAY

const writer = (ctx: MutationCtx, username: string) =>
  ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    createdAt: 1,
    updatedAt: 1,
  })

test('an account leaves the lists when it is marked, and comes back when the mark goes', async () => {
  const t = newTest()
  await t.run(async (ctx) => {
    const authorId = await writer(ctx, 'kettle')
    await ctx.db.insert('articles', {
      slug: 'landing',
      title: 'Title landing',
      content: {
        type: 'doc',
        content: ['The kettle sang.', 'Nobody came.'].map((text) => ({
          type: 'paragraph',
          content: [{ type: 'text', text }],
        })),
      },
      published: true,
      publishedAt: NOW - DAY,
      authorId,
      authorUsername: 'kettle',
      createdAt: 1,
      updatedAt: 1,
    })
  })
  const onToday = async () =>
    (await t.query(api.today.opening, { at: NOW })).opening?.title ?? null
  const mark = (args: {
    handle: string
    apply?: boolean
    isTestAccount?: boolean
  }) => t.mutation(internal.testAccounts.setTestAccountByHandle, args)

  expect(await onToday()).toBe('Title landing')
  // A dry run says what it would do, and does nothing.
  expect(await mark({ handle: 'kettle' })).toEqual({
    matched: 1,
    changed: 1,
    applied: false,
  })
  expect(await onToday()).toBe('Title landing')
  expect(await mark({ handle: 'kettle', apply: true })).toEqual({
    matched: 1,
    changed: 1,
    applied: true,
  })
  expect(await onToday()).toBeNull()
  // Marked already: a dry run and a write both have nothing to change.
  expect(await mark({ handle: 'kettle' })).toEqual({
    matched: 1,
    changed: 0,
    applied: false,
  })
  expect(await mark({ handle: 'kettle', apply: true })).toEqual({
    matched: 1,
    changed: 0,
    applied: true,
  })
  expect(
    await mark({ handle: 'kettle', apply: true, isTestAccount: false })
  ).toEqual({ matched: 1, changed: 1, applied: true })
  expect(await onToday()).toBe('Title landing')
})

test('the mark by handle refuses anything but one exact match, and changes nothing', async () => {
  const t = newTest()
  await t.run(async (ctx) => {
    await writer(ctx, 'Kettle')
    await writer(ctx, 'twin')
    await writer(ctx, 'twin')
  })
  for (const handle of ['kettle', ' Kettle', 'Kett', '', 'twin'])
    await expect(
      t.mutation(internal.testAccounts.setTestAccountByHandle, {
        handle,
        apply: true,
      })
    ).rejects.toThrow('nothing changed')
  const marked = await t.run(async (ctx) =>
    (await ctx.db.query('users').collect()).filter((user) => user.isTestAccount)
  )
  expect(marked).toEqual([])
})
