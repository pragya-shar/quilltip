/**
 * Reads, never writes: asks the configured Stellar RPC server whether
 * `getEvents` with a pagination cursor returns events after the cursor
 * (exclusive) or starting at it (inclusive).
 *
 *   bun scripts/chain/check-rpc-cursor.ts [--start-ledger <n>] [--contract <id>]
 *
 * - The network guard resolves the RPC URL (testnet, or the local network);
 *   `getNetwork` must report the guarded passphrase. Mainnet is refused.
 * - Call 1: `getEvents` from `--start-ledger` (default: the latest ledger
 *   minus 2000), limit 3. Call 2: `getEvents` with `cursor` set to the first
 *   event id of call 1, limit 2.
 * - `exclusive`: call 2 starts at the second event of call 1. `inclusive`:
 *   call 2 starts at the cursor event itself. The indexer drops events at or
 *   before its cursor, so it is safe in both cases; this check tells which
 *   one the server does.
 * - It also prints whether the cursor of a full page (call 1) is the id of the
 *   last event on that page.
 * - Prints one JSON object. Exit code 2 when the range holds fewer than two
 *   events (choose an earlier `--start-ledger` or another `--contract`).
 */
import {
  confirmNetwork,
  resolveDeployNetwork,
  rpc,
  type DeployNetwork,
} from '../contracts/deploy-v2/network'

export const OPERATION = 'check-rpc-cursor'

type RpcFetch = typeof fetch
type EventsPage = { events: { id: string }[]; cursor?: string }

export type CursorSemantics = 'exclusive' | 'inclusive' | 'unknown'

/** Compares the first event after the cursor with the events of call 1. */
export function classifyCursor(
  first: string[],
  afterCursor: string[]
): CursorSemantics {
  if (first.length < 2 || afterCursor.length === 0) return 'unknown'
  if (afterCursor[0] === first[0]) return 'inclusive'
  if (afterCursor[0] === first[1]) return 'exclusive'
  return 'unknown'
}

export type CursorReport = {
  rpcUrl: string
  startLedger: number
  firstPage: string[]
  firstPageCursor: string | null
  fullPageCursorIsLastEvent: boolean | null
  cursorSent: string | null
  afterCursor: string[]
  semantics: CursorSemantics
}

export async function checkRpcCursor(
  net: DeployNetwork,
  options: { startLedger?: number; contract?: string },
  fetcher: RpcFetch = fetch
): Promise<CursorReport> {
  await confirmNetwork(net, fetcher)
  const latest = await rpc<{ sequence: number }>(
    net,
    'getLatestLedger',
    {},
    fetcher
  )
  const startLedger = options.startLedger ?? Math.max(2, latest.sequence - 2000)
  const filters = options.contract
    ? [{ type: 'contract', contractIds: [options.contract] }]
    : []
  const page = await rpc<EventsPage>(
    net,
    'getEvents',
    { startLedger, filters, pagination: { limit: 3 } },
    fetcher
  )
  const firstPage = page.events.map((e) => e.id)
  const report: CursorReport = {
    rpcUrl: net.rpcUrl,
    startLedger,
    firstPage,
    firstPageCursor: page.cursor ?? null,
    fullPageCursorIsLastEvent:
      firstPage.length === 3 ? page.cursor === firstPage[2] : null,
    cursorSent: null,
    afterCursor: [],
    semantics: 'unknown',
  }
  if (firstPage.length < 2) return report
  const cursor = firstPage[0]!
  const next = await rpc<EventsPage>(
    net,
    'getEvents',
    { filters, pagination: { cursor, limit: 2 } },
    fetcher
  )
  report.cursorSent = cursor
  report.afterCursor = next.events.map((e) => e.id)
  report.semantics = classifyCursor(firstPage, report.afterCursor)
  return report
}

function parseArgs(argv: string[]): {
  startLedger?: number
  contract?: string
} {
  const out: { startLedger?: number; contract?: string } = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = argv[i + 1]
    if (arg === '--start-ledger' && value) {
      const n = Number(value)
      if (!Number.isSafeInteger(n) || n < 1) {
        throw new Error('--start-ledger takes a positive whole number.')
      }
      out.startLedger = n
      i++
    } else if (arg === '--contract' && value) {
      out.contract = value
      i++
    } else {
      throw new Error(
        'Usage: bun scripts/chain/check-rpc-cursor.ts [--start-ledger <n>] [--contract <id>]'
      )
    }
  }
  return out
}

if (import.meta.main) {
  const net = resolveDeployNetwork(process.env, OPERATION)
  const report = await checkRpcCursor(net, parseArgs(process.argv.slice(2)))
  console.log(JSON.stringify(report, null, 2))
  if (report.firstPage.length < 2) process.exit(2)
}
