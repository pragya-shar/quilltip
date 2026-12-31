'use client'

import { useEffect, useRef } from 'react'
import type { LiveBoundary } from './LiveBoundary'

/** A live read's first rest after a failure; each later rest is twice the
 * one before, up to RETRY_MAX_MS. */
export const RETRY_MS = 5_000
export const RETRY_MAX_MS = 60_000
/** How many times in a row a failed read is asked again on the clock alone.
 * After them, each ask also waits for a sign of the reader. */
export const RETRY_UNSEEN = 12

/** A reader is at the page: it came into view, took focus, moved, or took a
 * press. */
const SIGNS = [
  'visibilitychange',
  'focus',
  'scroll',
  'pointerdown',
  'keydown',
] as const
const QUIET = { capture: true, passive: true }

/**
 * What a `LiveBoundary` with `retry` draws while its read is failed: nothing
 * to see. After a rest it has the boundary draw the read again. Each failure
 * mounts it afresh (React keeps nothing an error replaced), and leaving the
 * page ends the ask.
 *
 * It loads with the first failure of the page, never with the page. Until it
 * is here, or if it does not come, the failure stands as one without
 * `retry`.
 *
 * It cannot tell why a read failed (the pause rule is server only), so every
 * failure is asked again, and what bounds the asking is the reader: a page
 * nobody looks at asks nothing, and a read that keeps failing is asked again
 * only while someone is reading.
 */
export function LiveAgain({ of }: { of: LiveBoundary }) {
  /** React hid it with its ask still owed: the rest ended with the hiding. */
  const owed = useRef(false)
  useEffect(() => {
    let here = true
    let waiting = false
    const wait = (on: boolean) => {
      if (waiting === on) return
      waiting = on
      for (const sign of SIGNS)
        if (on) window.addEventListener(sign, seen, QUIET)
        else window.removeEventListener(sign, seen, QUIET)
    }
    const again = () => {
      wait(false)
      of.setState({ failed: false })
    }
    const seen = () => {
      if (!document.hidden) again()
    }
    const rested = () => {
      if (document.hidden || of.failures > RETRY_UNSEEN) wait(true)
      else again()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    if (owed.current) rested()
    else
      timer = setTimeout(
        rested,
        Math.min(RETRY_MS * 2 ** (of.failures - 1), RETRY_MAX_MS)
      )
    owed.current = false
    return () => {
      here = false
      clearTimeout(timer)
      wait(false)
      // Not at the second run of an effect that Strict Mode makes at once.
      queueMicrotask(() => {
        if (!here) owed.current = true
      })
    }
  }, [of])
  return null
}
