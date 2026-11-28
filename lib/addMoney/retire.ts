/**
 * Retiring this browser's older quick-tips keys after a new approval: each
 * older key is stopped in Quilltip, then deleted here, so one browser never
 * holds two live approvals. It runs wherever the new key's binding is seen,
 * the open sheet or the payments engine, so closing the sheet while the
 * network confirms does not skip it.
 *
 * A key is deleted here only after Quilltip confirmed its stop; when the
 * server cannot be told, the key and the request stay noted and the next
 * pass tries again. An unbound key whose request was sent (confirming, or
 * past its time bound unseen) is never deleted: it has no id to stop yet.
 * Never throws.
 */
import type { SessionKeyScope, SessionKeyStore } from '@/lib/stellar/v2/tab'
import { noteRetiredKeyIds } from './forgetKeys'
import { clearSentKey, retirementDue, sentKeyRequests } from './keyRequests'

type Stop = (keyId: number) => Promise<unknown>

/** Retires every held key but `keep`; resolves the key ids stopped. */
export async function retireOthers(input: {
  scope: SessionKeyScope
  store: SessionKeyStore
  keep: string
  stop: Stop
  now: number
  storage?: Storage | null
}): Promise<number[]> {
  const { scope, store, stop, storage } = input
  const tab = scope.tabContractId
  const reader = scope.readerAddress
  const keep = input.keep.toLowerCase()
  try {
    // An unbound key whose request was sent is kept, confirming or not: it
    // has no key id to stop yet, and its request may have landed. Only a
    // key never sent is deleted without a stop.
    const sent = new Set(
      sentKeyRequests(tab, reader, storage).map((r) => r.publicKey)
    )
    const older = (await store.list(scope))
      .map((k) => k.info)
      .filter((k) => {
        const key = k.publicKey.toLowerCase()
        return key !== keep && !(k.keyIds.length === 0 && sent.has(key))
      })
    const stopped: number[] = []
    let complete = true
    for (const k of older) {
      const results = await Promise.all(
        k.keyIds.map((keyId) =>
          stop(keyId).then(
            () => keyId,
            () => null
          )
        )
      )
      const done = results.filter((id): id is number => id !== null)
      stopped.push(...done)
      if (done.length < k.keyIds.length) {
        complete = false
        continue
      }
      await store.forget(scope, k.publicKey)
    }
    noteRetiredKeyIds(tab, reader, stopped, storage)
    if (complete) clearSentKey(tab, reader, keep, storage)
    return stopped
  } catch {
    return []
  }
}

/**
 * When a key this browser sent is now bound to its id: retires the others
 * (`retireOthers`) and clears the requests that are over.
 */
export async function retireAfterBind(input: {
  scope: SessionKeyScope
  store: SessionKeyStore
  stop: Stop
  now: number
  storage?: Storage | null
}): Promise<number[]> {
  const { scope, store, now, storage } = input
  try {
    const held = (await store.list(scope)).map((k) => k.info)
    const due = retirementDue(
      held,
      sentKeyRequests(scope.tabContractId, scope.readerAddress, storage),
      now
    )
    if (!due) return []
    const stopped = await retireOthers({ ...input, keep: due.keep })
    // Older bound requests are over once the newest one retired the rest.
    for (const publicKey of due.done)
      if (publicKey !== due.keep)
        clearSentKey(
          scope.tabContractId,
          scope.readerAddress,
          publicKey,
          storage
        )
    return stopped
  } catch {
    return []
  }
}
