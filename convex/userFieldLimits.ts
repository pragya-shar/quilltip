import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalAction, internalQuery } from './_generated/server'
import { requireCompletePage } from './lib/completePage'
import { EMAIL_MAX_LENGTH } from './lib/email'
import {
  PROFILE_AVATAR_MAX_LENGTH,
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  SIGN_UP_NAME_MAX_LENGTH,
} from '../lib/profile/profileRules'
import { HANDLE_MAX_LENGTH } from '../lib/profile/handleRules'

/**
 * Read-only check of existing user rows against the text limits the writes
 * now hold (#930; the list is in docs/security/user-field-limits.md). It
 * counts rows above each limit, and avatars stored with spaces at either
 * end. Counts only: no value, id, name, email or address.
 *
 *   npx convex run userFieldLimits:countUserFieldsOverLimit
 *
 * The deployment is the one the CLI is pointed at; the function takes no
 * argument and writes nothing.
 */

/**
 * Rows per page. A row is at most 1 MiB, so a page stays under the 16 MiB
 * a query may read even when every row on it is that large.
 */
export const USER_LIMIT_PAGE_SIZE = 8

/** Each count: rows whose field, as stored, is longer than the limit. */
export const USER_FIELD_LIMITS = {
  avatar: PROFILE_AVATAR_MAX_LENGTH,
  name: PROFILE_NAME_MAX_LENGTH,
  nameSignUp: SIGN_UP_NAME_MAX_LENGTH,
  bio: PROFILE_BIO_MAX_LENGTH,
  username: HANDLE_MAX_LENGTH,
  usernameLower: HANDLE_MAX_LENGTH,
  email: EMAIL_MAX_LENGTH,
} as const

type Key = keyof typeof USER_FIELD_LIMITS
const FIELD: Record<Key, keyof Doc<'users'>> = {
  avatar: 'avatar',
  name: 'name',
  nameSignUp: 'name',
  bio: 'bio',
  username: 'username',
  usernameLower: 'usernameLower',
  email: 'email',
}
const KEYS = Object.keys(USER_FIELD_LIMITS) as Key[]

const countsValidator = v.object({
  rows: v.number(),
  avatar: v.number(),
  name: v.number(),
  nameSignUp: v.number(),
  bio: v.number(),
  username: v.number(),
  usernameLower: v.number(),
  email: v.number(),
  avatarUntrimmed: v.number(),
})
export type UserFieldCounts = typeof countsValidator.type

const zero = (): UserFieldCounts => ({
  rows: 0,
  avatar: 0,
  name: 0,
  nameSignUp: 0,
  bio: 0,
  username: 0,
  usernameLower: 0,
  email: 0,
  avatarUntrimmed: 0,
})

/** One page of user rows, counted. Called by `countUserFieldsOverLimit`. */
export const userFieldLimitPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    counts: countsValidator,
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { cursor }) => {
    // A page Convex did not read in full stops the count.
    const page = requireCompletePage(
      await ctx.db
        .query('users')
        .paginate({ cursor, numItems: USER_LIMIT_PAGE_SIZE })
    )
    const counts = zero()
    for (const user of page.page) {
      counts.rows += 1
      for (const key of KEYS) {
        const value = user[FIELD[key]]
        if (typeof value === 'string' && value.length > USER_FIELD_LIMITS[key])
          counts[key] += 1
      }
      if (typeof user.avatar === 'string' && user.avatar !== user.avatar.trim())
        counts.avatarUntrimmed += 1
    }
    return {
      counts,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})

/** Every user row, page by page: the counts above, and the limits used. */
export const countUserFieldsOverLimit = internalAction({
  args: {},
  returns: v.object({
    limits: v.object({
      avatar: v.number(),
      name: v.number(),
      nameSignUp: v.number(),
      bio: v.number(),
      username: v.number(),
      usernameLower: v.number(),
      email: v.number(),
    }),
    counts: countsValidator,
  }),
  handler: async (ctx) => {
    const counts = zero()
    let cursor: string | null = null
    for (;;) {
      const page: {
        counts: UserFieldCounts
        continueCursor: string
        isDone: boolean
      } = await ctx.runQuery(internal.userFieldLimits.userFieldLimitPage, {
        cursor,
      })
      for (const key of Object.keys(counts) as (keyof UserFieldCounts)[])
        counts[key] += page.counts[key]
      if (page.isDone) break
      cursor = page.continueCursor
    }
    return { limits: { ...USER_FIELD_LIMITS }, counts }
  },
})

/**
 * Copies of a user's profile photo address, name or handle kept in other
 * tables (#930 follow-up). Each copy is taken from the user row, or from an
 * article's copy, when its row is written, so a copy is as long as the
 * source was then. `avatar` copies are held to the profile photo limit;
 * `name` copies (`name`, or the handle when there is no name) to the
 * sign-up name limit, the longest any write accepts; `handle` copies, and
 * the old handles kept after a rename, to the handle limit.
 * docs/security/user-field-limits.md lists the copy sites.
 */
type CopyKind = 'avatar' | 'name' | 'handle'

export const USER_COPY_FIELDS = {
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
  articleTipIntents: {
    tipperAvatar: 'avatar',
    authorAvatar: 'avatar',
    tipperName: 'name',
    authorName: 'name',
  },
  highlightTipIntents: {
    tipperAvatar: 'avatar',
    authorAvatar: 'avatar',
    tipperName: 'name',
    authorName: 'name',
  },
  tips: {
    tipperAvatar: 'avatar',
    authorAvatar: 'avatar',
    tipperName: 'name',
    authorName: 'name',
  },
  highlightTips: {
    tipperAvatar: 'avatar',
    authorAvatar: 'avatar',
    tipperName: 'name',
    authorName: 'name',
  },
} as const satisfies Record<string, Record<string, CopyKind>>

export const USER_COPY_LIMITS = {
  avatar: PROFILE_AVATAR_MAX_LENGTH,
  name: SIGN_UP_NAME_MAX_LENGTH,
  handle: HANDLE_MAX_LENGTH,
} as const

type CopyTable = keyof typeof USER_COPY_FIELDS
const COPY_TABLES = Object.keys(USER_COPY_FIELDS) as CopyTable[]
const copyTable = v.union(
  v.literal('articles'),
  v.literal('readingRoomArticles'),
  v.literal('highlights'),
  v.literal('usernameHistory'),
  v.literal('articleTipIntents'),
  v.literal('highlightTipIntents'),
  v.literal('tips'),
  v.literal('highlightTips')
)
const copyCounts = v.object({
  rows: v.number(),
  over: v.record(v.string(), v.number()),
})
type CopyCounts = typeof copyCounts.type

/** One page of one copy table, counted. Called by `countUserCopiesOverLimit`. */
export const userCopyLimitPage = internalQuery({
  args: { table: copyTable, cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    counts: copyCounts,
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { table, cursor }) => {
    const fields = USER_COPY_FIELDS[table] as Record<string, CopyKind>
    // A page Convex did not read in full stops the count.
    const page = requireCompletePage(
      await ctx.db
        .query(table)
        .paginate({ cursor, numItems: USER_LIMIT_PAGE_SIZE })
    )
    const counts: CopyCounts = {
      rows: 0,
      over: Object.fromEntries(Object.keys(fields).map((f) => [f, 0])),
    }
    for (const row of page.page) {
      counts.rows += 1
      for (const [field, kind] of Object.entries(fields)) {
        const value = (row as Record<string, unknown>)[field]
        if (typeof value === 'string' && value.length > USER_COPY_LIMITS[kind])
          counts.over[field]! += 1
      }
    }
    return {
      counts,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})

/**
 * Every copy table, page by page: per table, its rows and the rows above
 * the limit in each copied field. Counts and limits only.
 *
 *   npx convex run userFieldLimits:countUserCopiesOverLimit
 */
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
    const tables: Record<string, CopyCounts> = {}
    for (const table of COPY_TABLES) {
      const total: CopyCounts = { rows: 0, over: {} }
      let cursor: string | null = null
      for (;;) {
        const page: {
          counts: CopyCounts
          continueCursor: string
          isDone: boolean
        } = await ctx.runQuery(internal.userFieldLimits.userCopyLimitPage, {
          table,
          cursor,
        })
        total.rows += page.counts.rows
        for (const [field, n] of Object.entries(page.counts.over))
          total.over[field] = (total.over[field] ?? 0) + n
        if (page.isDone) break
        cursor = page.continueCursor
      }
      tables[table] = total
    }
    return { limits: { ...USER_COPY_LIMITS }, tables }
  },
})
