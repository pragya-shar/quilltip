import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * What happens after a tip: a writer's thanks for one receipt, and a
 * reader's follows. Spread into `convex/schema.ts`. Only `convex/thanks.ts`
 * and `convex/follows.ts` write these tables. Neither moves money or writes
 * a count table.
 */
export const loopTables = {
  /**
   * One row per receipt, for ever: the receipt's writer said thanks.
   * `readerUserId` is the receipt's account owner, kept so the reader's own
   * reads can find it; no read returns it.
   */
  tipThanks: defineTable({
    receiptId: v.id('tabReceipts'),
    authorId: v.id('users'),
    readerUserId: v.id('users'),
    createdAt: v.number(),
  })
    .index('by_receipt', ['receiptId'])
    .index('by_reader_created', ['readerUserId', 'createdAt']),

  /** One row per (reader, writer) while the reader follows the writer. */
  follows: defineTable({
    readerId: v.id('users'),
    writerId: v.id('users'),
    createdAt: v.number(),
  })
    .index('by_reader_writer', ['readerId', 'writerId'])
    .index('by_reader_created', ['readerId', 'createdAt']),
}
