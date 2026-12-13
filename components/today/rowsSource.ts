'use client'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { api } from '@/lib/convex/api'
import { useQueryState, type QueryState } from '@/lib/convex/useQueryState'
import { figuresShown, paymentsStore } from '@/lib/payments/store'
import { draftToShow, type DraftSummary } from './draftRow'
import { skipListHere } from './finished'
import { latestToShow, type LatestSummary } from './latestRow'
import { ownAnswer } from './ownRows'
import { tipsSeenAt, onTipsSeen } from './tipsSeen'
import { tipsToShow, type TipsSummary } from './tipsNotice'
import { readPlaces, type ReadingPlace } from './readingPlace'

/**
 * What the rows read. `undefined` means not known yet; `null` means
 * known and absent.
 */
export type TodayRowsReading = {
  auth: 'loading' | 'signed-out' | 'signed-in'
  /** Whose answers these are; null while that is not settled. */
  owner: string | null
  /** Every stored place (Your place, and the finished skip list). */
  places: ReadingPlace[] | undefined
  tips: TipsSummary | null | undefined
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
    return () => window.removeEventListener('storage', read)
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
 * Who is signed in comes from the payments store, the
 * shell's one reading of it (`PaymentsShell` keeps it in step with auth).
 * Everything of the person's shows only while the store is bound to the
 * session the token names (`ownAnswer`).
 */
export function useTodayRows(): TodayRowsReading {
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    paymentsStore.get,
    paymentsStore.get
  )
  const auth = session.auth
  const signedIn = auth === 'signed-in'
  // One indexed read of the caller's own newest draft: id, title, words.
  const draft = useQueryState(api.today.latestDraft, signedIn ? {} : 'skip')
  // What this browser opened or finished, as the server's own skip list,
  // read once for this visit.
  const exclude = useMemo(
    () => (signedIn ? skipListHere(document.cookie) : []),
    [signedIn]
  )
  const latest = useQueryState(
    api.today.followedNew,
    signedIn ? { exclude } : 'skip'
  )
  // Only the writer's own tips with no thanks yet.
  const pending = useQueryState(api.thanks.pending, signedIn ? {} : 'skip')
  const seenAt = useSyncExternalStore(
    onTipsSeen,
    () => tipsSeenAt(session.owner),
    () => null
  )
  const places = useStoredPlaces()
  return {
    auth,
    owner: signedIn && figuresShown(session) ? session.owner : null,
    places,
    tips: ownAnswer(session, tipsToShow(answerOf(pending), seenAt)),
    latest: ownAnswer(session, latestToShow(answerOf(latest))),
    draft: ownAnswer(session, draftToShow(answerOf(draft))),
  }
}
