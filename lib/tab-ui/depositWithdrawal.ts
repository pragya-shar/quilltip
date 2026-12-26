import { rpc } from '@stellar/stellar-sdk'
import type { RpcLike } from '@/lib/stellar/v2/tx'
import { readTabView } from './tab-calls'

type Server = Pick<RpcLike, 'simulateTransaction'>
type Account = {
  tabContractId: string
  networkPassphrase: string
  reader: string
}

const unavailable = {
  ok: false,
  reason: 'unavailable',
  message:
    'Quilltip couldn’t check for a withdrawal. Check your balance and try again.',
} as const

const changed = {
  reason: 'changed',
  message:
    'A withdrawal of your balance just started, changed or ended. Check your balance before you try again.',
} as const

function isU32(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 0xffffffff
  )
}

function isLedger(value: unknown): value is number {
  return isU32(value) && value > 0
}

/** The indexed balance can lag a confirmed withdrawal on another device.
 * `account`: the contract has an account for this reader. Without one no
 * withdrawal waits either, which is not the same answer. */
export async function readDepositWithdrawal(
  server: Server,
  input: Account & { simulationLedger?: number }
): Promise<
  | { ok: true; account: boolean; unlockLedger: number | null }
  | typeof unavailable
> {
  const { tabContractId, networkPassphrase, reader, simulationLedger } = input
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const view = readTabView(
      {
        async simulateTransaction(tx) {
          const sim = await server.simulateTransaction(tx)
          if (
            !isLedger(sim.latestLedger) ||
            (simulationLedger !== undefined &&
              (!isLedger(simulationLedger) ||
                sim.latestLedger < simulationLedger)) ||
            rpc.Api.isSimulationError(sim) ||
            rpc.Api.isSimulationRestore(sim)
          )
            throw new Error('No current account view')
          return sim
        },
      },
      { tabContractId, networkPassphrase, method: 'account', args: { reader } }
    )
    const account = await Promise.race([
      view,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Account read timed out')),
          10_000
        )
      }),
    ])
    // None is a normal first deposit. A missing field is not.
    if (account === null)
      return { ok: true, account: false, unlockLedger: null }
    if (
      !account ||
      typeof account !== 'object' ||
      !('withdraw_unlock' in account) ||
      !('balance' in account) ||
      typeof account.balance !== 'bigint' ||
      account.balance < BigInt(0) ||
      !('next_key_id' in account) ||
      !isU32(account.next_key_id)
    )
      return unavailable
    const unlock = account.withdraw_unlock
    if (unlock === 0) return { ok: true, account: true, unlockLedger: null }
    return isLedger(unlock)
      ? { ok: true, account: true, unlockLedger: unlock }
      : unavailable
  } catch {
    return unavailable
  } finally {
    clearTimeout(timer)
  }
}

/** Check after fixing the transaction source and sequence, before signing.
 * Only the exact wait named by the reader's original choice may be cancelled. */
export async function depositWithdrawalRefusal(
  server: Server,
  input: Account & {
    simulationLedger: number
    cancelUnlockLedger?: number | null
  }
) {
  if (!isLedger(input.simulationLedger)) return unavailable
  const current = await readDepositWithdrawal(server, input)
  if (!current.ok) return current
  return current.unlockLedger === (input.cancelUnlockLedger ?? null)
    ? null
    : changed
}
