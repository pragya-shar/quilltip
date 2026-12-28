import { ConvexError, v } from 'convex/values'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from './_generated/server'
import { findPasswordAccount } from './auth'
import { buildSearchContent } from './lib/articleListing'
import { deliveryEmail, normalizeEmail } from './lib/email'
import { emailDomain, normalizeDomain } from './lib/internalAccounts'

// Test-account flag. Only internal functions can set it, so it is changed
// from the Convex dashboard or CLI by someone with deployment access:
//   bunx convex run testAccounts:setTestAccount '{"email":"qa@example.test","isTestAccount":true}'
// The public lists (Today, search, Read next, topics, writers, the sitemap)
// leave these accounts out; their pages still open from a link.
// New accounts whose email domain is in INTERNAL_ACCOUNT_EMAIL_DOMAINS are
// flagged at sign-up (convex/lib/internalAccounts.ts). Existing accounts are
// flagged with backfillInternalAccountsByDomain, which never runs on its own.

export const setTestAccount = internalMutation({
  args: {
    userId: v.optional(v.id('users')),
    email: v.optional(v.string()),
    isTestAccount: v.boolean(),
  },
  returns: v.object({ userId: v.id('users'), isTestAccount: v.boolean() }),
  handler: async (ctx, args) => {
    let user = args.userId ? await ctx.db.get(args.userId) : null
    if (!user && args.email) {
      // A password account keeps its address as entered: find it as sign-in
      // does (exact address, then lookup key). When that names accounts but
      // not one of them (addresses that differ only by case), or cannot
      // tell, nothing is chosen: pass the userId. Only when no password
      // account has the address: the user's email as given, then in the
      // lower case older accounts were stored in.
      const account = await findPasswordAccount(ctx, args.email)
      if (account.account) user = await ctx.db.get(account.account.userId)
      else if (account.overCap)
        throw new Error(
          'Too many accounts have no lookup key to tell which account this address names; pass the userId'
        )
      else if (account.exists)
        throw new Error(
          'This address names more than one account; pass the userId'
        )
      for (const email of [
        deliveryEmail(args.email),
        normalizeEmail(args.email),
      ]) {
        if (user || !email) continue
        user = await ctx.db
          .query('users')
          .withIndex('by_email', (q) => q.eq('email', email))
          .first()
      }
    }
    if (!user) throw new Error('User not found')
    await ctx.db.patch(user._id, {
      isTestAccount: args.isTestAccount,
      updatedAt: Date.now(),
    })
    return { userId: user._id, isTestAccount: args.isTestAccount }
  },
})

/** The one account with this exact handle. */
async function accountAt(ctx: MutationCtx, handle: string) {
  const [user, another] = await ctx.db
    .query('users')
    .withIndex('by_username', (q) => q.eq('username', handle))
    .take(2)
  if (!user) throw new Error('No account has this handle; nothing changed')
  if (another)
    throw new Error(
      'More than one account has this handle; nothing changed. Pass the userId to setTestAccount'
    )
  return user
}

/**
 * Sets the flag on the one account with this exact handle, for accounts that
 * have no email address (a passkey account). A dry run unless `apply` is
 * true, and `applied` in the answer says which it was. Refuses when no account
 * or more than one has the handle. Returns counts only, never the account.
 *   bunx convex run testAccounts:setTestAccountByHandle '{"handle":"qa_writer"}'
 * `isTestAccount: false` takes the flag off again.
 */
export const setTestAccountByHandle = internalMutation({
  args: {
    handle: v.string(),
    isTestAccount: v.optional(v.boolean()),
    apply: v.optional(v.boolean()),
  },
  returns: v.object({
    matched: v.number(),
    changed: v.number(),
    applied: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const user = await accountAt(ctx, args.handle)
    const wanted = args.isTestAccount ?? true
    const applied = args.apply === true
    if ((user.isTestAccount === true) === wanted)
      return { matched: 1, changed: 0, applied }
    if (applied)
      await ctx.db.patch(user._id, {
        isTestAccount: wanted,
        updatedAt: Date.now(),
      })
    return { matched: 1, changed: 1, applied }
  },
})

/**
 * Takes the published articles of one marked account out of the full-text
 * index of search (`inSearch: false`), or puts them back. Search shows none of
 * them either way, but passes over each one that matches, whole article by
 * whole article. A dry run unless `apply` is true. Counts only.
 *   bunx convex run testAccounts:setArticlesInSearch '{"handle":"qa_writer","inSearch":false}'
 *
 * Only a marked account's articles can be taken out: those of any other would
 * vanish from search. So before a mark is taken off, put the articles back.
 * That works without the mark too, if the mark went first.
 *
 * An article that the account publishes again is back in the index; a dry run
 * counts it.
 */
export const setArticlesInSearch = internalMutation({
  args: {
    handle: v.string(),
    inSearch: v.boolean(),
    apply: v.optional(v.boolean()),
  },
  returns: v.object({
    matched: v.number(),
    articles: v.number(),
    changed: v.number(),
    applied: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const user = await accountAt(ctx, args.handle)
    if (!args.inSearch && user.isTestAccount !== true)
      throw new Error(
        'This account is not marked as a test account; nothing changed'
      )
    const articles = await ctx.db
      .query('articles')
      .withIndex('by_author_published', (q) =>
        q.eq('authorId', user._id).eq('published', true)
      )
      .collect()
    const applied = args.apply === true
    let changed = 0
    for (const {
      _id,
      title,
      excerpt,
      tags,
      content,
      searchContent,
    } of articles) {
      if ((searchContent !== undefined) === args.inSearch) continue
      changed++
      if (applied)
        await ctx.db.patch(_id, {
          searchContent: args.inSearch
            ? buildSearchContent(title, excerpt, { tags, content })
            : undefined,
        })
    }
    return { matched: 1, articles: articles.length, changed, applied }
  },
})

export const listTestAccounts = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('users')
      .withIndex('by_test_account', (q) => q.eq('isTestAccount', true))
      .collect()
    return rows.map((user) => ({
      id: user._id,
      username: user.username,
      email: user.email,
    }))
  },
})

const BACKFILL_PAGE = 200

/**
 * Flags existing accounts whose email domain equals `domain` (exact match,
 * ignoring case; subdomains do not match). A dry run unless `apply` is true.
 * Sets the flag only, never clears it, so running it again changes nothing.
 * Reads one page of users per call; pass `continueCursor` back until
 * `isDone`.
 */
export const backfillInternalAccountsByDomain = internalMutation({
  args: {
    domain: v.string(),
    apply: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    domain: v.string(),
    applied: v.boolean(),
    matched: v.number(),
    flagged: v.number(),
    alreadyFlagged: v.number(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const domain = normalizeDomain(args.domain)
    if (!domain) {
      throw new ConvexError({
        code: 'INVALID_DOMAIN',
        message: 'Give one domain name, for example example.com.',
      })
    }
    const applied = args.apply === true
    const page = await ctx.db
      .query('users')
      .paginate({ cursor: args.cursor ?? null, numItems: BACKFILL_PAGE })
    let matched = 0
    let flagged = 0
    let alreadyFlagged = 0
    const now = Date.now()
    for (const user of page.page) {
      if (emailDomain(user.email) !== domain) continue
      matched += 1
      if (user.isTestAccount === true) {
        alreadyFlagged += 1
        continue
      }
      flagged += 1
      if (applied) {
        await ctx.db.patch(user._id, { isTestAccount: true, updatedAt: now })
      }
    }
    return {
      domain,
      applied,
      matched,
      flagged,
      alreadyFlagged,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})
