'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { focusDestination } from '@/system/inputModality'
import type { PocketProps } from '@/shell/pocket/tipsToYou'
import { sheetStack } from '@/shell/sheetStack'

/** Past this the balance stays where it opened: a late move would take a
 * person away from what they are reading. */
const WAIT_MS = 4_000
const ACTS = ['pointerdown', 'keydown', 'wheel'] as const

const askedBySheet = () =>
  (sheetStack.get().find((entry) => entry.id === 'pocket' && entry.open)
    ?.props as PocketProps | undefined) ?? null
const askedByNobody = () => null

/**
 * Opens the balance at a heading when its opener named one (its props, or
 * the page's `#`): the heading scrolls into view and takes focus, once the
 * figures above it are `settled` and move it no more. The balance opens as
 * ever when the heading is not there, or the person has acted since.
 */
export function useOpenAt(settled: boolean) {
  const asked = useSyncExternalStore(
    sheetStack.subscribe,
    askedBySheet,
    askedByNobody
  )
  const waiting = useRef(false)
  useEffect(() => {
    waiting.current = true
    const stop = () => {
      waiting.current = false
    }
    const timer = setTimeout(stop, WAIT_MS)
    for (const act of ACTS) window.addEventListener(act, stop, true)
    return () => {
      clearTimeout(timer)
      for (const act of ACTS) window.removeEventListener(act, stop, true)
    }
  }, [asked])
  useEffect(() => {
    const at = asked?.at ?? window.location.hash.slice(1)
    if (!settled || !at) return
    // A frame later: the sheet or panel puts focus on its title first.
    const frame = requestAnimationFrame(() => {
      const heading = document.getElementById(at)
      if (!waiting.current || !heading) return
      waiting.current = false
      // Focus first: on a short screen it may make the whole sheet the
      // scroller (system/components/modalViewport.ts).
      focusDestination(heading)
      heading.scrollIntoView({ block: 'start' })
    })
    return () => cancelAnimationFrame(frame)
  }, [asked, settled])
}
