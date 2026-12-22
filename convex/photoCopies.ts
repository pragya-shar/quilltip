/**
 * Makes the small copies of profile photos stored before uploads were made
 * small (#405; `lib/photoCopy.ts`). Internal: an operator runs them through
 * `scripts/profile/small-photo-copies.ts`, which reads a page of accounts,
 * makes each JPEG on the operator's machine and hands it to `store`.
 *
 * The photo itself is never changed. New photos need no copy: the browser
 * makes them small before the upload (`lib/imageShrink.ts`).
 */
import { v, type Infer } from 'convex/values'
import { isOwnStorageAddress } from '../lib/security/imageSources'
import { internal } from './_generated/api'
import {
  internalAction,
  internalMutation,
  internalQuery,
} from './_generated/server'
import { matchesImageSignature } from './lib/imageUpload'
import { dropPhotoCopy, photoCopyOf, smallPhoto } from './lib/photoCopy'

const PAGE_SIZE = 50
/** Far above a 256 px JPEG, far below a photo that needs a copy. */
const MAX_COPY_BYTES = 64 * 1024

/**
 * One page of accounts: how many photos there are and how many have their
 * copy, and the photos that have none. `todo` names accounts and addresses,
 * so the script keeps it to itself and prints the counts only.
 */
export const page = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    photos: v.number(),
    copied: v.number(),
    /** Photos not in this deployment's storage: the pages show initials. */
    elsewhere: v.number(),
    todo: v.array(v.object({ userId: v.id('users'), photo: v.string() })),
    cursor: v.string(),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const users = await ctx.db
      .query('users')
      .paginate({ cursor: args.cursor, numItems: PAGE_SIZE })
    const todo = []
    let photos = 0
    let copied = 0
    let elsewhere = 0
    for (const user of users.page) {
      if (!user.avatar?.trim()) continue
      photos++
      if (
        !isOwnStorageAddress(user.avatar.trim(), process.env.CONVEX_CLOUD_URL)
      )
        elsewhere++
      else if (await smallPhoto(ctx, user)) copied++
      else todo.push({ userId: user._id, photo: user.avatar })
    }
    return {
      photos,
      copied,
      elsewhere,
      todo,
      cursor: users.continueCursor,
      done: users.isDone,
    }
  },
})

/**
 * saved: the copy shows from now on. changed: the account has another photo
 * than the one the copy was made from, or is gone. present: it has its copy.
 */
const outcome = v.union(
  v.literal('saved'),
  v.literal('changed'),
  v.literal('present')
)
type Outcome = Infer<typeof outcome>

/** Stores one copy, for the photo it was made from. `jpeg` is base64. */
export const store = internalAction({
  args: { userId: v.id('users'), photo: v.string(), jpeg: v.string() },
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
      result = await ctx.runMutation(internal.photoCopies.save, {
        userId: args.userId,
        photo: args.photo,
        storageId,
      })
      return result
    } finally {
      // No row names this file: nothing else would ever remove it.
      if (result !== 'saved') await ctx.storage.delete(storageId)
    }
  },
})

/** The write of `store`: only while the account still shows that photo. */
export const save = internalMutation({
  args: {
    userId: v.id('users'),
    photo: v.string(),
    storageId: v.id('_storage'),
  },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    const user = await ctx.db.get(args.userId)
    if (!user || user.avatar !== args.photo) return 'changed'
    if (await smallPhoto(ctx, user)) return 'present'
    // A row left from another photo, or one whose file is gone.
    if (await photoCopyOf(ctx, args.userId))
      await dropPhotoCopy(ctx, args.userId)
    await ctx.db.insert('photoCopies', args)
    return 'saved'
  },
})
