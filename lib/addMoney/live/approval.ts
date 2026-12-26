import { rpc } from '@stellar/stellar-sdk'
import { readTabView } from '@/lib/tab-ui/tab-calls'

type ViewServer = Pick<rpc.Server, 'simulateTransaction'>

/** What Stellar testnet shows of one approval: still on, or ended. */
export type ApprovalNow = 'on' | 'ended'

const isU32 = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 0xffffffff

/**
 * One approval, as the contract's own views show it at ledger `since` or
 * later. Null: not known, from a failed read, an older node, an entry that
 * must be restored first, or any answer that is not one of these:
 *
 * - Turned off, or past its last ledger: ended. The contract keeps it for a
 *   grace after that, for tips accepted before.
 * - Used up, or with some of its limit left: on. It can be turned off.
 * - None: the contract keeps an approval in storage that is deleted for
 *   good after that grace. It ended, when the account shows that its number
 *   was given out, and it is not there at that ledger or later: a node that
 *   is behind does not have an approval yet that was just made. A number
 *   that was not given out is no answer.
 */
export async function readApproval(
  server: ViewServer,
  input: {
    tabContractId: string
    networkPassphrase: string
    reader: string
    keyId: number
    since: number
  }
): Promise<ApprovalNow | null> {
  const { tabContractId, networkPassphrase, reader, keyId, since } = input
  /** The ledger of the last answer; the next one may not be older. */
  let ledger = since
  const view = (method: string, args: Record<string, unknown>) =>
    readTabView(
      {
        async simulateTransaction(tx) {
          const sim = await server.simulateTransaction(tx)
          if (!(sim.latestLedger >= ledger) || rpc.Api.isSimulationRestore(sim))
            throw new Error('No current view')
          ledger = sim.latestLedger
          return sim
        },
      },
      { tabContractId, networkPassphrase, method, args }
    )
  const approval = () => view('session_key', { reader, key_id: keyId })
  try {
    let key = await approval()
    if (key === null) {
      const account = await view('account', { reader })
      if (
        !account ||
        typeof account !== 'object' ||
        !('next_key_id' in account) ||
        !isU32(account.next_key_id) ||
        account.next_key_id <= keyId
      )
        return null
      key = await approval()
      if (key === null) return 'ended'
    }
    if (
      !key ||
      typeof key !== 'object' ||
      !('revoked' in key) ||
      typeof key.revoked !== 'boolean' ||
      !('valid_until' in key) ||
      !isU32(key.valid_until)
    )
      return null
    return key.revoked || ledger > key.valid_until ? 'ended' : 'on'
  } catch {
    return null
  }
}
