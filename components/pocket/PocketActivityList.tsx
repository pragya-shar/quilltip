'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { focusDestination } from '@/system/inputModality'
import { noteTipsSeen } from '@/components/today/tipsSeen'
import { useAccount } from '@/lib/auth/account'
import type { ThanksView } from '@/lib/payments/thanks'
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
  const newest = useRef<HTMLLIElement>(null)
  useTipsSeen(
    newest,
    list.role === 'writer' && view.status === 'ready'
      ? view.items[0]
      : undefined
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
          {view.items.map((item, index) => (
            <li
              key={item.id}
              ref={index === 0 ? newest : undefined}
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
 * Today's row for the tips a writer has not seen is over once the newest one
 * (the list's first) is in view here, not when it only loaded. In view is at
 * least 99% of its first line: a row can be taller than the screen.
 */
function useTipsSeen(
  row: RefObject<HTMLElement | null>,
  tip: { id: string; at: number } | undefined
) {
  const account = useAccount()
  // By its id too: another tip can come first at the same time, in a new row.
  const { id, at } = tip ?? {}
  useEffect(() => {
    const line = row.current?.querySelector('.qt-activity__name')
    if (!account || at === undefined || !line) return
    const observer = new IntersectionObserver(
      (entries) => {
        // The first entry comes at once, whatever is in view.
        if (!entries.some((entry) => entry.intersectionRatio >= SEEN)) return
        observer.disconnect()
        noteTipsSeen(account, at)
      },
      { threshold: SEEN }
    )
    observer.observe(line)
    return () => observer.disconnect()
  }, [account, id, at, row])
}
