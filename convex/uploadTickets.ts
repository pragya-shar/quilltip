import { checkOrigin, liveIdentity } from './lib/liveSession'
import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import { internal } from './_generated/api'
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from './lib/imageUpload'

export const create = internalMutation({
  args: {
    tokenHash: v.string(),
    userId: v.optional(v.id('users')),
    sessionId: v.optional(v.id('authSessions')),
  },
  handler: async (ctx, { tokenHash, userId, sessionId }) => {
    const caller = await liveIdentity(ctx)
    if (
      !caller ||
      (userId !== undefined && caller.userId !== userId) ||
      (sessionId !== undefined && caller.sessionId !== sessionId)
    )
      throw new Error('Not authenticated')
    const active = await ctx.db
      .query('uploadTickets')
      .withIndex('by_user', (q) => q.eq('userId', caller.userId))
      .take(20)
    if (active.length >= 20)
      throw new Error('Too many pending uploads. Try again shortly.')
    const ticketId = await ctx.db.insert('uploadTickets', {
      tokenHash,
      userId: caller.userId,
      expiresAt: Date.now() + 5 * 60_000,
    })
    await ctx.db.insert('uploadTicketOrigins', {
      ticketId,
      sessionId: caller.sessionId,
    })
    await ctx.scheduler.runAfter(5 * 60_000, internal.uploadTickets.expire, {
      ticketId,
    })
  },
})

export const expire = internalMutation({
  args: { ticketId: v.id('uploadTickets') },
  handler: async (ctx, { ticketId }) => {
    const origin = await ctx.db
      .query('uploadTicketOrigins')
      .withIndex('by_ticket', (q) => q.eq('ticketId', ticketId))
      .unique()
    if (origin) await ctx.db.delete(origin._id)
    if (await ctx.db.get(ticketId)) await ctx.db.delete(ticketId)
  },
})

export const consume = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const ticket = await ctx.db
      .query('uploadTickets')
      .withIndex('by_hash', (q) => q.eq('tokenHash', tokenHash))
      .unique()
    if (!ticket || ticket.expiresAt <= Date.now()) return null
    const origin = await ctx.db
      .query('uploadTicketOrigins')
      .withIndex('by_ticket', (q) => q.eq('ticketId', ticket._id))
      .unique()
    if (!origin) return null
    const identity = await checkOrigin(ctx, {
      userId: ticket.userId,
      sessionId: origin.sessionId,
    })
    await ctx.db.delete(origin._id)
    await ctx.db.delete(ticket._id)
    return identity
  },
})

export const recordOwner = internalMutation({
  args: {
    storageId: v.id('_storage'),
    sessionId: v.id('authSessions'),
    userId: v.id('users'),
    fileType: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { storageId, userId, fileType, sessionId }) => {
    await checkOrigin(ctx, { userId, sessionId })
    const metadata = await ctx.db.system.get(storageId)
    if (
      !metadata ||
      metadata.size > MAX_IMAGE_BYTES ||
      !IMAGE_TYPES.includes(fileType) ||
      !(await ctx.db.get(userId))
    )
      throw new Error('Upload no longer available')
    const existing = await ctx.db
      .query('uploadOwners')
      .withIndex('by_storage', (q) => q.eq('storageId', storageId))
      .unique()
    if (existing) throw new Error('Upload ownership already recorded')
    const url = await ctx.storage.getUrl(storageId)
    if (!url) throw new Error('Upload no longer available')
    await ctx.db.insert('uploadOwners', {
      storageId,
      userId,
      fileType,
      url,
      referencesTracked: true,
    })
    return null
  },
})
