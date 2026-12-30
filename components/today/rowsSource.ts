'use client'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useAccount } from '@/lib/auth/account'
import { api } from '@/lib/convex/api'
import { useQueryState, type QueryState } from '@/lib/convex/useQueryState'
import { draftToShow, type DraftSummary } from './draftRow'
import { readingGeneration } from '@/hooks/read/readingPlace'
import { skipListHere } from './finished'
import { latestToShow, type LatestSummary } from './latestRow'
import { thanksSeenAt, onThanksSeen } from './thanksSeen'
import { thanksToShow, type ThanksSummary } from './thanksNotice'
import { tipsSeenAt, onTipsSeen } from './tipsSeen'
import { tipsToShow, type TipsSummary } from './tipsNotice'
import { readPlaces, type ReadingPlace } from './readingPlace'

/**
 * What the rows read. `undefined` means not known yet; `null` means
 * known and absent.
 */
export type TodayRowsReading = {
  /** Whose answers these are: null signed out, undefined while that is not
   * settled. */
  account: string | null | undefined
  /** Every stored place (Your place, and the finished skip list). */
  places: ReadingPlace[] | undefined
  tips: TipsSummary | null | undefined
  thanks: ThanksSummary | null | undefined
  latest: LatestSummary | null | undefined
  draft: DraftSummary | null | undefined
}

/** The browser's stored places, read after mount and on changes from other tabs. */
function useStoredPlaces(): ReadingPlace[] | undefined {
  const [places, setPlaces] = useState<ReadingPlace[] | undefined>(undefined)
  useEffect(() => {
    const read = () => {
      try {
        setPlaces(readPlaces())
      } catch {
        setPlaces([])
      }
    }
    read()
    window.addEventListener('storage', read)
    window.addEventListener('pageshow', read)
    return () => {
      window.removeEventListener('storage', read)
      window.removeEventListener('pageshow', read)
    }
  }, [])
  return places
}

/** A read that failed has nothing to show: a row is never worth an error
 * on the page. */
function answerOf<T>(read: QueryState<T>): T | null | undefined {
  if (read.status === 'error') return null
  return read.status === 'success' ? read.data : undefined
}

/**
 * Everything of the person's is asked for the account signed in now
 * (`useAccount`), whatever the state of payments, and let go when it
 * changes: the next account's rows are its own.
 */
export function useTodayRows(): TodayRowsReading {
  const account = useAccount()
  const signedIn = typeof account === 'string'
  /** Signed out there is nothing; not settled, nothing is known. */
  const own = <T>(answer: T) =>
    signedIn ? answer : account === null ? null : undefined
  // One indexed read of the caller's own newest draft: id, title, words.
  const draft = useQueryState(api.today.latestDraft, signedIn ? {} : 'skip')
  // Another tab can clear both cookies while Today is suspended.
  const places = useStoredPlaces()
  const generation = readingGeneration()
  const exclude = useMemo(() => {
    // One fresh cookie read per reset or sign-in.
    void generation
    return signedIn ? skipListHere(document.cookie) : []
  }, [signedIn, generation])
  const latest = useQueryState(
    api.today.followedNew,
    signedIn ? { exclude } : 'skip'
  )
  // Only the writer's own tips with no thanks yet.
  const pending = useQueryState(api.thanks.pending, signedIn ? {} : 'skip')
  const seenAt = useSyncExternalStore(
    onTipsSeen,
    () => tipsSeenAt(account),
    () => null
  )
  // Only the reader's own thanks, for tips that count now.
  const received = useQueryState(api.thanks.received, signedIn ? {} : 'skip')
  const thanksSeen = useSyncExternalStore(
    onThanksSeen,
    () => thanksSeenAt(account),
    () => null
  )
  return {
    account,
    places,
    tips: own(tipsToShow(answerOf(pending), seenAt)),
    thanks: own(thanksToShow(answerOf(received), thanksSeen)),
    latest: own(latestToShow(answerOf(latest))),
    draft: own(draftToShow(answerOf(draft))),
  }
}
