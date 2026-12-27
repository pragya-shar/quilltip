'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { focusDestination } from '@/system/inputModality'
import { noteThanksSeen } from '@/components/today/thanksSeen'
import { noteTipsSeen } from '@/components/today/tipsSeen'
import { useAccount } from '@/lib/auth/account'
import type { ThanksView } from '@/lib/payments/thanks'
import type { ActivityItem } from '@/lib/pocket/types'
import { warmSheet } from '@/shell/sheets/preload'
import type { ActivityList } from './activityModel'
import { PocketActivityRow } from './PocketActivityRow'
import { RECEIPT_SHEET } from './sheetIds'

/**
 * One labelled list ("Your tips", "Tips to you"), paged by the server.
 * "Show more" stays in place while the next page loads (busy, ignoring
 * presses), so focus never drops; when the server has no more, it gives way
 * to a line that says so, and focus moves there if it was on the button.
 */
export function PocketActivityList({
  list,
  thanks,
  level,
  now,
}: {
  list: ActivityList
  /** Whether the list's tips were thanked. */
  thanks: ThanksView
  level: 3 | 4
  now: number
}) {
  const id = `pocket-activity-${list.role}`
  const view = list.view
  // The row that ends what is new here: Today's row and the dock's dot.
  const last = useRef<HTMLLIElement>(null)
  const writer = list.role === 'writer'
  const fresh =
    view.status !== 'ready'
      ? undefined
      : writer
        ? view.items[0]
        : newestThanked(view.items, thanks)
  useSeen(
    last,
    fresh,
    writer ? '.qt-activity__name' : '.qt-activity__detail',
    writer ? noteTipsSeen : noteThanksSeen
  )
  const loadingMore = view.loadingMore === true
  const [paged, setPaged] = useState(false)
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const end = useRef<HTMLParagraphElement>(null)
  const hadFocus = useRef(false)
  const done = paged && !view.canLoadMore && !loadingMore
  useEffect(() => {
    if (done && hadFocus.current) {
      hadFocus.current = false
      focusDestination(end.current)
    }
  }, [done])
  const Title = level === 3 ? 'h3' : 'h4'
  return (
    <section className="qt-pocket__list" aria-labelledby={id}>
      {/* Focus lands here when the balance opens at it (./openAt). */}
      <Title id={id} className="qt-pocket__list-title" tabIndex={-1}>
        {list.title}
      </Title>
      {view.status === 'unavailable' ? (
        <p className="qt-pocket__plain">These cannot be shown right now.</p>
      ) : (
        <ul
          className="qt-pocket__rows"
          data-role={list.role}
          aria-busy={loadingMore || undefined}
          {...warmSheet(RECEIPT_SHEET)}
        >
          {view.items.map((item) => (
            <li
              key={item.id}
              ref={item.id === fresh?.id ? last : undefined}
              data-request={item.requestId ?? undefined}
            >
              <PocketActivityRow
                item={item}
                now={now}
                thanks={thanks.of(item.id)}
              />
            </li>
          ))}
        </ul>
      )}
      {view.canLoadMore || loadingMore ? (
        <Button
          ref={button}
          variant="secondary"
          block
          loading={loadingMore}
          onClick={() => {
            if (loadingMore) return
            hadFocus.current = document.activeElement === button.current
            setPaged(true)
            view.loadMore()
          }}
          onBlur={() => {
            if (!loadingMore) hadFocus.current = false
          }}
        >
          Show more
        </Button>
      ) : done ? (
        <p className="qt-pocket__fine qt-pocket__end" ref={end} tabIndex={-1}>
          That is all of them.
        </p>
      ) : null}
    </section>
  )
}

/** This much of a line in view is the line seen. */
const SEEN = 0.99

/**
 * What this browser has not shown is over once it is in view here, not when
 * it only loaded: the writer's new tips with the newest one (the list's
 * first), a writer's thanks with the tip that has the newest. In view is at
 * least 99% of one line: a row can be taller than the screen.
 */
function useSeen(
  row: RefObject<HTMLElement | null>,
  what: { id: string; at: number } | undefined,
  line: string,
  note: (account: string, at: number) => void
) {
  const account = useAccount()
  // By its id too: another one can come first at the same time, in a new row.
  const { id, at } = what ?? {}
  useEffect(() => {
    const shown = row.current?.querySelector(line)
    if (!account || at === undefined || !shown) return
    const observer = new IntersectionObserver(
      (entries) => {
        // The first entry comes at once, whatever is in view.
        if (!entries.some((entry) => entry.intersectionRatio >= SEEN)) return
        observer.disconnect()
        note(account, at)
      },
      { threshold: SEEN }
    )
    observer.observe(shown)
    return () => observer.disconnect()
  }, [account, id, at, row, line, note])
}

/** The tip whose thanks was said last, of those listed. */
function newestThanked(items: readonly ActivityItem[], thanks: ThanksView) {
  let newest: { id: string; at: number } | undefined
  for (const { id } of items) {
    const at = thanks.of(id)?.thankedAt
    if (at && at > (newest?.at ?? 0)) newest = { id, at }
  }
  return newest
}
