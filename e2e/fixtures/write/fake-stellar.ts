// The writer's keys and the Core id in the write fixture: test values
// made for the suite, used only by fakes. Nothing reaches any network.
import { Keypair, Networks } from '@stellar/stellar-sdk'

export const WRITER = Keypair.fromRawEd25519Seed(
  new Uint8Array(32).fill(7) as unknown as Buffer
)
export const OTHER = Keypair.fromRawEd25519Seed(
  new Uint8Array(32).fill(9) as unknown as Buffer
)
export const FIXTURE_CORE =
  'CC7Q3HDXQHMSI2WUE6C2KC35TRLPL22T3WEGZ67AB7KK5PDDJHQPZMZY'
export const PASSPHRASE = Networks.TESTNET

/** How the fake wallet and the fake network behave, from a cookie the
 * spec sets: `qt_wallet` (approve, refuse, close, other-account,
 * other-network) and `qt_rpc` (ok, refuse). */
export function fixtureMode(name: 'qt_wallet' | 'qt_rpc'): string {
  const found = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${name}=`))
  return found ? decodeURIComponent(found.slice(name.length + 1)) : ''
}
