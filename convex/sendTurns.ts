/** The line in front of a paying account (`lib/sponsor/turns.ts`). */
import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import { endTurn, giveBackTurn } from './lib/sponsor/turns'

/** Scheduled for the end of a turn, and only once somebody waited. */
export const watch = internalMutation({
  args: { turn: v.id('sendTurns') },
  handler: (ctx, args) => endTurn(ctx, args.turn),
})

/** A run that got a turn ends without a send, and nothing else is written. */
export const leave = internalMutation({
  args: { ref: v.string(), turn: v.number() },
  handler: (ctx, args) => giveBackTurn(ctx, args.ref, args.turn),
})
