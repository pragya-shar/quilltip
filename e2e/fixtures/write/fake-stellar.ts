// The writer's keys and the Core id in the write fixture: test values
// made for the suite, used only by fakes. Nothing reaches any network.
import { Keypair, Networks } from '@stellar/stellar-sdk'

export const WRITER = Keypair.fromRawEd25519Seed(
  new Uint8Array(32).fill(7) as unknown as Buffer
)
export const OTHER = Keypair.fromRawEd25519Seed(
  new Uint8Array(32).fill(9) as unknown as Buffer
)
/** The writer's confirmed address after a wallet change
 * (`/__chain?payoutOutdated=1`): their articles still pay `WRITER`. */
export const MOVED = Keypair.fromRawEd25519Seed(
  new Uint8Array(32).fill(11) as unknown as Buffer
)
export const FIXTURE_CORE =
  'CC7Q3HDXQHMSI2WUE6C2KC35TRLPL22T3WEGZ67AB7KK5PDDJHQPZMZY'
export const PASSPHRASE = Networks.TESTNET

/** How the fake wallet and the fake network behave, from a cookie the
 * spec sets: `qt_wallet` (approve, refuse, close, other-account, moved
 * (on the writer's new address), other-network, slow, tamper, unreadable), `qt_rpc` (ok, refuse) and `qt_fee` (the resource fee the
 * network asks, in stroops). */
export function fixtureMode(
  name: 'qt_wallet' | 'qt_wallets' | 'qt_rpc' | 'qt_fee' | 'qt_ledger'
): string {
  const found = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${name}=`))
  return found ? decodeURIComponent(found.slice(name.length + 1)) : ''
}
