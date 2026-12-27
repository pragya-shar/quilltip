/**
 * The reader's supporter number on an article: "You're supporter 12 of this
 * article." Read only, and private to the reader who owns the receipt.
 *
 * The number is the reader's place among the article's tipper rows
 * (`tipperMemberships`, scope `article`), in (`_creationTime`, `_id`) order,
 * rows at 0 included, plus one. A reader's row is made on their first
 * counted tip and only patched later, so a repeat tip, a repeated sync or
 * another reader's failed tip never moves the number. A receipt that does
 * not count now has no number; the reader's receipts that count keep theirs,
 * and a new counted tip brings the same number back.
 *
 * An account marked as a test account is no supporter, as in the usage
 * figures (convex/betaMetrics.ts): its receipts have no number, and the
 * numbers after it leave it out from the moment it is marked.
 *
 * It names no one and shows no amount: the reader learns only how many
 * readers tipped the article before them.
 */
import { v } from 'convex/values'
import { getAuthUserId } from '@convex-dev/auth/server'
import { query } from './_generated/server'
import {
  receiptCounted,
  receiptOfRequest,
  receiptReader,
} from './lib/receiptParties'
import { loadTestAccountIds } from './lib/testAccounts'

/** At most this many tipper rows of one article are read; past it, null. */
export const SUPPORTER_SCAN_LIMIT = 2_000

export const mine = query({
  args: { requestId: v.string() },
  returns: v.union(v.null(), v.object({ number: v.number() })),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const receipt = await receiptOfRequest(ctx, args.requestId)
    if (!receipt) return null
    // The caller owns the receipt's account and is the tip row's tipper.
    if ((await receiptReader(ctx, receipt)) !== userId) return null
    const row = await ctx.db.get(receipt.tipRowId)
    if (!row || row.tipperId !== userId) return null
    // The answer is per receipt: a tip that does not count now has none,
    // even while the reader's other tips on the article count.
    if (!(await receiptCounted(ctx, receipt))) return null

    const own = await ctx.db
      .query('tipperMemberships')
      .withIndex('by_scope_key', (q) =>
        q
          .eq('scope', 'article')
          .eq('articleId', receipt.articleId)
          .eq('passageId', null)
          .eq('readerKey', `u:${userId}`)
      )
      .unique()
    if (!own || own.liveTips <= 0) return null

    const tests = await loadTestAccountIds(ctx)
    if (tests.has(userId)) return null
    const testKeys = new Set([...tests].map((id) => `u:${id}`))
    const rows = await ctx.db
      .query('tipperMemberships')
      .withIndex('by_scope_key', (q) =>
        q
          .eq('scope', 'article')
          .eq('articleId', receipt.articleId)
          .eq('passageId', null)
      )
      .take(SUPPORTER_SCAN_LIMIT + 1)
    if (rows.length > SUPPORTER_SCAN_LIMIT) return null
    let before = 0
    for (const each of rows) {
      if (testKeys.has(each.readerKey)) continue
      if (
        each._creationTime < own._creationTime ||
        (each._creationTime === own._creationTime && each._id < own._id)
      )
        before += 1
    }
    return { number: before + 1 }
  },
})
