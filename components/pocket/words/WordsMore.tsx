'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/system/components/Button'
import { focusDestination } from '@/system/inputModality'

/**
 * The next page of tips, on a press only. The button keeps its place while
 * the page loads, so focus never drops; with nothing older it gives way to a
 * line that says so, and focus moves there if it was on the button.
 */
export function WordsMore({
  canLoadMore,
  loadingMore,
  loadMore,
}: {
  canLoadMore: boolean
  loadingMore: boolean
  loadMore: () => void
}) {
  const [asked, setAsked] = useState(false)
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const end = useRef<HTMLParagraphElement>(null)
  const hadFocus = useRef(false)
  const done = asked && !canLoadMore && !loadingMore
  useEffect(() => {
    if (!done || !hadFocus.current) return
    hadFocus.current = false
    focusDestination(end.current)
  }, [done])
  if (done)
    return (
      <p className="qt-pocket__fine qt-pocket__end" ref={end} tabIndex={-1}>
        That is all of them.
      </p>
    )
  if (!canLoadMore && !loadingMore) return null
  return (
    <Button
      ref={button}
      variant="secondary"
      block
      loading={loadingMore}
      onClick={() => {
        if (loadingMore) return
        hadFocus.current = document.activeElement === button.current
        setAsked(true)
        loadMore()
      }}
      onBlur={() => {
        if (!loadingMore) hadFocus.current = false
      }}
    >
      Show older tips
    </Button>
  )
}
