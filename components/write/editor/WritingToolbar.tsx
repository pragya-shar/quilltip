'use client'

import { useEffect, useMemo, useRef, type RefObject } from 'react'
import type { Editor } from '@tiptap/core'
import { IconButton } from '@/system/components/IconButton'
import { AddImageIcon, LinkIcon } from '@/system/icons'
import { Dock } from '@/shell/Dock'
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
  readViewport,
  toolbarFits,
  type BarsFit,
} from './viewportFit'

/** One line of the writer's text, in pixels. */
function textLine(root: Element | null): number {
  const text = root?.querySelector('.qt-write__body p') ?? root
  if (!text) return 0
  const style = getComputedStyle(text)
  const line = parseFloat(style.lineHeight)
  return Number.isFinite(line) ? line : 1.2 * parseFloat(style.fontSize)
}

/** How long after focus moves, or the keyboard comes up, the page follows
 * the caret into the band between the bars. */
const REVEAL_MS = 700

const LIMIT_WORDS: Record<LimitName, string> = {
  size: 'of the size an article can be',
  nodes: 'of the pieces an article can have',
  list: 'of the paragraphs or items one list can have',
  title: 'of the length a title can be',
  shape: 'of what an article can hold',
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
 * the text (a phone on its side), the toolbar is not drawn until it can.
 *
 * While the screen slides in, its transform holds the dock to the page's
 * box, not the screen: nothing is measured then, and the fit runs again
 * when an animation or transition of an ancestor of the dock ends.
 */
function useBarsFit(toolbarRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const toolbar = toolbarRef.current
    const vv = window.visualViewport
    const dock = toolbar?.parentElement
    if (!toolbar || !dock || !vv) return
    const root = toolbar.closest<HTMLElement>('.qt-write')
    const bar = root?.querySelector<HTMLElement>('.qt-write__top') ?? null
    let applied: BarsFit & { tools: boolean } = {
      shift: 0,
      lift: 0,
      keyboard: false,
      tools: true,
    }
    let frame = 0
    // Until when the page follows the caret: the browser's own scroll to a
    // field that takes focus, and the bars' new places, settle over a few
    // frames. A later scroll is the writer's, and is left alone.
    let revealUntil = 0
    const reveal = () => {
      if (!root || performance.now() > revealUntil) return
      if (!root.contains(document.activeElement)) return
      const box = focusBox()
      const by = box ? clearBandScroll(root, box) : null
      if (by) window.scrollBy({ top: by, behavior: 'instant' })
    }
    const apply = () => {
      frame = 0
      const reading = readViewport()
      if (!reading) return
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
      const tools =
        !fit.keyboard ||
        toolbarFits(reading.height, {
          bar: bar?.offsetHeight ?? 0,
          toolbar: toolbar.offsetHeight,
          line: textLine(root),
        })
      const next = { ...fit, lift: tools ? fit.lift : 0, tools }
      if (
        next.shift === applied.shift &&
        next.lift === applied.lift &&
        next.keyboard === applied.keyboard &&
        next.tools === applied.tools
      ) {
        if (next.keyboard) reveal()
        return
      }
      if (next.keyboard && !applied.keyboard)
        revealUntil = performance.now() + REVEAL_MS
      applied = next
      toolbar.style.transform = next.lift ? `translateY(${-next.lift}px)` : ''
      if (bar)
        bar.style.transform = next.shift ? `translateY(${next.shift}px)` : ''
      root?.toggleAttribute('data-keyboard', next.keyboard)
      root?.toggleAttribute('data-no-tools', !next.tools)
      if (next.keyboard) reveal()
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    // Focus moving to another field while the keyboard stays up.
    const onFocusIn = () => {
      revealUntil = performance.now() + REVEAL_MS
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
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    root?.addEventListener('focusin', onFocusIn)
    for (const move of moves)
      document.addEventListener(move, onMoved, { capture: true })
    return () => {
      cancelAnimationFrame(frame)
      vv.removeEventListener('resize', schedule)
      vv.removeEventListener('scroll', schedule)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      root?.removeEventListener('focusin', onFocusIn)
      for (const move of moves)
        document.removeEventListener(move, onMoved, { capture: true })
      toolbar.style.transform = ''
      if (bar) bar.style.transform = ''
      root?.removeAttribute('data-keyboard')
      root?.removeAttribute('data-no-tools')
    }
  }, [toolbarRef])
}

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
  useBarsFit(toolbarRef)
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
          onClick={onImage}
        />
        <IconButton
          icon={LinkIcon}
          label="Add a link"
          className="qt-write__tool"
          unavailable={!editable}
          onClick={onLink}
        />
        <button
          type="button"
          className="qt-write__chip"
          aria-pressed={focus}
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
