import type { rpc } from '@stellar/stellar-sdk'

type Node = Pick<rpc.Server, 'getHealth' | 'getLatestLedger'>

/** With less than this left of its time, the ledger is not asked for after
 * a refused health read: the answer would come too late. */
export const LEDGER_LEFT_MS = 200

/**
 * The number of the node's latest ledger. `getHealth` names it in a few
 * bytes; `getLatestLedger` sends that ledger's whole content with it, which
 * the SDK then decodes. Both read the same last ledger of the node's store,
 * so it is the same number. A node that is behind, or has no ledger yet,
 * refuses `getHealth`: then, and when its answer names no ledger, the number
 * is asked as before. A request with no answer fails at once, as before, with
 * no second one.
 *
 * `bound`: one request's limit on `server`, and the same node with another
 * limit. Both requests together keep to that one limit: the second gets the
 * time that is left, and is not made with less than LEDGER_LEFT_MS.
 */
export async function latestLedger(
  server: Node,
  bound?: { limitMs: number; within: (limitMs: number) => Node }
): Promise<number> {
  const started = Date.now()
  const health = await server.getHealth().catch((error: unknown) => {
    if (refusedByNode(error)) return null
    throw error
  })
  const named: unknown = health?.latestLedger
  if (health?.status === 'healthy' && Number.isSafeInteger(named))
    if ((named as number) > 0) return named as number
  if (!bound) return (await server.getLatestLedger()).sequence
  const left = bound.limitMs - (Date.now() - started)
  if (left < LEDGER_LEFT_MS) {
    const late = new Error("The node's latest ledger was not read in time.")
    late.name = 'TimeoutError'
    throw late
  }
  return (await bound.within(left).getLatestLedger()).sequence
}

/** The node, or a gateway before it, answered: with a JSON-RPC error (the
 * SDK throws it as it came) or an HTTP status that is no success (an Error
 * with its `response`). Not a request that failed, or ran out of its time. */
function refusedByNode(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if (error instanceof Error) {
    const { response } = error as { response?: { status?: unknown } }
    return typeof response?.status === 'number'
  }
  return typeof (error as { code?: unknown }).code === 'number'
}
