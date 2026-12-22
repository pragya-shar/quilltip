import { v2Config } from '@/lib/stellar/v2/config'
import { sendContractCall, type RpcLike } from '@/lib/stellar/v2/tx'
import { wallet } from '@/lib/stellar/v2/wallet-kit'
import { depositWithdrawalRefusal } from './depositWithdrawal'
import { DepositWithdrawalStop } from './operation-flow'
import { tabContractCall } from './tab-calls'
import type { TabCall, TabServices } from './types'

/**
 * Which calls stop when the network fee is far above normal
 * (`FEE_CEILING_STROOPS`), by name. Money put in and a new key stop before
 * the wallet is asked. Money taken out, the end of a withdrawal's wait and
 * a writer's collect go on at any fee: they return what is the reader's.
 * Turning a key off stops too: Quilltip has turned it off already, and the
 * page says the network has not recorded it yet.
 */
export const FEE_LIMIT: Record<TabCall['method'], 'ceiling' | 'any'> = {
  open_session: 'ceiling',
  deposit: 'ceiling',
  register_key: 'ceiling',
  revoke_key: 'ceiling',
  withdraw_start: 'any',
  withdraw: 'any',
  claim: 'any',
}

/**
 * The older Tab screens' send: the wallet signs, then `beforeSend` runs
 * with the signed hash before anything is sent (a throw sends nothing),
 * then the network send. Error codes are decoded only when raised by the
 * Tab contract the call names, or by the token it moves.
 */
export function liveTabSend(
  server: () => RpcLike,
  ...[request, onStep, beforeSend]: Parameters<TabServices['send']>
): ReturnType<TabServices['send']> {
  const rpc = server()
  const { call, tabContractId, networkPassphrase, source } = request
  const funding =
    call.method === 'deposit' ||
    (call.method === 'open_session' && BigInt(call.amount) > BigInt(0))
  return sendContractCall(
    {
      server: rpc,
      beforeSign: funding
        ? async (simulationLedger) => {
            const stop = await depositWithdrawalRefusal(rpc, {
              tabContractId,
              networkPassphrase,
              reader: source,
              simulationLedger,
              cancelUnlockLedger:
                call.method === 'deposit' ? call.cancelUnlockLedger : null,
            })
            if (stop) throw new DepositWithdrawalStop(stop.message)
          }
        : undefined,
      beforeSend,
      feeLimit: FEE_LIMIT[call.method],
      sign: async (xdr) =>
        (await wallet.signTransaction(xdr, { address: request.source }))
          .signedTxXdr,
      onStep,
      contracts: {
        tab: request.tabContractId,
        token: v2Config().tokenContractId,
      },
    },
    tabContractCall(request)
  )
}
