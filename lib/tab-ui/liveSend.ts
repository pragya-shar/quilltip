import { v2Config } from '@/lib/stellar/v2/config'
import { sendContractCall, type RpcLike } from '@/lib/stellar/v2/tx'
import { wallet } from '@/lib/stellar/v2/wallet-kit'
import { tabContractCall } from './tab-calls'
import type { TabServices } from './types'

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
  return sendContractCall(
    {
      server: server(),
      beforeSend,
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
