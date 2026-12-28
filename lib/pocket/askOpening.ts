'use client'

import { useCallback } from 'react'
import { useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { OpenAgain } from './openAgain'

/** How long one ask may take before it reads as no answer, ms. With no
 * connection the client keeps the ask and sends it later, which does no
 * harm: it only starts another try. */
export const ASK_OPENING_LIMIT_MS = 20_000

/** Asks the server to open the signed-in reader's passkey account again. */
export function useAskOpening(): OpenAgain {
  const retry = useMutation(api.passkeyAccountStore.retryMyAccount)
  return useCallback(
    () =>
      new Promise<boolean>((resolve, reject) => {
        const late = setTimeout(
          () => reject(new Error('No answer')),
          ASK_OPENING_LIMIT_MS
        )
        retry({})
          .then(resolve, reject)
          .finally(() => clearTimeout(late))
      }),
    [retry]
  )
}
