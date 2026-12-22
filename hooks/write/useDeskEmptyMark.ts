'use client'

import { useEffect, useRef } from 'react'
import { DESK_EMPTY_ATTR } from '@/lib/drafts/draftsHere'

const take = () => document.documentElement.removeAttribute(DESK_EMPTY_ATTR)

/**
 * Takes the mark set before the first paint
 * (components/write/DeskFirstPaint.tsx) off <html> once the desk knows its
 * drafts, or when the writer leaves the desk before that.
 */
export function useDeskEmptyMark(undecided: boolean) {
  useEffect(() => {
    if (!undecided) take()
  }, [undecided])
  const here = useRef(false)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      // In development React ends and starts each effect once as the page
      // opens: the desk is still here then, and its first paint stays.
      queueMicrotask(() => {
        if (!here.current) take()
      })
    }
  }, [])
}
