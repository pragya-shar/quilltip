import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { dropCoverCopy } from './coverCopy'

type ArticleImages = { content: unknown; coverImage?: string }
type ReferenceTarget = { articleId: Id<'articles'> } | { userId: Id<'users'> }

function normalizedUrls(values: Set<string>): Set<string> {
  const urls = new Set<string>()
  for (const value of values) {
    try {
      const url = new URL(value)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      url.search = ''
      url.hash = ''
      urls.add(url.href)
    } catch {
      // Non-URL image sources cannot refer to a Convex storage object.
    }
  }
  return urls
}

/** Every picture address in an article: the cover and the body. */
export function imageUrls(article: ArticleImages | null): Set<string> {
  const urls = new Set<string>()
  if (!article) return urls
  if (article.coverImage) urls.add(article.coverImage)
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    const record = node as Record<string, unknown>
    if (
      (record.type === 'image' || record.type === 'resizableImage') &&
      record.attrs &&
      typeof record.attrs === 'object'
    ) {
      const src = (record.attrs as Record<string, unknown>).src
      if (typeof src === 'string') urls.add(src)
    }
    if (Array.isArray(record.content)) record.content.forEach(visit)
  }
  visit(article.content)
  return urls
}

async function syncReferences(
  ctx: MutationCtx,
  target: ReferenceTarget,
  before: Set<string>,
  after: Set<string>
) {
  const previousUrls = normalizedUrls(before)
  const nextUrls = normalizedUrls(after)
  for (const url of new Set([...previousUrls, ...nextUrls])) {
    const owner = await ctx.db
      .query('uploadOwners')
      .withIndex('by_url', (q) => q.eq('url', url))
      .unique()
    if (!owner?.referencesTracked) continue
    const reference =
      'articleId' in target
        ? await ctx.db
            .query('uploadReferences')
            .withIndex('by_article_storage', (q) =>
              q
                .eq('articleId', target.articleId)
                .eq('storageId', owner.storageId)
            )
            .unique()
        : await ctx.db
            .query('uploadReferences')
            .withIndex('by_user_storage', (q) =>
              q.eq('userId', target.userId).eq('storageId', owner.storageId)
            )
            .unique()
    if (nextUrls.has(url) && !reference) {
      await ctx.db.insert('uploadReferences', {
        storageId: owner.storageId,
        ...target,
      })
    } else if (!nextUrls.has(url) && reference) {
      await ctx.db.delete(reference._id)
    }
  }
}

/**
 * Every write of an article's pictures calls this (`write.publish`, which may
 * only take the cover off, removes the copy itself). The cover's smaller copy
 * goes in the same step as the cover it was made from.
 */
export async function syncArticleUploadReferences(
  ctx: MutationCtx,
  articleId: Id<'articles'>,
  before: ArticleImages | null,
  after: ArticleImages | null
) {
  if (!after || (before?.coverImage ?? null) !== (after.coverImage ?? null))
    await dropCoverCopy(ctx, articleId)
  await syncReferences(ctx, { articleId }, imageUrls(before), imageUrls(after))
}

export async function syncAvatarUploadReference(
  ctx: MutationCtx,
  userId: Id<'users'>,
  before?: string,
  after?: string
) {
  await syncReferences(
    ctx,
    { userId },
    new Set(before ? [before] : []),
    new Set(after ? [after] : [])
  )
}

/**
 * Deletes the file of a photo that the person has just changed or removed,
 * with its records. `before` is the photo's address. A stored file's address
 * works for as long as the file is there, so without this a removed photo
 * stays open to everyone who has the address.
 *
 * Call it after `syncAvatarUploadReference`, which takes back this account's
 * own use. The file stays when something else can still show it, and when
 * that cannot be told: another use is recorded, not every use was recorded
 * (`referencesTracked`), the upload is not this account's, the file was also
 * stored for an article, or no record says what it was stored for.
 */
export async function deleteOldPhoto(
  ctx: MutationCtx,
  userId: Id<'users'>,
  before?: string
) {
  const [url] = normalizedUrls(new Set(before ? [before] : []))
  if (!url) return
  const owner = await ctx.db
    .query('uploadOwners')
    .withIndex('by_url', (q) => q.eq('url', url))
    .unique()
  if (owner?.userId !== userId || !owner.referencesTracked) return
  const { storageId } = owner
  const use = await ctx.db
    .query('uploadReferences')
    .withIndex('by_storage', (q) => q.eq('storageId', storageId))
    .first()
  if (use) return
  const records = await ctx.db
    .query('fileUploads')
    .withIndex('by_storage', (q) => q.eq('storageId', storageId))
    .collect()
  // `every` alone is true for no records, which say nothing about the file.
  const photoOnly =
    records.length > 0 &&
    records.every((record) => record.uploadType === 'avatar')
  if (!photoOnly) return
  for (const record of records) await ctx.db.delete(record._id)
  await ctx.db.delete(owner._id)
  // A file that is already gone must not stop the person's own change.
  if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId)
}
