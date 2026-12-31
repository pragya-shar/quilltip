import { Asset, rpc } from '@stellar/stellar-sdk'
import { within } from '@/lib/pocket/askNetwork'
import {
  spendableStroops,
  type AccountEntryLike,
} from '@/lib/stellar/v2/balance'
import type { V2Runtime } from '@/lib/stellar/v2/chain-runtime'
import type { RpcLike } from '@/lib/stellar/v2/tx'
import {
  FUNDS_READ_MS,
  readWalletAccount,
  readWalletFunds,
} from '@/lib/tab-ui/walletFunds'

/**
 * The same network for one tip, which also asks what the payer has. That
 * one small read starts with the tip's own first one and runs beside the
 * simulation, so a wallet with enough waits for nothing more. Only one that
 * looks short at the usual reserve is read again with the network's own,
 * which is a large answer, before the tip stops. Each read has
 * `FUNDS_READ_MS`; no answer names nothing and stops nothing.
 *
 * The SDK calls every account read that failed "not found", so only this
 * read's own answer says that the payer has no account.
 */
export function payerOnNetwork({
  config,
  server,
}: Pick<V2Runtime, 'config' | 'server'>): {
  server: RpcLike
  /** The network has no such account. Asked after a read of it failed. */
  missing: () => Promise<boolean>
  /** False only when the network's own figure is below this. */
  canSpend: (stroops: bigint) => Promise<boolean>
} {
  const own = () =>
    new rpc.Server(config.rpcUrl, { allowHttp: config.allowHttp })
  let payer = ''
  // What it can spend at the usual reserve; `none` without an account, null
  // when it was not read.
  let has: Promise<bigint | 'none' | null> = Promise.resolve(null)
  let accountRead = true
  return {
    server: {
      getAccount: (address) => {
        payer = address
        has = within(
          readWalletAccount(own(), address).then((entry) =>
            entry
              ? spendableStroops(entry as unknown as AccountEntryLike)
              : 'none'
          ),
          FUNDS_READ_MS,
          null
        )
        return server.getAccount(address).catch((error: unknown) => {
          accountRead = false
          throw error
        })
      },
      simulateTransaction: (...input) => server.simulateTransaction(...input),
      sendTransaction: (...input) => server.sendTransaction(...input),
      getTransaction: (...input) => server.getTransaction(...input),
    },
    missing: async () => !accountRead && (await has) === 'none',
    canSpend: async (stroops) => {
      // The figure is in XLM, so it says nothing of a tip in another token.
      const xlm = Asset.native().contractId(config.passphrase)
      if (config.tokenContractId !== xlm) return true
      const spendable = await has
      if (typeof spendable !== 'bigint' || spendable >= stroops) return true
      const read = readWalletFunds(own(), payer)
      const funds = await within(read, FUNDS_READ_MS, null)
      return !funds || BigInt(funds.spendable) >= stroops
    },
  }
}
