/**
 * Payments v2 event indexer (docs/architecture/v2/06-app-integration.md,
 * section 6.5; 07-security-and-recovery.md, section 7.4).
 *
 * `pollEvents` runs every minute under the `indexer` lease, which the minute's
 * look (`convex/idleLook.ts`) takes for it (`beginPoll`). It reads
 * `getEvents` for this deployment's Core, Tab and NFT contracts from the
 * stored cursor (or `INDEXER_START_LEDGER`), stores each event once and
 * dispatches it, and saves the cursor in the same mutation as each page, so a
 * crash never leaves stored events ahead of a lost cursor or the reverse.
 *
 * The indexer stops instead of skipping ahead when it falls behind RPC
 * retention or detects a testnet reset: records only expire on proven
 * coverage, so a gap must be filled or a new epoch started by an operator.
 *
 * A balance contract that `BALANCE_CONTRACTS` lists beside `TAB_CONTRACT_ID`
 * is read in the same run and under the same lease, after the contracts
 * above, from its own position (`tabContractCursors`) and inside its own time
 * bounds (`followContracts`). No fault of it reaches the run's own result.
 */
import { getAuthUserId } from '../lib/liveSession'
import type { FunctionArgs } from 'convex/server'
import { ConvexError, v, type Infer } from 'convex/values'
import { xdr } from '@stellar/stellar-sdk'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import {
  internalAction,
  internalMutation,
  internalQuery,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from '../_generated/server'
import { readChainEnv, type ChainEnv } from '../lib/chain/env'
import { acquireLease, releaseLease } from '../lib/chain/lease'
import {
  RPC_TIMEOUT_MS,
  RpcError,
  createBackendRpcClient,
  withinMs,
  type GetEventsParams,
  type GetHealthResult,
  type RawRpcEvent,
  type RpcClient,
} from '../lib/chain/rpc'
import {
  contractCursor,
  ingestEvents,
  logIndexerAlert,
  redispatchPending,
  returnErrorRows,
  saveContractCursor,
  saveCursor,
  startContractCursor,
  stopContractCursor,
  stopCursor,
  type ContractRoles,
} from '../lib/chain/indexerStore'
import { markLedger } from '../lib/chain/ledgerMark'
import { bytesToHex, sha256 } from '../lib/chain/ids'
import { extraBalanceContracts, namedExtraContract } from '../lib/chain/tokens'
import {
  CHUNK_TOO_LARGE,
  chunksByTransaction,
  halveChunk,
  isTransactionLimit,
} from '../lib/chain/chunks'
import { readView } from './config'

export const INDEXER_LEASE_TTL_MS = 90_000
/** A run stops starting new pages after this, well inside the lease. */
export const INDEXER_RUN_BUDGET_MS = 60_000
export const INDEXER_PAGE_LIMIT = 1000
export const INDEXER_MAX_PAGES = 10
/** Events per ingest mutation; a page is split into chunks of this size. */
export const INDEXER_CHUNK_SIZE = 250
export { chunksByTransaction }

/**
 * The bounds of the reads that follow the run's own pages, for each contract
 * with its own position. Times are from the start of the run. A read starts
 * only before the first bound and asks for no page after the second, so with
 * one page's RPC call (`RPC_TIMEOUT_MS`) and its mutations it ends inside the
 * cron's minute and the lease.
 */
export const FOLLOW_START_MS = 25_000
export const FOLLOW_LAST_PAGE_MS = 35_000
export const FOLLOW_MAX_PAGES = 5
/**
 * A contract's first read starts this many ledgers (about 10 minutes) after
 * the oldest one RPC serves, which moves on while the request is under way.
 */
export const FOLLOW_FIRST_MARGIN_LEDGERS = 120
/** The `chainLeases` row that remembers the last list that was not valid. */
export const BALANCE_LISTING_MARK = 'balance-contracts'

export const rawEventValidator = v.object({
  type: v.string(),
  ledger: v.number(),
  ledgerClosedAt: v.string(),
  contractId: v.string(),
  id: v.string(),
  operationIndex: v.optional(v.number()),
  transactionIndex: v.optional(v.number()),
  txHash: v.string(),
  topic: v.array(v.string()),
  value: v.string(),
  inSuccessfulContractCall: v.optional(v.boolean()),
})

export function rolesOf(chain: ChainEnv): ContractRoles {
  return {
    ...(chain.coreContractId ? { core: chain.coreContractId } : {}),
    ...(chain.tabContractId ? { tab: chain.tabContractId } : {}),
    ...(chain.nftContractId ? { nft: chain.nftContractId } : {}),
  }
}

/** The contracts one call works on: the named one alone, or the run's own. */
const rolesFor = (chain: ChainEnv, own: string | null): ContractRoles =>
  own ? { tab: own } : rolesOf(chain)

/** `INDEXER_START_LEDGER` for this deployment's own contract set. */
export function indexerStartLedger(
  env: Record<string, string | undefined> = process.env
): number | null {
  const raw = env.INDEXER_START_LEDGER?.trim()
  if (!raw) return null
  const ledger = Number(raw)
  if (!Number.isSafeInteger(ledger) || ledger <= 0) {
    throw new ConvexError({
      code: 'CHAIN_CONFIG_INVALID',
      message: 'INDEXER_START_LEDGER must be a positive ledger number.',
    })
  }
  return ledger
}

export function trimEvent(event: RawRpcEvent): RawRpcEvent {
  return {
    type: event.type,
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    contractId: event.contractId,
    id: event.id,
    ...(event.operationIndex === undefined
      ? {}
      : { operationIndex: event.operationIndex }),
    ...(event.transactionIndex === undefined
      ? {}
      : { transactionIndex: event.transactionIndex }),
    txHash: event.txHash,
    topic: event.topic,
    value: event.value,
    ...(event.inSuccessfulContractCall === undefined
      ? {}
      : { inSuccessfulContractCall: event.inSuccessfulContractCall }),
  }
}

/** Takes the lease and reads the stored position, in one transaction. */
async function begin(
  ctx: MutationCtx,
  holder: string
): Promise<
  { leased: false } | { leased: true; cursor: Doc<'chainCursor'> | null }
> {
  const chain = readChainEnv()
  const cursor = await mainCursorOf(ctx, chain.network)
  const leased = await acquireLease(ctx, {
    name: 'indexer',
    holder,
    ttlMs: INDEXER_LEASE_TTL_MS,
    now: Date.now(),
    network: chain.network,
    chainEpoch: chain.chainEpoch,
  })
  return leased ? { leased, cursor } : { leased }
}

/** Starts a run that nobody began for it, in one call. */
export const beginRun = internalMutation({
  args: { holder: v.string() },
  handler: (ctx, args) => begin(ctx, args.holder),
})

/** What this deployment reads, or null while the indexer is not set up. */
function indexerSetup() {
  const chain = readChainEnv()
  const startLedger = indexerStartLedger()
  const { coreContractId } = chain
  if (!coreContractId || !startLedger) return null
  const contractIds = Object.values(rolesOf(chain)) as string[]
  return { chain, coreContractId, contractIds, startLedger }
}

/** A run that has the lease since `at`, with the position as it was then. */
const begunRun = v.object({
  holder: v.string(),
  at: v.number(),
  position: v.union(
    v.null(),
    v.object({
      chainEpoch: v.string(),
      status: v.string(),
      lastLedger: v.number(),
      cursor: v.optional(v.string()),
      startLedger: v.optional(v.number()),
    })
  ),
})
export type BegunRun = Infer<typeof begunRun>

/**
 * A run that starts later than this after it was begun begins again: its
 * lease has run all that time, and the position can have moved.
 */
export const BEGUN_MAX_AGE_MS = 5_000

/**
 * Begins a run inside the caller's own transaction, so the run needs no call
 * for that. Null when there is nothing to start: the indexer is not set up,
 * or a run is under way.
 */
export async function beginPoll(ctx: MutationCtx): Promise<BegunRun | null> {
  if (!indexerSetup()) return null
  const holder = crypto.randomUUID()
  const begun = await begin(ctx, holder)
  if (!begun.leased) return null
  const { cursor } = begun
  return {
    holder,
    at: Date.now(),
    position: cursor && {
      chainEpoch: cursor.chainEpoch,
      status: cursor.status,
      lastLedger: cursor.lastLedger,
      cursor: cursor.cursor,
      startLedger: cursor.startLedger,
    },
  }
}

/** No run for this long means that the look does not start them. */
export const POLL_MISSED_MS = 5 * 60_000

/**
 * Cron, every ten minutes: starts the poll when the minute's look has not.
 * One read and no more while the look does its work.
 */
export const pollIfMissed = internalMutation({
  args: {},
  handler: async (ctx): Promise<boolean> => {
    const setup = indexerSetup()
    if (!setup) return false
    const last = (await mainCursorOf(ctx, setup.chain.network))?.lastRunAt
    if (last !== undefined && Date.now() - last < POLL_MISSED_MS) return false
    const begun = await beginPoll(ctx)
    if (!begun) return false
    await ctx.scheduler.runAfter(0, internal.chain.indexer.pollEvents, {
      begun,
    })
    return true
  },
})

export const releaseIndexerLease = internalMutation({
  args: { holder: v.string() },
  handler: async (ctx, args) =>
    releaseLease(ctx, { name: 'indexer', holder: args.holder }),
})

/** The stored position of `TAB_CONTRACT_ID`, Core and NFT. */
function mainCursorOf(
  ctx: QueryCtx,
  network: ChainEnv['network']
): Promise<Doc<'chainCursor'> | null> {
  return ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', network))
    .first()
}

/**
 * The stored position: of `TAB_CONTRACT_ID`, Core and NFT, or of the named
 * balance contract where it has its own.
 */
export const readCursor = internalQuery({
  args: { tabContractId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const { tabContractId } = args
    if (tabContractId !== undefined && tabContractId !== chain.tabContractId) {
      return contractCursor(ctx, { ...chain, tabContractId })
    }
    return mainCursorOf(ctx, chain.network)
  },
})

async function holdsLease(
  ctx: { db: import('../_generated/server').MutationCtx['db'] },
  holder: string,
  now: number
): Promise<boolean> {
  const lease = await ctx.db
    .query('chainLeases')
    .withIndex('by_name', (q) => q.eq('name', 'indexer'))
    .first()
  return !!lease && lease.holder === holder && lease.expiresAt > now
}

/**
 * Stores one chunk of a page. Only the last chunk of a page carries the
 * cursor; it is saved in the same transaction as those events. Refused
 * unless the caller still holds the indexer lease. `tabContractId` names a
 * contract with its own position: only its events are stored and only that
 * position moves. With `release` the run ends here and gives the lease back.
 *
 * A chunk past one of Convex's limits is refused whole with
 * `CHUNK_TOO_LARGE`, and nothing of it stays. The code is a `ConvexError`,
 * so the run knows the reason also where a deployment hides other texts.
 */
export const ingestPage = internalMutation({
  args: {
    holder: v.string(),
    tabContractId: v.optional(v.string()),
    events: v.array(rawEventValidator),
    cursor: v.optional(
      v.object({
        cursor: v.string(),
        coveredLedger: v.optional(v.number()),
        coveredLedgerCloseTime: v.optional(v.number()),
        latestLedger: v.number(),
        oldestLedger: v.number(),
      })
    ),
    release: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const now = Date.now()
    if (!(await holdsLease(ctx, args.holder, now))) {
      throw new ConvexError({
        code: 'LEASE_LOST',
        message: 'The indexer lease is held by another run.',
      })
    }
    const own = namedExtraContract(args.tabContractId)
    try {
      const result = await ingestEvents(ctx, {
        events: args.events,
        roles: rolesFor(chain, own),
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        now,
      })
      if (args.cursor) {
        const update = {
          network: chain.network,
          chainEpoch: chain.chainEpoch,
          ...args.cursor,
          now,
        }
        if (own)
          await saveContractCursor(ctx, { ...update, tabContractId: own })
        else await saveCursor(ctx, update)
      }
      if (args.release) {
        await releaseLease(ctx, { name: 'indexer', holder: args.holder })
      }
      return result
    } catch (error) {
      if (!isTransactionLimit(error)) throw error
      throw new ConvexError({
        code: CHUNK_TOO_LARGE,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  },
})

export const stopIndexer = internalMutation({
  args: {
    status: v.union(v.literal('BEHIND_RETENTION'), v.literal('RESET_DETECTED')),
    reason: v.string(),
    latestLedger: v.number(),
    oldestLedger: v.number(),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    await stopCursor(ctx, {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      ...args,
      now: Date.now(),
    })
  },
})

/**
 * The stored position of a contract beside `TAB_CONTRACT_ID`. Its first call
 * stores it, with the ledger its read starts at (`startContractCursor`).
 */
export const startContract = internalMutation({
  args: {
    tabContractId: v.string(),
    firstLedger: v.number(),
    latestLedger: v.number(),
    oldestLedger: v.number(),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    return startContractCursor(ctx, {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      ...args,
      now: Date.now(),
    })
  },
})

/** Stops the read of one contract with its own position; see `stopIndexer`. */
export const stopContract = internalMutation({
  args: {
    tabContractId: v.string(),
    reason: v.string(),
    latestLedger: v.number(),
    oldestLedger: v.number(),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    await stopContractCursor(ctx, {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      ...args,
      now: Date.now(),
    })
  },
})

export const noteIndexerError = internalMutation({
  args: { error: v.string(), tabContractId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const note = { lastError: args.error.slice(0, 300), lastRunAt: Date.now() }
    if (args.tabContractId !== undefined) {
      const own = await contractCursor(ctx, {
        ...chain,
        tabContractId: args.tabContractId,
      })
      if (own) await ctx.db.patch(own._id, note)
      return
    }
    const cursor = await ctx.db
      .query('chainCursor')
      .withIndex('by_network', (q) => q.eq('network', chain.network))
      .first()
    if (cursor) await ctx.db.patch(cursor._id, note)
  },
})

/**
 * Logs `CHAIN_BALANCE_CONTRACTS_INVALID` once for each value of
 * `BALANCE_CONTRACTS` that is not a valid list. The row remembers a short
 * hash of that value, never the value: a setting can hold anything. A valid
 * list clears the mark, so the same bad value is logged again after a good
 * one.
 */
export const noteBalanceListing = internalMutation({
  args: {},
  handler: async (ctx) => {
    const { listed, valid } = extraBalanceContracts()
    if (!listed) return
    const chain = readChainEnv()
    const value = new TextEncoder().encode(
      process.env.BALANCE_CONTRACTS!.trim()
    )
    const mark = valid
      ? 'ok'
      : `invalid-${bytesToHex(await sha256(value)).slice(0, 16)}`
    const row = await ctx.db
      .query('chainLeases')
      .withIndex('by_name', (q) => q.eq('name', BALANCE_LISTING_MARK))
      .first()
    if (row ? row.holder === mark : valid) return
    const fields = {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      holder: mark,
    }
    if (row) await ctx.db.patch(row._id, fields)
    else {
      await ctx.db.insert('chainLeases', {
        ...fields,
        name: BALANCE_LISTING_MARK,
        expiresAt: 0,
      })
    }
    if (!valid) {
      console.error(
        JSON.stringify({
          code: 'CHAIN_BALANCE_CONTRACTS_INVALID',
          message:
            'BALANCE_CONTRACTS is not a valid list. Only TAB_CONTRACT_ID is followed.',
        })
      )
    }
  },
})

/**
 * The ledger an RPC paging cursor points at. Cursors are event ids: a TOID
 * (ledger in the high 32 bits) and an event index.
 */
export function ledgerOfCursor(cursor: string): number | null {
  const match = /^(\d{1,20})-\d+$/.exec(cursor)
  if (!match) return null
  const ledger = Number(BigInt(match[1]!) >> BigInt(32))
  return Number.isSafeInteger(ledger) && ledger > 0 ? ledger : null
}

/** True when a simulation error says the contract instance does not exist. */
export function isMissingContractError(message: string): boolean {
  return /MissingValue|non-?existent contract|contract (instance )?(not found|missing)|Storage, MissingValue/i.test(
    message
  )
}

type PollResult =
  | { status: 'skipped'; reason: string }
  | { status: 'stopped'; reason: string }
  | {
      status: 'ok'
      pages: number
      stored: number
      duplicates: number
      lastLedger: number | null
    }

type PagesRead = {
  pages: number
  stored: number
  duplicates: number
  lastLedger: number | null
}

type PagesResult = PagesRead & {
  /** The last page gave the lease back (`releaseAtEnd`). */
  released: boolean
}

/**
 * What a settlement publishes: one event for each voucher, and each names
 * its own pair. So one of its pairs can be stored before the next one.
 */
const VOUCHER_EVENTS = new Set(
  ['tab_settled', 'voucher_skipped'].map((name) =>
    xdr.ScVal.scvSymbol(name).toXdr('base64')
  )
)
const ofVoucher = (event: { topic: string[] }) =>
  VOUCHER_EVENTS.has(event.topic[0] ?? '')

type PageChunk = FunctionArgs<typeof internal.chain.indexer.ingestPage>

/**
 * Stores one chunk, in parts when Convex refuses it for its size. The events
 * of a part stay stored when a later part fails, and the next run skips them
 * as duplicates. The position and the end of the lease go only with the last
 * part, so no event is ever left behind the position.
 *
 * Any other failure ends the run as it is: smaller parts do not help there.
 */
async function storeChunk(
  ctx: ActionCtx,
  chunk: PageChunk
): Promise<{ stored: number; duplicates: number }> {
  try {
    return await ctx.runMutation(internal.chain.indexer.ingestPage, chunk)
  } catch (error) {
    const reason = tooLarge(error)
    if (reason === null) throw error
    const { cursor, release, events, ...rest } = chunk
    const parts = halveChunk(events, (a, b) => ofVoucher(a) && ofVoucher(b))
    if (!parts) {
      const first = events[0]
      throw new Error(
        `${events.length} event(s) from ${first?.id} of transaction ${first?.txHash} do not fit in one mutation: ${reason}`
      )
    }
    console.log(
      JSON.stringify({
        code: 'CHAIN_INDEXER_CHUNK_SPLIT',
        firstEventId: events[0]!.id,
        parts: parts.map((part) => part.length),
      })
    )
    const before = await storeChunk(ctx, { ...rest, events: parts[0] })
    const after = await storeChunk(ctx, {
      ...rest,
      events: parts[1],
      ...(cursor ? { cursor } : {}),
      ...(release ? { release } : {}),
    })
    return {
      stored: before.stored + after.stored,
      duplicates: before.duplicates + after.duplicates,
    }
  }
}

/** Convex's own text when it refused a chunk for its size, else null. */
function tooLarge(error: unknown): string | null {
  if (error instanceof ConvexError) {
    return error.data?.code === CHUNK_TOO_LARGE
      ? String(error.data.message)
      : null
  }
  // A function that ran too long is ended from outside and gives no code.
  return isTransactionLimit(error) ? (error as Error).message : null
}

/**
 * Reads pages of events of `contractIds` from `resumeCursor`, or from
 * `firstLedger` without one, and stores each with its position. Ends at the
 * latest ledger, at `maxPages`, or when `mayAsk` says no. With `releaseAtEnd`
 * the page that reaches the latest ledger also gives the lease back, so a
 * quiet minute ends without a call of its own for that.
 */
async function readPages(
  ctx: ActionCtx,
  rpc: Pick<RpcClient, 'getEvents'>,
  args: {
    holder: string
    contractIds: string[]
    /** A contract with its own position (`ingestPage`). */
    tabContractId?: string
    resumeCursor: string | undefined
    firstLedger: number
    oldestLedger: number
    pageLimit: number
    maxPages: number
    mayAsk: () => boolean
    releaseAtEnd?: boolean
  }
): Promise<PagesResult> {
  const { holder, contractIds, firstLedger, pageLimit } = args
  let pageCursor = args.resumeCursor
  let pages = 0
  let stored = 0
  let duplicates = 0
  let lastLedger: number | null = null
  let released = false
  while (pages < args.maxPages && args.mayAsk()) {
    const params: GetEventsParams = {
      filters: [{ type: 'contract', contractIds }],
      pagination: pageCursor
        ? { cursor: pageCursor, limit: pageLimit }
        : { limit: pageLimit },
      ...(pageCursor ? {} : { startLedger: firstLedger }),
    }
    const page = await rpc.getEvents(params)
    // A full page can end inside a transaction: Stellar RPC counts the
    // limit in events. Its trailing events are held back for the next
    // page, and the cursor sent next is the id of the last event kept.
    //
    // What is known about that cursor: the RPC `getEvents` examples
    // (developers.stellar.org) return a full page's cursor equal to its
    // last event's id, and both are TOID strings of one fixed-width
    // format. js-stellar-sdk 17 says to set `cursor` from an event's
    // `pagingToken`, but its event type has no such field, only `id`.
    // Whether the next page starts after the cursor or at it is not
    // documented, so the indexer is safe either way: events at or before
    // the cursor it sent are dropped here (a repeated event can neither
    // stall a run nor be applied twice; stored events are skipped as
    // duplicates too). `scripts/chain/check-rpc-cursor.ts` checks a real
    // node, read-only.
    const raw = page.events.length
    const fetched = [...page.events.map(trimEvent)]
      .filter((e) => !pageCursor || e.id > pageCursor)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const full = raw >= pageLimit
    const lastHash = fetched[fetched.length - 1]?.txHash
    let cut = fetched.length
    if (full && lastHash) {
      while (cut > 0 && fetched[cut - 1]!.txHash === lastHash) cut--
    }
    // A page that is all one transaction's part is taken whole: holding
    // it back would make no progress. At INDEXER_PAGE_LIMIT (1000) that
    // needs a transaction of more than 1000 events; ours publish well
    // under 100.
    if (cut === 0) cut = fetched.length
    pages++
    const events = fetched.slice(0, cut)
    const pageEndCursor =
      cut < fetched.length ? events[events.length - 1]!.id : page.cursor
    // RPC scans at most 10,000 ledgers per request. A short page means the
    // scan window is exhausted, and its cursor marks the window's last
    // ledger. Only a window that reached the latest ledger proves coverage.
    const cursorLedger = page.cursor ? ledgerOfCursor(page.cursor) : null
    const finalPage =
      !full && cursorLedger !== null && cursorLedger >= page.latestLedger
    const chunks: RawRpcEvent[][] = chunksByTransaction(
      events,
      INDEXER_CHUNK_SIZE
    )
    if (chunks.length === 0) chunks.push([])
    for (const [index, chunk] of chunks.entries()) {
      const last = index === chunks.length - 1
      const release = last && finalPage && args.releaseAtEnd === true
      const result = await storeChunk(ctx, {
        holder,
        ...(args.tabContractId ? { tabContractId: args.tabContractId } : {}),
        events: chunk,
        ...(last
          ? {
              cursor: {
                cursor: pageEndCursor,
                latestLedger: page.latestLedger,
                oldestLedger: args.oldestLedger,
                // Every ledger up to the response's latest ledger has
                // been read.
                ...(finalPage
                  ? {
                      coveredLedger: page.latestLedger,
                      coveredLedgerCloseTime: page.latestLedgerCloseTime,
                    }
                  : {}),
              },
            }
          : {}),
        ...(release ? { release } : {}),
      })
      released ||= release
      stored += result.stored
      duplicates += result.duplicates
    }
    if (finalPage) lastLedger = page.latestLedger
    pageCursor = pageEndCursor
    if (
      finalPage ||
      !pageEndCursor ||
      pageEndCursor === params.pagination?.cursor
    )
      break
  }
  return { pages, stored, duplicates, lastLedger, released }
}

/**
 * Reads each listed balance contract that has its own position, after the
 * run's own pages. A fault of one is logged with its contract and stops only
 * that one until the next run; nothing here throws. Its position is stored
 * even in a run that is too late to read a page.
 */
async function followContracts(
  ctx: ActionCtx,
  rpc: RpcClient,
  run: { holder: string; started: number; health: GetHealthResult }
): Promise<void> {
  for (const tabContractId of extraBalanceContracts().contracts) {
    try {
      await followContract(ctx, rpc, { ...run, tabContractId })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logIndexerAlert('RUN_FAILED', { message, tabContractId })
      await ctx
        .runMutation(internal.chain.indexer.noteIndexerError, {
          error: message,
          tabContractId,
        })
        .catch(() => undefined)
    }
  }
}

/**
 * What a run does for `BALANCE_CONTRACTS`, after its own pages and under its
 * lease: nothing at all without that setting. Never throws, so neither the
 * list nor a listed contract changes the run's result.
 */
async function afterOwnPages(
  ctx: ActionCtx,
  rpc: RpcClient,
  run: { holder: string; started: number; health: GetHealthResult | null }
): Promise<void> {
  const { health } = run
  try {
    if (!extraBalanceContracts().listed) return
    await ctx.runMutation(internal.chain.indexer.noteBalanceListing, {})
    if (health) await followContracts(ctx, rpc, { ...run, health })
  } catch (error) {
    logIndexerAlert('RUN_FAILED', {
      message: error instanceof Error ? error.message : String(error),
      step: 'balance_contracts',
    })
  }
}

async function followContract(
  ctx: ActionCtx,
  rpc: RpcClient,
  run: {
    holder: string
    started: number
    health: GetHealthResult
    tabContractId: string
  }
): Promise<void> {
  const { holder, started, health, tabContractId } = run
  const { latestLedger, oldestLedger } = health
  // Everything RPC still serves: the contract can be older than its listing.
  // Never after the latest ledger, so that each later one is read.
  const start = Math.min(
    latestLedger,
    Math.max(
      indexerStartLedger() ?? 0,
      oldestLedger + FOLLOW_FIRST_MARGIN_LEDGERS
    )
  )
  const cursor: Doc<'tabContractCursors'> = await ctx.runMutation(
    internal.chain.indexer.startContract,
    { tabContractId, firstLedger: start, latestLedger, oldestLedger }
  )
  if (Date.now() - started >= FOLLOW_START_MS) return
  const resumeCursor = cursor.cursor
  const firstLedger = resumeCursor
    ? (ledgerOfCursor(resumeCursor) ?? cursor.lastLedger)
    : (cursor.startLedger ?? cursor.lastLedger)
  if (firstLedger < oldestLedger) {
    await ctx.runMutation(internal.chain.indexer.stopContract, {
      tabContractId,
      reason: `start_${firstLedger}_before_oldest_${oldestLedger}`,
      latestLedger,
      oldestLedger,
    })
    return
  }
  await readPages(
    ctx,
    {
      getEvents: (params) =>
        withinMs(rpc.getEvents(params), RPC_TIMEOUT_MS, 'getEvents'),
    },
    {
      holder,
      contractIds: [tabContractId],
      tabContractId,
      resumeCursor,
      firstLedger,
      oldestLedger,
      pageLimit: INDEXER_PAGE_LIMIT,
      maxPages: FOLLOW_MAX_PAGES,
      mayAsk: () => Date.now() - started < FOLLOW_LAST_PAGE_MS,
    }
  )
}

/**
 * One run. The minute's look starts it each minute with a run it began
 * (`begun`); whoever needs the network's answer at once starts it without.
 * `pageLimit` and `maxPages` exist for tests and stay at the spec values in
 * production.
 */
export const pollEvents = internalAction({
  args: {
    begun: v.optional(begunRun),
    pageLimit: v.optional(v.number()),
    maxPages: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<PollResult> => {
    const setup = indexerSetup()
    if (!setup) return { status: 'skipped', reason: 'not_configured' }
    const { chain, coreContractId, contractIds, startLedger } = setup
    const holder = args.begun?.holder ?? crypto.randomUUID()
    let cursor: BegunRun['position']
    let started: number
    if (args.begun && Date.now() - args.begun.at <= BEGUN_MAX_AGE_MS) {
      cursor = args.begun.position
      started = args.begun.at
    } else {
      const begun = await ctx.runMutation(internal.chain.indexer.beginRun, {
        holder,
      })
      if (!begun.leased) return { status: 'skipped', reason: 'lease_held' }
      cursor = begun.cursor
      started = Date.now()
    }

    const rpc = createBackendRpcClient()
    /** Set once the network itself is checked: no reset, and RPC answers. */
    let network: GetHealthResult | null = null
    let released = false
    try {
      const sameEpoch = cursor?.chainEpoch === chain.chainEpoch
      if (sameEpoch && cursor?.status === 'RESET_DETECTED') {
        return { status: 'stopped', reason: 'reset_detected' }
      }

      const health = await rpc.getHealth()

      // Testnet reset: the ledger sequence dropped below what was indexed,
      // or the Core instance is gone.
      if (sameEpoch && cursor && health.latestLedger < cursor.lastLedger) {
        await ctx.runMutation(internal.chain.indexer.stopIndexer, {
          status: 'RESET_DETECTED',
          reason: `ledger_sequence_dropped:${cursor.lastLedger}->${health.latestLedger}`,
          latestLedger: health.latestLedger,
          oldestLedger: health.oldestLedger,
        })
        return { status: 'stopped', reason: 'reset_detected' }
      }
      try {
        await readView(rpc, chain, coreContractId, 'fee_bps')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!(error instanceof RpcError) && isMissingContractError(message)) {
          await ctx.runMutation(internal.chain.indexer.stopIndexer, {
            status: 'RESET_DETECTED',
            reason: 'core_instance_missing',
            latestLedger: health.latestLedger,
            oldestLedger: health.oldestLedger,
          })
          return { status: 'stopped', reason: 'reset_detected' }
        }
        if (error instanceof RpcError) throw error
        // Any other view failure (paused, budget) does not stop indexing.
      }
      network = health

      // Where to read from: the stored cursor, a replay start, or the start
      // ledger of this deployment's contract set.
      const resumeCursor = sameEpoch ? cursor?.cursor : undefined
      const fromLedger = sameEpoch
        ? (cursor?.startLedger ?? (cursor ? undefined : startLedger))
        : startLedger
      const firstLedger = resumeCursor
        ? (ledgerOfCursor(resumeCursor) ??
          Math.max(cursor?.lastLedger ?? 0, startLedger))
        : (fromLedger ?? startLedger)
      if (firstLedger < health.oldestLedger) {
        await ctx.runMutation(internal.chain.indexer.stopIndexer, {
          status: 'BEHIND_RETENTION',
          reason: `start_${firstLedger}_before_oldest_${health.oldestLedger}`,
          latestLedger: health.latestLedger,
          oldestLedger: health.oldestLedger,
        })
        return { status: 'stopped', reason: 'behind_retention' }
      }

      const limit = Math.min(
        args.pageLimit ?? INDEXER_PAGE_LIMIT,
        INDEXER_PAGE_LIMIT
      )
      const maxPages = Math.min(
        args.maxPages ?? INDEXER_MAX_PAGES,
        INDEXER_MAX_PAGES
      )
      const { released: ended, ...read } = await readPages(ctx, rpc, {
        // Listed balance contracts are read after these pages, under the lease.
        releaseAtEnd: !extraBalanceContracts().listed,
        holder,
        contractIds,
        resumeCursor,
        firstLedger,
        oldestLedger: health.oldestLedger,
        pageLimit: limit,
        maxPages,
        mayAsk: () => Date.now() - started < INDEXER_RUN_BUDGET_MS,
      })
      released = ended
      return { status: 'ok', ...read }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logIndexerAlert('RUN_FAILED', { message })
      await ctx.runMutation(internal.chain.indexer.noteIndexerError, {
        error: message,
      })
      if (error instanceof RpcError) {
        return { status: 'skipped', reason: 'rpc_error' }
      }
      throw error
    } finally {
      // After the run's own pages, whatever became of them.
      await afterOwnPages(ctx, rpc, { holder, started, health: network })
      if (!released) {
        await ctx.runMutation(internal.chain.indexer.releaseIndexerLease, {
          holder,
        })
      }
    }
  },
})

/**
 * Operator replay (section 7.4): the next run reads from `fromLedger`.
 * Stored events are skipped and handlers are idempotent, so replaying an
 * indexed range changes nothing. Clears `BEHIND_RETENTION` and
 * `RESET_DETECTED`; the cursor's covered ledger does not move back.
 * `tabContractId` names a listed contract with its own position; without it
 * the replay is of `TAB_CONTRACT_ID`, Core and NFT. A listed contract gets its
 * position in the first indexer run, and until then it has nothing to replay.
 */
export const replayFrom = internalMutation({
  args: {
    fromLedger: v.number(),
    /**
     * Set only after the ledgers between the covered ledger and `fromLedger`
     * were filled with `ingestBackfill`. Otherwise a replay past the covered
     * ledger would let the next run claim coverage of ledgers never read.
     */
    gapBackfilled: v.optional(v.boolean()),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    if (!Number.isSafeInteger(args.fromLedger) || args.fromLedger <= 0) {
      throw new ConvexError({
        code: 'INVALID_LEDGER',
        message: 'fromLedger must be a positive ledger number.',
      })
    }
    const own = namedExtraContract(args.tabContractId)
    const ownCursor =
      own && (await contractCursor(ctx, { ...chain, tabContractId: own }))
    if (own && !ownCursor) {
      throw new ConvexError({
        code: 'NO_POSITION',
        message: 'The indexer has not started to read this contract yet.',
      })
    }
    const mainCursor = own
      ? null
      : await ctx.db
          .query('chainCursor')
          .withIndex('by_network', (q) => q.eq('network', chain.network))
          .first()
    const cursor = ownCursor || mainCursor
    const now = Date.now()
    // The first ledger not read yet. During a first read that is where it
    // started: a replay from later would claim the ledgers between.
    const unread =
      cursor && cursor.lastLedger > 0
        ? cursor.lastLedger + 1
        : ownCursor
          ? ownCursor.firstLedger
          : null
    if (
      cursor &&
      cursor.chainEpoch === chain.chainEpoch &&
      unread !== null &&
      args.fromLedger > unread
    ) {
      if (args.gapBackfilled !== true) {
        throw new ConvexError({
          code: 'REPLAY_GAP',
          message: `Ledgers ${unread} to ${args.fromLedger - 1} were never indexed. Fill them with ingestBackfill, then pass gapBackfilled: true.`,
        })
      }
      logIndexerAlert('REPLAY_GAP_BACKFILLED', {
        lastLedger: cursor.lastLedger,
        fromLedger: args.fromLedger,
        ...(own ? { tabContractId: own } : {}),
      })
    }
    const replay = {
      startLedger: args.fromLedger,
      status: 'OK' as const,
      statusReason: `replay_from_${args.fromLedger}`,
      updatedAt: now,
    }
    const fresh = {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      lastLedger: 0,
      lastLedgerCloseTime: 0,
      latestLedger: 0,
      oldestLedger: 0,
      lagLedgers: 0,
      ...replay,
    }
    if (cursor && cursor.chainEpoch === chain.chainEpoch) {
      await ctx.db.patch(cursor._id, { cursor: undefined, ...replay })
      await markLedger(ctx, { ...cursor, ...replay })
    } else {
      if (cursor) await ctx.db.delete(cursor._id)
      await ctx.db.insert('chainCursor', fresh)
      await markLedger(ctx, fresh)
    }
    return { fromLedger: args.fromLedger }
  },
})

/**
 * Writes events from another source (an archive RPC or hosted indexer) after
 * the indexer fell behind retention. Same storage and handlers as a run; the
 * cursor is not moved.
 */
/**
 * Operator backfill (`scripts/chain/backfill-events.ts`). Its events may
 * reach the handlers out of chain order, and the tab mirror is exact only in
 * chain order, so every Tab account it touches is fenced (`orderFence`)
 * until a reconciliation. `inChainOrder` is for callers that hand whole
 * transactions in chain order (tests): no `backfill` fence is set. An event
 * older than its account's high-water mark is fenced (`out_of_order`) on
 * every path, this flag included. Events of every listed balance contract
 * are stored, each for its own contract.
 */
export const ingestBackfill = internalMutation({
  args: {
    events: v.array(rawEventValidator),
    inChainOrder: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    return ingestEvents(ctx, {
      events: args.events,
      roles: {
        ...rolesOf(chain),
        otherTabs: extraBalanceContracts().contracts,
      },
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      now: Date.now(),
      ...(args.inChainOrder ? { inChainOrder: true } : { fence: 'backfill' }),
    })
  },
})

/**
 * The events of one transaction its sender has just confirmed
 * (`practice.indexOwnGrant`), stored before the run that reads its ledger:
 * the same storage, handlers and order checks as a run, in event order.
 * Each event is stored once by its id, so that run skips them as
 * duplicates. The cursor does not move. Nothing is stored before the
 * indexer has a position in this epoch, or while it is stopped.
 *
 * All or nothing: when any event is skipped or its handler does not
 * answer `done` (an answer that left an event out, say), this throws, so
 * nothing it wrote stays, and the run stores the transaction as before.
 */
export const ingestOwnTransaction = internalMutation({
  args: { txHash: v.string(), events: v.array(rawEventValidator) },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const cursor = (
      await ctx.db
        .query('chainCursor')
        .withIndex('by_network', (q) => q.eq('network', chain.network))
        .collect()
    ).find((c) => c.chainEpoch === chain.chainEpoch)
    if (
      !cursor ||
      cursor.status === 'RESET_DETECTED' ||
      cursor.status === 'BEHIND_RETENTION'
    ) {
      return null
    }
    if (args.events.some((e) => e.txHash !== args.txHash)) {
      throw new ConvexError({
        code: 'INVALID_ARGUMENT',
        message: 'Every event must be of the named transaction.',
      })
    }
    // Event ids are fixed-width: their order as strings is chain order.
    const events = [...args.events].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    )
    const result = await ingestEvents(ctx, {
      events,
      roles: rolesOf(chain),
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      now: Date.now(),
    })
    const notDone = Object.entries(result.byResult).filter(
      ([handled, n]) => handled !== 'done' && (n ?? 0) > 0
    )
    if (result.skipped > 0 || notDone.length > 0) {
      throw new ConvexError({
        code: 'OWN_EVENTS_NOT_APPLIED',
        message: "The transaction's events were not all applied.",
      })
    }
    return result
  },
})

/**
 * Dispatches stored `pending` events again after a handler ships: those of
 * `TAB_CONTRACT_ID`, Core and NFT, or those of the listed contract
 * `tabContractId` names. One call reads one of the two, so waiting rows of
 * one contract never take a place in the other's page.
 */
export const redispatch = internalMutation({
  args: {
    limit: v.optional(v.number()),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    return redispatchPending(ctx, {
      roles: rolesFor(chain, namedExtraContract(args.tabContractId)),
      chainEpoch: chain.chainEpoch,
      limit: Math.min(Math.max(1, args.limit ?? 200), 500),
      now: Date.now(),
    })
  },
})

/**
 * Returns stored `error` events to `pending` after their handler is fixed,
 * so `redispatch` dispatches them again; fences each Tab event's account
 * until a reconciliation. Without `apply` it is a dry run that lists them.
 * `tabContractId` as for `redispatch`.
 *
 *   bunx convex run chain/indexer:returnErrors '{}'
 *   bunx convex run chain/indexer:returnErrors '{"eventIds":["…"],"apply":true}'
 */
export const returnErrors = internalMutation({
  args: {
    eventIds: v.optional(v.array(v.string())),
    limit: v.optional(v.number()),
    apply: v.optional(v.boolean()),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    return returnErrorRows(ctx, {
      roles: rolesFor(chain, namedExtraContract(args.tabContractId)),
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      ...(args.eventIds ? { eventIds: args.eventIds } : {}),
      limit: Math.min(Math.max(1, args.limit ?? 100), 500),
      apply: args.apply === true,
      now: Date.now(),
    })
  },
})

/** Convex user IDs that may read the ops status. */
export function opsUserIds(
  env: Record<string, string | undefined> = process.env
): Set<string> {
  return new Set(
    (env.OPS_USER_IDS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  )
}

const STATUS_SAMPLE = 100

/** Indexer status for `app/ops/chain`. Null unless the user is in `OPS_USER_IDS`. */
export const getIndexerStatus = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId || !opsUserIds().has(userId)) return null
    const chain = readChainEnv()
    const cursor = await ctx.db
      .query('chainCursor')
      .withIndex('by_network', (q) => q.eq('network', chain.network))
      .first()
    const lease = await ctx.db
      .query('chainLeases')
      .withIndex('by_name', (q) => q.eq('name', 'indexer'))
      .first()
    const count = async (handled: 'pending' | 'orphan' | 'error') =>
      (
        await ctx.db
          .query('chainEvents')
          .withIndex('by_handled', (q) => q.eq('handled', handled))
          .take(STATUS_SAMPLE)
      ).length
    const openSubmissions = async (status: 'PREPARED' | 'SUBMITTED') =>
      ctx.db
        .query('chainSubmissions')
        .withIndex('by_status_updated', (q) => q.eq('status', status))
        .take(STATUS_SAMPLE)
    const open = [
      ...(await openSubmissions('PREPARED')),
      ...(await openSubmissions('SUBMITTED')),
    ]
    // Each balance contract with its own position; absent without one.
    const balanceContracts = []
    for (const tabContractId of extraBalanceContracts().contracts) {
      const own = await contractCursor(ctx, { ...chain, tabContractId })
      balanceContracts.push({
        tabContractId,
        firstLedger: own?.firstLedger ?? null,
        status: own?.status ?? null,
        statusReason: own?.statusReason ?? null,
        lastLedger: own?.lastLedger ?? null,
        lagLedgers: own?.lagLedgers ?? null,
        lastRunAt: own?.lastRunAt ?? null,
        lastError: own?.lastError ?? null,
      })
    }
    return {
      ...(balanceContracts.length ? { balanceContracts } : {}),
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      startLedger: indexerStartLedger(),
      contracts: {
        core: chain.coreContractId,
        tab: chain.tabContractId,
        nft: chain.nftContractId,
      },
      cursor: cursor
        ? {
            chainEpoch: cursor.chainEpoch,
            status: cursor.status,
            statusReason: cursor.statusReason ?? null,
            lastLedger: cursor.lastLedger,
            lastLedgerCloseTime: cursor.lastLedgerCloseTime,
            latestLedger: cursor.latestLedger,
            oldestLedger: cursor.oldestLedger,
            lagLedgers: cursor.lagLedgers,
            lastRunAt: cursor.lastRunAt ?? null,
            lastError: cursor.lastError ?? null,
            updatedAt: cursor.updatedAt,
          }
        : null,
      leaseHeld: !!lease && lease.expiresAt > Date.now(),
      events: {
        pending: await count('pending'),
        orphan: await count('orphan'),
        error: await count('error'),
        sampleLimit: STATUS_SAMPLE,
      },
      submissions: {
        open: open.length,
        needsReview: open.filter((s) => s.needsReview === true).length,
        sampleLimit: STATUS_SAMPLE * 2,
      },
    }
  },
})
