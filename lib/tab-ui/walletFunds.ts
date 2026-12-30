/**
 * What a wallet holds and can spend, asked of the network. In a file of its
 * own, so a tip from a wallet asks without the Tab bindings.
 */
import { Keypair, rpc, xdr } from '@stellar/stellar-sdk'
import { walletFundsFromAccount } from './amounts'
import type { WalletFunds } from './types'

/** How long the read of what the wallet holds may take: past it, the
 * request goes on without it. */
export const FUNDS_READ_MS = 5_000

type AccountServer = Pick<rpc.Server, 'getLedgerEntries' | 'getLatestLedger'>

/**
 * The account's own entry, one small answer. Null when the network answers
 * that it has no such account. A read that failed throws: `getAccountEntry`
 * of the SDK would call that "Account not found" too, so this asks for the
 * ledger entry itself.
 */
export async function readWalletAccount(
  server: Pick<AccountServer, 'getLedgerEntries'>,
  address: string
): Promise<xdr.AccountEntry | null> {
  const { entries } = await server.getLedgerEntries(
    xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({
        accountId: Keypair.fromPublicKey(address).xdrAccountId(),
      })
    )
  )
  const found = entries[0]?.val
  if (!found) return null
  if (found.type !== 'account')
    throw new Error(`Expected an account entry, not ${found.type}.`)
  return found.value
}

/**
 * What the wallet can spend now: its native balance minus the minimum
 * balance (from the latest ledger header's base reserve) and selling
 * liabilities. Null when the network answers that it has no such account; a
 * read that failed throws. The reserve comes with the whole latest ledger,
 * about half a megabyte.
 */
export async function readWalletFunds(
  server: AccountServer,
  address: string
): Promise<WalletFunds | null> {
  const entry = await readWalletAccount(server, address)
  if (!entry) return null
  const ledger = await server.getLatestLedger()
  let sellingLiabilities = '0'
  let numSponsoring = 0
  let numSponsored = 0
  if (entry.ext.type === 'v1') {
    const v1 = entry.ext.v1
    sellingLiabilities = v1.liabilities.selling.toString()
    if (v1.ext.type === 'v2') {
      numSponsoring = v1.ext.v2.numSponsoring
      numSponsored = v1.ext.v2.numSponsored
    }
  }
  return walletFundsFromAccount({
    balance: entry.balance.toString(),
    numSubEntries: entry.numSubEntries,
    numSponsoring,
    numSponsored,
    sellingLiabilities,
    baseReserve: ledger.headerXdr.baseReserve.toString(),
  })
}
