/**
 * Counts the files of profile photos that no page shows any more. Before
 * `deleteOldPhoto` (lib/uploadReferences.ts), a changed or removed photo left
 * its file in storage. Internal and read only: `scripts/profile/old-photo-count.ts`
 * reads the pages and prints numbers. Nothing here deletes a file.
 */
import { v } from 'convex/values'
import { internalQuery } from './_generated/server'
import { imageUrls } from './lib/uploadReferences'

const PAGE_SIZE = 50

const pageArgs = { cursor: v.union(v.string(), v.null()) }

/** One page of the files recorded as profile photos. A file can have more
 * than one record, so the script counts by `file`. */
export const files = internalQuery({
  args: pageArgs,
  returns: v.object({
    files: v.array(
      v.object({
        file: v.id('_storage'),
        /** Null when the file is gone. */
        address: v.union(v.string(), v.null()),
        bytes: v.number(),
        /** An article or an account is recorded as using it. */
        used: v.boolean(),
        /** Every use since its upload is recorded, so `used` can be trusted. */
        recorded: v.boolean(),
      })
    ),
    cursor: v.string(),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const uploads = await ctx.db
      .query('fileUploads')
      .paginate({ cursor: args.cursor, numItems: PAGE_SIZE })
    const found = []
    for (const upload of uploads.page) {
      if (upload.uploadType !== 'avatar') continue
      const file = upload.storageId
      const owner = await ctx.db
        .query('uploadOwners')
        .withIndex('by_storage', (q) => q.eq('storageId', file))
        .first()
      const use = await ctx.db
        .query('uploadReferences')
        .withIndex('by_storage', (q) => q.eq('storageId', file))
        .first()
      const stored = await ctx.db.system.get(file)
      found.push({
        file,
        address: stored ? await ctx.storage.getUrl(file) : null,
        bytes: stored?.size ?? 0,
        used: use !== null,
        recorded: owner?.referencesTracked === true,
      })
    }
    return {
      files: found,
      cursor: uploads.continueCursor,
      done: uploads.isDone,
    }
  },
})

const addresses = v.object({
  addresses: v.array(v.string()),
  cursor: v.string(),
  done: v.boolean(),
})

/** The photo addresses one page of accounts shows. */
export const accounts = internalQuery({
  args: pageArgs,
  returns: addresses,
  handler: async (ctx, args) => {
    const users = await ctx.db
      .query('users')
      .paginate({ cursor: args.cursor, numItems: PAGE_SIZE })
    return {
      addresses: users.page.flatMap((user) =>
        user.avatar?.trim() ? [user.avatar.trim()] : []
      ),
      cursor: users.continueCursor,
      done: users.isDone,
    }
  },
})

/** The picture addresses in one page of articles, drafts included. */
export const articles = internalQuery({
  args: pageArgs,
  returns: addresses,
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query('articles')
      .paginate({ cursor: args.cursor, numItems: 10 })
    return {
      addresses: page.page.flatMap((article) => [...imageUrls(article)]),
      cursor: page.continueCursor,
      done: page.isDone,
    }
  },
})
