'use client'

import { useCallback, useEffect, useMemo } from 'react'
import { useMutation, useQueries } from 'convex/react'
import type { Id } from '@/convex/_generated/dataModel'
import { api } from '@/lib/convex/api'
import {
  thanksQuestions,
  thanksViewOf,
  type Thanks,
  type ThanksView,
} from '@/lib/payments/thanks'

/**
 * What this page last knew, so a list that opens again, or asks for one
 * more page, shows its thanks at once. Receipt ids are private to their two
 * sides, and an answer always replaces what is here.
 */
const last = new Map<string, Thanks>()

/**
 * Whether these tips were thanked, live: the writer's own "Thanked" and the
 * reader's "Tomás thanked you". A read that fails is not known, never an
 * error on the page (`useQueries` hands errors back instead of throwing).
 * Ask only about tips that count (`tipCounts`).
 */
export function useThanks(receiptIds: readonly string[]): ThanksView {
  const key = receiptIds.join()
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
      thanksViewOf(
        questions,
        questions.map((_, index) => answers[index]),
        last
      ),
    [questions, answers]
  )
  useEffect(() => {
    for (const [id, thanks] of view.known) last.set(id, thanks)
  }, [view])
  return view
}

/** Says thanks for one tip. Rejects when the server refuses it. */
export function useSayThanks(): (receiptId: string) => Promise<unknown> {
  const say = useMutation(api.thanks.say)
  return useCallback(
    (receiptId) => say({ receiptId: receiptId as Id<'tabReceipts'> }),
    [say]
  )
}
