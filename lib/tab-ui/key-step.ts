/**
 * The device key step of a tab open or a new key (#700): reuse this
 * browser's pending key, else generate one, then re-read this browser's
 * keys, within a time limit.
 *
 * - One timer covers the whole step. At the limit the step rejects with
 *   `KeyStepTimeout` and aborts the store's `generate`: no new WebCrypto
 *   attempt starts and no key is stored after the limit (#764). A call
 *   already running, such as an IndexedDB transaction, belongs to the store
 *   and finishes on its own.
 * - A key that a timed-out step generated is deleted when it arrives, and
 *   this page never reuses it, also before the deletion commits. Its public
 *   key never left the browser, so the deletion is always safe.
 * - A late answer to the reuse read is ignored and that key is kept: an
 *   earlier prepare may have sent its public key.
 * - Each call is a new step with its own store calls and timer. A retry
 *   never waits on the work of an earlier attempt.
 * - A key that a page reload or close left behind, before its deletion ran,
 *   stays a pending key. The next page reuses it: it was never sent.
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
 * under 1 s every time. Its slowest part, the write of the record that
 * holds the CryptoKey, took at most 644 ms under load 19 to 41 (#658): the
 * limit is about 15 times that. No phone was measured.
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

/**
 * This browser's keys for `scope`, read now, within the key step's limit:
 * for a step that starts before the page's own read of them has landed.
 * A store that cannot be read holds no key to reuse.
 */
export async function localKeysWithinLimit(input: {
  store: SessionKeyStore
  scope: SessionKeyScope
  limitMs?: number
}): Promise<LocalSessionKeyInfo[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new KeyStepTimeout()),
      input.limitMs ?? KEY_STEP_LIMIT_MS
    )
  })
  try {
    const keys = await Promise.race([
      input.store.list(input.scope).catch(() => []),
      limit,
    ])
    return keys.map((k) => k.info)
  } finally {
    clearTimeout(timer)
  }
}

export async function deviceKeyWithinLimit(input: {
  store: SessionKeyStore
  scope: SessionKeyScope
  /** This browser's keys, as the device key hook last read them. */
  localKeys: readonly LocalSessionKeyInfo[]
  /**
   * Re-reads this browser's keys (`useDeviceKey().refresh`). It is part of
   * the step: the next attempt reuses a pending key from that read, so an
   * attempt that ends early (a refusal, a declined wallet) must not let a
   * retry start before its key is listed.
   */
  refresh: () => Promise<void>
  limitMs?: number
}): Promise<SessionKey> {
  const { store, scope } = input
  let timer: ReturnType<typeof setTimeout> | undefined
  // At the limit the key store's attempts stop too: no new WebCrypto attempt
  // starts and no key is stored after it (#764).
  const stop = new AbortController()
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const timeout = new KeyStepTimeout()
      stop.abort(timeout)
      reject(timeout)
    }, input.limitMs ?? KEY_STEP_LIMIT_MS)
  })
  try {
    const reuse = pendingLocalKey(
      input.localKeys.filter((k) => !abandoned.has(k.publicKey))
    )
    let key = reuse
      ? await Promise.race([
          store.getByPublicKey(scope, reuse.publicKey),
          limit,
        ])
      : null
    let generated = false
    if (!key) {
      const generating = store.generate(scope, { signal: stop.signal })
      try {
        key = await Promise.race([generating, limit])
      } catch (error) {
        if (error instanceof KeyStepTimeout)
          void removeWhenItArrives(store, scope, generating)
        throw error
      }
      generated = true
    }
    try {
      await Promise.race([input.refresh(), limit])
    } catch (error) {
      // This attempt stops: a key it generated goes, a reused key stays.
      if (error instanceof KeyStepTimeout && generated)
        void removeWhenItArrives(store, scope, Promise.resolve(key))
      throw error
    }
    return key
  } finally {
    clearTimeout(timer)
  }
}

/** Deletes a key that its step, out of time, will not use. */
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
  // Noted in the task in which the key's add committed (or, for a key that
  // was already there, in the microtasks after the limit), so no attempt
  // in this page can reuse it from a read that lists it.
  abandoned.add(key.info.publicKey)
  try {
    await store.forget(scope, key.info.publicKey)
  } catch {
    // Kept in the store, and never reused in this page.
  }
}
