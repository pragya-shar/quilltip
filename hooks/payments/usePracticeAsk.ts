'use client'

import { useMemo } from 'react'
import { useConvex } from 'convex/react'
import { useSignIn } from '@/hooks/auth/useSignIn'
import { api } from '@/lib/convex/api'
import { usePaymentsRuntime, useVisibleReader } from '@/lib/payments/runtime'
import type {
  RefillAnswer,
  RefillAsk,
  RefillOffer,
} from '@/lib/pocket/practiceRefill'

/** How long one ask may take before it reads as no answer, ms: a grant is
 * sent and then waits for the index, well inside this. */
export const PRACTICE_ASK_LIMIT_MS = 60_000

/** What Convex ends an action with when it has to connect again: it never
 * sends one twice, whether or not the server heard it. So ends a press made
 * just after a phone slept past its session token's end. */
export const CONNECTION_LOST = 'Connection lost while action was in flight'

/** Refusals of a second ask that leave the first one's outcome open. */
const UNSAID: ReadonlySet<string | null> = new Set([
  'PRACTICE_REFILL_CHANGED',
  'WRONG_ACCOUNT',
])

type Again = typeof import('@/components/newcomer/practiceAgain')

/** The press that brings a new key: the passkey's prompt and the key's own
 * request. Loaded where such an offer is drawn, so a press finds it here,
 * and only with the passkey path on (a build constant). */
let again: Again | undefined
const loadAgain =
  process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
    ? () =>
        import('@/components/newcomer/practiceAgain').then((m) => (again = m))
    : null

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
 * second gift. So an ask that ended with its connection is made once more,
 * for the same offer. The server holds every limit; this only asks and
 * reports the answer: granted (and whether the index has applied it), the
 * server's refusal code, or no answer (a failed or slow call: it may have
 * been asked). An offer that comes with a new key of this phone goes through
 * `practiceAgain`, which asks for the passkey first when it must. Null where
 * there is no backend client, or no reader. A new function for each reader,
 * so an answer is only ever its own reader's; the same one through a new
 * session of theirs, which that passkey's sign-in makes.
 */
export function usePracticeAsk(): RefillAsk | null {
  // A fixture's runtime answers in the server's place. The runtime and the
  // client are the same ones for the life of the tree, so the hook called
  // does not change.
  const client = useConvex()
  const useAsk =
    usePaymentsRuntime().usePracticeAsk ??
    (client ? useLivePracticeAsk : useNone)
  return useAsk()
}

/** No backend client: no sign-in to call either. */
const useNone = () => null

function useLivePracticeAsk(): RefillAsk | null {
  const client = useConvex()
  const signIn = useSignIn()
  const reader = useVisibleReader()
  return useMemo<RefillAsk | null>(() => {
    if (!reader) return null
    const raise = (refillFor: string) => {
      let late: ReturnType<typeof setTimeout>
      let over = false
      // For this reader only: with another one signed in by then, the server
      // gives nothing to either.
      const grant = () =>
        client.action(api.practice.grantDaily, {
          refillFor,
          forAccount: reader,
        })
      const asked: Promise<RefillAnswer> = grant()
        .catch((error) => {
          if (over || codeOf(error) || !String(error).includes(CONNECTION_LOST))
            throw error
          return grant().catch((again) => {
            // The offer may have changed by the first ask itself, and
            // another account signed in since says nothing of it: whether
            // this press brought the money is not known.
            throw UNSAID.has(codeOf(again)) ? error : again
          })
        })
        .then(
          (granted) => ({ ok: true, ready: granted.ready === true }),
          (error) => ({ ok: false, code: codeOf(error) })
        )
      const none = new Promise<RefillAnswer>((resolve) => {
        late = setTimeout(resolve, PRACTICE_ASK_LIMIT_MS, {
          ok: false,
          code: null,
        })
      })
      return Promise.race([asked, none]).finally(() => {
        over = true
        clearTimeout(late)
      })
    }
    const page = { convex: client, signIn }
    const ask = (offer: RefillOffer): Promise<RefillAnswer> => {
      if (!offer.newKey) return raise(offer.refillFor)
      // Loaded: called at once, so its prompt opens inside this tap.
      if (again) return again.askAgain(page, reader, offer)
      if (!loadAgain) return Promise.resolve({ ok: false, asked: false })
      return loadAgain().then(
        (m) => m.askAgain(page, reader, offer),
        () => ({ ok: false, asked: false })
      )
    }
    const warm = (offer: RefillOffer) => {
      let ended = false
      let end = () => {
        ended = true
      }
      void loadAgain?.().then(
        (m) => {
          if (!ended) end = m.warmAgain(page, reader, offer)
        },
        // Not here: the press loads it again.
        () => {}
      )
      return () => end()
    }
    return Object.assign(ask, { warm })
  }, [client, signIn, reader])
}
