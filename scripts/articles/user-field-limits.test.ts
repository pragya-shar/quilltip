/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { expect, test, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import type { QueryCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import {
  userCopyLimitPage,
  userFieldLimitPage,
} from '../../convex/userFieldLimits'

const modules = import.meta.glob('../../convex/**/*.ts')
const marker = 'audit-legacy-fixture'
const text = (length: number) => marker.padEnd(length, 'x')
const stamps = { createdAt: 1, updatedAt: 1 }

test('the user audit counts stored field lengths and avatar padding across pages', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    for (let i = 0; i < 8; i++) {
      await ctx.db.insert('users', {
        name: text(50),
        username: text(30),
        usernameLower: text(30),
        bio: text(500),
        avatar: text(512),
        ...stamps,
      })
    }
    await ctx.db.insert('users', {
      name: text(51),
      username: text(31),
      usernameLower: text(31),
      bio: text(501),
      avatar: ' ' + text(512),
      email: text(255),
      ...stamps,
    })
  })
  expect(
    await t.action(internal.userFieldLimits.countUserFieldsOverLimit, {})
  ).toEqual({
    limits: {
      avatar: 512,
      bio: 500,
      email: 254,
      name: 50,
      username: 30,
      usernameLower: 30,
    },
    counts: {
      rows: 9,
      avatar: 1,
      avatarUntrimmed: 1,
      bio: 1,
      email: 1,
      name: 1,
      username: 1,
      usernameLower: 1,
    },
  })
})

test('the copy audit reports numeric fields for every copy table and spans pages', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      username: 'writer',
      ...stamps,
    })
    for (let i = 0; i < 9; i++) {
      const delta = i === 8 ? 1 : 0
      await ctx.db.insert('articles', {
        authorId,
        authorAvatar: text(512 + delta),
        authorName: text(50 + delta),
        authorUsername: text(30 + delta),
        title: 'A fixture article',
        slug: 'fixture-article-' + i,
        published: false,
        content: {},
        ...stamps,
      })
    }
    await ctx.db.insert('authAccounts', {
      userId: authorId,
      provider: 'password',
      providerAccountId: text(255),
      emailVerified: text(255),
      emailKey: text(255),
    })
    await ctx.db.insert('authAccounts', {
      userId: authorId,
      provider: 'passkey',
      providerAccountId: text(255),
    })
    await ctx.db.insert('usernameHistory', {
      userId: authorId,
      username: text(31),
      usernameLower: text(31),
      retiredAt: 1,
    })
  })
  const emptyTips = {
    rows: 0,
    over: { authorAvatar: 0, authorName: 0, tipperAvatar: 0, tipperName: 0 },
  }
  expect(
    await t.action(internal.userFieldLimits.countUserCopiesOverLimit, {})
  ).toEqual({
    limits: { avatar: 512, name: 50, handle: 30, email: 254 },
    tables: {
      articles: {
        rows: 9,
        over: { authorAvatar: 1, authorName: 1, authorUsername: 1 },
      },
      readingRoomArticles: {
        rows: 0,
        over: { authorName: 0, authorUsername: 0 },
      },
      highlights: {
        rows: 0,
        over: { userAvatar: 0, userName: 0, articleAuthor: 0 },
      },
      usernameHistory: { rows: 1, over: { username: 1, usernameLower: 1 } },
      authAccounts: {
        rows: 2,
        over: { providerAccountId: 1, emailVerified: 1, emailKey: 1 },
      },
      articleTipIntents: emptyTips,
      highlightTipIntents: emptyTips,
      tips: emptyTips,
      highlightTips: emptyTips,
    },
  })
})

test.each(['SplitRequired', 'SplitRecommended'] as const)(
  'both audit page handlers refuse a %s page',
  async (pageStatus) => {
    const paginate = vi.fn().mockResolvedValue({ page: [], pageStatus })
    const ctx = { db: { query: () => ({ paginate }) } } as unknown as QueryCtx
    const args = { table: 'articles', cursor: null }
    for (const fn of [userFieldLimitPage, userCopyLimitPage]) {
      const { _handler } = fn as unknown as {
        _handler(
          ctx: QueryCtx,
          args: { table: string; cursor: null }
        ): Promise<unknown>
      }
      await expect(_handler(ctx, args)).rejects.toThrow(
        'A page was not read in full'
      )
    }
    expect(paginate).toHaveBeenCalledTimes(2)
    expect(paginate).toHaveBeenCalledWith({ cursor: null, numItems: 8 })
  }
)
