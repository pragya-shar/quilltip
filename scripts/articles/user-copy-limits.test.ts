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

type Validator = {
  kind: string
  members?: Validator[]
  element?: Validator
  fields?: Record<string, Validator>
  key?: Validator
  value?: Validator
}
const tables = schema.tables as unknown as Record<
  string,
  { validator: { fields?: Record<string, Validator> } }
>

/** Field names of a schema table, from its validator. */
function fieldsOf(table: string): string[] {
  return Object.keys(tables[table]?.validator.fields ?? {})
}

/**
 * A text field outside `users` whose name says it comes from a person: a
 * user, author, tipper, writer, reader, owner, minter, creator, recipient
 * or sender prefix; `Author` inside the name; `avatar` or `handle` in any
 * case and position; a `Name` ending; `username` in either case; or search
 * grams built from those.
 */
const FROM_A_PERSON =
  /^(user|author|tipper|writer|reader|owner|minter|creator|recipient|sender)|Author|[Aa]vatar|[Hh]andle|Name$|^name$|[Uu]sername|^grams$/

/**
 * The text fields of one table that the rule finds, at any depth: inside an
 * object (`table.field.sub`), an array (`table.field[]`), a union or a
 * record (`table.field.<key>` for a value, `table.field.<key name>` for the
 * key itself). The rule reads the nearest field name.
 */
function fromAPerson(table: string, fields: Record<string, Validator>) {
  const found = new Set<string>()
  const walk = (v: Validator, at: string, field: string) => {
    if (v.kind === 'object')
      for (const [key, sub] of Object.entries(v.fields ?? {}))
        walk(sub, `${at}.${key}`, key)
    else if (v.kind === 'union')
      for (const member of v.members ?? []) walk(member, at, field)
    else if (v.kind === 'array' && v.element) walk(v.element, `${at}[]`, field)
    else if (v.kind === 'record') {
      // A record's keys are text too: walk the key type under the field's
      // own name, and the value under `<key>`.
      if (v.key) walk(v.key, `${at}.<key name>`, field)
      if (v.value) walk(v.value, `${at}.<key>`, field)
    } else if (v.kind === 'string' && FROM_A_PERSON.test(field)) found.add(at)
  }
  for (const [field, v] of Object.entries(fields))
    walk(v, `${table}.${field}`, field)
  return [...found]
}

/**
 * Fields that match FROM_A_PERSON but are not a stored copy of user-row
 * text, each with the reason. Anything else must be counted.
 */
const NOT_COPIES: Record<string, string> = {
  'fileUploads.fileName': 'the uploaded file name, not a profile field',
  'articles.writerNotes':
    'the writer’s own notes on a draft, not user-row text',
  'readingRoomArticles.grams':
    'search grams derived from title, name and handle; empty above 1,024 characters (readingRoomIndex.ts)',
  'readingRoomWriters.grams':
    'search grams derived from name and handle; empty above 1,024 characters (readingRoomIndex.ts)',
  'tips.onChainAuthorAddress': 'a Stellar address from the chain',
  'tips.expectedAuthorAddress': 'a verified Stellar address',
  'highlightTips.onChainAuthorAddress': 'a Stellar address from the chain',
  'highlightTips.expectedAuthorAddress': 'a verified Stellar address',
  'articleNFTs.ownerAddress': 'a Stellar address',
  'articleNFTs.minterAddress': 'a Stellar address',
  'articleNFTs.ownerEventId': 'a chain event id',
  'chainArticles.authorAddress': 'a Stellar address',
  'chainArticles.pendingAuthor': 'a Stellar address',
  'tabAccounts.readerAddress': 'a Stellar address',
  'tabReceipts.writerAddress': 'a Stellar address',
  'tabVouchers.readerAddress': 'a Stellar address',
  'tabVouchers.writerAddress': 'a Stellar address',
  'tabClaims.recipient': 'a Stellar address',
  // Nested fields.
  'chainArticles.splits[].recipient': 'a Stellar address',
  'chainSubmissions.expectedArticle.author': 'a Stellar address',
  'chainSubmissions.expectedArticle.newAuthor': 'a Stellar address',
  'chainSubmissions.expectedArticle.splits[].recipient': 'a Stellar address',
  'tabReserveReleases.pairs[].writerAddress': 'a Stellar address',
  'authorEarnings.lifetimeRebuild.writers[]':
    'writer Stellar addresses of a totals rebuild',
  // A bare name that is not a person's.
  'tags.name': 'a tag, not a person',
  'waitlist.name':
    'the name typed on the waitlist form, not a copy of a user row',
  'chainLeases.name': 'the name of a background job lease',
}

describe('the copy tables (#930 follow-up)', () => {
  test('every counted field exists in the schema', () => {
    for (const [table, fields] of Object.entries(USER_COPY_FIELDS))
      for (const field of Object.keys(fields))
        expect(fieldsOf(table), `${table}.${field}`).toContain(field)
  })

  test('every text field that comes from a person is counted or listed with a reason', () => {
    const counted = new Set(
      Object.entries(USER_COPY_FIELDS).flatMap(([table, fields]) =>
        Object.keys(fields).map((field) => `${table}.${field}`)
      )
    )
    const named = Object.keys(tables)
      .filter((table) => table !== 'users')
      .flatMap((table) =>
        fromAPerson(table, tables[table]!.validator.fields ?? {})
      )
    for (const name of named)
      expect(counted.has(name) || name in NOT_COPIES, name).toBe(true)
    // Each exception is still in the schema and still matches the rule.
    for (const name of Object.keys(NOT_COPIES))
      expect(named, name).toContain(name)
    // The rule finds the handle copies and the old handles.
    for (const name of [
      'articles.authorUsername',
      'readingRoomArticles.authorUsername',
      'highlights.articleAuthor',
      'usernameHistory.username',
      'usernameHistory.usernameLower',
    ])
      expect(named, name).toContain(name)
  })

  test('the rule finds a photo address or a handle in any case and position', () => {
    const text: Validator = { kind: 'string' }
    // Invented fields, in no table: each must be flagged.
    expect(
      fromAPerson('invented', {
        avatarUrl: text,
        handle: text,
        userHandle: text,
        previousHandle: { kind: 'union', members: [text, { kind: 'null' }] },
        count: { kind: 'float64' },
        name: text,
        reader: {
          kind: 'object',
          fields: { name: text, note: text, avatar: text },
        },
        readers: {
          kind: 'array',
          element: { kind: 'object', fields: { displayName: text } },
        },
        byWriter: {
          kind: 'record',
          key: text,
          value: { kind: 'object', fields: { name: text } },
        },
        authorTotals: {
          kind: 'record',
          key: text,
          value: { kind: 'float64' },
        },
        maybe: {
          kind: 'union',
          members: [
            { kind: 'null' },
            { kind: 'object', fields: { userName: text } },
          ],
        },
      })
    ).toEqual([
      'invented.avatarUrl',
      'invented.handle',
      'invented.userHandle',
      'invented.previousHandle',
      'invented.name',
      'invented.reader.name',
      'invented.reader.avatar',
      'invented.readers[].displayName',
      'invented.byWriter.<key>.name',
      'invented.authorTotals.<key name>',
      'invented.maybe.userName',
    ])
  })

  test('the pages and the actions are internal, and nothing in the module is public', async () => {
    const exported = await import('../../convex/userFieldLimits')
    const exposure: Record<string, string> = {}
    for (const [name, value] of Object.entries(exported)) {
      const fn = value as { isPublic?: boolean; isInternal?: boolean }
      if (fn?.isPublic) exposure[name] = 'public'
      else if (fn?.isInternal) exposure[name] = 'internal'
    }
    expect(exposure).toEqual({
      userFieldLimitPage: 'internal',
      countUserFieldsOverLimit: 'internal',
      userCopyLimitPage: 'internal',
      countUserCopiesOverLimit: 'internal',
    })
  })
})

describe('countUserCopiesOverLimit (#930 follow-up)', () => {
  const marker = 'qz7vxk9wj3'
  const long = (n: number) => `${marker}${'z'.repeat(n - marker.length)}`

  test('counts copies above each limit per table, and prints no value or id', async () => {
    // No schema: the rows hold only the fields the count reads.
    const t = convexTest({ modules, transactionLimits: true })
    const rows: Array<[string, Record<string, string>]> = [
      [
        'articles',
        {
          authorAvatar: long(513),
          authorName: long(50),
          authorUsername: long(30),
        },
      ],
      [
        'articles',
        {
          authorAvatar: long(512),
          authorName: long(51),
          authorUsername: long(31),
        },
      ],
      [
        'readingRoomArticles',
        { authorName: long(51), authorUsername: long(31) },
      ],
      [
        'highlights',
        { userAvatar: long(513), userName: 'Reader', articleAuthor: long(31) },
      ],
      ['usernameHistory', { username: long(31), usernameLower: long(30) }],
      ['usernameHistory', { username: long(30), usernameLower: long(31) }],
      ['tips', { tipperAvatar: long(513), authorAvatar: long(513) }],
      ['tips', { tipperName: long(51), authorName: long(51) }],
      ['tips', { tipperAvatar: long(512), tipperName: long(50) }],
      ['highlightTips', { authorAvatar: long(600_000) }],
      ['articleTipIntents', { tipperName: long(51) }],
      ['highlightTipIntents', { authorAvatar: long(513) }],
    ]
    for (const [table, row] of rows)
      await t.run((ctx) => ctx.db.insert(table as 'tips', row as never))
    const result = await t.action(
      internal.userFieldLimits.countUserCopiesOverLimit,
      {}
    )
    expect(result.limits).toEqual({ avatar: 512, name: 50, handle: 30 })
    expect(result.tables).toEqual({
      articles: {
        rows: 2,
        over: { authorAvatar: 1, authorName: 1, authorUsername: 1 },
      },
      readingRoomArticles: {
        rows: 1,
        over: { authorName: 1, authorUsername: 1 },
      },
      highlights: {
        rows: 1,
        over: { userAvatar: 1, userName: 0, articleAuthor: 1 },
      },
      usernameHistory: { rows: 2, over: { username: 1, usernameLower: 1 } },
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
    // At most half the 16 MiB read limit, as for the image host count.
    expect(USER_LIMIT_PAGE_SIZE * 1024 * 1024).toBeLessThanOrEqual(
      (16 * 1024 * 1024) / 2
    )
    expect(USER_COPY_LIMITS.avatar).toBe(512)
  }, 120_000)
})
