/**
 * Payments v2 backfill (docs/architecture/v2/06-app-integration.md, section
 * 6.2): sets `contractVersion: 'v1'` on existing tip, highlight-tip and NFT
 * rows. Internal, dry run by default, idempotent and paged. Run it on the
 * non-production deployment first; it is never run automatically.
 *
 *   bunx convex run chain/backfill:setContractVersionV1 '{"table":"tips"}'
 *   bunx convex run chain/backfill:setContractVersionV1 '{"table":"tips","apply":true}'
 *
 * Repeat with the returned `continueCursor` until `isDone`.
 */
import { v } from 'convex/values'
import { internalMutation } from '../_generated/server'
import { readChainEnv } from '../lib/chain/env'
import {
  accountReader,
  recordedEventId,
  TAB_EVENT_HANDLERS,
} from '../lib/chain/tabEventHandlers'
import { tabAccountForReader } from '../lib/chain/tabLedger'

const DEFAULT_PAGE_SIZE = 200
const MAX_PAGE_SIZE = 500

export const setContractVersionV1 = internalMutation({
  args: {
    table: v.union(
      v.literal('tips'),
      v.literal('highlightTips'),
      v.literal('articleNFTs')
    ),
    apply: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const apply = args.apply === true
    const requested = Math.floor(args.pageSize ?? DEFAULT_PAGE_SIZE)
    const numItems = Number.isFinite(requested)
      ? Math.min(Math.max(1, requested), MAX_PAGE_SIZE)
      : DEFAULT_PAGE_SIZE
    const page = await ctx.db
      .query(args.table)
      .paginate({ cursor: args.cursor ?? null, numItems })

    let scanned = 0
    let toUpdate = 0
    for (const row of page.page) {
      scanned++
      // v2 rows and rows already labelled are left unchanged.
      if (row.contractVersion !== undefined) continue
      toUpdate++
      if (apply) await ctx.db.patch(row._id, { contractVersion: 'v1' })
    }

    return {
      table: args.table,
      apply,
      scanned,
      toUpdate,
      updated: apply ? toUpdate : 0,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})

/** Restore per-reader ordering from events indexed before lastEventId was stored. */
export const seedTabEventOrder = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    apply: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    if (!chain.tabContractId) throw new Error('Tab contract is not configured.')
    const page = await ctx.db.query('chainEvents').paginate({
      cursor: args.cursor ?? null,
      numItems: 50,
      maximumBytesRead: 2 * 1024 * 1024,
    })
    const latestByReader = new Map<string, string>()
    for (const event of page.page) {
      if (
        event.chainEpoch !== chain.chainEpoch ||
        event.network !== chain.network ||
        event.contractId !== chain.tabContractId ||
        event.handled === 'pending' ||
        !Object.prototype.hasOwnProperty.call(
          TAB_EVENT_HANDLERS,
          `tab:${event.type}`
        )
      )
        continue
      const reader = accountReader(event)
      if (!reader) continue
      const latest = latestByReader.get(reader)
      if (latest === undefined || latest < event.eventId) {
        latestByReader.set(reader, event.eventId)
      }
    }

    let advancing = 0
    for (const [reader, latest] of latestByReader) {
      const account = await tabAccountForReader(ctx, {
        readerAddress: reader,
        tabContractId: chain.tabContractId,
        chainEpoch: chain.chainEpoch,
      })
      if (
        !account ||
        account.network !== chain.network ||
        account.tabContractId !== chain.tabContractId
      )
        continue
      const recorded = recordedEventId(account)
      if (recorded !== undefined && recorded >= latest) continue
      advancing++
      if (args.apply) await ctx.db.patch(account._id, { lastEventId: latest })
    }
    return {
      scanned: page.page.length,
      advancing,
      updated: args.apply ? advancing : 0,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
    }
  },
})
