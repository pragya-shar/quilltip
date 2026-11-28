/**
 * The device key step of a tab open or a new key (#700): reuse this
 * browser's pending key, else generate one, within a time limit.
 *
 * - One timer covers the whole step. At the limit the step rejects with
 *   `KeyStepTimeout`. The key store's own work keeps running: its IndexedDB
 *   transaction belongs to the store and is not aborted from here.
 * - A key that a timed-out step generated is deleted when it arrives, and
 *   this page never reuses it, also before the deletion commits. Its public
 *   key never left the browser, so the deletion is always safe.
 * - A late answer to the reuse read is ignored and that key is kept: an
 *   earlier prepare may have sent its public key.
 * - Each call is a new step with its own store calls and timer. A retry
 *   never waits on the work of an earlier attempt.
 */
import type {
  LocalSessionKeyInfo,
  SessionKey,
  SessionKeyScope,
  SessionKeyStore,
} from '@/lib/stellar/v2/tab'
import { pendingLocalKey } from './key-plan'

/**
 * 10 s. In 400 fresh WebKit contexts on a loaded Mac the whole step took
 * under 1 s every time. Its slowest part, the add of the record that holds
 * the CryptoKey, took at most 579 ms (#658). The limit leaves about 10 times
 * that for slower devices.
 */
export const KEY_STEP_LIMIT_MS = 10_000

export class KeyStepTimeout extends Error {
  constructor() {
    super('The device key step ran out of time.')
    this.name = 'KeyStepTimeout'
  }
}

/** Public keys that a timed-out step generated, in this page. */
const abandoned = new Set<string>()

/** True when a timed-out step in this page generated the key. */
export function keyAbandoned(publicKey: string): boolean {
  return abandoned.has(publicKey)
}

export async function deviceKeyWithinLimit(input: {
  store: SessionKeyStore
  scope: SessionKeyScope
  /** This browser's keys, as the device key hook last read them. */
  localKeys: readonly LocalSessionKeyInfo[]
  limitMs?: number
}): Promise<SessionKey> {
  const { store, scope } = input
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new KeyStepTimeout()),
      input.limitMs ?? KEY_STEP_LIMIT_MS
    )
  })
  try {
    const reuse = pendingLocalKey(
      input.localKeys.filter((k) => !abandoned.has(k.publicKey))
    )
    if (reuse) {
      const found = await Promise.race([
        store.getByPublicKey(scope, reuse.publicKey),
        limit,
      ])
      if (found) return found
    }
    const generating = store.generate(scope)
    try {
      return await Promise.race([generating, limit])
    } catch (error) {
      if (error instanceof KeyStepTimeout)
        void removeWhenItArrives(store, scope, generating)
      throw error
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Deletes a key that arrives after its step ran out of time. */
async function removeWhenItArrives(
  store: SessionKeyStore,
  scope: SessionKeyScope,
  generating: Promise<SessionKey>
): Promise<void> {
  let key: SessionKey
  try {
    key = await generating
  } catch {
    return
  }
  // Noted in the same task as the add committed, before any read can list it.
  abandoned.add(key.info.publicKey)
  try {
    await store.forget(scope, key.info.publicKey)
  } catch {
    // Kept in the store, and never reused in this page.
  }
}
