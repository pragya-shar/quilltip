import type { rpc } from '@stellar/stellar-sdk'

/**
 * The number of the node's latest ledger. `getHealth` names it in a few
 * bytes; `getLatestLedger` sends that ledger's whole content with it, which
 * the SDK then decodes. Both read the same last ledger of the node's store,
 * so it is the same number. A node that is behind, or has no ledger yet,
 * refuses `getHealth`: then, and when its answer names no ledger, the number
 * is asked as before. That is a second request, with its own time limit: a
 * node that refuses late can take up to twice the client's limit. A request
 * with no answer fails at once, as before, with no second one.
 */
export async function latestLedger(
  server: Pick<rpc.Server, 'getHealth' | 'getLatestLedger'>
): Promise<number> {
  const health = await server.getHealth().catch((error: unknown) => {
    if (refusedByNode(error)) return null
    throw error
  })
  const named: unknown = health?.latestLedger
  if (health?.status === 'healthy' && Number.isSafeInteger(named))
    if ((named as number) > 0) return named as number
  return (await server.getLatestLedger()).sequence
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
