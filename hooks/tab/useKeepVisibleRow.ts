'use client'

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/** The first row at least partly in view, and its top. */
function visibleRow(list: HTMLUListElement | null) {
  if (!list) return null
  for (const li of Array.from(list.children) as HTMLElement[]) {
    const box = li.getBoundingClientRect()
    if (box.bottom > 0) return { id: li.dataset.receipt ?? '', top: box.top }
  }
  return null
}

/**
 * Keeps the first visible row where it is when a row above it leaves, in a
 * browser without CSS scroll anchoring. Chromium and Firefox do it natively.
 */
export function useKeepVisibleRow(
  listRef: RefObject<HTMLUListElement | null>,
  rowsKey: string
) {
  const anchor = useRef<{ id: string; top: number } | null>(null)
  const manual = useRef(false)
  useEffect(() => {
    manual.current = !(
      typeof CSS !== 'undefined' && CSS.supports('overflow-anchor', 'auto')
    )
    if (!manual.current) return
    const onScroll = () => {
      anchor.current = visibleRow(listRef.current)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => window.removeEventListener('scroll', onScroll)
  }, [listRef])
  useLayoutEffect(() => {
    if (!manual.current) return
    const list = listRef.current
    const was = anchor.current
    if (list && was && rowsKey) {
      const row = list.querySelector<HTMLElement>(
        `[data-receipt="${CSS.escape(was.id)}"]`
      )
      if (row) {
        const moved = row.getBoundingClientRect().top - was.top
        if (Math.abs(moved) >= 1) window.scrollBy(0, moved)
      }
    }
    anchor.current = visibleRow(list)
  }, [listRef, rowsKey])
}
