/**
 * Makes the smaller copies of published covers, for phones
 * (`lib/coverCopy.ts`). Internal: an operator runs them through
 * `scripts/covers/small-cover-copies.ts`, which reads a page of articles,
 * makes each JPEG on the operator's machine and hands it to `store`.
 *
 * The cover itself is never changed, and no article row is written. A draft
 * gets no copy: its cover has no other public address before it is published.
 */
import { v, type Infer } from 'convex/values'
import { isOwnStorageAddress } from '../lib/security/imageSources'
import { internal } from './_generated/api'
import {
  internalAction,
  internalMutation,
  internalQuery,
} from './_generated/server'
import { dropCoverCopy, smallCover } from './lib/coverCopy'
import { matchesImageSignature } from './lib/imageUpload'

/** Articles hold their whole text, up to 800 KB each, and one query reads at
 * most 16 MB. */
const PAGE_SIZE = 10
/** Far above a 1,100 px JPEG of a cover, far below one that needs a copy. */
const MAX_COPY_BYTES = 512 * 1024

/**
 * One page of published articles: how many covers there are and how many
 * have their copy, and the covers that have none. `todo` names articles and
 * addresses, so the script keeps it to itself and prints the counts only.
 */
export const page = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    covers: v.number(),
    copied: v.number(),
    /** Covers not in this deployment's storage. */
    elsewhere: v.number(),
    todo: v.array(v.object({ articleId: v.id('articles'), cover: v.string() })),
    cursor: v.string(),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const articles = await ctx.db
      .query('articles')
      .withIndex('by_published_date', (q) => q.eq('published', true))
      .paginate({ cursor: args.cursor, numItems: PAGE_SIZE })
    const todo = []
    let covers = 0
    let copied = 0
    let elsewhere = 0
    for (const article of articles.page) {
      const cover = article.coverImage
      if (!cover?.trim()) continue
      covers++
      if (!isOwnStorageAddress(cover.trim(), process.env.CONVEX_CLOUD_URL))
        elsewhere++
      else if (await smallCover(ctx, article)) copied++
      else todo.push({ articleId: article._id, cover })
    }
    return {
      covers,
      copied,
      elsewhere,
      todo,
      cursor: articles.continueCursor,
      done: articles.isDone,
    }
  },
})

/**
 * saved: the copy shows from now on. changed: the article has another cover
 * than the one the copy was made from, is not published now, or is gone.
 * present: it has its copy.
 */
const outcome = v.union(
  v.literal('saved'),
  v.literal('changed'),
  v.literal('present')
)
type Outcome = Infer<typeof outcome>

/** Stores one copy, for the cover it was made from. `jpeg` is base64. */
export const store = internalAction({
  args: { articleId: v.id('articles'), cover: v.string(), jpeg: v.string() },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    const bytes = Uint8Array.from(atob(args.jpeg), (c) => c.charCodeAt(0))
    if (
      bytes.byteLength > MAX_COPY_BYTES ||
      !matchesImageSignature(bytes, 'image/jpeg')
    )
      throw new Error('The copy is not a small JPEG')
    const storageId = await ctx.storage.store(
      new Blob([bytes], { type: 'image/jpeg' })
    )
    let result: Outcome | null = null
    try {
      result = await ctx.runMutation(internal.coverCopies.save, {
        articleId: args.articleId,
        cover: args.cover,
        storageId,
      })
      return result
    } finally {
      // No row names this file: nothing else would ever remove it.
      if (result !== 'saved') await ctx.storage.delete(storageId)
    }
  },
})

/** The write of `store`: only while the published article has that cover. */
export const save = internalMutation({
  args: {
    articleId: v.id('articles'),
    cover: v.string(),
    storageId: v.id('_storage'),
  },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    const article = await ctx.db.get(args.articleId)
    if (!article?.published || article.coverImage !== args.cover)
      return 'changed'
    if (await smallCover(ctx, article)) return 'present'
    // A row left from another cover, or one whose file is gone.
    await dropCoverCopy(ctx, args.articleId)
    await ctx.db.insert('coverCopies', args)
    return 'saved'
  },
})
