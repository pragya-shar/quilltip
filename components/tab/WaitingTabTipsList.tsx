'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useKeepVisibleRow } from '@/hooks/tab/useKeepVisibleRow'
import { COLLECT } from '@/lib/copy/tab'
import { isPositive } from '@/lib/tab-ui/amounts'
import type {
  TabServices,
  WaitingTabTip,
  WaitingTabTipCursor,
  WaitingTabTipsPage,
} from '@/lib/tab-ui/types'
import { TabSkeleton } from './TabSkeleton'
import { WaitingTabTipRow } from './WaitingTabTipRow'

/** Tips per "Show more". */
const PAGE = 20
/** The read's page size cap (`MAX_WAITING_TIP_LIMIT`). */
const MAX_PAGE = 50
/**
 * Pages with no rows (every tip in them from a pair that will not settle)
 * fetched on by themselves before "Show more" asks again. Each reads at most
 * 2 x 21 receipts and 20 pairs: at most 310 documents in a row.
 */
export const MAX_EMPTY_PAGES = 5

const sameCursor = (
  a: WaitingTabTipCursor | null | undefined,
  b: WaitingTabTipCursor | null | undefined
) =>
  !!a &&
  !!b &&
  a.acceptedAt === b.acceptedAt &&
  a.creationTime === b.creationTime

type PageResult = WaitingTabTipsPage | null | undefined | Error

/**
 * The open list of waiting tab tips (#740), page by page. How it behaves
 * when tips settle or arrive while it is open is in the design note's
 * "Pages that change under the reader" and "The list empties while it is
 * open" (writer-waiting-tips-740.md); the browser tests check both.
 */
export function WaitingTabTipsList({
  id,
  labelledBy,
  services,
  pendingNet,
  toggleRef,
}: {
  id: string
  labelledBy: string
  services: TabServices
  pendingNet: string
  toggleRef: RefObject<HTMLButtonElement | null>
}) {
  // Where each page starts: page 1 at the newest tip, page k+1 at page k's
  // `next` when "Show more" was pressed. Each page stays a live read.
  const [starts, setStarts] = useState<(WaitingTabTipCursor | null)[]>([null])
  // While more pages are open, page 1 keeps its first rows when new tips
  // arrive above them: it asks for 20 plus the tips above its first row.
  const [firstLimit, setFirstLimit] = useState(PAGE)
  const firstRow = useRef<string | null>(null)
  // "Try again" after a failed read drops the reads for one render, so each
  // is asked afresh (a failed query keeps its error while it is read).
  const [rereading, setRereading] = useState(false)
  const results = services.useMyWaitingTabTips(
    rereading
      ? []
      : starts.map((before, i) => ({
          before,
          limit: i === 0 ? firstLimit : PAGE,
        }))
  )
  useEffect(() => {
    if (rereading) setRereading(false)
  }, [rereading])
  // A page whose read restarts (a new limit, a retry) keeps its last answer
  // meanwhile, so the screen does not flash while it loads.
  const last = useRef<PageResult[]>([])
  const pages = rereading
    ? last.current
    : results.map((r, i) => (r === undefined ? last.current[i] : r))
  last.current = pages

  const failed = pages.some((p) => p instanceof Error)
  const allLoaded = pages.every((p) => p !== undefined)
  const rows: WaitingTabTip[] = []
  const seen = new Set<string>()
  for (const page of pages) {
    if (!page || page instanceof Error) continue
    for (const tip of page.tips) {
      // A row that moved up into the page above is shown once, there.
      if (seen.has(tip.receiptId)) continue
      seen.add(tip.receiptId)
      rows.push(tip)
    }
  }
  const lastPage = pages[pages.length - 1]
  const lastRead =
    allLoaded && lastPage && !(lastPage instanceof Error) ? lastPage : null
  const next = lastRead?.next ?? null
  // A page with no rows but a `next` does not end the list: fetch on, up to
  // MAX_EMPTY_PAGES in a row, then let "Show more" ask again.
  const autoRun = useRef(0)
  if (lastRead && lastRead.tips.length > 0) autoRun.current = 0
  const fetchOn =
    !failed &&
    !!next &&
    lastRead?.tips.length === 0 &&
    autoRun.current < MAX_EMPTY_PAGES
  const lastStart = starts[starts.length - 1]
  useEffect(() => {
    if (!fetchOn || !next || sameCursor(lastStart, next)) return
    autoRun.current += 1
    setStarts((s) => [...s, next])
  }, [fetchOn, next, lastStart])
  const searching = !allLoaded || fetchOn

  const page1 = pages[0]
  useEffect(() => {
    if (starts.length < 2 || !page1 || page1 instanceof Error) return
    const above = page1.tips.findIndex((t) => t.receiptId === firstRow.current)
    if (above < 0) return
    const wanted = Math.min(MAX_PAGE, PAGE + above)
    if (wanted !== firstLimit) setFirstLimit(wanted)
  }, [page1, starts.length, firstLimit])

  const [status, setStatus] = useState('')
  const sayShown = useRef(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const endRef = useRef<HTMLParagraphElement>(null)
  const emptyId = `${id}-empty`
  // Nothing waits only when every page is read and none follows.
  const empty = !failed && allLoaded && rows.length === 0 && !next
  const endNote = starts.length > 1 && allLoaded && !next && rows.length > 0
  // "Show more" stays (inactive) while its search runs, so focus stays on it.
  const showMoreButton =
    rows.length > 0 ? !!next || searching : !!next && !searching
  // Empty pages in a row reached the bound: more may follow further back.
  const furtherBack =
    !failed &&
    !!next &&
    lastRead?.tips.length === 0 &&
    autoRun.current >= MAX_EMPTY_PAGES

  // A retry runs until every read it asked for answered afresh; the button
  // stays (inactive) meanwhile and the status line says how it ended.
  const retryAsked = useRef(false)
  const answered = !rereading && results.every((r) => r !== undefined)
  const retrying = retryAsked.current && !answered
  const retry = () => {
    if (retrying) return
    retryAsked.current = true
    setRereading(true)
  }
  // The result is said politely, also when it is the same text as before:
  // the line clears, then takes the text. Its timer goes with the list.
  const statusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  useEffect(() => () => clearTimeout(statusTimer.current), [])
  useEffect(() => {
    if (!retryAsked.current || !answered) return
    retryAsked.current = false
    const text = failed
      ? COLLECT.waitingError
      : rows.length > 0
        ? COLLECT.shown(rows.length)
        : COLLECT.waitingEmpty
    setStatus('')
    clearTimeout(statusTimer.current)
    statusTimer.current = setTimeout(() => setStatus(text), 50)
  }, [answered, failed, rows.length])

  const showMore = () => {
    if (!next || searching) return
    if (starts.length === 1) firstRow.current = rows[0]?.receiptId ?? null
    autoRun.current = 0
    sayShown.current = true
    setStarts((s) => [...s, next])
  }
  useEffect(() => {
    if (sayShown.current && allLoaded && !fetchOn) {
      sayShown.current = false
      setStatus(COLLECT.shown(rows.length))
    }
  }, [allLoaded, fetchOn, rows.length])

  // Focus inside the list or on the toggle, so a removed element can hand
  // it on instead of dropping it on the page.
  const focused = useRef<Element | null>(null)
  // The list had tips since it last emptied; and, for this emptying, focus
  // already moved to the toggle, which reads the message.
  const hadTips = useRef(false)
  const focusTold = useRef(false)
  useLayoutEffect(() => {
    // The toggle reads the empty message as its description, set here so it
    // is there before focus can move to the toggle.
    const toggle = toggleRef.current
    if (empty) toggle?.setAttribute('aria-describedby', emptyId)
    else toggle?.removeAttribute('aria-describedby')
    const lost =
      focused.current &&
      !focused.current.isConnected &&
      (!document.activeElement || document.activeElement === document.body)
    if (lost) {
      const target = empty
        ? toggleRef.current
        : (endRef.current ?? toggleRef.current)
      target?.focus()
      focused.current = target ?? null
      if (empty) focusTold.current = true
    }
    // The last waiting tip settled while the list is open. Once the rows are
    // gone and the total is 0 (one Convex transition delivers both, in one
    // render or two), it is said once, politely, unless focus moved to the
    // toggle for it. Focus never moves for it otherwise.
    if (rows.length > 0) {
      hadTips.current = true
      focusTold.current = false
    } else if (empty && hadTips.current && !isPositive(pendingNet)) {
      hadTips.current = false
      if (!focusTold.current) setStatus(COLLECT.lastSettled)
      focusTold.current = false
    }
  }, [
    toggleRef,
    empty,
    emptyId,
    searching,
    failed,
    rows.length,
    pendingNet,
    next,
    endNote,
  ])
  useEffect(() => {
    const toggle = toggleRef.current
    return () => toggle?.removeAttribute('aria-describedby')
  }, [toggleRef])

  const listRef = useRef<HTMLUListElement>(null)
  useKeepVisibleRow(listRef, rows.map((r) => r.receiptId).join(' '))

  return (
    <div
      id={id}
      role="region"
      aria-labelledby={labelledBy}
      className="tab-waiting-region"
      onFocus={(event) => {
        focused.current = event.target
      }}
      onBlur={(event) => {
        const from = event.target
        const to = event.relatedTarget as Node | null
        if (to && event.currentTarget.contains(to)) return
        // Removed from the page: keep it, so the next render hands focus
        // on. Left by the writer: forget it, and never take focus back.
        queueMicrotask(() => {
          if (from.isConnected && focused.current === from)
            focused.current = null
        })
      }}
    >
      <p className="tab-subtle">{COLLECT.waitingListNote}</p>
      {failed ? (
        <>
          <p className="tab-subtle">{COLLECT.waitingError}</p>
          <div className="tab-actions">
            <button
              type="button"
              className="tab-secondary"
              aria-disabled={retrying || undefined}
              onClick={retry}
            >
              {COLLECT.retry}
            </button>
          </div>
        </>
      ) : rows.length > 0 ? (
        <ul ref={listRef} className="tab-list tab-waiting-list">
          {rows.map((tip) => (
            <li key={tip.receiptId} data-receipt={tip.receiptId}>
              <WaitingTabTipRow tip={tip} />
            </li>
          ))}
        </ul>
      ) : searching ? (
        <TabSkeleton lines={2} />
      ) : empty ? (
        <p id={emptyId} className="tab-subtle">
          {COLLECT.waitingEmpty}
        </p>
      ) : null}
      {furtherBack ? <p className="tab-subtle">{COLLECT.furtherBack}</p> : null}
      {showMoreButton && !failed ? (
        <div className="tab-actions">
          <button
            ref={moreRef}
            type="button"
            className="tab-secondary"
            aria-disabled={searching || undefined}
            onClick={showMore}
          >
            {COLLECT.more}
          </button>
        </div>
      ) : null}
      {endNote ? (
        <p ref={endRef} tabIndex={-1} className="tab-subtle">
          {COLLECT.allShown}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {status}
      </p>
    </div>
  )
}
