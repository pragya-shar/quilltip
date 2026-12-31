'use client'

import { useMemo } from 'react'
import { Heading } from '@/system/components/Heading'
import { Skeleton } from '@/system/components/Skeleton'
import { ThanksNews } from '@/components/thanks/ThanksNews'
import { thankedBy, type ThanksView } from '@/lib/payments/thanks'
import type { MoneyMoves } from '@/lib/pocket/moves'
import type { BalanceView } from '@/lib/pocket/types'
import type { ActivityList, PocketActivity } from './activityModel'
import { MoneyMovesList } from './MoneyMovesList'
import { PocketActivityList } from './PocketActivityList'
import { useNow } from '@/hooks/payments/useNow'

/**
 * Money activity only: tips sent and tips received, newest first, paged by
 * the server, and below them the money that came in and went out besides
 * tips (`MoneyMovesList`). A tip's row opens its receipt as a sheet over the
 * Pocket.
 */
export function ActivitySection({
  activity,
  balance,
  moves,
  thanks,
  headingLevel,
}: {
  activity: PocketActivity
  /** What the reader can tip from, for a tip that waits for them. */
  balance: BalanceView
  /** Money in and out besides tips; null or absent while not known. */
  moves?: MoneyMoves | null
  /** Whether the tips of each list were thanked. */
  thanks: Record<ActivityList['role'], ThanksView>
  headingLevel: 2 | 3
}) {
  const now = useNow()
  const listLevel = (headingLevel + 1) as 3 | 4
  const sent = activity.lists.find((list) => list.role === 'reader')?.view.items
  const thankers = useMemo(
    () =>
      (sent ?? []).map(({ id, counterparty }) => ({
        id,
        by: thankedBy(thanks.reader, id),
        writer: counterparty.username ?? counterparty.name,
      })),
    [sent, thanks.reader]
  )
  return (
    <section className="qt-pocket__activity" aria-labelledby="pocket-activity">
      <Heading level={headingLevel} variant="section" id="pocket-activity">
        Activity
      </Heading>
      {activity.status === 'loading' ? (
        <div
          className="qt-pocket__rows"
          aria-busy="true"
          aria-label="Loading your activity"
          role="group"
        >
          {[0, 1, 2].map((n) => (
            <div key={n} className="qt-pocket__row-skeleton">
              <Skeleton shape="circle" width="2.625rem" height="2.625rem" />
              <span className="qt-pocket__row-skeleton-lines">
                <Skeleton width="55%" />
                <Skeleton width="80%" />
              </span>
              <Skeleton width="3.5rem" />
            </div>
          ))}
        </div>
      ) : activity.status === 'unavailable' ? (
        <p className="qt-pocket__plain">
          Your activity cannot be shown right now. Nothing you sent is lost.
        </p>
      ) : activity.status === 'empty' ? (
        <p className="qt-pocket__plain">Your tips show up here.</p>
      ) : (
        activity.lists.map((list) => (
          <PocketActivityList
            key={list.role}
            list={list}
            balance={balance}
            thanks={thanks[list.role]}
            level={listLevel}
            now={now}
          />
        ))
      )}
      {activity.status === 'loading' ? null : (
        <MoneyMovesList moves={moves} level={listLevel} now={now} />
      )}
      <ThanksNews
        tips={thankers}
        ready={activity.status === 'ready'}
        settled={thanks.reader.settled}
      />
    </section>
  )
}
