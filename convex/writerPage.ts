import { v } from 'convex/values'
import { getAuthUserId } from './lib/liveSession'
import { query } from './_generated/server'
import { creditBy } from '../lib/library/credit'
import { estimateArticleReadingMinutes } from '../lib/reading-time'
import { isArticleListingReady } from './lib/articleListingReady'
import { creditOf } from './lib/articleCredit'
import { smallPhoto } from './lib/photoCopy'
import { verifiedStellarAddress } from './lib/walletVerification'
import { fallbackOpeningOf, firstSentence, openingOf } from './lib/todayOpening'

/** The most articles one read returns; "Show more articles" adds 10. */
export const WRITER_PAGE_MAX_ARTICLES = 100
export const WRITER_PAGE_ARTICLES = 10

const rowValidator = v.object({
  articleId: v.id('articles'),
  slug: v.string(),
  title: v.string(),
  href: v.string(),
  /** The article's first sentence, as Today shows it. */
  first: v.string(),
  readMinutes: v.number(),
  publishedAt: v.number(),
  /** Who wrote it, where Quilltip put the text up itself. */
  by: v.optional(v.string()),
  /** The fields that change on an edit, for the tip bar's live check. */
  updatedAt: v.number(),
  contentVersion: v.optional(v.number()),
})

/**
 * The writer page's one public read: who the writer is (name, bio,
 * picture), the verified payout address a tip from the page's dock is
 * signed to (as the article read gives it; null when none, and never
 * shown), and their newest published articles. No counts, no NFT fields.
 * Read on the server with no account,
 * so it is the same for every reader. Null for an unknown handle (the page
 * then checks for a moved one).
 */
export const page = query({
  args: { username: v.string(), limit: v.optional(v.number()) },
  returns: v.union(
    v.null(),
    v.object({
      writer: v.object({
        userId: v.id('users'),
        username: v.string(),
        name: v.string(),
        bio: v.union(v.string(), v.null()),
        avatar: v.union(v.string(), v.null()),
        /** The small copy of the photo, where there is one. */
        avatarSmall: v.union(v.string(), v.null()),
        /** Where a tip is paid. Null without an article on this page: a
         * reader's wallet is not published by their name. */
        payTo: v.union(v.string(), v.null()),
        /** The writer's own links, under the rule of `payTo`: left out
         * without an article on this page, and when there is none. */
        links: v.optional(v.array(v.string())),
        /** Set for a test account: the page opens from its link, and asks
         * search engines to leave it out. */
        unlisted: v.optional(v.literal(true)),
        /** Set for an account Quilltip made: no person writes here. It is
         * known by its articles, whose credits say that Quilltip put them
         * up. */
        sample: v.optional(v.literal(true)),
      }),
      articles: v.array(rowValidator),
      /** More published articles exist past `limit`. */
      more: v.boolean(),
    })
  ),
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query('users')
      .withIndex('by_username', (q) => q.eq('username', args.username))
      .first()
    const username = user?.username?.trim()
    if (!user || !username) return null
    const limit = Math.max(
      1,
      Math.min(
        WRITER_PAGE_MAX_ARTICLES,
        Math.floor(args.limit ?? WRITER_PAGE_ARTICLES)
      )
    )
    // Newest publication first, read in that order, so an old draft
    // published last is never cut off. One more than asked tells whether
    // there are more.
    const docs = await ctx.db
      .query('articles')
      .withIndex('by_author_published_date', (q) =>
        q.eq('authorId', user._id).eq('published', true)
      )
      .order('desc')
      .take(limit + 1)
    const rows = []
    for (const article of docs) {
      if (article.publishedAt === undefined || !article.published) continue
      if (!article.slug.trim() || !isArticleListingReady(article)) continue
      const opening =
        openingOf(article.content) ?? fallbackOpeningOf(article.content)
      const lead = opening?.paragraphs[0]
      const credit = await creditOf(ctx, article._id)
      rows.push({
        articleId: article._id,
        slug: article.slug,
        title: article.title.trim(),
        href: `/${encodeURIComponent(username)}/${encodeURIComponent(article.slug)}`,
        first: lead ? firstSentence(lead) : '',
        readMinutes:
          article.readTime ?? estimateArticleReadingMinutes(article.content),
        publishedAt: article.publishedAt,
        ...(credit ? { by: creditBy(credit) } : {}),
        updatedAt: article.updatedAt,
        ...(article.contentVersion !== undefined
          ? { contentVersion: article.contentVersion }
          : {}),
      })
    }
    rows.sort((a, b) => b.publishedAt - a.publishedAt)
    return {
      writer: {
        userId: user._id,
        username,
        name: user.name?.trim() || username,
        bio: user.bio?.trim() || null,
        avatar: user.avatar ?? null,
        avatarSmall: await smallPhoto(ctx, user),
        payTo: rows.length > 0 ? verifiedStellarAddress(user) : null,
        ...(rows.length > 0 && user.links?.length ? { links: user.links } : {}),
        ...(user.isTestAccount ? { unlisted: true as const } : {}),
        ...(rows.some((row) => row.by) ? { sample: true as const } : {}),
      },
      articles: rows.slice(0, limit),
      more: docs.length > limit,
    }
  },
})

/** Whether the signed-in caller is this writer: the page's own view. */
export const isOwn = query({
  args: { userId: v.id('users') },
  returns: v.boolean(),
  handler: async (ctx, args) => (await getAuthUserId(ctx)) === args.userId,
})
