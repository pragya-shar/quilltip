'use client'

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { focusDestination } from '@/system/inputModality'
import { CheckedBody } from './CheckedBody'
import { usePressesOnReturn } from './usePressesOnReturn'

/** An element with no box of its own: what is in it lies in the sheet. */
function boxless() {
  const element = document.createElement('div')
  element.style.display = 'contents'
  return element
}

/** Every scroller around `inside`, up to its dialog, and where it stands. */
function scrolled(inside: Element) {
  const found: { scroller: Element; top: number }[] = []
  for (
    let at = inside.parentElement;
    at && !(at instanceof HTMLDialogElement);
    at = at.parentElement
  )
    if (at.scrollTop > 0) found.push({ scroller: at, top: at.scrollTop })
  return found
}

/**
 * A sheet's body that can leave the page and come back. While it is `away` it
 * goes on running, with its step and what it waits for, but no element of it
 * is in the document: nothing to see, to find, to copy or to read out. It
 * leaves in the commit that takes `away`, before the browser draws. What it
 * draws only while a live read of the account answers, it takes down itself
 * meanwhile, and what was typed there goes with it.
 *
 * It is drawn into an element of its own (`content`), which stands in the
 * sheet by a place that React adds and takes away. The place is before the
 * portal, so the body's own layout effects find it in the document. A body
 * that was never here is not drawn at all until it is.
 */
export function KeptBody({
  away,
  checking = away,
  footer = null,
  children,
}: {
  away: boolean
  /** Whether it is away for a check of the sign-in, and not only until its own
   * reads have answered. */
  checking?: boolean
  /** The sheet's place for the body's actions, outside the body. They leave
   * and come back with it. */
  footer?: HTMLElement | null
  children: ReactNode
}) {
  const [content] = useState(boxless)
  const [begun, setBegun] = useState(!away)
  if (!away && !begun) setBegun(true)
  const left = useRef<{
    focused: boolean
    scroll: ReturnType<typeof scrolled>
  }>({ focused: false, scroll: [] })
  const placed = useCallback(
    (place: HTMLDivElement | null) => {
      if (!place) return
      place.append(content)
      for (const { scroller, top } of left.current.scroll)
        scroller.scrollTop = top
      return () => {
        left.current = {
          focused: content.contains(document.activeElement),
          scroll: scrolled(place),
        }
        content.remove()
      }
    },
    [content]
  )
  // The focus was on something that left: to the sheet's title, never to the
  // page body. It stays there when the body comes back, away from a button.
  const checked = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!away) return
    // An action of the footer has left by now, and its focus with it.
    const lost = footer !== null && document.activeElement === document.body
    if (!left.current.focused && !lost) return
    left.current.focused = false
    focusDestination(
      checked.current
        ?.closest('dialog')
        ?.querySelector<HTMLElement>('[data-modal-title]')
    )
  }, [away, footer])
  usePressesOnReturn(content, away, footer)
  return (
    <>
      {away ? (
        <div ref={checked}>
          <CheckedBody checking={checking} />
        </div>
      ) : (
        <div ref={placed} style={{ display: 'contents' }} />
      )}
      {begun ? createPortal(children, content) : null}
    </>
  )
}
