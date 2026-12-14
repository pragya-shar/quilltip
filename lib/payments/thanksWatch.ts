import type { ConvexReactClient } from 'convex/react'
import { api } from '@/lib/convex/api'
import {
  lastThanks,
  rememberThanks,
  thankedBy,
  thanksQuestions,
  thanksViewOf,
} from './thanks'
import { tipCounts } from './tipCounts'
import type { ActivityItem } from './types'

/**
 * Who thanked this account for these few tips, live, for a page that loads
 * payments code only on demand (the Shelf). Tells `onChange` at once and on
 * every answer: each tip's writer by the name to show, null for no thanks
 * or not known; `settled` once nothing is waited for. A read that fails is
 * not known. Returns the stop.
 */
export function watchThankers(
  client: Pick<ConvexReactClient, 'watchQuery'>,
  account: string,
  tips: readonly ActivityItem[],
  onChange: (view: ThankersView) => void
): () => void {
  const questions = thanksQuestions(tips.filter(tipCounts).map(({ id }) => id))
  const watches = questions.map((receiptIds) =>
    client.watchQuery(api.thanks.forReceipts, { receiptIds })
  )
  const tell = () => {
    const view = thanksViewOf(
      questions,
      watches.map((watch) => {
        try {
          return watch.localQueryResult()
        } catch (error) {
          return error as Error
        }
      }),
      lastThanks(account)
    )
    rememberThanks(account, view)
    onChange({
      of: (id) => thankedBy(view, id),
      settled: view.settled,
    })
  }
  const stops = watches.map((watch) => watch.onUpdate(tell))
  tell()
  return () => stops.forEach((stop) => stop())
}

export type ThankersView = {
  of(receiptId: string): string | null
  settled: boolean
}
