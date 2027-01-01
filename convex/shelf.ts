import { v } from 'convex/values'
import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { getAuthUserId } from './lib/liveSession'
import { query } from './_generated/server'
import { accountsOnce } from './lib/enrich'
import { writtenBy } from './lib/articleCredit'

/** At most this many lines (and article reads) per page. */
export const KEPT_PAGE_LIMIT = 50

const keptLineValidator = v.object({
  id: v.id('highlights'),
  text: v.string(),
  /** The article at this line: `/{username}/{slug}?highlight=<id>`. */
  href: v.string(),
  articleTitle: v.string(),
  /** Who wrote it: a name, or the writer's handle when they gave none. */
  writer: v.string(),
  at: v.number(),
})

/**
 * The Shelf's "Lines you kept": the caller's own kept lines, newest first,
 * a page at a time. Only the caller's rows (no user argument), only lines
 * not removed, and only lines whose link opens: the article is still published
 * and its writer's account is there. The link and the writer are as the
 * account has them now, never the copies on the article, which can be earlier
 * ones. Each page reads at most KEPT_PAGE_LIMIT lines, one article per line
 * and one account per writer, also over a range the caller names with an end
 * cursor. A page can hold fewer rows than asked when some articles or writers
 * are gone. Signed out: an empty, finished page.
 */
export const keptLines = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(keptLineValidator),
  handler: async (ctx, { paginationOpts }) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return { page: [], isDone: true, continueCursor: '' }
    const numItems = Math.min(
      Math.max(Math.floor(paginationOpts.numItems) || 1, 1),
      KEPT_PAGE_LIMIT
    )
    const result = await ctx.db
      .query('highlights')
      .withIndex('by_user_removed', (q) =>
        q.eq('userId', userId).eq('removedAt', undefined)
      )
      .order('desc')
      // An end cursor names a range of any size, and a page a client keeps
      // open can grow: this caps the rows read whatever the range. A page
      // cut by the cap says `SplitRequired` and gives the `splitCursor`.
      .paginate({
        ...paginationOpts,
        numItems,
        maximumRowsRead: KEPT_PAGE_LIMIT,
      })
    const accountOf = accountsOnce(ctx)
    const page = []
    for (const line of result.page) {
      const article = await ctx.db.get(line.articleId)
      if (!article?.published || !article.slug.trim()) continue
      const account = await accountOf(article.authorId)
      const username = account?.username.trim()
      if (!username) continue
      page.push({
        id: line._id,
        text: line.text,
        href: `/${encodeURIComponent(username)}/${encodeURIComponent(
          article.slug
        )}?highlight=${encodeURIComponent(line._id)}`,
        articleTitle: article.title,
        writer: await writtenBy(
          ctx,
          article._id,
          account?.name?.trim() || username
        ),
        at: line.createdAt,
      })
    }
    return { ...result, page }
  },
})

/**
 * The Shelf's way to You: the caller's own name and avatar, nothing else.
 * One read of the caller's user document. Null when signed out. `name` is
 * null when the person gave none (the link then shows a neutral mark).
 */
export const you = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      name: v.union(v.string(), v.null()),
      avatar: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const user = await ctx.db.get(userId)
    if (!user) return null
    return {
      name: user.name?.trim() || null,
      avatar: user.avatar?.trim() || null,
    }
  },
})
