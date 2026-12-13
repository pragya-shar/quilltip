import type { ConvexReactClient } from 'convex/react'
import { api } from '@/lib/convex/api'
import {
  lastThanks,
  rememberThanks,
  thankerName,
  thanksQuestions,
  thanksViewOf,
} from './thanks'
import { tipCounts } from './tipCounts'
import type { ActivityItem } from './types'

/**
 * Who thanked the reader for these few tips, live, for a page that loads
 * payments code only on demand (the Shelf). Tells `onChange` at once and on
 * every answer: each tip's writer by the name to show, null for no thanks
 * or not known; `settled` once nothing is waited for. A read that fails is
 * not known. Returns the stop.
 */
export function watchThankers(
  client: Pick<ConvexReactClient, 'watchQuery'>,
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
      lastThanks
    )
    rememberThanks(view)
    onChange({
      of: (id) => {
        const thanks = view.of(id)
        return thanks?.thanked ? thankerName(thanks.writerName) : null
      },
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
