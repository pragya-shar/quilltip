import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, TableNames } from './_generated/dataModel'
import { internalAction, internalQuery } from './_generated/server'
import { EMAIL_MAX_LENGTH } from './lib/email'
import { HANDLE_MAX_LENGTH } from '../lib/profile/handleRules'
import {
  PROFILE_AVATAR_MAX_LENGTH,
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
} from '../lib/profile/profileRules'

// At most 8 MiB of documents per query, half the read budget.
const PAGE_SIZE = 8
type PageStatus = 'SplitRequired' | 'SplitRecommended' | null

function completePage<T extends { pageStatus?: PageStatus }>(page: T): T {
  if (
    page.pageStatus === 'SplitRequired' ||
    page.pageStatus === 'SplitRecommended'
  ) {
    throw new Error(
      'A page was not read in full, so the count stops without a result.'
    )
  }
  return page
}

const USER_LIMITS = {
  avatar: PROFILE_AVATAR_MAX_LENGTH,
  name: PROFILE_NAME_MAX_LENGTH,
  bio: PROFILE_BIO_MAX_LENGTH,
  username: HANDLE_MAX_LENGTH,
  usernameLower: HANDLE_MAX_LENGTH,
  email: EMAIL_MAX_LENGTH,
}
const userFields = {
  avatar: v.number(),
  name: v.number(),
  bio: v.number(),
  username: v.number(),
  usernameLower: v.number(),
  email: v.number(),
}
const userCounts = v.object({
  rows: v.number(),
  avatarUntrimmed: v.number(),
  ...userFields,
})
const userPage = v.object({
  counts: userCounts,
  continueCursor: v.string(),
  isDone: v.boolean(),
})
const cursor = v.union(v.string(), v.null())
const userFieldNames = Object.keys(USER_LIMITS) as Array<
  keyof typeof USER_LIMITS
>
function emptyUserCounts(): typeof userCounts.type {
  return {
    rows: 0,
    avatarUntrimmed: 0,
    avatar: 0,
    name: 0,
    bio: 0,
    username: 0,
    usernameLower: 0,
    email: 0,
  }
}

export const userFieldLimitPage = internalQuery({
  args: { cursor },
  returns: userPage,
  handler: async (ctx, { cursor }) => {
    const page = completePage(
      await ctx.db.query('users').paginate({ cursor, numItems: PAGE_SIZE })
    )
    const counts = emptyUserCounts()
    counts.rows = page.page.length
    for (const user of page.page) {
      for (const field of userFieldNames) {
        const value = user[field]
        if (typeof value === 'string' && value.length > USER_LIMITS[field])
          counts[field]++
      }
      if (user.avatar !== undefined && user.avatar !== user.avatar.trim())
        counts.avatarUntrimmed++
    }
    return { counts, continueCursor: page.continueCursor, isDone: page.isDone }
  },
})

export const countUserFieldsOverLimit = internalAction({
  args: {},
  returns: v.object({ limits: v.object(userFields), counts: userCounts }),
  handler: async (ctx) => {
    const counts = emptyUserCounts()
    const fields = Object.keys(counts) as Array<keyof typeof counts>
    let cursor: string | null = null
    for (;;) {
      const page: typeof userPage.type = await ctx.runQuery(
        internal.userFieldLimits.userFieldLimitPage,
        { cursor }
      )
      for (const field of fields) counts[field] += page.counts[field]
      if (page.isDone) return { limits: USER_LIMITS, counts }
      cursor = page.continueCursor
    }
  },
})

const COPY_LIMITS = {
  avatar: PROFILE_AVATAR_MAX_LENGTH,
  name: PROFILE_NAME_MAX_LENGTH,
  handle: HANDLE_MAX_LENGTH,
}
type Kind = keyof typeof COPY_LIMITS
const tipCopies = {
  tipperAvatar: 'avatar',
  authorAvatar: 'avatar',
  tipperName: 'name',
  authorName: 'name',
} as const

// Stored profile copies, including the legacy tip intent tables.
const COPY_FIELDS = {
  articles: {
    authorAvatar: 'avatar',
    authorName: 'name',
    authorUsername: 'handle',
  },
  readingRoomArticles: { authorName: 'name', authorUsername: 'handle' },
  highlights: {
    userAvatar: 'avatar',
    userName: 'name',
    articleAuthor: 'handle',
  },
  usernameHistory: { username: 'handle', usernameLower: 'handle' },
  articleTipIntents: tipCopies,
  highlightTipIntents: tipCopies,
  tips: tipCopies,
  highlightTips: tipCopies,
} as const satisfies { [T in TableNames]?: Partial<Record<keyof Doc<T>, Kind>> }

type CopyTable = keyof typeof COPY_FIELDS
const copyTables = Object.keys(COPY_FIELDS) as CopyTable[]
const copyTable = v.union(...copyTables.map((table) => v.literal(table)))
const copyCounts = v.object({
  rows: v.number(),
  over: v.record(v.string(), v.number()),
})
const copyPage = v.object({
  counts: copyCounts,
  continueCursor: v.string(),
  isDone: v.boolean(),
})

export const userCopyLimitPage = internalQuery({
  args: { table: copyTable, cursor },
  returns: copyPage,
  handler: async (ctx, { table, cursor }) => {
    const page = completePage(
      await ctx.db.query(table).paginate({ cursor, numItems: PAGE_SIZE })
    )
    const fields = Object.entries(COPY_FIELDS[table])
    const over = Object.fromEntries(fields.map(([field]) => [field, 0]))
    for (const row of page.page) {
      for (const [field, kind] of fields) {
        const value = (row as Record<string, unknown>)[field]
        if (typeof value === 'string' && value.length > COPY_LIMITS[kind])
          over[field]!++
      }
    }
    return {
      counts: { rows: page.page.length, over },
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})

export const countUserCopiesOverLimit = internalAction({
  args: {},
  returns: v.object({
    limits: v.object({
      avatar: v.number(),
      name: v.number(),
      handle: v.number(),
    }),
    tables: v.record(v.string(), copyCounts),
  }),
  handler: async (ctx) => {
    const tables: Record<string, typeof copyCounts.type> = {}
    for (const table of copyTables) {
      const total: typeof copyCounts.type = { rows: 0, over: {} }
      let cursor: string | null = null
      for (;;) {
        const page: typeof copyPage.type = await ctx.runQuery(
          internal.userFieldLimits.userCopyLimitPage,
          { table, cursor }
        )
        total.rows += page.counts.rows
        for (const [field, count] of Object.entries(page.counts.over)) {
          total.over[field] = (total.over[field] ?? 0) + count
        }
        if (page.isDone) break
        cursor = page.continueCursor
      }
      tables[table] = total
    }
    return { limits: COPY_LIMITS, tables }
  },
})
