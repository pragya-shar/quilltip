/**
 * Event indexer storage (docs/architecture/v2/06-app-integration.md, section
 * 6.5; 07-security-and-recovery.md, section 7.4).
 *
 * `ingestEvents` stores each RPC event once, keyed by its RPC `id`, and
 * dispatches it to the handler registered for `<contract role>:<event name>`.
 * Handlers are idempotent; an event already stored is never dispatched again,
 * so replaying a range is a no-op. `saveCursor` only moves the cursor forward
 * and only for the lease holder, so overlapping runs cannot move it back.
 */
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { StrKey, scValToNative, xdr } from '@stellar/stellar-sdk'
import { bytesToHex } from './ids'
import {
  EventDecodeError,
  decodeRpcEvent,
  type DecodedContractEvent,
} from './events'
import type { RawRpcEvent } from './rpc'
import { CORE_EVENT_HANDLERS } from './coreEventHandlers'
import { NFT_EVENT_HANDLERS } from './nftEventHandlers'
import {
  TAB_EVENT_HANDLERS,
  afterTabEvent,
  accountReader,
  fenceEventAccount,
  fenceForRetry,
  handledAfter,
} from './tabEventHandlers'
import { isTransactionLimit } from './chunks'
import { markLedger } from './ledgerMark'
import { newDebitBudget, type DebitBudget } from './tabLedger'
import { listedBalanceContract } from './tokens'

/** About one hour of ledgers. Beyond this lag the cursor is `LAGGING`. */
export const LAG_ALERT_LEDGERS = 720
/**
 * About one day of ledgers. When the cursor is this close to the oldest
 * ledger RPC still serves, an alert fires so the gap can be closed well
 * inside the 7-day retention window.
 */
export const RETENTION_ALERT_LEDGERS = 17_280

export type ContractRole = 'core' | 'tab' | 'nft'

/**
 * What a handler receives. `doc.topics` and `doc.data` are the stored,
 * JSON-safe form (integers as decimal strings, bytes as lower-case hex), so
 * a first dispatch and a later re-dispatch see the same values.
 */
export type IndexedEvent = {
  doc: Doc<'chainEvents'>
  role: ContractRole
  now: number
  /** Shared by every event of one mutation (`newDebitBudget`). */
  budget?: DebitBudget
}

/** `done`: applied. `orphan`: valid, but no app record. `pending`: retry later. */
export type HandlerResult = 'done' | 'orphan' | 'pending' | 'error'

export type ChainEventHandler = (
  ctx: MutationCtx,
  event: IndexedEvent
) => Promise<HandlerResult>

/**
 * Handler registry keyed by `<role>:<event name>`. An event without a
 * handler is stored as `pending` and dispatched again by `redispatchPending`.
 */
export const EVENT_HANDLERS: Readonly<Record<string, ChainEventHandler>> = {
  ...CORE_EVENT_HANDLERS,
  ...TAB_EVENT_HANDLERS,
  ...NFT_EVENT_HANDLERS,
}

const CONTRACT_ROLES = ['core', 'tab', 'nft'] as const

export type ContractRoles = Partial<Record<ContractRole, string>> & {
  /**
   * Other balance contracts whose events are stored too, each with the role
   * `tab`. They take no place in a page of waiting rows (`rowsOfContracts`):
   * that page is of one set of roles, and a contract of its own names itself
   * as `tab`.
   */
  otherTabs?: readonly string[]
}

function roleOf(contractId: string, roles: ContractRoles): ContractRole | null {
  for (const role of CONTRACT_ROLES) {
    if (roles[role] && roles[role] === contractId) return role
  }
  return roles.otherTabs?.includes(contractId) ? 'tab' : null
}

/** JSON-safe form of a decoded value: bigint as string, bytes as hex. */
export function toStoredValue(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return bytesToHex(value)
  if (Array.isArray(value)) return value.map(toStoredValue)
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([k, v]) => [String(k), toStoredValue(v)])
    )
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, toStoredValue(v)])
    )
  }
  return value === undefined ? null : value
}

function closeTimeSeconds(ledgerClosedAt: string): number {
  const ms = Date.parse(ledgerClosedAt)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0
}

export type IngestResult = {
  stored: number
  duplicates: number
  skipped: number
  byResult: Partial<Record<HandlerResult, number>>
  maxEventId: string | null
  /** With `fence`: the readers whose tab accounts were fenced. */
  fenced?: string[]
}

async function dispatch(
  ctx: MutationCtx,
  doc: Doc<'chainEvents'>,
  role: ContractRole,
  now: number,
  budget: DebitBudget,
  /** `anyOrder` of `ingestEvents` (handler tests only): no order check. */
  checkOrder = true
): Promise<HandlerResult> {
  const handler = EVENT_HANDLERS[`${role}:${doc.type}`]
  if (!handler) return 'pending'
  // An event of a balance contract this deployment does not list makes no
  // account and moves no figure. It stays `pending`, not `orphan`: a listing
  // that is wrong for a time loses no deposit.
  if (role === 'tab' && !listedBalanceContract(doc.contractId)) {
    return 'pending'
  }
  // A Tab event handled for the first time after a newer one of its
  // account: out of chain order, whichever path brought it (a re-dispatch,
  // a replay over a gap, a backfill, a caller that says it is in order).
  const outOfOrder =
    role === 'tab' &&
    checkOrder &&
    doc.firstHandledAt === undefined &&
    (await handledAfter(ctx, doc))
  let result: HandlerResult
  try {
    result = await handler(ctx, { doc, role, now, budget })
  } catch (error) {
    // No bug of the handler: this transaction is full. Nothing of the chunk
    // may stay, and the caller hands it again in smaller parts.
    if (isTransactionLimit(error)) throw error
    // A handler bug must not block the cursor: the event is kept as `error`
    // for review and can be dispatched again after a fix. A Tab account it
    // belongs to is fenced (`afterTabEvent`).
    console.error(
      JSON.stringify({
        code: 'CHAIN_INDEXER_HANDLER_ERROR',
        eventId: doc.eventId,
        type: doc.type,
        message: error instanceof Error ? error.message : String(error),
      })
    )
    result = 'error'
  }
  if (result !== 'pending') {
    if (role === 'tab') await afterTabEvent(ctx, doc, result, outOfOrder, now)
    if (doc.firstHandledAt === undefined) {
      await ctx.db.patch(doc._id, { firstHandledAt: now })
    }
  }
  return result
}

/** An event's topics, decoded and stored as values, or null. */
function decodeTopics(topic: string[]): unknown[] | null {
  try {
    return topic.map((t) =>
      toStoredValue(scValToNative(xdr.ScVal.fromXdr(t, 'base64')))
    )
  } catch {
    return null
  }
}

function handledFor(result: HandlerResult): Doc<'chainEvents'>['handled'] {
  return result === 'done'
    ? 'done'
    : result === 'orphan'
      ? 'orphan'
      : result === 'error'
        ? 'error'
        : 'pending'
}

/**
 * Stores and dispatches RPC events. Events from contracts outside `roles`,
 * events of failed calls and malformed events are skipped.
 */
export async function ingestEvents(
  ctx: MutationCtx,
  args: {
    events: RawRpcEvent[]
    roles: ContractRoles
    network: 'TESTNET' | 'MAINNET'
    chainEpoch: string
    now: number
    /**
     * Fence every Tab account the events touch (`orderFence`): set where
     * events may reach the handlers out of chain order.
     */
    fence?: string
    /**
     * The caller hands whole transactions in chain order: no `fence` is
     * set for it. An event older than its account's high-water mark is
     * still fenced (`out_of_order`).
     */
    inChainOrder?: boolean
    /**
     * Handler tests that hand events in any order, to check that the
     * handlers agree: no order check at all. No Convex function sets it.
     */
    anyOrder?: boolean
  }
): Promise<IngestResult> {
  const budget = newDebitBudget()
  const result: IngestResult = {
    stored: 0,
    duplicates: 0,
    skipped: 0,
    byResult: {},
    maxEventId: null,
  }
  const fenced = new Set<string>()
  for (const raw of args.events) {
    if (raw.inSuccessfulContractCall === false || raw.type !== 'contract') {
      result.skipped++
      continue
    }
    if (!StrKey.isValidContract(raw.contractId)) {
      result.skipped++
      continue
    }
    const role = roleOf(raw.contractId, args.roles)
    if (!role) {
      result.skipped++
      continue
    }
    if (!result.maxEventId || raw.id > result.maxEventId) {
      result.maxEventId = raw.id
    }
    // Event ids restart after a testnet reset, so an id is unique only
    // within one chain epoch.
    const existing = (
      await ctx.db
        .query('chainEvents')
        .withIndex('by_event_id', (q) => q.eq('eventId', raw.id))
        .take(20)
    ).find((row) => row.chainEpoch === args.chainEpoch)
    if (existing) {
      result.duplicates++
      continue
    }

    let decoded: DecodedContractEvent
    try {
      decoded = decodeRpcEvent(raw)
    } catch (error) {
      if (!(error instanceof EventDecodeError)) throw error
      // The topics alone may still decode: they name the event and its
      // reader, so the reader's account is fenced and a reconciliation of
      // it refuses while this row is `error`.
      const topics = decodeTopics(raw.topic)
      const id = await ctx.db.insert('chainEvents', {
        network: args.network,
        chainEpoch: args.chainEpoch,
        eventId: raw.id,
        contractId: raw.contractId,
        ledger: raw.ledger,
        ledgerCloseTime: closeTimeSeconds(raw.ledgerClosedAt),
        txHash: raw.txHash,
        type: 'undecodable',
        topics: topics ?? raw.topic,
        data: raw.value,
        handled: 'error',
      })
      if (role === 'tab' && topics) {
        const doc = (await ctx.db.get(id))!
        const reader = await fenceEventAccount(
          ctx,
          doc,
          'undecodable',
          args.now
        )
        if (reader && args.fence) fenced.add(reader)
      }
      result.byResult.error = (result.byResult.error ?? 0) + 1
      continue
    }

    const type = decoded.name ?? 'unnamed'
    const clientRef =
      type === 'tipped' &&
      decoded.data &&
      typeof decoded.data === 'object' &&
      (decoded.data as Record<string, unknown>).client_ref instanceof Uint8Array
        ? bytesToHex(
            (decoded.data as Record<string, unknown>).client_ref as Uint8Array
          )
        : undefined
    const id = await ctx.db.insert('chainEvents', {
      network: args.network,
      chainEpoch: args.chainEpoch,
      eventId: raw.id,
      contractId: raw.contractId,
      ledger: raw.ledger,
      ledgerCloseTime: closeTimeSeconds(raw.ledgerClosedAt),
      txHash: raw.txHash,
      type,
      topics: toStoredValue(decoded.topics) as unknown[],
      data: toStoredValue(decoded.data),
      ...(clientRef ? { clientRef } : {}),
      handled: 'pending',
    })
    result.stored++
    const doc = (await ctx.db.get(id))!
    const handled = await dispatch(
      ctx,
      doc,
      role,
      args.now,
      budget,
      args.anyOrder !== true
    )
    if (args.fence && role === 'tab') {
      const reader = await fenceEventAccount(ctx, doc, args.fence, args.now)
      if (reader) fenced.add(reader)
    }
    result.byResult[handled] = (result.byResult[handled] ?? 0) + 1
    if (handled !== 'pending')
      await ctx.db.patch(id, { handled: handledFor(handled) })
  }
  if (args.fence) result.fenced = [...fenced].sort()
  return result
}

/** Dispatches stored `pending` events again, for example after a handler ships. */
/**
 * The oldest `handled` rows of the configured contracts in one chain
 * epoch, at most `limit`, in event order. Rows of an older epoch or of
 * another contract never take a place in the page.
 */
async function rowsOfContracts(
  ctx: MutationCtx,
  handled: 'pending' | 'error',
  roles: ContractRoles,
  chainEpoch: string,
  limit: number
): Promise<Doc<'chainEvents'>[]> {
  const rows: Doc<'chainEvents'>[] = []
  for (const contractId of new Set(CONTRACT_ROLES.map((role) => roles[role]))) {
    if (!contractId) continue
    rows.push(
      ...(await ctx.db
        .query('chainEvents')
        .withIndex('by_handled_contract', (q) =>
          q
            .eq('handled', handled)
            .eq('chainEpoch', chainEpoch)
            .eq('contractId', contractId)
        )
        .take(limit))
    )
  }
  rows.sort((x, y) => (x.eventId < y.eventId ? -1 : 1))
  return rows.slice(0, limit)
}

export async function redispatchPending(
  ctx: MutationCtx,
  args: { roles: ContractRoles; chainEpoch: string; limit: number; now: number }
): Promise<{ checked: number; resolved: number }> {
  const pending = await rowsOfContracts(
    ctx,
    'pending',
    args.roles,
    args.chainEpoch,
    args.limit
  )
  let resolved = 0
  const budget = newDebitBudget()
  for (const doc of pending) {
    const role = roleOf(doc.contractId, args.roles)
    if (!role) continue
    const handled = await dispatch(ctx, doc, role, args.now, budget)
    if (handled !== 'pending') {
      await ctx.db.patch(doc._id, { handled: handledFor(handled) })
      resolved++
    }
  }
  return { checked: pending.length, resolved }
}

export type ErrorRow = {
  eventId: string
  type: string
  role: ContractRole
  ledger: number
  /** The reader whose tab account the event changes, or null. */
  reader: string | null
}

/**
 * Returns `error` rows of the configured contracts to `pending`, oldest
 * first, so `redispatchPending` dispatches them again after a handler fix.
 * `eventIds` names the rows; without it the oldest `limit` are taken. Rows
 * of another network or chain epoch, and of contracts outside `roles`, are
 * left. Without `apply` it is a dry run that lists the rows.
 *
 * Each Tab row's account is fenced (`fenceForRetry`) in the same mutation:
 * the handler's earlier partial writes may stand, so the mirror is repaired
 * only by a reconciliation, which can run once no row of the reader is
 * `pending` or `error`.
 */
export async function returnErrorRows(
  ctx: MutationCtx,
  args: {
    roles: ContractRoles
    network: 'TESTNET' | 'MAINNET'
    chainEpoch: string
    eventIds?: string[]
    limit: number
    apply: boolean
    now: number
  }
): Promise<{
  apply: boolean
  rows: ErrorRow[]
  fenced: string[]
  /** Error rows left as they are: undecodable events have no handler. */
  undecodable: string[]
}> {
  const docs: Doc<'chainEvents'>[] = []
  if (args.eventIds) {
    for (const eventId of args.eventIds.slice(0, args.limit)) {
      const rows = await ctx.db
        .query('chainEvents')
        .withIndex('by_event_id', (q) => q.eq('eventId', eventId))
        .collect()
      docs.push(...rows.filter((row) => row.handled === 'error'))
    }
    docs.sort((x, y) => (x.eventId < y.eventId ? -1 : 1))
  } else {
    docs.push(
      ...(await rowsOfContracts(
        ctx,
        'error',
        args.roles,
        args.chainEpoch,
        args.limit
      ))
    )
  }
  const rows: ErrorRow[] = []
  const undecodable: string[] = []
  const fenced = new Set<string>()
  for (const doc of docs) {
    if (doc.network !== args.network || doc.chainEpoch !== args.chainEpoch) {
      continue
    }
    const role = roleOf(doc.contractId, args.roles)
    if (!role) continue
    // No handler can read an undecodable event: returning it would only
    // move it to `pending`. It is listed for a code fix instead.
    if (doc.type === 'undecodable') {
      undecodable.push(doc.eventId)
      continue
    }
    rows.push({
      eventId: doc.eventId,
      type: doc.type,
      role,
      ledger: doc.ledger,
      reader: role === 'tab' ? accountReader(doc) : null,
    })
    if (!args.apply) continue
    await ctx.db.patch(doc._id, { handled: 'pending' })
    if (role === 'tab') {
      const reader = await fenceForRetry(ctx, doc, args.now)
      if (reader) fenced.add(reader)
    }
  }
  return { apply: args.apply, rows, fenced: [...fenced], undecodable }
}

export type CursorUpdate = {
  network: 'TESTNET' | 'MAINNET'
  chainEpoch: string
  /** RPC paging cursor after the last page. */
  cursor?: string
  /**
   * The ledger every event up to which has been stored. Set only when the
   * last page was shorter than the limit (the response's `latestLedger`).
   */
  coveredLedger?: number
  coveredLedgerCloseTime?: number
  latestLedger: number
  oldestLedger: number
  now: number
}

export function cursorStatus(args: {
  lastLedger: number
  latestLedger: number
  oldestLedger: number
}): 'OK' | 'LAGGING' | 'BEHIND_RETENTION' {
  if (args.lastLedger < args.oldestLedger) return 'BEHIND_RETENTION'
  if (args.latestLedger - args.lastLedger > LAG_ALERT_LEDGERS) return 'LAGGING'
  return 'OK'
}

/** A stored position: the fields one page of events moves. */
type Position = Pick<
  Doc<'chainCursor'>,
  'cursor' | 'lastLedger' | 'lastLedgerCloseTime' | 'startLedger'
>

/** The position after a page; `existing` is null in a new chain epoch. */
function advancedPosition(
  existing: Position | null,
  update: Omit<CursorUpdate, 'network' | 'chainEpoch'>
) {
  const previousLedger = existing?.lastLedger ?? 0
  const advances =
    update.coveredLedger !== undefined && update.coveredLedger >= previousLedger
  const lastLedger = advances ? update.coveredLedger! : previousLedger
  return {
    // RPC paging cursors are event ids, which sort in chain order; an older
    // page's cursor never replaces a newer one.
    cursor:
      update.cursor !== undefined &&
      (!existing?.cursor || update.cursor > existing.cursor)
        ? update.cursor
        : existing?.cursor,
    lastLedger,
    lastLedgerCloseTime: advances
      ? (update.coveredLedgerCloseTime ?? 0)
      : (existing?.lastLedgerCloseTime ?? 0),
    latestLedger: update.latestLedger,
    oldestLedger: update.oldestLedger,
    lagLedgers: Math.max(0, update.latestLedger - lastLedger),
    status: cursorStatus({
      lastLedger,
      latestLedger: update.latestLedger,
      oldestLedger: update.oldestLedger,
    }),
    // A saved paging cursor supersedes a replay start.
    startLedger:
      update.cursor !== undefined ? undefined : existing?.startLedger,
    lastRunAt: update.now,
    updatedAt: update.now,
  }
}

/** The alerts of a position; `of` names its contract where it has its own. */
function logPositionAlerts(
  row: ReturnType<typeof advancedPosition>,
  of: { tabContractId?: string } = {}
): void {
  const { lastLedger, latestLedger, oldestLedger, lagLedgers, status } = row
  if (status === 'LAGGING') {
    logIndexerAlert('LAGGING', {
      lastLedger,
      latestLedger,
      lagLedgers,
      ...of,
    })
  }
  if (
    status !== 'BEHIND_RETENTION' &&
    lastLedger - oldestLedger < RETENTION_ALERT_LEDGERS
  ) {
    logIndexerAlert('RETENTION_RISK', {
      lastLedger,
      oldestLedger,
      ledgersLeft: lastLedger - oldestLedger,
      ...of,
    })
  }
}

export function logIndexerAlert(
  code: string,
  details: Record<string, unknown>
): void {
  console.error(JSON.stringify({ code: `CHAIN_INDEXER_${code}`, ...details }))
}

/**
 * Saves the cursor. Never moves `lastLedger` backwards; a page that arrives
 * after a newer one only stores its events.
 */
export async function saveCursor(
  ctx: MutationCtx,
  update: CursorUpdate
): Promise<Doc<'chainCursor'>> {
  const existing = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', update.network))
    .first()
  const sameEpoch = existing?.chainEpoch === update.chainEpoch
  const row = {
    network: update.network,
    chainEpoch: update.chainEpoch,
    ...advancedPosition(sameEpoch ? existing! : null, update),
  }
  if (existing) await ctx.db.replace(existing._id, row)
  else await ctx.db.insert('chainCursor', row)
  await markLedger(ctx, row)
  logPositionAlerts(row)
  return (await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', update.network))
    .first())!
}

/** Stops the indexer with a status an operator must clear. */
export async function stopCursor(
  ctx: MutationCtx,
  args: {
    network: 'TESTNET' | 'MAINNET'
    chainEpoch: string
    status: 'BEHIND_RETENTION' | 'RESET_DETECTED'
    reason: string
    latestLedger: number
    oldestLedger: number
    now: number
  }
): Promise<void> {
  const existing = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', args.network))
    .first()
  const fields = {
    status: args.status,
    statusReason: args.reason,
    latestLedger: args.latestLedger,
    oldestLedger: args.oldestLedger,
    lastRunAt: args.now,
    updatedAt: args.now,
  }
  if (existing) {
    await ctx.db.patch(existing._id, {
      ...fields,
      lagLedgers: Math.max(0, args.latestLedger - existing.lastLedger),
    })
  } else {
    await ctx.db.insert('chainCursor', {
      network: args.network,
      chainEpoch: args.chainEpoch,
      lastLedger: 0,
      lastLedgerCloseTime: 0,
      lagLedgers: args.latestLedger,
      ...fields,
    })
  }
  await markLedger(ctx, {
    ...fields,
    network: args.network,
    chainEpoch: existing?.chainEpoch ?? args.chainEpoch,
  })
  logIndexerAlert(args.status, {
    reason: args.reason,
    latestLedger: args.latestLedger,
    oldestLedger: args.oldestLedger,
  })
}

// ---------------------------------------------------------------------------
// The position of a balance contract other than `TAB_CONTRACT_ID`

type PositionOf = {
  network: 'TESTNET' | 'MAINNET'
  chainEpoch: string
  tabContractId: string
}

/** How far the events of `of.tabContractId` were read, or null: not yet. */
export async function contractCursor(
  ctx: QueryCtx,
  of: PositionOf
): Promise<Doc<'tabContractCursors'> | null> {
  return ctx.db
    .query('tabContractCursors')
    .withIndex('by_contract', (q) =>
      q
        .eq('network', of.network)
        .eq('chainEpoch', of.chainEpoch)
        .eq('tabContractId', of.tabContractId)
    )
    .first()
}

/**
 * What a position reads until its first read is through. It covers no ledger
 * yet, so it is neither behind nor in step; no alert goes with it.
 */
const FIRST_READ = { status: 'LAGGING', statusReason: 'first_read' } as const

/**
 * Stores the position of a contract that has none, before its first page is
 * asked for, and returns the contract's position. `firstLedger` is where the
 * read starts; a position that exists stays as it is.
 */
export async function startContractCursor(
  ctx: MutationCtx,
  args: PositionOf & {
    firstLedger: number
    latestLedger: number
    oldestLedger: number
    now: number
  }
): Promise<Doc<'tabContractCursors'>> {
  const existing = await contractCursor(ctx, args)
  if (existing) return existing
  const { now, ...fields } = args
  const id = await ctx.db.insert('tabContractCursors', {
    ...fields,
    ...FIRST_READ,
    startLedger: args.firstLedger,
    lastLedger: 0,
    lastLedgerCloseTime: 0,
    lagLedgers: args.latestLedger,
    updatedAt: now,
  })
  return (await ctx.db.get(id))!
}

/**
 * `saveCursor` for a contract with its own position. The position must
 * exist: without one, nothing says where its read started.
 */
export async function saveContractCursor(
  ctx: MutationCtx,
  update: CursorUpdate & { tabContractId: string }
): Promise<void> {
  const { network, chainEpoch, tabContractId } = update
  const existing = await contractCursor(ctx, update)
  if (!existing) throw new Error('The contract has no position yet')
  const position = advancedPosition(existing, update)
  await ctx.db.replace(existing._id, {
    network,
    chainEpoch,
    tabContractId,
    firstLedger: existing.firstLedger,
    ...position,
    ...(position.lastLedger === 0 ? FIRST_READ : {}),
  })
  logPositionAlerts(position, { tabContractId })
}

/**
 * Stops one contract behind RPC retention, with the same status and alert as
 * `stopCursor`. Every other contract goes on.
 */
export async function stopContractCursor(
  ctx: MutationCtx,
  args: PositionOf & {
    reason: string
    latestLedger: number
    oldestLedger: number
    now: number
  }
): Promise<void> {
  const existing = await contractCursor(ctx, args)
  if (!existing) return
  const { reason, latestLedger, oldestLedger, tabContractId } = args
  await ctx.db.patch(existing._id, {
    status: 'BEHIND_RETENTION',
    statusReason: reason,
    latestLedger,
    oldestLedger,
    lagLedgers: Math.max(0, latestLedger - existing.lastLedger),
    lastRunAt: args.now,
    updatedAt: args.now,
  })
  logIndexerAlert('BEHIND_RETENTION', {
    reason,
    latestLedger,
    oldestLedger,
    tabContractId,
  })
}
