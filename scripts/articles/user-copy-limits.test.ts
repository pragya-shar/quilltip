/// <reference types="vite/client" />
// Copies of a user's profile photo address and name in other tables (#930
// follow-up): which tables and fields hold them, and the read-only count of
// copies above the limit. In memory (convex-test), under Convex's own
// transaction limits; nothing reaches a deployment.
import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import {
  USER_COPY_FIELDS,
  USER_COPY_LIMITS,
  USER_LIMIT_PAGE_SIZE,
} from '../../convex/userFieldLimits'

const modules = import.meta.glob('../../convex/**/*.ts')

/** Field names of a schema table, from its validator. */
function fieldsOf(table: string): string[] {
  const def = (
    schema.tables as Record<
      string,
      { validator: { fields?: Record<string, unknown> } }
    >
  )[table]
  return Object.keys(def?.validator.fields ?? {})
}

/**
 * Fields named like a copy that are not one, each with the reason. Anything
 * else named `…Avatar` or `…Name` outside `users` must be counted.
 */
const NOT_COPIES: Record<string, string> = {
  'fileUploads.fileName': 'the uploaded file name, not a profile field',
}

describe('the copy tables (#930 follow-up)', () => {
  test('every counted field exists in the schema', () => {
    for (const [table, fields] of Object.entries(USER_COPY_FIELDS))
      for (const field of Object.keys(fields))
        expect(fieldsOf(table), `${table}.${field}`).toContain(field)
  })

  test('every field named like a copy of a photo or a name is counted', () => {
    const counted = new Set(
      Object.entries(USER_COPY_FIELDS).flatMap(([table, fields]) =>
        Object.keys(fields).map((field) => `${table}.${field}`)
      )
    )
    const named = Object.keys(schema.tables)
      .filter((table) => table !== 'users')
      .flatMap((table) =>
        fieldsOf(table)
          .filter((field) => /(Avatar|Name)$/.test(field))
          .map((field) => `${table}.${field}`)
      )
    expect(named.length).toBeGreaterThan(0)
    for (const name of named)
      expect(counted.has(name) || name in NOT_COPIES, name).toBe(true)
  })
})

describe('countUserCopiesOverLimit (#930 follow-up)', () => {
  const marker = 'qz7vxk9wj3'
  const long = (n: number) => `${marker}${'z'.repeat(n - marker.length)}`

  test('counts copies above each limit per table, and prints no value or id', async () => {
    // No schema: the rows hold only the fields the count reads.
    const t = convexTest({ modules, transactionLimits: true })
    const rows: Array<[string, Record<string, string>]> = [
      ['articles', { authorAvatar: long(513), authorName: long(80) }],
      ['articles', { authorAvatar: long(512), authorName: long(81) }],
      ['readingRoomArticles', { authorName: long(81) }],
      ['highlights', { userAvatar: long(513), userName: 'Reader' }],
      ['tips', { tipperAvatar: long(513), authorAvatar: long(513) }],
      ['tips', { tipperName: long(81), authorName: long(81) }],
      ['tips', { tipperAvatar: long(512), tipperName: long(80) }],
      ['highlightTips', { authorAvatar: long(600_000) }],
      ['articleTipIntents', { tipperName: long(81) }],
      ['highlightTipIntents', { authorAvatar: long(513) }],
    ]
    for (const [table, row] of rows)
      await t.run((ctx) => ctx.db.insert(table as 'tips', row as never))
    const result = await t.action(
      internal.userFieldLimits.countUserCopiesOverLimit,
      {}
    )
    expect(result.limits).toEqual({ avatar: 512, name: 80 })
    expect(result.tables).toEqual({
      articles: { rows: 2, over: { authorAvatar: 1, authorName: 1 } },
      readingRoomArticles: { rows: 1, over: { authorName: 1 } },
      highlights: { rows: 1, over: { userAvatar: 1, userName: 0 } },
      articleTipIntents: {
        rows: 1,
        over: {
          tipperAvatar: 0,
          authorAvatar: 0,
          tipperName: 1,
          authorName: 0,
        },
      },
      highlightTipIntents: {
        rows: 1,
        over: {
          tipperAvatar: 0,
          authorAvatar: 1,
          tipperName: 0,
          authorName: 0,
        },
      },
      tips: {
        rows: 3,
        over: {
          tipperAvatar: 1,
          authorAvatar: 1,
          tipperName: 1,
          authorName: 1,
        },
      },
      highlightTips: {
        rows: 1,
        over: {
          tipperAvatar: 0,
          authorAvatar: 1,
          tipperName: 0,
          authorName: 0,
        },
      },
    })
    const printed = JSON.stringify(result)
    for (let i = 0; i + 4 <= marker.length; i++)
      expect(printed).not.toContain(marker.slice(i, i + 4))
    const ids = await t.run(async (ctx) =>
      (
        await Promise.all(
          Object.keys(USER_COPY_FIELDS).map((table) =>
            ctx.db.query(table as 'tips').collect()
          )
        )
      ).flat()
    )
    for (const row of ids) expect(printed).not.toContain(row._id)
  })

  test('pages stay under the read limit with rows of almost 1 MiB', async () => {
    const t = convexTest({ modules, transactionLimits: true })
    const big = long(1_000_000)
    // More rows than fit in 16 MiB, so one page of all of them would fail.
    const ROWS = 20
    for (let n = 0; n < ROWS; n++)
      await t.run((ctx) =>
        ctx.db.insert('tips', { tipperAvatar: big } as never)
      )
    const result = await t.action(
      internal.userFieldLimits.countUserCopiesOverLimit,
      {}
    )
    expect(result.tables.tips).toMatchObject({
      rows: ROWS,
      over: { tipperAvatar: ROWS },
    })
    expect(USER_LIMIT_PAGE_SIZE * 1024 * 1024).toBeLessThan(16 * 1024 * 1024)
    expect(USER_COPY_LIMITS.avatar).toBe(512)
  }, 120_000)
})
