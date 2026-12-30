import { rpc } from '@stellar/stellar-sdk'
import type { V2Runtime } from '@/lib/stellar/v2/chain-runtime'
import type { RpcLike } from '@/lib/stellar/v2/tx'

/** How long the network may take to say that an account is missing. */
export const ACCOUNT_READ_MS = 2_000

async function hasNoAccount(
  config: V2Runtime['config'],
  address: string
): Promise<boolean> {
  const { readWalletFunds } = await import('@/lib/tab-ui/tab-calls')
  const server = new rpc.Server(config.rpcUrl, { allowHttp: config.allowHttp })
  return (await readWalletFunds(server, address)) === null
}

/**
 * The same network for one tip, which also finds out whether the payer has
 * an account there. The SDK calls every account read that failed "not
 * found", so after one the network is asked for its own answer: once, two
 * seconds at most, and no answer names nothing. No other tip asks.
 */
export function payerOnNetwork({
  config,
  server,
}: Pick<V2Runtime, 'config' | 'server'>): {
  server: RpcLike
  missing: () => Promise<boolean>
} {
  let missing = Promise.resolve(false)
  return {
    server: {
      getAccount: (address) =>
        server.getAccount(address).catch((error: unknown) => {
          missing = Promise.race([
            hasNoAccount(config, address).catch(() => false),
            new Promise<boolean>((resolve) =>
              setTimeout(resolve, ACCOUNT_READ_MS, false)
            ),
          ])
          throw error
        }),
      simulateTransaction: (...input) => server.simulateTransaction(...input),
      sendTransaction: (...input) => server.sendTransaction(...input),
      getTransaction: (...input) => server.getTransaction(...input),
    },
    missing: () => missing,
  }
}
