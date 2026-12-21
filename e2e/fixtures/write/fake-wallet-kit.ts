// lib/stellar/v2/wallet-kit for the write fixture: a wallet that signs
// with the suite's own test key, or refuses, is closed, is on another
// account or another network, or answers late, as the spec asks. It writes the kit's own
// storage keys as the real kit does, so the suite can check they go.
import { TransactionBuilder, type Transaction } from '@stellar/stellar-sdk'
import { WalletError } from '../../../lib/stellar/v2/wallet-errors'
import type {
  WalletConnection,
  WalletOption,
} from '../../../lib/stellar/v2/wallet'
import { MOVED, OTHER, PASSPHRASE, WRITER, fixtureMode } from './fake-stellar'

/** The account the wallet is on, as the spec asks. */
const account = () => {
  const mode = fixtureMode('qt_wallet')
  return mode === 'other-account' ? OTHER : mode === 'moved' ? MOVED : WRITER
}

let connection: WalletConnection | null = null

const OPTIONS: WalletOption[] = [
  {
    id: 'hana',
    name: 'Hana',
    isAvailable: false,
    url: 'https://hanawallet.io',
    access: 'unavailable',
    kind: 'extension',
    unavailableReason: 'Cannot be used on this page.',
  },
  {
    id: 'lobstr',
    name: 'LOBSTR',
    isAvailable: false,
    url: 'https://lobstr.co',
    access: 'not-installed',
    kind: 'extension',
  },
  {
    id: 'albedo',
    name: 'Albedo',
    isAvailable: true,
    url: 'https://albedo.link',
    access: 'web',
    kind: 'web',
  },
  {
    id: 'freighter',
    name: 'Freighter',
    isAvailable: true,
    url: 'https://freighter.app',
    access: 'installed',
    kind: 'extension',
  },
] as WalletOption[]

export const wallet = {
  getConnection: () => connection,
  async listWallets(): Promise<WalletOption[]> {
    localStorage.setItem('@StellarWalletsKit/usedWalletsIds', '[]')
    // No wallet that works on this page: one to install, one that cannot.
    if (fixtureMode('qt_wallets') === 'none')
      return OPTIONS.filter(
        (o) => o.access === 'not-installed' || o.access === 'unavailable'
      )
    return OPTIONS
  },
  async connect({ walletId }: { walletId?: string }) {
    const mode = fixtureMode('qt_wallet')
    if (mode === 'close')
      throw new WalletError('cancelled', 'The wallet window was closed')
    // The wallet takes a moment to connect: the picker closes well after
    // the press that chose it.
    if (mode === 'slow-connect') await new Promise((r) => setTimeout(r, 700))
    const option = OPTIONS.find((o) => o.id === walletId) ?? OPTIONS[3]!
    connection = {
      address: account().publicKey(),
      walletId: option.id,
      walletName: option.name,
      network: 'TESTNET',
      networkPassphrase: PASSPHRASE,
      networkReported: true,
    } as WalletConnection
    localStorage.setItem('@StellarWalletsKit/selectedModuleId', option.id)
    return connection
  },
  async signTransaction(xdr: string, { address }: { address: string }) {
    const mode = fixtureMode('qt_wallet')
    if (mode === 'refuse')
      throw new WalletError('rejected', 'User declined the request')
    if (mode === 'other-network')
      throw new WalletError('wrong-network', 'The wallet is on another network')
    // The writer takes a moment to approve.
    if (mode === 'slow') await new Promise((r) => setTimeout(r, 1500))
    // A wallet that signs first and is checked after (it cannot report its
    // network), and whose answer cannot be read.
    if (mode === 'unreadable')
      throw new WalletError(
        'failed',
        'The wallet returned an unreadable transaction'
      )
    const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE) as Transaction
    // A wallet that changes the request before signing (another fee).
    const signedTx =
      mode === 'tamper'
        ? (TransactionBuilder.cloneFrom(tx, {
            fee: String(Number(tx.fee) + 1_000),
            networkPassphrase: PASSPHRASE,
          }).build() as Transaction)
        : tx
    signedTx.sign(account())
    return { signedTxXdr: signedTx.toXDR(), signerAddress: address }
  },
  async disconnect() {
    connection = null
    localStorage.removeItem('@StellarWalletsKit/selectedModuleId')
  },
}
