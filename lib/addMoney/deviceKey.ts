/**
 * This browser's quick-tips key for a reader: the pending one when a
 * request was prepared before and not finished, else a new one. It is kept
 * in the same store the payments engine signs from (IndexedDB
 * `quilltip-tab`), scoped by the Tab contract and the reader's address (a
 * G wallet address or a C passkey account), and bound to its on-chain id
 * when the server lists it. One function for every source that registers
 * a key (a wallet's `open_session`, a passkey account's first approval).
 */
import {
  createSessionKeyStore,
  type SessionKeyScope,
  type SessionKeyStore,
} from '@/lib/stellar/v2/tab'
import { pendingLocalKey } from '@/lib/tab-ui/key-plan'

let shared: SessionKeyStore | null = null

/** The one key store of this page. */
export function deviceKeyStore(): SessionKeyStore {
  shared ??= createSessionKeyStore()
  return shared
}

export async function deviceKeyFor(
  scope: SessionKeyScope,
  store: SessionKeyStore = deviceKeyStore()
): Promise<{ publicKey: string; extractable: boolean }> {
  const held = await store.list(scope)
  const pending = pendingLocalKey(held.map((k) => k.info))
  if (pending)
    return { publicKey: pending.publicKey, extractable: pending.extractable }
  const created = await store.generate(scope)
  return {
    publicKey: created.info.publicKey,
    extractable: created.info.extractable,
  }
}
