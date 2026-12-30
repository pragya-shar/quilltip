'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Notice } from '@/system/components/Notice'

/** Wait before showing the checking notice so a fast wake never flashes text.
 * A key or a tap meant for the draft shows it at once. */
export const CHECK_NOTICE_DELAY_MS = 1_000
export const CHECK_COVER_TITLE = 'Checking your sign-in'
export const CHECK_COVER_STORED =
  'Your words are stored on this device. They come back when your sign-in is confirmed.'
export const CHECK_COVER_UNSTORED =
  'Your latest words are not stored on this device yet. Keep this page open. They come back when your sign-in is confirmed.'

/** Keys that write or remove text, of those with a name. An input method
 * gives the last three. */
const TYPES = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'Dead',
  'Process',
  'Unidentified',
])

/**
 * Covers an open editor (or a top-layer sheet opened from it) while sign-in
 * is being checked, without unmounting the writing surface or its sheets.
 *
 * Uses `visibility: hidden` and `inert` so scroll position, caret, selection,
 * Undo history and open menus survive a brief check, while hiding every word
 * from sight, touch, keyboard, find-in-page, screen readers and print.
 */
export function EditorCover({
  covered,
  stored,
  inSheet = false,
  delayMs = CHECK_NOTICE_DELAY_MS,
  children,
}: {
  /** True while sign-in is being checked and draft content must stay hidden. */
  covered: boolean
  /** True when the latest words are confirmed stored on this device. */
  stored: boolean
  /** True inside a native `<dialog>` sheet (`PublishSheet`, `LinkSheet`). */
  inSheet?: boolean
  /** Delay before showing the status sentence (default 1000 ms). */
  delayMs?: number
  children: ReactNode
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const savedFocus = useRef<HTMLElement | null>(null)
  const savedSelection = useRef<{
    anchorNode: Node
    anchorOffset: number
    focusNode: Node
    focusOffset: number
  } | null>(null)
  const wasCovered = useRef(false)
  const [showNotice, setShowNotice] = useState(false)

  useEffect(() => {
    if (!covered) {
      setShowNotice(false)
      return
    }
    const timer = window.setTimeout(() => setShowNotice(true), delayMs)
    return () => {
      window.clearTimeout(timer)
      setShowNotice(false)
    }
  }, [covered, delayMs])

  // What is typed or tapped here now goes nowhere: say why at once. The page
  // keeps nothing of the key.
  useEffect(() => {
    if (!covered) return
    /** Meant for what is covered, not for a button beside it. */
    const here = (at: unknown) => {
      const body = bodyRef.current
      return (
        !(at instanceof Node) ||
        at.contains(body) ||
        (body?.contains(at) ?? false)
      )
    }
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey) return
      if (event.key.length > 1 && !TYPES.has(event.key)) return
      if (here(document.activeElement)) setShowNotice(true)
    }
    const tap = (event: PointerEvent) => {
      if (here(event.target)) setShowNotice(true)
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', tap, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', tap, true)
    }
  }, [covered])

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    if (covered && !wasCovered.current) {
      const active = document.activeElement
      const held =
        active instanceof HTMLElement && el.contains(active) ? active : null
      savedFocus.current = held
      const sel = typeof window !== 'undefined' ? window.getSelection() : null
      savedSelection.current =
        held?.isContentEditable &&
        sel &&
        sel.anchorNode &&
        sel.focusNode &&
        el.contains(sel.anchorNode) &&
        el.contains(sel.focusNode)
          ? {
              anchorNode: sel.anchorNode,
              anchorOffset: sel.anchorOffset,
              focusNode: sel.focusNode,
              focusOffset: sel.focusOffset,
            }
          : null
      el.inert = true
      el.setAttribute('inert', '')
      wasCovered.current = true
      return
    }
    if (!covered && wasCovered.current) {
      el.inert = false
      el.removeAttribute('inert')
      wasCovered.current = false
      // Not when the writer moved the focus meanwhile (Close, a sheet).
      const holder = document.activeElement
      const target =
        !holder ||
        holder === document.body ||
        holder.contains(savedFocus.current)
          ? savedFocus.current
          : null
      const range = savedSelection.current
      savedFocus.current = null
      savedSelection.current = null
      // On a desktop/keyboard device, return focus and selection to the
      // control or writing surface that held it without scrolling; never
      // open a phone keyboard.
      if (
        target &&
        target.isConnected &&
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: fine)').matches
      ) {
        // The writer may have scrolled away from the caret: the page stays
        // where they had it. WebKit scrolls to the caret at focus, whatever
        // `preventScroll` says, and a selection written again counts as a
        // move of the caret, which the editor follows (WritingToolbar).
        const { scrollX: left, scrollY: top } = window
        target.focus({ preventScroll: true })
        const now = window.getSelection()
        if (
          range &&
          range.anchorNode.isConnected &&
          range.focusNode.isConnected &&
          now &&
          (now.anchorNode !== range.anchorNode ||
            now.anchorOffset !== range.anchorOffset ||
            now.focusNode !== range.focusNode ||
            now.focusOffset !== range.focusOffset)
        ) {
          try {
            now.setBaseAndExtent(
              range.anchorNode,
              range.anchorOffset,
              range.focusNode,
              range.focusOffset
            )
          } catch {
            // Selection nodes changed while covered; keep the editor's own caret.
          }
        }
        if (window.scrollY !== top || window.scrollX !== left)
          window.scrollTo({ top, left, behavior: 'instant' })
      }
      return
    }
    el.inert = covered
    if (covered) el.setAttribute('inert', '')
    else el.removeAttribute('inert')
  }, [covered])

  return (
    <div
      className={
        inSheet
          ? 'qt-write__cover-wrap qt-write__cover-wrap--sheet'
          : 'qt-write__cover-wrap'
      }
      data-covered={covered || undefined}
    >
      <div
        ref={bodyRef}
        className="qt-write__covered-body"
        data-covered={covered || undefined}
        aria-hidden={covered || undefined}
      >
        {children}
      </div>
      {covered ? (
        <div
          className={
            inSheet
              ? 'qt-write__cover-overlay qt-write__cover-overlay--sheet'
              : 'qt-write__cover-overlay'
          }
          data-write-cover=""
        >
          {showNotice ? (
            <div className="qt-write__cover-notice">
              <Notice tone="info" title={CHECK_COVER_TITLE} live>
                {stored ? CHECK_COVER_STORED : CHECK_COVER_UNSTORED}
              </Notice>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
