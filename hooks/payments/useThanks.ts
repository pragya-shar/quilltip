'use client'

import { useCallback, useEffect, useMemo } from 'react'
import { useMutation, useQueries } from 'convex/react'
import type { Id } from '@/convex/_generated/dataModel'
import { useAccount } from '@/lib/auth/account'
import { api } from '@/lib/convex/api'
import {
  lastThanks,
  NO_THANKS,
  rememberThanks,
  THANKS_UNKNOWN,
  thanksQuestions,
  thanksViewOf,
  type ThanksView,
} from '@/lib/payments/thanks'

/**
 * Whether these tips were thanked, live: the writer's own "Thanked" and the
 * reader's "Tomás thanked you". A read that fails is not known, never an
 * error on the page (`useQueries` hands errors back instead of throwing).
 * Ask only about tips that count (`tipCounts`). Asked and kept for the
 * account signed in now.
 */
export function useThanks(receiptIds: readonly string[]): ThanksView {
  const account = useAccount()
  const key = account ? receiptIds.join() : ''
  const questions = useMemo(
    () => thanksQuestions(key ? key.split(',') : []),
    [key]
  )
  const answers = useQueries(
    useMemo(
      () =>
        Object.fromEntries(
          questions.map((ids, index) => [
            index,
            { query: api.thanks.forReceipts, args: { receiptIds: ids } },
          ])
        ),
      [questions]
    )
  )
  const view = useMemo(
    () =>
      account
        ? thanksViewOf(
            questions,
            questions.map((_, index) => answers[index]),
            lastThanks(account)
          )
        : null,
    [account, questions, answers]
  )
  useEffect(() => {
    if (account && view) rememberThanks(account, view)
  }, [account, view])
  return view ?? (account === null ? NO_THANKS : THANKS_UNKNOWN)
}

/** Says thanks for one tip. Rejects when the server refuses it. */
export function useSayThanks(): (receiptId: string) => Promise<unknown> {
  const say = useMutation(api.thanks.say)
  return useCallback(
    (receiptId) => say({ receiptId: receiptId as Id<'tabReceipts'> }),
    [say]
  )
}
