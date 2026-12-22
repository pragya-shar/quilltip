import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

/**
 * The small copy of a profile photo (`photoCopies`, #405). Photos stored
 * before uploads were made small are up to a few hundred KB, drawn at 42 to
 * 56 px. The photo and its address stay as they are; the pages take the copy
 * where there is one (`avatarSmall`) and the photo where there is none.
 */
export function photoCopyOf(ctx: QueryCtx, userId: Id<'users'>) {
  return ctx.db
    .query('photoCopies')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .first()
}

/**
 * The address of the small copy, or null. Null when the copy was made from
 * another photo than the account shows now: whatever changed the photo, an
 * old copy never shows again.
 */
export async function smallPhoto(
  ctx: QueryCtx,
  user: Pick<Doc<'users'>, '_id' | 'avatar'>
): Promise<string | null> {
  if (!user.avatar) return null
  const copy = await photoCopyOf(ctx, user._id)
  if (!copy || copy.photo !== user.avatar) return null
  return ctx.storage.getUrl(copy.storageId)
}

/** Removes the copy and its file, for a photo that is changed or removed. */
export async function dropPhotoCopy(ctx: MutationCtx, userId: Id<'users'>) {
  const copy = await photoCopyOf(ctx, userId)
  if (!copy) return
  await ctx.db.delete(copy._id)
  // A file that is already gone must not stop the person's own change.
  if (await ctx.db.system.get(copy.storageId))
    await ctx.storage.delete(copy.storageId)
}
