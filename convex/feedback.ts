import { ConvexError, v, type Infer } from 'convex/values'
import { getAuthUserId } from '@convex-dev/auth/server'
import { internal } from './_generated/api'
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
} from './_generated/server'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { postResendEmail } from './lib/resendEmail'

export const FEEDBACK_MIN_LENGTH = 10
export const FEEDBACK_MAX_LENGTH = 2_000
export const FEEDBACK_LIMIT_PER_HOUR = 5
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** The page path the account page files a deletion request under. */
export const DELETION_REQUEST_PAGE_PATH = '/you/delete'
/**
 * Notices sent a day, per kind, each with its own counter. The notices share
 * the reset mail's provider key, so they stay far below its daily allowance,
 * and a burst of ordinary feedback cannot spend a deletion request's notices.
 */
export const FEEDBACK_NOTICE_DAILY_BUDGET = { deletion: 10, feedback: 10 }
/** A provider call that has not answered by then is given up. */
export const FEEDBACK_NOTICE_TIMEOUT_MS = 10_000
/** Each count in `counts` stops here. */
export const FEEDBACK_COUNT_CAP = 1_000

const categoryValidator = v.union(
  v.literal('bug'),
  v.literal('idea'),
  v.literal('question'),
  v.literal('other')
)

function cleanPath(path: string | undefined): string | undefined {
  if (!path || !path.startsWith('/')) return undefined
  // Drop query strings and fragments; they can carry personal data.
  return path.split(/[?#]/)[0]!.slice(0, 200)
}

export const submit = mutation({
  args: {
    category: categoryValidator,
    message: v.string(),
    pagePath: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new ConvexError('Log in to send feedback.')

    const message = args.message.trim()
    if (message.length < FEEDBACK_MIN_LENGTH) {
      throw new ConvexError(
        `Write at least ${FEEDBACK_MIN_LENGTH} characters so we can act on it.`
      )
    }
    if (message.length > FEEDBACK_MAX_LENGTH) {
      throw new ConvexError(
        `Keep feedback under ${FEEDBACK_MAX_LENGTH.toLocaleString('en-US')} characters.`
      )
    }

    const limit = await consumeFixedWindow(
      ctx,
      `feedback:${userId}`,
      FEEDBACK_LIMIT_PER_HOUR,
      HOUR_MS
    )
    if (!limit.ok) {
      const minutes = Math.max(1, Math.ceil(limit.retryAfterMs / 60_000))
      throw new ConvexError(
        `You've sent a lot of feedback this hour. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
      )
    }

    const pagePath = cleanPath(args.pagePath)
    await ctx.db.insert('feedback', {
      userId,
      category: args.category,
      message,
      pagePath,
      status: 'new',
      createdAt: Date.now(),
    })
    // The notice runs on its own after this commits, so a failed or slow
    // send cannot fail, delay or undo the submit. It carries the kind only.
    await ctx.scheduler.runAfter(0, internal.feedback.sendNotice, {
      kind: pagePath === DELETION_REQUEST_PAGE_PATH ? 'deletion' : 'feedback',
    })
    return { ok: true as const }
  },
})

const noticeKindValidator = v.union(
  v.literal('deletion'),
  v.literal('feedback')
)
type NoticeKind = Infer<typeof noticeKindValidator>

/**
 * The notice mail is fixed text: nothing from the row, the sender or their
 * account is in it. Whoever reads it reads the row on the backend.
 */
export function feedbackNoticeEmail(kind: NoticeKind) {
  return kind === 'deletion'
    ? {
        subject: 'Quilltip: a deletion request arrived',
        text: 'A new account deletion request is in the feedback table with status new, page path /you/delete. Read it on the backend; this mail carries none of its content.',
      }
    : {
        subject: 'Quilltip: new feedback arrived',
        text: 'A new row is in the feedback table with status new. Read it on the backend; this mail carries none of its content.',
      }
}

/** Counts one notice against its kind's daily budget; false when spent. */
export const claimNoticeSlot = internalMutation({
  args: { kind: noticeKindValidator },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const limit = await consumeFixedWindow(
      ctx,
      `feedback-notice:${args.kind}`,
      FEEDBACK_NOTICE_DAILY_BUDGET[args.kind],
      DAY_MS
    )
    return limit.ok
  },
})

/**
 * Tells the one address in `SUPPORT_NOTICE_TO` that a row arrived. Every
 * outcome is a fixed log line without the address; the action never throws.
 */
export const sendNotice = internalAction({
  args: { kind: noticeKindValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const to = process.env.SUPPORT_NOTICE_TO?.trim()
    if (!to) {
      console.warn('[feedback] notice not configured')
      return null
    }
    const key = process.env.AUTH_RESEND_KEY
    if (!key) {
      console.warn('[feedback] notice not sent', { reason: 'unavailable' })
      return null
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const claimed = await ctx.runMutation(internal.feedback.claimNoticeSlot, {
        kind: args.kind,
      })
      if (!claimed) {
        console.warn('[feedback] notice not sent', { reason: 'limit' })
        return null
      }
      timer = setTimeout(() => controller.abort(), FEEDBACK_NOTICE_TIMEOUT_MS)
      const response = await postResendEmail(
        key,
        { to, ...feedbackNoticeEmail(args.kind) },
        { signal: controller.signal }
      )
      if (!response.ok) {
        console.warn('[feedback] notice not sent', { reason: 'rejected' })
      }
    } catch {
      console.warn('[feedback] notice not sent', {
        reason: controller.signal.aborted ? 'timeout' : 'error',
      })
    } finally {
      clearTimeout(timer)
    }
    return null
  },
})

/** Owner tool: newest feedback first. */
export const listRecent = internalQuery({
  args: {
    status: v.optional(v.union(v.literal('new'), v.literal('reviewed'))),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(1, args.limit ?? 50), 200)
    const rows = await ctx.db
      .query('feedback')
      .withIndex('by_status_created', (q) =>
        q.eq('status', args.status ?? 'new')
      )
      .order('desc')
      .take(limit)
    return Promise.all(
      rows.map(async (row) => {
        const user = await ctx.db.get(row.userId)
        return {
          id: row._id,
          category: row.category,
          message: row.message,
          pagePath: row.pagePath,
          createdAt: row.createdAt,
          username: user?.username,
          isTestAccount: user?.isTestAccount === true,
        }
      })
    )
  },
})

const cappedCount = v.object({ count: v.number(), capped: v.boolean() })

/**
 * Owner tool: numbers only. Each count stops at `FEEDBACK_COUNT_CAP`;
 * `capped` says more rows exist than the count shows. Deletion requests are
 * counted among the new rows read for the first count, so when that count is
 * capped the deletion count is capped too.
 */
export const counts = internalQuery({
  args: {},
  returns: v.object({
    new: cappedCount,
    reviewed: cappedCount,
    newDeletionRequests: cappedCount,
  }),
  handler: async (ctx) => {
    const read = (status: 'new' | 'reviewed') =>
      ctx.db
        .query('feedback')
        .withIndex('by_status_created', (q) => q.eq('status', status))
        .take(FEEDBACK_COUNT_CAP + 1)
    const capped = (n: number, more = false) => ({
      count: Math.min(n, FEEDBACK_COUNT_CAP),
      capped: more || n > FEEDBACK_COUNT_CAP,
    })
    const fresh = await read('new')
    const reviewed = await read('reviewed')
    const deletions = fresh
      .slice(0, FEEDBACK_COUNT_CAP)
      .filter((row) => row.pagePath === DELETION_REQUEST_PAGE_PATH).length
    return {
      new: capped(fresh.length),
      reviewed: capped(reviewed.length),
      newDeletionRequests: capped(deletions, fresh.length > FEEDBACK_COUNT_CAP),
    }
  },
})

export const markReviewed = internalMutation({
  args: { id: v.id('feedback') },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, { status: 'reviewed' })
  },
})
