import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalAction, internalQuery } from './_generated/server'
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
    const page = await ctx.db
      .query('users')
      .paginate({ cursor, numItems: USER_LIMIT_PAGE_SIZE })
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
