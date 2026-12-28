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
import { internalMutation, internalQuery } from '../_generated/server'
import { readChainEnv } from '../lib/chain/env'
import { compareOwnMoney, recordMoneyMove } from '../lib/chain/moneyMoves'
import {
  accountReader,
  recordedEventId,
  TAB_EVENT_HANDLERS,
} from '../lib/chain/tabEventHandlers'
import { tabAccountForReader } from '../lib/chain/tabLedger'
import { listedBalanceContract } from '../lib/chain/tokens'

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

/**
 * Writes the `moneyMoves` rows of events the index applied before that table
 * existed, for the current epoch, 50 stored events a page:
 *
 *   bunx convex run chain/backfill:moneyMoves '{"kind":"added"}'
 *   bunx convex run chain/backfill:moneyMoves '{"kind":"added","apply":true}'
 *
 * Then the same for `withdrawn`. Repeat with `continueCursor` until `isDone`.
 * Without `apply` it writes nothing. It can run twice, and beside the live
 * index: an event has one row at most. The answer holds counts only.
 *
 * It knows what the index stored: no `chainEvents` row is ever deleted.
 * `fromLedger` is the oldest ledger of this page with such an event. A
 * ledger the index missed, and a deposit a reconciliation found in the
 * balance without its event, have no row.
 */
export const moneyMoves = internalMutation({
  args: {
    kind: v.union(v.literal('added'), v.literal('withdrawn')),
    cursor: v.optional(v.union(v.string(), v.null())),
    apply: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const applied = args.apply === true
    const page = await ctx.db
      .query('chainEvents')
      .withIndex('by_type_ledger', (q) =>
        q.eq('type', args.kind === 'added' ? 'deposited' : 'withdrawn')
      )
      .paginate({ cursor: args.cursor ?? null, numItems: 50 })
    const count = {
      /** Written, or what `apply` would write. */
      new: 0,
      already: 0,
      practice: 0,
      nothing: 0,
      no_token: 0,
    }
    let otherEpoch = 0
    let notApplied = 0
    let noAccount = 0
    let fromLedger: number | null = null
    for (const doc of page.page) {
      if (
        doc.chainEpoch !== chain.chainEpoch ||
        doc.network !== chain.network ||
        !listedBalanceContract(doc.contractId)
      ) {
        otherEpoch++
        continue
      }
      fromLedger = Math.min(fromLedger ?? doc.ledger, doc.ledger)
      // The index writes the row itself when it applies this one.
      if (doc.handled !== 'done') {
        notApplied++
        continue
      }
      const reader = accountReader(doc)
      const account =
        reader &&
        (await tabAccountForReader(ctx, {
          readerAddress: reader,
          tabContractId: doc.contractId,
          chainEpoch: doc.chainEpoch,
        }))
      if (!account) {
        noAccount++
        continue
      }
      count[await recordMoneyMove(ctx, account, doc, applied)]++
    }
    return {
      applied,
      scanned: page.page.length,
      rows: count.new,
      already: count.already,
      practice: count.practice,
      zero: count.nothing,
      noToken: count.no_token,
      noAccount,
      notApplied,
      otherEpoch,
      fromLedger,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
    }
  },
})

/**
 * Counts the accounts of the current epoch whose `moneyMoves` rows explain
 * their balance (`compareOwnMoney`), 10 stored accounts a page:
 *
 *   bunx convex run chain/backfill:moneyMovesCheck '{}'
 *
 * Repeat with `continueCursor` until `isDone`, after the backfill above. It
 * only reads, and the answer holds counts only. An account can be not
 * comparable for a moment, while a payment settles: run it again.
 */
export const moneyMovesCheck = internalQuery({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const page = await ctx.db
      .query('tabAccounts')
      .paginate({ cursor: args.cursor ?? null, numItems: 10 })
    const count = { equal: 0, higher: 0, lower: 0, not_comparable: 0 }
    let accounts = 0
    for (const account of page.page) {
      if (
        account.chainEpoch !== chain.chainEpoch ||
        account.network !== chain.network
      )
        continue
      accounts++
      count[await compareOwnMoney(ctx, account)]++
    }
    return {
      accounts,
      equal: count.equal,
      higher: count.higher,
      lower: count.lower,
      notComparable: count.not_comparable,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
    }
  },
})
