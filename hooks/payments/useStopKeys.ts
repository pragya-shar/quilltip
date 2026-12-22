'use client'

import { useMemo, useSyncExternalStore } from 'react'
import { useConvex } from 'convex/react'
import { api } from '@/lib/convex/api'
import { paymentsStore } from '@/lib/payments/store'
import type { StopKeys, StopWhy } from '@/lib/pocket/stopOthers'

/** How long one stop may take before it reads as no answer, ms. Without a
 * connection the backend client keeps the call and sends it later, so "no
 * answer" is never "it is still on". */
export const STOP_LIMIT_MS = 20_000

/** Quilltip refused it, with a code of its own; anything else that fails
 * says nothing of what happened. */
const refusedByServer = (error: unknown) =>
  typeof (error as { data?: { code?: unknown } } | null)?.data?.code ===
  'string'

/**
 * Turns quick tips off for keys of the signed-in reader's balance
 * (`tabs.prepareRevokeKey`): Quilltip refuses tips under them at once, and
 * gives those devices no new key until they sign in with the passkey again.
 * Nothing is signed and nothing is sent to the network. Each call names the
 * reader the keys were read for, since a key id alone names no key once the
 * account has changed. Null where there is no backend client, or no reader.
 * A new function for each sign-in, so an answer is only ever its own
 * reader's.
 */
export function useStopKeys(): StopKeys | null {
  const client = useConvex()
  const owner = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().owner,
    () => null
  )
  return useMemo<StopKeys | null>(() => {
    if (!client || !owner) return null
    const stopOne = (keyId: number, readerAddress: string) =>
      new Promise<StopWhy | null>((resolve) => {
        const late = setTimeout(resolve, STOP_LIMIT_MS, 'no-answer')
        const say = (why: StopWhy | null) => {
          clearTimeout(late)
          resolve(why)
        }
        client
          .mutation(api.tabs.prepareRevokeKey, {
            keyId,
            readerAddress,
            otherDevice: true,
          })
          .then(
            () => say(null),
            (error) => say(refusedByServer(error) ? 'refused' : 'no-answer')
          )
      })
    return async ({ readerAddress, keyIds }) => {
      const answers = await Promise.all(
        keyIds.map((id) => stopOne(id, readerAddress))
      )
      return {
        stopped: keyIds.filter((_, i) => answers[i] === null),
        // "May still be on" covers a refused key too, never the reverse.
        why: answers.includes('no-answer')
          ? 'no-answer'
          : answers.includes('refused')
            ? 'refused'
            : null,
      }
    }
  }, [client, owner])
}
