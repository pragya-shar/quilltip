'use client'

import { useEffect, useMemo, useRef, type RefObject } from 'react'
import type { Editor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { IconButton } from '@/system/components/IconButton'
import { forgetPress } from '@/system/inputModality'
import { AddImageIcon, LinkIcon } from '@/system/icons'
import { Dock } from '@/shell/Dock'
import { keepHeader } from '@/shell/headerStays'
import { wordCount } from '@/lib/drafts/documentText'
import {
  SHOW_LIMIT_FROM,
  checkLimits,
  type LimitName,
} from '@/lib/drafts/limits'
import { estimateArticleReadingMinutes } from '@/lib/reading-time'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import type { DraftSession } from '@/lib/drafts/session'
import { useSettledDoc } from '@/hooks/write/useSettledDoc'
import { TextStyleMenu } from './TextStyleMenu'
import {
  clearBandScroll,
  fitBars,
  focusBox,
  pinched,
  readViewport,
  toolbarFits,
  topBarPins,
  visibleBand,
  type BarsFit,
} from './viewportFit'

/** The text's blocks: a line's height is its block's. */
const BLOCKS = 'p, h2, h3, li, blockquote, pre'

/** One line of the writer's text where the caret is, in pixels: the
 * caret's block, else the first paragraph. */
function textLine(root: Element | null): number {
  const body = root?.querySelector('.qt-write__body')
  const node = window.getSelection()?.focusNode
  const at = node instanceof Element ? node : node?.parentElement
  const text =
    (at && body?.contains(at) ? at.closest(BLOCKS) : null) ??
    body?.querySelector('p') ??
    root
  if (!text) return 0
  const style = getComputedStyle(text)
  const line = parseFloat(style.lineHeight)
  return Number.isFinite(line) ? line : 1.2 * parseFloat(style.fontSize)
}

/** How long after focus moves, or the keyboard comes up, the page follows
 * the caret into the band between the bars. */
const REVEAL_MS = 700

/** Keys that can scroll the page, or do nothing, with the caret in its line.
 * (Control with Home or End takes it to an end of the draft: the browser
 * scrolls there by itself, clear of the bars.) */
const LEAVE_THE_CARET = new Set([
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'Shift',
  'Control',
  'Alt',
  'Meta',
])

/** How long after a wheel or a finger a scroll of the page is theirs. */
const HAND_MS = 150

const LIMIT_WORDS: Record<LimitName, string> = {
  size: 'of the size an article can be',
  nodes: 'of the pieces an article can have',
  list: 'of the paragraphs or items one list can have',
  title: 'of the length a title can be',
  shape: 'of what an article can hold',
  handle: 'of the length a link can be',
  depth: 'of the nesting an article can have',
  text: 'of the length one paragraph can be',
  images: 'of the pictures an article can have',
  embeds: 'of the videos an article can have',
}

/**
 * Keeps the editor's bars where the writer can reach them while the
 * on-screen keyboard is up (viewportFit.ts): the toolbar directly above
 * the keyboard, the top bar below the top of the screen. Measured on every
 * change of the visible part of the page and every scroll, in the frame
 * after it; nothing re-renders. Without a keyboard both stay as the styles
 * put them. Where the visible part cannot hold both bars and two lines of
 * the text (a phone on its side), the toolbar is not drawn until it can;
 * where it cannot hold the top bar and two lines, the top bar is not
 * pinned either (`data-unpinned`): it scrolls with the page.
 *
 * The caret's line comes first: while the writer types or moves the caret
 * with keys, the page follows it into the band between what is pinned.
 * A scroll of the writer's own, and a tap, are left alone: after one the
 * page follows again at their next key or word, not where the text changes
 * by itself (a picture that is in, or was refused).
 *
 * While the screen slides in, its transform holds the dock to the page's
 * box, not the screen: nothing is measured then, and the fit runs again
 * when an animation or transition of an ancestor of the dock ends.
 */
function useBarsFit(
  toolbarRef: RefObject<HTMLDivElement | null>,
  editor: Editor | null
) {
  // A key or a word, or the caret moved without one, since the page last
  // followed the caret.
  const typed = useRef(false)
  // Asks the page to follow the caret in the next frame.
  const ask = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!editor) return
    // The text changed, also by itself. The browser says that the caret moved
    // only later: a slow one after it has drawn, and has told of scrolls from
    // before the change.
    const onText = () => ask.current?.()
    // The caret moved in a text that did not change: the writer moved it, by
    // a key or without one (the phone keyboard's trackpad, a screen reader).
    const onCaret = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) typed.current = true
    }
    editor.on('selectionUpdate', onCaret)
    editor.on('update', onText)
    return () => {
      editor.off('selectionUpdate', onCaret)
      editor.off('update', onText)
    }
  }, [editor])
  useEffect(() => {
    const toolbar = toolbarRef.current
    const vv = window.visualViewport
    const dock = toolbar?.parentElement
    if (!toolbar || !dock || !vv) return
    const root = toolbar.closest<HTMLElement>('.qt-write')
    const bar = root?.querySelector<HTMLElement>('.qt-write__top') ?? null
    let applied: BarsFit & { tools: boolean; pinned: boolean } = {
      shift: 0,
      lift: 0,
      keyboard: false,
      tools: true,
      pinned: true,
    }
    let frame = 0
    // Until when the page follows the caret: the browser's own scroll to a
    // field that takes focus, and the bars' new places, settle over a few
    // frames. A later scroll is the writer's, and is left alone.
    let revealUntil = 0
    // A pinch seen and not yet settled back (see `apply`).
    let zoomed = false
    let settled: string | null = null
    const pinchedNow = () => {
      const reading = readViewport()
      return zoomed || (reading !== null && pinched(reading))
    }
    const reveal = () => {
      if (!root || performance.now() > revealUntil || pinchedNow()) return
      if (!root.contains(document.activeElement)) return
      const box = focusBox()
      const by = box ? clearBandScroll(root, box) : null
      if (by) window.scrollBy({ top: by, behavior: 'instant' })
    }
    const apply = () => {
      frame = 0
      const reading = readViewport()
      if (!reading) return
      // A pinch: neither the bars nor the page's scroll change. Back at
      // the layout viewport's width, the fit waits for two equal readings in a row: the spring
      // back leaves the height and offset behind for a frame or more, and
      // they are not a keyboard.
      if (pinched(reading)) {
        zoomed = true
        settled = null
        return
      }
      if (zoomed) {
        const key = `${reading.height}:${reading.offsetTop}:${reading.layoutTop}`
        if (key !== settled) {
          settled = key
          schedule()
          return
        }
        zoomed = false
        settled = null
      }
      // The dock is fixed at the layout viewport's foot. Away from it, an
      // ancestor's transform holds it to that ancestor's box (the screen
      // sliding in): every box read now is of the page, not the screen.
      // The animation's end fits again.
      if (
        Math.abs(dock.getBoundingClientRect().bottom - reading.layoutBottom) > 1
      )
        return
      // Where each bar is without what was applied before.
      const fit = fitBars(reading, {
        barTop: bar
          ? bar.getBoundingClientRect().top - applied.shift
          : reading.layoutTop,
        toolbarBottom: toolbar.getBoundingClientRect().bottom + applied.lift,
        layoutBottom: reading.layoutBottom,
      })
      // Too little room for both bars and the text: the toolbar goes, and
      // stays at the dock, under the keyboard.
      const room = {
        bar: bar?.offsetHeight ?? 0,
        toolbar: toolbar.offsetHeight,
        line: textLine(root),
      }
      const tools = !fit.keyboard || toolbarFits(reading.height, room)
      // Too little room for the top bar and the text: it scrolls away.
      const pinned = topBarPins(reading.height, room, tools)
      const next = {
        ...fit,
        shift: pinned ? fit.shift : 0,
        lift: tools ? fit.lift : 0,
        tools,
        pinned,
      }
      if (
        next.shift === applied.shift &&
        next.lift === applied.lift &&
        next.keyboard === applied.keyboard &&
        next.tools === applied.tools &&
        next.pinned === applied.pinned
      ) {
        if (next.keyboard) reveal()
        return
      }
      // The top bar pinned again or let go: its place without a shift is
      // another one now, read in the next frame.
      if (next.pinned !== applied.pinned) schedule()
      // The toolbar goes: a style menu open on it goes with it.
      if (applied.tools && !next.tools) closeMenus(toolbar)
      if (next.keyboard && !applied.keyboard)
        revealUntil = performance.now() + REVEAL_MS
      // The keyboard goes: the top bar stays, though the text, which kept it
      // drawn, has lost the focus.
      if (root && applied.keyboard && !next.keyboard) keepHeader(root)
      applied = next
      toolbar.style.transform = next.lift ? `translateY(${-next.lift}px)` : ''
      if (bar)
        bar.style.transform = next.shift ? `translateY(${next.shift}px)` : ''
      root?.toggleAttribute('data-keyboard', next.keyboard)
      root?.toggleAttribute('data-no-tools', !next.tools)
      root?.toggleAttribute('data-unpinned', !next.pinned)
      if (next.keyboard) reveal()
    }
    // The caret moved by the writer's typing or keys: its line into the
    // band. Not for a selection, nor for a press (the writer put the caret
    // where they see it, or is choosing words).
    let pressing = false
    let caretFrame = 0
    // The writer left the caret's line: a wheel or a finger moved the page,
    // or a scroll by whatever means took the line off the screen. Then only a
    // key or a word brings it back. The page's own moves (to a field, or to
    // hold the text still under a notice) keep the line on the screen: they
    // do not count.
    let byHand = false
    let offScreen = false
    // When a wheel or a finger last moved. It need not move the page: a tap
    // that shakes, a wheel over an open menu.
    let handAt = -Infinity
    // Where the page was then.
    let handFrom = 0
    // Where the page was when it last followed or was looked at.
    let pageAt = window.scrollY
    const atTheLine = () => {
      byHand = false
      offScreen = false
      handAt = -Infinity
      pageAt = window.scrollY
    }
    const keepCaret = () => {
      caretFrame = 0
      // A scroll of theirs that the browser has not told of yet.
      if (
        performance.now() - handAt < HAND_MS &&
        Math.abs(window.scrollY - handFrom) >= 1
      )
        byHand = true
      if (!typed.current && (byHand || offScreen)) return
      followCaret()
      typed.current = false
      atTheLine()
    }
    let lookFrame = 0
    const look = () => {
      lookFrame = 0
      const by = window.scrollY - pageAt
      pageAt = window.scrollY
      // A caret that has just moved is not one that was left.
      if (caretFrame || !root?.contains(document.activeElement)) return
      const box = focusBox()
      const reading = readViewport()
      if (!box || !reading) return
      const visible = visibleBand(reading)
      const off = (moved: number) =>
        box.bottom + moved <= visible.top || box.top + moved >= visible.bottom
      // Only a scroll leaves the line: not a text that grew above it, with the
      // page in its place or moved by itself before.
      if (!off(0)) offScreen = false
      else if (!off(by)) offScreen = true
    }
    const onScroll = () => {
      schedule()
      if (performance.now() - handAt < HAND_MS) byHand = true
      if (!lookFrame) lookFrame = requestAnimationFrame(look)
    }
    const followCaret = () => {
      if (!root || pressing || !root.contains(document.activeElement)) return
      if (pinchedNow()) return
      if (!window.getSelection()?.isCollapsed) return
      const box = focusBox()
      const by = box ? clearBandScroll(root, box) : null
      if (by) window.scrollBy({ top: by, behavior: 'instant' })
    }
    const onType = (event: Event) => {
      if (event instanceof KeyboardEvent && LEAVE_THE_CARET.has(event.key))
        return
      typed.current = true
    }
    // A wheel or a finger moves the page: nothing asked for before it does.
    const onHand = () => {
      typed.current = false
      handAt = performance.now()
      handFrom = window.scrollY
      revealUntil = 0
      cancelAnimationFrame(caretFrame)
      caretFrame = 0
    }
    const onSelection = () => {
      // The caret's block sets the line the room is counted in.
      schedule()
      if (!caretFrame) caretFrame = requestAnimationFrame(keepCaret)
    }
    ask.current = onSelection
    const onPress = (event: Event) => {
      pressing = event.type === 'pointerdown'
      if (
        event.type === 'pointerup' &&
        event.target instanceof Element &&
        event.target.closest('.qt-write__body')
      )
        atTheLine()
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    // Focus moving to another field while the keyboard stays up.
    const onFocusIn = () => {
      revealUntil = performance.now() + REVEAL_MS
      atTheLine()
      schedule()
    }
    // An ancestor of the dock done moving (the screen's slide, ended or
    // cut short): the dock is on the screen again.
    const onMoved = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(dock))
        schedule()
    }
    const moves = [
      'animationend',
      'animationcancel',
      'transitionend',
      'transitioncancel',
    ] as const
    apply()
    vv.addEventListener('resize', schedule)
    vv.addEventListener('scroll', schedule)
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', schedule)
    root?.addEventListener('focusin', onFocusIn)
    document.addEventListener('selectionchange', onSelection)
    for (const type of ['keydown', 'beforeinput'])
      root?.addEventListener(type, onType, { capture: true })
    for (const hand of ['wheel', 'touchmove'])
      window.addEventListener(hand, onHand, { capture: true, passive: true })
    for (const press of ['pointerdown', 'pointerup', 'pointercancel'])
      window.addEventListener(press, onPress, { capture: true })
    for (const move of moves)
      document.addEventListener(move, onMoved, { capture: true })
    return () => {
      ask.current = null
      cancelAnimationFrame(frame)
      cancelAnimationFrame(caretFrame)
      cancelAnimationFrame(lookFrame)
      document.removeEventListener('selectionchange', onSelection)
      for (const type of ['keydown', 'beforeinput'])
        root?.removeEventListener(type, onType, { capture: true })
      for (const hand of ['wheel', 'touchmove'])
        window.removeEventListener(hand, onHand, { capture: true })
      for (const press of ['pointerdown', 'pointerup', 'pointercancel'])
        window.removeEventListener(press, onPress, { capture: true })
      vv.removeEventListener('resize', schedule)
      vv.removeEventListener('scroll', schedule)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', schedule)
      root?.removeEventListener('focusin', onFocusIn)
      for (const move of moves)
        document.removeEventListener(move, onMoved, { capture: true })
      toolbar.style.transform = ''
      if (bar) bar.style.transform = ''
      root?.removeAttribute('data-keyboard')
      root?.removeAttribute('data-no-tools')
      root?.removeAttribute('data-unpinned')
    }
  }, [toolbarRef])
}

/**
 * Closes a menu open on the toolbar as Tab does: shut, with focus left
 * where it is (not moved to a button that is not drawn).
 */
function closeMenus(toolbar: HTMLElement) {
  for (const menu of toolbar.querySelectorAll('[role="menu"]'))
    menu.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
    )
}

/** A press on a tool leaves the focus in the text: what is typed next goes
 * there, and its first space presses nothing. */
const keepFocus = (event: { preventDefault: () => void }) =>
  event.preventDefault()

/** The writing tools, above the keyboard, with the word and minute count. */
export function WritingToolbar({
  editor,
  session,
  editable,
  focus,
  onFocus,
  onLink,
  onImage,
  imageBlocked,
}: {
  editor: Editor | null
  /** Counted a moment after typing pauses, never at every keystroke. */
  session: DraftSession
  editable: boolean
  focus: boolean
  onFocus: (on: boolean) => void
  onLink: () => void
  onImage: () => void
  /** Why a picture cannot be added now, if it cannot. */
  imageBlocked: string | null
}) {
  const toolbarRef = useRef<HTMLDivElement>(null)
  useBarsFit(toolbarRef, editor)
  const doc = useSettledDoc(session) ?? session.editorDoc
  const { words, minutes, limit } = useMemo(() => {
    // How close the draft is to a limit, and the count.
    const report = checkLimits('', doc, deploymentSources())
    return {
      words: wordCount(doc),
      minutes: estimateArticleReadingMinutes(doc),
      limit: report.closest.share >= SHOW_LIMIT_FROM ? report.closest : null,
    }
  }, [doc])

  return (
    <Dock className="qt-write__dock">
      <div
        ref={toolbarRef}
        className="qt-write__toolbar"
        role="toolbar"
        aria-label="Formatting"
      >
        <TextStyleMenu editor={editor} disabled={!editable} />
        <IconButton
          icon={AddImageIcon}
          label="Add an image"
          className="qt-write__tool"
          unavailable={imageBlocked ?? !editable}
          onMouseDown={keepFocus}
          onClick={onImage}
        />
        <IconButton
          icon={LinkIcon}
          label="Add a link"
          className="qt-write__tool"
          unavailable={!editable}
          onMouseDown={keepFocus}
          onClick={() => {
            // A press from the text: its sheet gives the focus back to the
            // text as it closes, not to the button.
            if (editor?.view.hasFocus()) forgetPress()
            onLink()
          }}
        />
        <button
          type="button"
          className="qt-write__chip"
          aria-pressed={focus}
          onMouseDown={keepFocus}
          onClick={() => onFocus(!focus)}
        >
          Focus
        </button>
        <span className="qt-write__count" aria-live="off">
          {limit ? (
            <span
              className="qt-write__limit"
              data-over={limit.share > 1 || undefined}
            >
              {Math.round(limit.share * 100)}% {LIMIT_WORDS[limit.name]}
            </span>
          ) : words > 0 ? (
            <>
              <span>
                {words.toLocaleString('en-GB')} {words === 1 ? 'word' : 'words'}
              </span>{' '}
              <span className="qt-write__minutes">· {minutes} min</span>
            </>
          ) : null}
        </span>
      </div>
    </Dock>
  )
}
