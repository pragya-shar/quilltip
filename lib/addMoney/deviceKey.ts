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
import { crossTabLocks, type LockManagerLike } from '@/lib/browser/crossTabLock'

/**
 * Thrown where this browser has no Web Locks: a key cannot be reserved for
 * one page there, so none is made or offered (two pages could send one key
 * twice, and a key whose request cannot be kept cannot tip).
 */
export class NoCrossTabLocksError extends Error {
  constructor() {
    super('This browser cannot reserve a quick-tips key')
    this.name = 'NoCrossTabLocksError'
  }
}

let shared: SessionKeyStore | null = null

/** The one key store of this page. */
export function deviceKeyStore(): SessionKeyStore {
  shared ??= createSessionKeyStore()
  return shared
}

/**
 * `avoid`: keys a request was already sent for. One of them may be
 * registered on the network while the server's list lags, so it is never
 * offered again: a second request would give one key two approvals.
 * `locks`: this browser's lock manager; without one, no key (see
 * `NoCrossTabLocksError`).
 */
export async function deviceKeyFor(
  scope: SessionKeyScope,
  store: SessionKeyStore = deviceKeyStore(),
  avoid: ReadonlySet<string> = new Set(),
  locks: LockManagerLike | null = crossTabLocks()
): Promise<{ publicKey: string; extractable: boolean }> {
  if (!locks) throw new NoCrossTabLocksError()
  const held = await store.list(scope)
  const pending = pendingLocalKey(
    held.map((k) => k.info).filter((k) => !avoid.has(k.publicKey.toLowerCase()))
  )
  if (pending)
    return { publicKey: pending.publicKey, extractable: pending.extractable }
  const created = await store.generate(scope)
  return {
    publicKey: created.info.publicKey,
    extractable: created.info.extractable,
  }
}
