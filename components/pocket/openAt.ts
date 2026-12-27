'use client'

import { useEffect, useRef, type RefObject } from 'react'
import { focusDestination, forgetPress } from '@/system/inputModality'
import { sheetStack } from '@/shell/sheetStack'
import type { ActivityItem } from '@/lib/pocket/types'
import { useAsked } from './asked'
import { RECEIPT_SHEET } from './sheetIds'

/** Past this, from the press that asked, the balance stays where it opened:
 * a late move would take a person away from what they are reading. */
const WAIT_MS = 4_000
/** A browser tells of a scroll a frame or two after it. */
const OWN_SCROLL_MS = 100
const ACTS = [
  'pointerdown',
  'touchstart',
  'touchmove',
  'keydown',
  'wheel',
] as const

/** The tips whose receipt opened by itself since this page loaded: once each,
 * so a person who closes it finds their balance at the next press. */
const openedByItself = new Set<string>()

/** Whether a person can scroll it. A sheet that slides in scrolls its own
 * clipped box, which no person can. */
const canScroll = (box: Element) =>
  /auto|scroll/.test(getComputedStyle(box).overflowY)

/** Whether `target` scrolling moves this balance: what scrolls around it, or
 * the page, where nothing nearer does. */
function scrollsIt(target: EventTarget | null, balance: HTMLElement): boolean {
  if (target instanceof Element && target !== document.documentElement)
    return target.contains(balance) && canScroll(target)
  for (let at = balance.parentElement; at; at = at.parentElement)
    if (
      at !== document.body &&
      at !== document.documentElement &&
      canScroll(at)
    )
      return false
  return true
}

/** Whether `row` is whole on the screen of a balance that is at `heading`.
 * By their distance, so a sheet still sliding in counts as in its place. */
function onScreenAt(heading: Element, row: Element) {
  let box = heading.parentElement
  while (box && !canScroll(box)) box = box.parentElement
  const room = (box ?? document.documentElement).clientHeight
  return (
    row.getBoundingClientRect().bottom - heading.getBoundingClientRect().top <=
    room
  )
}

/** The receipt of the tip the balance was opened for, over the balance, where
 * its row is not on the screen the balance opened at. */
function openWhereNotShown(
  tip: ActivityItem,
  balance: HTMLElement,
  heading: Element | null
) {
  if (openedByItself.has(tip.id)) return
  const row = balance.querySelector(`[data-tip="${CSS.escape(tip.id)}"]`)
  if (row && heading && onScreenAt(heading, row)) return
  openedByItself.add(tip.id)
  // Closed, it gives focus back to the heading.
  forgetPress()
  sheetStack.open(RECEIPT_SHEET, { item: tip })
}

/**
 * Opens the balance at a heading when its opener named one (its props, or
 * the page's `#`): the heading in this balance scrolls into view and takes
 * focus, once the figures above it are `settled`. What still comes late (the
 * wallet the earnings go to) pushes it down no more: it scrolls back into
 * place as the balance grows. The balance opens as ever when it has no such
 * heading, and is left alone once the person has acted or scrolled it.
 *
 * `tip`: the tip the balance was opened for (./askedTip), once it is known.
 * Its receipt opens over the balance, once, where its row is not on the
 * screen; closed, it leaves the balance at the heading.
 */
export function useOpenAt(
  settled: boolean,
  balance: RefObject<HTMLElement | null>,
  tip: ActivityItem | null
) {
  const asked = useAsked()
  const waiting = useRef(false)
  /** When the balance last scrolled to the heading; null: not there yet. */
  const placed = useRef<number | null>(null)
  useEffect(() => {
    const left = asked ? asked.since + WAIT_MS - Date.now() : WAIT_MS
    waiting.current = left > 0
    placed.current = null
    if (left <= 0) return
    const stop = () => {
      waiting.current = false
    }
    // Nothing here scrolls the balance but the way to the heading, so any
    // other scroll is the person's.
    const onScroll = (event: Event) => {
      if (
        placed.current !== null &&
        performance.now() - placed.current < OWN_SCROLL_MS
      )
        return
      if (balance.current && scrollsIt(event.target, balance.current)) stop()
    }
    const timer = setTimeout(stop, left)
    for (const act of ACTS) window.addEventListener(act, stop, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      clearTimeout(timer)
      for (const act of ACTS) window.removeEventListener(act, stop, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [asked, balance])
  useEffect(() => {
    const at = asked?.at ?? window.location.hash.slice(1)
    if (!settled || !at) return
    let growth: ResizeObserver | null = null
    // A frame later: the sheet or panel puts focus on its title first.
    const frame = requestAnimationFrame(() => {
      const own = balance.current
      const heading = own?.querySelector<HTMLElement>(`#${CSS.escape(at)}`)
      if (!waiting.current || !own || !heading) return
      const go = () => {
        placed.current = performance.now()
        heading.scrollIntoView({ block: 'start' })
      }
      if (placed.current === null) {
        // Focus first: on a short screen it may make the whole sheet the
        // scroller (system/components/modalViewport.ts).
        focusDestination(heading)
        go()
      }
      growth = new ResizeObserver(() => {
        if (waiting.current && document.activeElement === heading) go()
      })
      growth.observe(own)
    })
    return () => {
      cancelAnimationFrame(frame)
      growth?.disconnect()
    }
  }, [asked, settled, balance])
  /** The press whose tip was looked at: one press opens nothing later. */
  const looked = useRef<typeof asked>(null)
  useEffect(() => {
    if (!settled || !tip || !asked || looked.current === asked) return
    // After the frame that goes to the heading.
    const frame = requestAnimationFrame(() => {
      const own = balance.current
      if (!waiting.current || !own) return
      looked.current = asked
      const heading = own.querySelector(`#${CSS.escape(asked.at)}`)
      openWhereNotShown(tip, own, heading)
    })
    return () => cancelAnimationFrame(frame)
  }, [asked, settled, tip, balance])
}
