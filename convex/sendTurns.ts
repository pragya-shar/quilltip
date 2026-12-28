/** The watch over the line in front of a paying account
 * (`lib/sponsor/turns.ts`): scheduled for the end of a turn, and only once
 * somebody waited. */
import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import { endTurn } from './lib/sponsor/turns'

export const watch = internalMutation({
  args: { turn: v.id('sendTurns') },
  handler: (ctx, args) => endTurn(ctx, args.turn),
})
