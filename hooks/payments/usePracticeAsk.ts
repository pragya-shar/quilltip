'use client'

import { useMemo, useSyncExternalStore } from 'react'
import { useConvex } from 'convex/react'
import { api } from '@/lib/convex/api'
import { usePaymentsRuntime } from '@/lib/payments/runtime'
import { paymentsStore } from '@/lib/payments/store'
import type { RefillAnswer, RefillAsk } from '@/lib/pocket/practiceRefill'

/** How long one ask may take before it reads as no answer, ms: a grant is
 * sent and then waits for the index, well inside this. */
export const PRACTICE_ASK_LIMIT_MS = 60_000

function codeOf(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data
  const code = (data as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

/**
 * Practice money again for the signed-in reader's passkey account
 * (`practice.grantDaily`), always with the offer the reader pressed
 * (`refillFor`): the server gives nothing for an offer that is no longer
 * its own, so a press made twice, or after a lost answer, never brings a
 * second gift. The server holds every limit; this only asks and reports the
 * answer: granted (and whether the index has applied it), the server's
 * refusal code, or no answer (a failed or slow call: it may have been
 * asked). Null where there is no backend client, or no reader. A new
 * function for each sign-in, so an answer is only ever its own reader's.
 */
export function usePracticeAsk(): RefillAsk | null {
  // A fixture's runtime answers in the server's place; the runtime is the
  // same one for the life of the tree, so the hook called does not change.
  const useAsk = usePaymentsRuntime().usePracticeAsk ?? useLivePracticeAsk
  return useAsk()
}

function useLivePracticeAsk(): RefillAsk | null {
  const client = useConvex()
  const owner = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().owner,
    () => null
  )
  return useMemo<RefillAsk | null>(() => {
    if (!client || !owner) return null
    return (refillFor) => {
      const asked: Promise<RefillAnswer> = client
        .action(api.practice.grantDaily, { refillFor })
        .then(
          (granted) => ({ ok: true, ready: granted.ready === true }),
          (error) => ({ ok: false, code: codeOf(error) })
        )
      const late = new Promise<RefillAnswer>((resolve) =>
        setTimeout(resolve, PRACTICE_ASK_LIMIT_MS, { ok: false, code: null })
      )
      return Promise.race([asked, late])
    }
  }, [client, owner])
}
