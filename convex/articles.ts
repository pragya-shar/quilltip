import { ConvexError, v } from 'convex/values'
import { articleProfileCopies } from './lib/profileCopies'
import { verifiedTipFilter } from './lib/verifiedTips'
import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import schema from './schema'
import { canDeleteDraft } from '../lib/articles/articleDeletion'
import {
  PUBLISHED_ARTICLE_LOCKED_MESSAGE,
  isArticleLocked,
} from '../lib/articles/publishedLock'
import type { Doc, Id } from './_generated/dataModel'
import {
  query,
  mutation,
  internalMutation,
  type QueryCtx,
} from './_generated/server'
import { getAuthUserId } from './lib/liveSession'
import { READING_ROOM_HYDRATION_SIZE } from '../lib/articles/readingRoomSearchBatch'
import { estimateArticleReadingMinutes } from '../lib/reading-time'
import { enrichWithUser, type PublicUser } from './lib/enrich'
import {
  readingRoomRankValidator,
  syncReadingRoomArticle,
} from './lib/readingRoomIndex'
import { syncArticleUploadReferences } from './lib/uploadReferences'
import { storedArticleContent } from './lib/articleContent'
import { withShownCover } from './lib/articleImages'
import { smallPhoto } from './lib/photoCopy'
import { smallCover } from './lib/coverCopy'
import { verifiedStellarAddress } from './lib/walletVerification'
import { storageForViewer } from './permanentStorage'
import {
  ARTICLE_SCHEMA,
  CanonicalArticleError,
  articleContentHashHex,
} from './lib/chain/ids'
import { CanonicalJsonError } from './lib/chain/canonicalJson'
import { generateUniqueArticleSlugForAuthor } from './lib/articleSlug'
import {
  buildSearchContent,
  removeTagLinksForArticle,
  replaceTagLinksForArticle,
} from './lib/articleListing'
import { creditOf } from './lib/articleCredit'
import { isPlaceholderArticleTitle } from './lib/articleTitle'
import { isArticleListingReady } from './lib/articleListingReady'
import { normalizeBrowsePage } from './lib/articleBrowseSort'
import { extractTextFromTiptapJson } from './lib/tiptapContent'
import {
  loadTestAccountIds,
  placesOf,
  publishedAround,
} from './lib/testAccounts'
import { scheduleShareReconcile } from './shares'
import { forgetDraftClientIds } from './lib/write/clientIds'
import { nextUpdatedAt } from './lib/write/clock'
import { syncDeskRow } from './lib/write/deskRow'

const WRITER_NOTES_MAX_LENGTH = 5000
/** `createArticle` makes drafts only; `write.publish` publishes them. */
export const CREATE_PUBLISHED_REFUSAL =
  'Cannot publish: save the article as a draft, then publish it.'

/**
 * An article row without its private fields: the writer's notes, and the
 * stored tip total in USD. Readers see that an article was tipped, never how
 * much; no client reads the total, so the writer's own reads drop it too.
 * The row's copy of the writer's photo address stays behind as well: it is
 * the address at the last save, so it would name a photo the writer has
 * removed since. The `author` of an answer has the present one.
 */
function withoutPrivateFields<
  T extends {
    writerNotes?: string
    totalTipsUsd?: number
    authorAvatar?: string
  },
>(article: T): Omit<T, 'writerNotes' | 'totalTipsUsd' | 'authorAvatar'> {
  const {
    writerNotes: _writerNotes,
    totalTipsUsd: _totalTipsUsd,
    authorAvatar: _authorAvatar,
    ...rest
  } = article
  return rest
}

// Validation helper for article input
function validateArticleInput(args: {
  title: string
  excerpt?: string
  tags?: string[]
  writerNotes?: string
}) {
  if (!args.title || args.title.trim().length === 0) {
    throw new Error('Title is required')
  }
  if (args.title.length > 200) {
    throw new Error('Title must be 200 characters or less')
  }
  if (args.excerpt && args.excerpt.length > 500) {
    throw new Error('Excerpt must be 500 characters or less')
  }
  if (args.tags) {
    if (args.tags.length > 10) {
      throw new Error('Maximum 10 tags allowed')
    }
    for (const tag of args.tags) {
      if (tag.length > 50) {
        throw new Error('Each tag must be 50 characters or less')
      }
    }
  }
  if (args.writerNotes && args.writerNotes.length > WRITER_NOTES_MAX_LENGTH) {
    throw new Error(
      `Writer notes must be ${WRITER_NOTES_MAX_LENGTH} characters or less`
    )
  }
}

const browseSortValidator = v.union(
  v.literal('newest'),
  v.literal('oldest'),
  v.literal('title')
)

const readingRoomFilters = {
  tag: v.optional(v.string()),
  author: v.optional(v.string()),
  category: v.optional(
    v.union(v.literal('stories'), v.literal('thoughts'), v.literal('anecdotes'))
  ),
  bookmarkIds: v.optional(v.array(v.string())),
}

async function loadReadingRoomArticle(
  ctx: QueryCtx,
  id: Id<'articles'>,
  authors: Map<Id<'users'>, PublicUser | null>
) {
  const article = await ctx.db.get(id)
  if (!article?.published || !isArticleListingReady(article)) return null
  if (!authors.has(article.authorId)) {
    authors.set(article.authorId, await enrichWithUser(ctx, article.authorId))
  }
  return {
    ...withShownCover(withoutPrivateFields(article)),
    // Cards are public: only a finished upload (#679).
    ...storageForViewer(article, false),
    readTime: estimateArticleReadingMinutes(article.content),
    author: authors.get(article.authorId) ?? null,
  }
}

type ReadingRoomCard = NonNullable<
  Awaited<ReturnType<typeof loadReadingRoomArticle>>
>

/**
 * The next three have no page: the Reading Room they served is gone. Each read
 * every published article in full for any caller. They answer an empty list,
 * in the shape a tab opened long ago expects, and read nothing. Remove them
 * when they are no longer called.
 */
export const listArticles = query({
  args: {
    page: v.optional(v.number()),
    limit: v.optional(v.number()),
    ...readingRoomFilters,
    search: v.optional(v.string()),
    view: v.optional(v.literal('latest')),
    sort: v.optional(browseSortValidator),
    searchByWriterOrTitle: v.optional(v.boolean()),
    allowSearchScan: v.optional(v.boolean()),
  },
  handler: async (_ctx, args) => {
    const { page, limit } = normalizeBrowsePage(args)
    return {
      articles: [] as ReadingRoomCard[],
      total: 0,
      page,
      limit,
      totalPages: 0,
      browseMeta: {},
    }
  },
})

export const scanReadingRoomSearch = query({
  args: {
    ...readingRoomFilters,
    search: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(readingRoomRankValidator),
  handler: async () => ({ page: [], isDone: true, continueCursor: '' }),
})

export const loadReadingRoomSearchPage = query({
  args: { ids: v.array(v.id('articles')) },
  returns: v.array(
    schema.tables.articles.validator
      .omit('writerNotes', 'authorAvatar')
      .extend({
        _id: v.id('articles'),
        _creationTime: v.number(),
        readTime: v.number(),
        author: v.union(
          v.object({
            id: v.id('users'),
            username: v.string(),
            name: v.optional(v.string()),
            avatar: v.optional(v.string()),
          }),
          v.null()
        ),
      })
  ),
  handler: async (ctx, { ids }) => {
    if (ids.length > READING_ROOM_HYDRATION_SIZE)
      throw new Error('Too many article IDs')
    const hidden = await loadTestAccountIds(ctx)
    const authors = new Map<Id<'users'>, PublicUser | null>()
    const articles = []
    for (const id of ids) {
      const article = await loadReadingRoomArticle(ctx, id, authors)
      if (article && !hidden.has(article.authorId)) articles.push(article)
    }
    return articles
  },
})

export const loadReadingRoomWriterOptions = query({
  args: { ids: v.array(v.id('articles')) },
  returns: v.array(
    v.object({ username: v.string(), name: v.union(v.string(), v.null()) })
  ),
  handler: async (ctx, { ids }) => {
    if (ids.length > READING_ROOM_HYDRATION_SIZE)
      throw new Error('Too many article IDs')
    const writers = []
    for (const id of ids) {
      const article = await ctx.db.get(id)
      if (!article?.published || !isArticleListingReady(article)) continue
      const user = await ctx.db.get(article.authorId)
      if (!user || user.isTestAccount) continue
      const username = user.username.trim()
      if (username) writers.push({ username, name: user.name ?? null })
    }
    return writers
  },
})

// The most articles Read next looks at, and how many more it passes over
// when they are test accounts' own.
const READ_NEXT_SCAN = 50
const READ_NEXT_PASSED = 200

// With no article ID, give the server three public suggestions. It can
// exclude any current article and show the first two without another read.
// Three different articles can all be by one writer. Older pages still
// ask for two suggestions for a specific article. In those calls, the
// article being read counts toward the number looked at.
// Test accounts stay out of both answers even if a small index row is stale.
export const getReadNextArticles = query({
  args: { articleId: v.optional(v.id('articles')) },
  returns: v.array(
    v.object({
      id: v.id('articles'),
      title: v.string(),
      slug: v.string(),
      username: v.string(),
      opening: v.string(),
    })
  ),
  handler: async (ctx, { articleId }) => {
    const wanted = articleId === undefined ? 3 : 2
    const next = []
    const authors = new Map<Id<'users'>, Doc<'users'> | null>()
    let scanned = 0
    let passed = 0
    const places = (await placesOf(ctx, await loadTestAccountIds(ctx))).filter(
      (place) => place.articleId !== articleId
    )
    for await (const article of publishedAround(ctx, places)) {
      if (++scanned > READ_NEXT_SCAN) break
      if (article._id === articleId || !isArticleListingReady(article)) continue
      if (!authors.has(article.authorId))
        authors.set(article.authorId, await ctx.db.get(article.authorId))
      const author = authors.get(article.authorId)
      if (author?.isTestAccount) {
        if (++passed > READ_NEXT_PASSED) break
        scanned--
        continue
      }
      if (!author?.username.trim() || !article.slug.trim()) continue
      const text = extractTextFromTiptapJson(article.content)
        .replace(/\s+/g, ' ')
        .trim()
      const opening = (
        text.match(/^[^.!?]+[.!?]/)?.[0] ||
        article.excerpt?.trim() ||
        text
      ).slice(0, 180)
      next.push({
        id: article._id,
        title: article.title,
        slug: article.slug,
        username: author.username,
        opening,
      })
      if (next.length === wanted) break
    }
    return next
  },
})

export const listBrowseTags = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.limit ?? 12, 1), 30)
    const hidden = await loadTestAccountIds(ctx)
    const links = await ctx.db.query('articleTagLinks').collect()
    const counts = new Map<string, number>()
    for (const link of links) {
      if (hidden.has(link.authorId)) continue
      counts.set(link.tag, (counts.get(link.tag) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([tag, articleCount]) => ({ tag, articleCount }))
  },
})

export const listBrowseAuthors = query({
  args: {
    limit: v.optional(v.number()),
  },
  returns: v.array(
    v.object({
      username: v.string(),
      name: v.union(v.string(), v.null()),
      articleCount: v.number(),
    })
  ),
  handler: async () => [],
})

// Resolve browser-local IDs through the current public reader route.
export const getContinueReadingArticle = query({
  args: { ids: v.array(v.string()) },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id('articles'),
      title: v.string(),
      slug: v.string(),
      username: v.string(),
    })
  ),
  handler: async (ctx, { ids }) => {
    for (const value of ids.slice(0, 20)) {
      const id = ctx.db.normalizeId('articles', value)
      if (!id) continue
      const article = await ctx.db.get(id)
      if (!article?.published) continue
      const author = await ctx.db.get(article.authorId)
      if (author?.username) {
        return {
          id,
          title: article.title,
          slug: article.slug,
          username: author.username,
        }
      }
    }
    return null
  },
})

/**
 * Whether a published article is still the one a page shows: its id and the
 * version of its text, or null once it is unpublished, deleted or gone. The
 * reading view's live check reads only this, so no tip figures, no body and
 * no author fields reach every reader's page on each change.
 */
export const getArticleVersion = query({
  args: { username: v.string(), slug: v.string() },
  returns: v.union(
    v.null(),
    v.object({ _id: v.id('articles'), contentVersion: v.number() })
  ),
  handler: async (ctx, args) => {
    const author = await ctx.db
      .query('users')
      .withIndex('by_username', (q) => q.eq('username', args.username))
      .first()
    if (!author) return null
    const article = await ctx.db
      .query('articles')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .filter((q) =>
        q.and(
          q.eq(q.field('authorId'), author._id),
          q.eq(q.field('published'), true)
        )
      )
      .first()
    if (!article) return null
    return { _id: article._id, contentVersion: article.contentVersion ?? 0 }
  },
})

// Get article by slug
export const getArticleBySlug = query({
  args: {
    username: v.string(),
    slug: v.string(),
  },
  handler: async (ctx, args) => {
    // Find author
    const author = await ctx.db
      .query('users')
      .withIndex('by_username', (q) => q.eq('username', args.username))
      .first()

    if (!author) return null

    // Find article
    const article = await ctx.db
      .query('articles')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .filter((q) =>
        q.and(
          q.eq(q.field('authorId'), author._id),
          q.eq(q.field('published'), true)
        )
      )
      .first()

    if (!article) return null

    // The writer sees their own upload state; a reader only a finished one.
    const viewerId = await getAuthUserId(ctx)
    const isOwner = viewerId === article.authorId

    // Note: View count increment would need to be in a mutation
    // For now, we'll skip it in this query

    // The count of verified tips only: amounts stay private, to everyone.
    const tips = await ctx.db
      .query('tips')
      .withIndex('by_article', (q) => q.eq('articleId', article._id))
      .filter(verifiedTipFilter)
      .collect()

    const tipStats = { count: tips.length }
    // The search text stays behind: it holds the title, the excerpt and the body
    // once more, for the index only, and no page reads it.
    const { searchContent: _searchContent, ...shown } = withShownCover(
      withoutPrivateFields(article)
    )
    const credit = await creditOf(ctx, article._id)

    return {
      ...shown,
      // The smaller copy of the cover readers get, where there is one.
      coverSmall: shown.coverImage ? await smallCover(ctx, article) : null,
      ...storageForViewer(article, isOwner),
      author: {
        id: author._id,
        name: author.name,
        username: author.username,
        avatar: author.avatar,
        // The small copy of the photo, where there is one.
        avatarSmall: await smallPhoto(ctx, author),
        // Tips go only to a verified address.
        stellarAddress: verifiedStellarAddress(author),
      },
      tipStats,
      // Who wrote it, when that is not `author`, who is then only paid.
      ...(credit ? { credit } : {}),
      // A test account's article opens from its link and stays out of every
      // list; the page asks search engines to leave it out too.
      ...(author.isTestAccount ? { unlisted: true } : {}),
    }
  },
})

// Public sitemap data, one page at a time so each call stays well inside
// Convex read limits as articles grow. Published articles only, public fields.
// Test accounts' articles are left out, and with them the accounts' writer
// pages, which the sitemap takes from these rows. A page can then be short or
// empty; the caller reads on until `isDone`.
//
// Each page loads its articles in full, so any other page size is refused
// before it reads: Convex keeps an answer for each different question, and
// every size would be a new one.
export const listSitemapEntries = query({
  args: {
    paginationOpts: v.object({
      numItems: v.literal(100),
      cursor: v.union(v.string(), v.null()),
    }),
  },
  returns: v.object({
    page: v.array(
      v.object({
        username: v.string(),
        slug: v.string(),
        lastModified: v.number(),
      })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, { paginationOpts }) => {
    const result = await ctx.db
      .query('articles')
      .withIndex('by_published_date', (q) => q.eq('published', true))
      .order('desc')
      .paginate(paginationOpts)

    // Current usernames come from users, not the copy stored on each article.
    const usernames = new Map<Id<'users'>, string | null>()
    const page = []
    for (const article of result.page) {
      if (!usernames.has(article.authorId)) {
        const author = await ctx.db.get(article.authorId)
        usernames.set(
          article.authorId,
          author && !author.isTestAccount ? author.username : null
        )
      }
      const username = usernames.get(article.authorId)
      if (!username) continue
      page.push({
        username,
        slug: article.slug,
        lastModified: article.updatedAt,
      })
    }

    return {
      page,
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    }
  },
})

// Get article by ID
export const getArticleById = query({
  args: { id: v.id('articles') },
  handler: async (ctx, args) => {
    const article = await ctx.db.get(args.id)
    if (!article) return null

    const userId = await getAuthUserId(ctx)
    const isAuthor = userId === article.authorId

    // If unpublished, only the author can view it
    if (!article.published && !isAuthor) return null

    const author = await ctx.db.get(article.authorId)
    return {
      // The author's editor reads the cover as stored; readers do not get
      // one from another host (#633).
      ...(isAuthor
        ? withoutPrivateFields(article)
        : withShownCover(withoutPrivateFields(article))),
      ...storageForViewer(article, isAuthor),
      ...(isAuthor ? { writerNotes: article.writerNotes } : {}),
      author: author
        ? {
            id: author._id,
            name: author.name,
            username: author.username,
            avatar: author.avatar,
            stellarAddress: verifiedStellarAddress(author),
          }
        : null,
    }
  },
})

// Get user drafts
export const getUserDrafts = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return []

    const drafts = await ctx.db
      .query('articles')
      .withIndex('by_author', (q) => q.eq('authorId', userId))
      .filter((q) => q.eq(q.field('published'), false))
      .order('desc')
      .collect()

    return drafts
  },
})

export const getCreatorRecentWork = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return []

    const limit = Math.min(Math.max(args.limit ?? 8, 1), 20)
    const articles = await ctx.db
      .query('articles')
      .withIndex('by_author_updated_at', (q) => q.eq('authorId', userId))
      .order('desc')
      .take(limit)

    return articles.map((article) => ({
      _id: article._id,
      title: article.title,
      excerpt: article.excerpt,
      published: article.published,
      updatedAt: article.updatedAt,
      slug: article.slug,
      authorUsername: article.authorUsername,
    }))
  },
})

export const getCreatorWorkspaceSummary = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) {
      return {
        hasDrafts: false,
        mostRecentDraft: null,
      }
    }

    const mostRecentDraft = await ctx.db
      .query('articles')
      .withIndex('by_author_published_updated_at', (q) =>
        q.eq('authorId', userId).eq('published', false)
      )
      .order('desc')
      .first()

    return {
      hasDrafts: Boolean(mostRecentDraft),
      mostRecentDraft: mostRecentDraft
        ? {
            _id: mostRecentDraft._id,
            _creationTime: mostRecentDraft._creationTime,
            title: mostRecentDraft.title,
            updatedAt: mostRecentDraft.updatedAt,
          }
        : null,
    }
  },
})

// Create article
export const createArticle = mutation({
  args: {
    title: v.string(),
    content: v.any(),
    excerpt: v.optional(v.string()),
    coverImage: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    published: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')
    // Drafts only: an article is published from its draft by write.publish.
    if (args.published) throw new ConvexError(CREATE_PUBLISHED_REFUSAL)
    // Validate input
    validateArticleInput(args)

    // A draft is stored as sent.
    const content = storedArticleContent(args.content)

    const user = await ctx.db.get(userId)
    if (!user) throw new Error('User not found')

    const finalSlug = await generateUniqueArticleSlugForAuthor(ctx, {
      title: args.title,
      authorId: userId,
    })

    const now = Date.now()

    const articleId = await ctx.db.insert('articles', {
      slug: finalSlug,
      title: args.title,
      content,
      excerpt: args.excerpt,
      coverImage: args.coverImage,
      published: false,
      authorId: userId,
      ...articleProfileCopies(user.username, user.name, user.avatar),
      tags: args.tags || [],
      searchContent: buildSearchContent(args.title, args.excerpt, {
        tags: args.tags,
        content,
      }),
      viewCount: 0,
      highlightCount: 0,
      tipCount: 0,
      totalTipsUsd: 0,
      readTime: estimateArticleReadingMinutes(content),
      createdAt: now,
      updatedAt: now,
    })

    await syncArticleUploadReferences(ctx, articleId, null, {
      ...args,
      content,
    })
    await syncDeskRow(ctx, articleId)

    return articleId
  },
})

// Update article
export const updateArticle = mutation({
  args: {
    id: v.id('articles'),
    title: v.optional(v.string()),
    content: v.optional(v.any()),
    excerpt: v.optional(v.string()),
    coverImage: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')
    const content =
      args.content === undefined
        ? undefined
        : storedArticleContent(args.content)

    const article = await ctx.db.get(args.id)
    // A missing article and another author's article get the same answer.
    if (!article || article.authorId !== userId) {
      throw new Error('Article not found')
    }
    if (isArticleLocked(article)) {
      throw new ConvexError(PUBLISHED_ARTICLE_LOCKED_MESSAGE)
    }

    // Validate input
    validateArticleInput({
      title: args.title ?? article.title,
      excerpt: args.excerpt,
      tags: args.tags,
    })

    const updates: {
      updatedAt: number
      title?: string
      slug?: string
      content?: unknown
      readTime?: number
      excerpt?: string
      coverImage?: string
      tags?: string[]
      searchContent?: string
    } = {
      // Forward only, as `write.saveDraft` does, so a base never matches twice.
      updatedAt: nextUpdatedAt(article.updatedAt),
    }

    if (args.title !== undefined && args.title !== article.title) {
      updates.title = args.title
      if (!article.published) {
        const newSlug = await generateUniqueArticleSlugForAuthor(ctx, {
          title: args.title,
          authorId: userId,
          excludeArticleId: args.id,
        })
        if (newSlug !== article.slug) {
          updates.slug = newSlug
        }
      }
    }

    if (content !== undefined) {
      updates.content = content
      updates.readTime = estimateArticleReadingMinutes(content)
    }

    if (args.excerpt !== undefined) updates.excerpt = args.excerpt
    if (args.coverImage !== undefined) updates.coverImage = args.coverImage
    if (args.tags !== undefined) updates.tags = args.tags

    if (
      args.title !== undefined ||
      args.excerpt !== undefined ||
      content !== undefined ||
      args.tags !== undefined
    ) {
      updates.searchContent = buildSearchContent(
        args.title ?? article.title,
        args.excerpt !== undefined ? args.excerpt : article.excerpt,
        {
          tags: args.tags !== undefined ? args.tags : article.tags,
          content: content !== undefined ? content : article.content,
        }
      )
    }

    if (article.published) {
      const merged = {
        title: updates.title ?? article.title,
        excerpt:
          updates.excerpt !== undefined ? updates.excerpt : article.excerpt,
        authorUsername: article.authorUsername,
        content: updates.content ?? article.content,
      }
      if (!isArticleListingReady(merged)) {
        throw new Error(
          'Cannot update: published articles must keep a real title and readable preview for public discovery'
        )
      }
    }

    await ctx.db.patch(args.id, {
      ...updates,
      ...articleProfileCopies(
        article.authorUsername,
        article.authorName,
        article.authorAvatar
      ),
    })
    await syncDeskRow(ctx, args.id)
    if (args.content !== undefined) await scheduleShareReconcile(ctx, args.id)

    const updated = await ctx.db.get(args.id)
    if (updated)
      await syncArticleUploadReferences(ctx, args.id, article, updated)
    if (updated?.published) {
      await replaceTagLinksForArticle(ctx, updated)
      await syncReadingRoomArticle(ctx, updated._id, updated)
    }

    return args.id
  },
})

/**
 * The content anchor recorded at publish: SHA-256 of canonicalArticleBytes.
 * contentVersion is 1 at first publish. A row that already carries a
 * canonical hash (published before, then returned to draft) keeps its version
 * when the bytes are unchanged and moves to the next version otherwise.
 */
export async function publishContentAnchor(article: Doc<'articles'>) {
  const fields = {
    articleId: article._id,
    authorId: article.authorId,
    title: article.title,
    content: article.content,
  }
  try {
    if (
      article.contentHashSchema === ARTICLE_SCHEMA &&
      article.contentHash &&
      article.contentVersion
    ) {
      const current = await articleContentHashHex({
        ...fields,
        contentVersion: article.contentVersion,
      })
      if (current === article.contentHash) {
        return { contentHash: current, contentVersion: article.contentVersion }
      }
      const next = article.contentVersion + 1
      return {
        contentHash: await articleContentHashHex({
          ...fields,
          contentVersion: next,
        }),
        contentVersion: next,
      }
    }
    return {
      contentHash: await articleContentHashHex({
        ...fields,
        contentVersion: 1,
      }),
      contentVersion: 1,
    }
  } catch (error) {
    if (
      error instanceof CanonicalJsonError ||
      error instanceof CanonicalArticleError
    ) {
      throw new ConvexError(
        'Cannot publish: the article contains characters that cannot be saved. Remove them and try again.'
      )
    }
    throw error
  }
}

// Delete an unpublished draft; published articles remain in Quilltip.
export const deleteArticle = mutation({
  args: {
    id: v.id('articles'),
  },
  returns: v.object({ success: v.boolean() }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')

    const article = await ctx.db.get(args.id)
    // A missing article and another author's article get the same answer.
    if (!article || article.authorId !== userId) {
      throw new Error('Article not found')
    }

    if (!canDeleteDraft(article)) {
      throw new Error('Published articles cannot be deleted from Quilltip')
    }

    // Tip rows are financial records; keep the article they point at.
    const articleTip = await ctx.db
      .query('tips')
      .withIndex('by_article', (q) => q.eq('articleId', args.id))
      .first()
    if (articleTip) {
      throw new ConvexError(
        'Cannot delete: article has tips with financial records'
      )
    }

    // Check for tipped highlights before deleting
    const highlights = await ctx.db
      .query('highlights')
      .withIndex('by_article', (q) => q.eq('articleId', args.id))
      .collect()

    for (const highlight of highlights) {
      const tip = await ctx.db
        .query('highlightTips')
        .withIndex('by_highlight', (q) =>
          q.eq('highlightId', highlight.highlightId)
        )
        .first()
      if (tip) {
        throw new ConvexError(
          'Cannot delete: article has tipped highlights with financial records'
        )
      }
    }

    for (const highlight of highlights) {
      await ctx.db.delete(highlight._id)
    }

    await removeTagLinksForArticle(ctx, args.id)
    await syncReadingRoomArticle(ctx, args.id, null)

    await syncArticleUploadReferences(ctx, args.id, article, null)

    // Delete article
    await ctx.db.delete(args.id)
    await syncDeskRow(ctx, args.id)
    await forgetDraftClientIds(ctx, args.id)
    await scheduleShareReconcile(ctx, args.id)

    return { success: true }
  },
})

// Save draft (auto-save)
export const saveDraft = mutation({
  args: {
    id: v.optional(v.id('articles')),
    title: v.string(),
    content: v.any(),
    excerpt: v.optional(v.string()),
    coverImage: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    writerNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) throw new Error('Not authenticated')
    const content = storedArticleContent(args.content)

    // Validate input
    validateArticleInput(args)

    if (args.id) {
      // Update existing draft
      const article = await ctx.db.get(args.id)
      // A missing article and another author's article get the same answer.
      if (!article || article.authorId !== userId) {
        throw new Error('Draft not found')
      }
      if (isArticleLocked(article)) {
        throw new ConvexError(PUBLISHED_ARTICLE_LOCKED_MESSAGE)
      }

      const patch: {
        title: string
        content: unknown
        readTime: number
        excerpt?: string
        coverImage?: string
        tags?: string[]
        writerNotes?: string
        updatedAt: number
        slug?: string
        searchContent: string
      } = {
        title: args.title,
        content,
        readTime: estimateArticleReadingMinutes(content),
        excerpt: args.excerpt,
        coverImage: args.coverImage,
        tags: args.tags,
        writerNotes: args.writerNotes,
        // Forward only, as `write.saveDraft` does, so a base never matches twice.
        updatedAt: nextUpdatedAt(article.updatedAt),
        searchContent: buildSearchContent(args.title, args.excerpt, {
          tags: args.tags,
          content,
        }),
      }

      if (!article.published && args.title !== article.title) {
        const newSlug = await generateUniqueArticleSlugForAuthor(ctx, {
          title: args.title,
          authorId: userId,
          excludeArticleId: args.id,
        })
        if (newSlug !== article.slug) {
          patch.slug = newSlug
        }
      }

      await ctx.db.patch(args.id, {
        ...patch,
        ...articleProfileCopies(
          article.authorUsername,
          article.authorName,
          article.authorAvatar
        ),
      })
      await syncDeskRow(ctx, args.id)

      const after = await ctx.db.get(args.id)
      if (after) await syncArticleUploadReferences(ctx, args.id, article, after)
      if (after?.published) {
        await replaceTagLinksForArticle(ctx, after)
        await syncReadingRoomArticle(ctx, after._id, after)
      }

      return args.id
    } else {
      // Create new draft
      // Create new draft
      const user = await ctx.db.get(userId)
      if (!user) throw new Error('User not found')

      const finalSlug = await generateUniqueArticleSlugForAuthor(ctx, {
        title: args.title,
        authorId: userId,
      })

      const now = Date.now()

      const articleId = await ctx.db.insert('articles', {
        slug: finalSlug,
        title: args.title,
        content,
        excerpt: args.excerpt,
        coverImage: args.coverImage,
        writerNotes: args.writerNotes,
        published: false,
        authorId: userId,
        ...articleProfileCopies(user.username, user.name, user.avatar),
        tags: args.tags || [],
        searchContent: buildSearchContent(args.title, args.excerpt, {
          tags: args.tags,
          content,
        }),
        viewCount: 0,
        highlightCount: 0,
        tipCount: 0,
        totalTipsUsd: 0,
        readTime: estimateArticleReadingMinutes(content),
        createdAt: now,
        updatedAt: now,
      })
      await syncArticleUploadReferences(ctx, articleId, null, {
        ...args,
        content,
      })
      await syncDeskRow(ctx, articleId)
      return articleId
    }
  },
})

// One-off after deploy: bunx convex run articles:backfillArticleTagsAndSearchContent
// Leaves test accounts alone: their articles may be out of the search index on
// purpose (testAccounts:setArticlesInSearch).
export const backfillArticleTagsAndSearchContent = internalMutation({
  args: {},
  handler: async (ctx) => {
    const hidden = await loadTestAccountIds(ctx)
    const articles = await ctx.db.query('articles').collect()
    let updated = 0
    for (const article of articles) {
      if (hidden.has(article.authorId)) continue
      const searchContent = buildSearchContent(article.title, article.excerpt, {
        tags: article.tags,
        content: article.content,
      })
      await ctx.db.patch(article._id, { searchContent })
      const fresh = await ctx.db.get(article._id)
      if (fresh?.published) await replaceTagLinksForArticle(ctx, fresh)
      updated += 1
    }
    return { updated }
  },
})

// One-off after deploy: bunx convex run internal/articles:unpublishArticlesWithPlaceholderTitles
export const unpublishArticlesWithPlaceholderTitles = internalMutation({
  args: {},
  handler: async (ctx) => {
    const articles = await ctx.db.query('articles').collect()
    const now = Date.now()
    let updated = 0
    const articleCountDeltaByAuthor = new Map<Id<'users'>, number>()

    for (const article of articles) {
      if (!article.published || !isPlaceholderArticleTitle(article.title)) {
        continue
      }

      await removeTagLinksForArticle(ctx, article._id)
      await syncReadingRoomArticle(ctx, article._id, null)
      await ctx.db.patch(article._id, {
        published: false,
        publishedAt: undefined,
        updatedAt: now,
      })
      await syncDeskRow(ctx, article._id)
      await scheduleShareReconcile(ctx, article._id)

      articleCountDeltaByAuthor.set(
        article.authorId,
        (articleCountDeltaByAuthor.get(article.authorId) ?? 0) + 1
      )
      updated += 1
    }

    for (const [authorId, delta] of articleCountDeltaByAuthor) {
      const user = await ctx.db.get(authorId)
      if (user) {
        await ctx.db.patch(authorId, {
          articleCount: Math.max(0, (user.articleCount || 0) - delta),
          updatedAt: now,
        })
      }
    }

    return { updated }
  },
})

// Repair derived discovery data without rewriting the article or uploading it.
export const refreshArticleDiscovery = internalMutation({
  args: { ids: v.array(v.id('articles')) },
  returns: v.object({ updated: v.number(), skipped: v.number() }),
  handler: async (ctx, args) => {
    if (
      args.ids.length === 0 ||
      args.ids.length > 50 ||
      new Set(args.ids).size !== args.ids.length
    ) {
      throw new Error('Choose 1 to 50 unique articles')
    }
    const articles = await Promise.all(args.ids.map((id) => ctx.db.get(id)))
    let skipped = 0
    for (const article of articles) {
      if (!article) throw new Error('Only existing articles can be refreshed')
      if (!article.published || !isArticleListingReady(article)) {
        await removeTagLinksForArticle(ctx, article._id)
        await syncReadingRoomArticle(
          ctx,
          article._id,
          article,
          'skip-oversized'
        )
        continue
      }
      await ctx.db.patch(article._id, {
        searchContent: buildSearchContent(article.title, article.excerpt, {
          tags: article.tags,
          content: article.content,
        }),
      })
      await replaceTagLinksForArticle(ctx, article)
      const result = await syncReadingRoomArticle(
        ctx,
        article._id,
        article,
        'skip-oversized'
      )
      if (result === 'skipped') skipped++
    }
    if (skipped > 0)
      console.info('articles.refreshArticleDiscovery', { skipped })
    return { updated: articles.length, skipped }
  },
})

// Admin-only, reviewed-record cleanup. Preview is the default; no uploads or deletes.
export const hideReviewedArticles = internalMutation({
  args: {
    articles: v.array(
      v.object({
        id: v.id('articles'),
        expectedTitle: v.string(),
        expectedUpdatedAt: v.number(),
      })
    ),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    applied: v.boolean(),
    articles: v.array(v.object({ id: v.id('articles'), title: v.string() })),
  }),
  handler: async (ctx, args) => {
    if (args.articles.length === 0 || args.articles.length > 50) {
      throw new Error('Review between 1 and 50 articles at a time')
    }
    if (new Set(args.articles.map((a) => a.id)).size !== args.articles.length) {
      throw new Error('Duplicate article in cleanup')
    }
    const reviewed = await Promise.all(
      args.articles.map(async (expected) => {
        const article = await ctx.db.get(expected.id)
        if (
          !article ||
          !article.published ||
          article.title !== expected.expectedTitle ||
          article.updatedAt !== expected.expectedUpdatedAt
        ) {
          throw new Error(`Article ${expected.id} changed since review`)
        }
        return article
      })
    )
    const preview = reviewed.map((article) => ({
      id: article._id,
      title: article.title,
    }))
    if (args.dryRun !== false) return { applied: false, articles: preview }

    const now = Date.now()
    const deltas = new Map<Id<'users'>, number>()
    for (const article of reviewed) {
      await removeTagLinksForArticle(ctx, article._id)
      await syncReadingRoomArticle(ctx, article._id, null)
      await ctx.db.patch(article._id, { published: false, updatedAt: now })
      await syncDeskRow(ctx, article._id)
      await scheduleShareReconcile(ctx, article._id)
      deltas.set(article.authorId, (deltas.get(article.authorId) ?? 0) + 1)
    }
    for (const [authorId, delta] of deltas) {
      const author = await ctx.db.get(authorId)
      if (author)
        await ctx.db.patch(authorId, {
          articleCount: Math.max(0, (author.articleCount ?? 0) - delta),
          updatedAt: now,
        })
    }
    return { applied: true, articles: preview }
  },
})

// Admin: set all articles to draft (for testing empty homepage). Run via CLI:
// npx convex run articles:setAllArticlesToDraft
export const setAllArticlesToDraft = internalMutation({
  args: {},
  handler: async (ctx) => {
    const articles = await ctx.db.query('articles').collect()
    const now = Date.now()
    let updated = 0
    for (const article of articles) {
      if (article.published) {
        await removeTagLinksForArticle(ctx, article._id)
        await syncReadingRoomArticle(ctx, article._id, null)
        await ctx.db.patch(article._id, {
          published: false,
          updatedAt: now,
        })
        await syncDeskRow(ctx, article._id)
        await scheduleShareReconcile(ctx, article._id)
        updated += 1
      }
    }
    return { updated }
  },
})
