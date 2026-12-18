import type { rpc } from '@stellar/stellar-sdk'

/**
 * The number of the node's latest ledger. `getHealth` names it in a few
 * bytes; `getLatestLedger` sends that ledger's whole content with it, which
 * the SDK then decodes. Both read the same last ledger of the node's store,
 * so it is the same number. A node that is behind, or has no ledger yet,
 * refuses `getHealth`: then, and when its answer names no ledger, the number
 * is asked as before. A request with no answer fails at once, as before, so
 * the time a caller may wait does not grow.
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

/** The node answered, with a JSON-RPC error (the SDK throws it as it came):
 * not a request that failed, or ran out of its time. */
const refusedByNode = (error: unknown): boolean =>
  !!error &&
  typeof error === 'object' &&
  !(error instanceof Error) &&
  typeof (error as { code?: unknown }).code === 'number'
