'use client'

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import { sheetStack } from '@/shell/sheetStack'
import { parseReadAnchor, readAnchor } from '@/lib/tiptap/readAnchors'
import { sentenceSpans } from '@/hooks/read/sentences'
import {
  anchorAt,
  blockText,
  lineBlockOf,
  linesStillRead,
  passagePlacement,
  rangeAt,
  sentenceAtLine,
  textBetween,
  textNodes,
} from '@/hooks/read/passageOffsets'
import {
  FINISHED_AT,
  markOpened,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'
import { READING_LINE } from '@/hooks/read/readingPosition'
import type { TippedLine } from '@/hooks/read/tippedLines'
import {
  usePassageSelection,
  type ChosenPassage,
} from '@/hooks/read/usePassageSelection'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { useResumedIntent } from '@/hooks/read/useResumedIntent'
import { takeLiveArrival } from './liveArrival'
import { paintPassages, type PaintedSpan } from './paintPassages'
import {
  READ_BODY_ID,
  READ_KEYS_ID,
  READ_MARGIN_ID,
  type IslandArticle,
} from './readModel'
import { intentWaitsFor, type IntentPassage } from './signInIntent'
import { takeReturnTop } from './returnLine'

type Tick = { top: number; height: number; kind: 'chosen' | 'place' }

/** The chosen line as the tip bar holds it: with its anchor, when it has one. */
export type ChosenLine = ChosenPassage & { anchor: string | null }

/** What the island asks of the engine. */
export type LineEngineApi = {
  clear(): void
  keepInView(span: PaintedSpan): void
}

/** The space kept between a line and the top of the tip bar. */
const ABOVE_BAR_PX = 8

const body = () => document.getElementById(READ_BODY_ID)

/**
 * Where an anchored block lands: its scroll margin plus the page's scroll
 * padding, the offset the browser itself uses for `#s-{p}-0` with no
 * script, so every landing is the same in every engine.
 */
function anchorTop(block: Element): number {
  const margin = parseFloat(getComputedStyle(block).scrollMarginTop) || 0
  const padding =
    parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  return margin + padding
}

/**
 * Keeps a line in view above the tip bar and its confirmation: a tip never
 * hides its line. The page moves only when the line would be covered (by
 * the bar as it is now, its rows included) or is above the top of the
 * screen; a line already clear stays where the reader's eye is.
 */
function keepInView(span: PaintedSpan) {
  const root = body()
  if (!root) return
  const rect = rangeAt(
    root,
    span.startOffset,
    span.endOffset
  ).getBoundingClientRect()
  if (!rect.height) return
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  const bar = document.querySelector('.qt-read__dock')?.getBoundingClientRect()
  const bottom =
    (bar && bar.height
      ? Math.min(bar.top, window.innerHeight)
      : window.innerHeight) - ABOVE_BAR_PX
  const top =
    parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  const delta =
    rect.bottom > bottom
      ? rect.bottom - bottom
      : rect.top < top
        ? rect.top - top
        : 0
  if (delta)
    window.scrollBy({ top: delta, behavior: reduce ? 'instant' : 'smooth' })
}

let stopFollowing: (() => void) | null = null

/** Keys that scroll the page: the reader taking the page over. */
const SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
])

/**
 * After the bar has drawn the rows a choice adds: two frames later, and
 * again on every change of the bar's height (on a busy page its rows can
 * arrive later than those two frames), until the reader scrolls, another
 * line is placed, or the line is let go.
 */
function keepInViewSoon(span: PaintedSpan) {
  stopFollowing?.()
  requestAnimationFrame(() => requestAnimationFrame(() => keepInView(span)))
  const dock = document.querySelector('.qt-read__dock')
  if (!dock) return
  let height = dock.getBoundingClientRect().height
  const watch = new ResizeObserver(() => {
    const now = dock.getBoundingClientRect().height
    if (now === height) return
    height = now
    keepInView(span)
  })
  watch.observe(dock)
  const moves = new AbortController()
  const stop = () => {
    watch.disconnect()
    moves.abort()
    if (stopFollowing === stop) stopFollowing = null
  }
  const passive = { passive: true, signal: moves.signal }
  window.addEventListener('wheel', stop, passive)
  window.addEventListener('touchmove', stop, passive)
  window.addEventListener(
    'keydown',
    (event) => {
      if (SCROLL_KEYS.has(event.key)) stop()
    },
    { signal: moves.signal }
  )
  stopFollowing = stop
}

/** Set once a returning line was placed: no landing moves it after. */
let placedOnReturn = false
/** The reader's own input since the engine mounted: a wheel, a touch, a
 * key or a press. A returning line is then not placed over their reading. */
let readerMoved = false

/**
 * Puts a line back at `top` on the screen (two frames on, once the mark is
 * drawn), then keeps it clear of the bar. Landings on `#s-{p}-{k}` stop
 * after this: the line the reader returns to wins.
 */
function placeAtSoon(span: PaintedSpan, top: number) {
  // The reader has moved since the page loaded: the line is chosen again,
  // and the page stays where they put it.
  if (readerMoved) return
  placedOnReturn = true
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const root = body()
      if (!root) return
      const rect = rangeAt(
        root,
        span.startOffset,
        span.endOffset
      ).getBoundingClientRect()
      if (rect.height)
        window.scrollBy({ top: rect.top - top, behavior: 'instant' })
      keepInViewSoon(span)
    })
  )
}

/** The block at the reading line, for the place tick. */
function blockAtReadingLine(root: HTMLElement): HTMLElement | null {
  const line = window.innerHeight * READING_LINE
  for (const node of textNodes(root)) {
    const block = lineBlockOf(root, node)
    if (!block) continue
    const rect = block.getBoundingClientRect()
    if (rect.bottom >= line) return block
  }
  return null
}

/**
 * The reading view's lines, loaded after the page is interactive (it is a
 * lazy boundary: nothing here is needed before a first interaction, and
 * the server text never waits for it): choosing a line by tap, selection
 * or keyboard, its mark and margin tick, landing on `#s-{p}-{k}` and
 * `?highlight=`, the reader's place, the intents resumed after sign-in and
 * the arrival after a first publish. It renders only the tick and a live
 * region; the island owns the tip bar and the kept lines.
 */
export function LineEngine({
  article,
  locked,
  kept,
  keptOnServer,
  tippedHere,
  tippedBefore,
  onPassage,
  onKeep,
  onResumeCeiling,
  onArrival,
  api,
}: {
  article: IslandArticle
  /** A tip holds the chosen line: it can be neither changed nor let go. */
  locked: boolean
  /** Kept lines with their text: painted only where the text still reads it. */
  kept: (PaintedSpan & { text: string })[]
  /** Kept lines from the server, for `?highlight=`. */
  keptOnServer: (PaintedSpan & { id: string; text: string })[] | undefined
  tippedHere: PaintedSpan[]
  tippedBefore: TippedLine[]
  onPassage: (line: ChosenLine | null) => void
  /** A keep resumed after sign-in, for its line. */
  onKeep: (line: ChosenLine) => void
  onResumeCeiling: (cents: number) => void
  onArrival: (armed: boolean) => void
  api: Ref<LineEngineApi>
}) {
  const [tick, setTick] = useState<Tick | null>(null)
  const [margin, setMargin] = useState<HTMLElement | null>(null)
  const [selecting, setSelecting] = useState(false)

  const onChoose = useCallback((chosen: ChosenPassage) => {
    // A line chosen again on return, for a reader who has moved since the
    // page loaded: the page stays where they put it.
    if (chosen.via === 'intent' && readerMoved) return
    // A tap leaves the page where it is; a line under the bar comes up.
    keepInViewSoon(chosen)
  }, [])
  const { passage, cursor, clear, choose } = usePassageSelection(body, {
    onChoose,
    enabled: !locked,
  })
  // A line let go is no longer kept above the bar.
  useEffect(() => {
    if (!passage) stopFollowing?.()
  }, [passage])
  useEffect(() => () => stopFollowing?.(), [])
  useImperativeHandle(api, () => ({ clear, keepInView: keepInViewSoon }), [
    clear,
  ])

  // The island holds the chosen line for the tip bar, with its anchor.
  const lineOf = useCallback((chosen: ChosenPassage): ChosenLine => {
    const root = body()
    return {
      ...chosen,
      anchor: root ? anchorAt(root, chosen.startOffset) : null,
    }
  }, [])
  useEffect(() => {
    onPassage(passage ? lineOf(passage) : null)
  }, [passage, onPassage, lineOf])

  // Today's opening skips what this browser opened (`qt_opened`).
  useEffect(() => markOpened(article.id), [article.id])

  // `?live=1` and the publish token are read once and cleared, for every
  // visitor; the arrival runs only for the author (see liveArrival.ts).
  useEffect(() => {
    onArrival(takeLiveArrival(article.id))
  }, [article.id, onArrival])

  // `#s-{p}-{k}`: only `s-{p}-0` is an id in the server HTML, so the
  // browser lands on `#s-{p}-0` by itself, with no script. Here a later
  // sentence k is brought to the same offset (with no script, `#s-{p}-{k}`
  // for k above 0 opens at the top), and p again if the text arrived after
  // the browser looked. Nothing is chosen. Links that must work with no
  // script (Read more) use `#s-{p}-0`.
  useEffect(() => {
    placedOnReturn = false
    const goToSentence = () => {
      if (placedOnReturn) return
      const anchor = parseReadAnchor(location.hash)
      const root = body()
      if (!anchor || !root) return
      const block = document.getElementById(readAnchor(anchor.paragraph))
      if (!block || !root.contains(block)) return
      // The paragraph's top, or its sentence's, lands at one offset.
      let top = block.getBoundingClientRect().top
      if (anchor.sentence > 0) {
        const { start, text, gaps } = blockText(root, block)
        const span = sentenceSpans(text, gaps)[anchor.sentence]
        if (!span) return
        top = rangeAt(
          root,
          start + span.start,
          start + span.end
        ).getBoundingClientRect().top
      }
      window.scrollBy({ top: top - anchorTop(block), behavior: 'instant' })
    }
    goToSentence()
    window.addEventListener('hashchange', goToSentence)
    // The fonts can reflow the text after the browser looked: land again
    // once they are in, unless the reader has moved by then.
    let moved = false
    const onMove = () => {
      moved = true
    }
    const MOVES = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
    for (const type of MOVES)
      window.addEventListener(type, onMove, { once: true, passive: true })
    let live = true
    void document.fonts?.ready.then(() => {
      if (live && !moved) goToSentence()
    })
    // The pushed header changes the scroll padding as it shows or hides
    // (`--qt-pushed-header-h` on <html>), often just after the browser
    // landed: land again at the padding as it is now, unless the reader has
    // moved. A landing moves up only while the header shows and down only
    // while it is hidden, so it never changes the header in turn.
    const html = document.documentElement
    let padding = getComputedStyle(html).scrollPaddingTop
    const onPadding = new MutationObserver(() => {
      const now = getComputedStyle(html).scrollPaddingTop
      if (now === padding) return
      padding = now
      if (moved) onPadding.disconnect()
      else goToSentence()
    })
    onPadding.observe(html, { attributes: true, attributeFilter: ['style'] })
    return () => {
      live = false
      onPadding.disconnect()
      window.removeEventListener('hashchange', goToSentence)
      for (const type of MOVES) window.removeEventListener(type, onMove)
    }
  }, [])

  // The margin layer is server HTML beside the body.
  useEffect(() => setMargin(document.getElementById(READ_MARGIN_ID)), [])

  // The reader's own input, from now on (see `placeAtSoon`).
  useEffect(() => {
    readerMoved = false
    const moved = () => {
      readerMoved = true
    }
    const kinds = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
    for (const kind of kinds)
      window.addEventListener(kind, moved, { once: true, passive: true })
    return () => {
      for (const kind of kinds) window.removeEventListener(kind, moved)
    }
  }, [])

  // The keys work from here on: their instructions show, and the body
  // names them as its description.
  useEffect(() => {
    const root = body()
    const keys = document.getElementById(READ_KEYS_ID)
    if (!root || !keys) return
    keys.hidden = false
    root.setAttribute('aria-describedby', READ_KEYS_ID)
    return () => {
      keys.hidden = true
      root.removeAttribute('aria-describedby')
    }
  }, [])

  // Earlier tips are marked only where the text still reads as tipped.
  const tipped = useMemo(() => {
    const root = tippedBefore.length ? body() : null
    const before = root ? linesStillRead(root, tippedBefore) : []
    const all = [...before, ...tippedHere]
    return all.filter(
      (span, index) =>
        all.findIndex(
          (other) =>
            other.startOffset === span.startOffset &&
            other.endOffset === span.endOffset
        ) === index
    )
  }, [tippedBefore, tippedHere])

  // Kept lines are marked only where the text still reads as kept.
  const keptNow = useMemo(() => {
    const root = kept.length ? body() : null
    return root ? linesStillRead(root, kept) : []
  }, [kept])

  // Paint the chosen and tipped lines; place the chosen line's tick.
  useEffect(() => {
    const root = body()
    if (!root) return
    const cleanup = paintPassages(root, {
      chosen: passage,
      kept: keptNow,
      tipped,
      cursor,
    })
    const place = () => {
      const frame = document.getElementById(READ_MARGIN_ID)
      if (!passage || !frame) return
      const at = passagePlacement(
        rangeAt(root, passage.startOffset, passage.endOffset),
        frame
      )
      setTick(at ? { ...at, kind: 'chosen' } : null)
    }
    if (passage) place()
    else setTick((current) => (current?.kind === 'chosen' ? null : current))
    const resize = new ResizeObserver(place)
    resize.observe(root)
    return () => {
      resize.disconnect()
      cleanup()
    }
  }, [passage, keptNow, tipped, cursor, selecting])

  // A native selection that settles leaves the marks to the highlights;
  // once it collapses, the marks are drawn again in the text.
  useEffect(() => {
    const onChange = () => {
      const selection = window.getSelection()
      const root = body()
      setSelecting(
        Boolean(
          selection &&
          !selection.isCollapsed &&
          root?.contains(selection.anchorNode)
        )
      )
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [])

  // The keyboard cursor stays in view, and is read once by its words.
  useEffect(() => {
    if (cursor) keepInView(cursor)
  }, [cursor])

  // Escape lets the chosen line go, from anywhere on the page, unless a
  // sheet or menu is open (it closes first), or a tip holds the line (the
  // press captured it; the mark and the receipt use it).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !passage) return
      if (locked) return
      if (sheetStack.get().some((entry) => entry.open)) return
      if ((event.target as Element | null)?.closest('dialog, [role="menu"]'))
        return
      clear()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [passage, clear, locked])

  // Back at the reader's place: a quiet tick beside that paragraph, and
  // nothing chosen.
  const onRestored = useCallback(() => {
    const root = body()
    const frame = document.getElementById(READ_MARGIN_ID)
    if (!root || !frame) return
    const block = blockAtReadingLine(root)
    if (!block) return
    const rect = block.getBoundingClientRect()
    const origin = frame.getBoundingClientRect()
    setTick((current) =>
      current?.kind === 'chosen'
        ? current
        : { top: rect.top - origin.top, height: rect.height, kind: 'place' }
    )
  }, [])
  // Today's "Your place" reads this: the sentence, the share read, and
  // whether the reader reached the end.
  const onSave = useCallback(
    (position: { ratio: number }) => {
      const root = body()
      const line = root
        ? sentenceAtLine(root, window.innerHeight * READING_LINE)
        : null
      savePlace({
        articleId: article.id,
        href: article.href,
        title: article.title,
        sentence: line?.text ?? '',
        ...(line ? { at: line.startOffset } : {}),
        percent: position.ratio,
        updatedAt: Date.now(),
        finished: position.ratio >= FINISHED_AT,
      })
    },
    [article.href, article.id, article.title]
  )
  // Back to the saved sentence, not a share of the scroll: the same line
  // whatever the width, the font or the images above it.
  const savedSentence = useCallback(() => {
    const root = body()
    const at = readPlaces().find((p) => p.articleId === article.id)?.at
    if (!root || at === undefined) return null
    const range = rangeAt(root, at, at + 1)
    return root.contains(range.startContainer) ? range : null
  }, [article.id])
  useReadingPosition(article.id, {
    body,
    onRestored,
    onSave,
    sentence: savedSentence,
    // Back from sign-in or a set-up, the line comes back; the place does not.
    held: () => intentWaitsFor(location.pathname),
  })

  // `?highlight=<id>` (a kept line, from the Shelf): land on that line,
  // with a quiet tick and nothing chosen.
  const aimed = useRef(false)
  useEffect(() => {
    if (aimed.current || !keptOnServer) return
    const id = new URLSearchParams(location.search).get('highlight')
    const line = id ? keptOnServer.find((k) => k.id === id) : undefined
    if (!line) return
    aimed.current = true
    const root = body()
    const frame = document.getElementById(READ_MARGIN_ID)
    if (!root || !frame) return
    // Only where the article still reads the kept text: else, the page
    // stays where it opened.
    if (textBetween(root, line.startOffset, line.endOffset) !== line.text)
      return
    const range = rangeAt(root, line.startOffset, line.endOffset)
    const rect = range.getBoundingClientRect()
    window.scrollBy({
      top: rect.top - window.innerHeight * READING_LINE,
      behavior: 'instant',
    })
    const at = passagePlacement(range, frame)
    if (at) setTick({ ...at, kind: 'place' })
  }, [keptOnServer])

  // After sign-in, on this page, once (the sign-in contract's resume): the
  // line the reader had chosen is chosen again, only where the text still
  // reads the same. A tip's amount is set within its ceiling (the tip bar);
  // nothing is sent. A keep is kept, since keeping is not money.
  const resumedTip = useResumedIntent('tip')
  const resumedKeep = useResumedIntent('keep')
  // While a tip is taken or sending the line it captured stays: a resumed
  // intent waits until the bar lets lines change.
  const lockedNow = useRef(locked)
  lockedNow.current = locked
  const chooseLine = useCallback(
    (line: IntentPassage): ChosenPassage | null => {
      const root = body()
      if (!root || lockedNow.current) return null
      if (textBetween(root, line.startOffset, line.endOffset) !== line.text)
        return null
      const chosen: ChosenPassage = {
        text: line.text,
        startOffset: line.startOffset,
        endOffset: line.endOffset,
        startContainerPath: `text.${line.startOffset}`,
        endContainerPath: `text.${line.endOffset}`,
        via: 'intent',
      }
      choose(chosen)
      // Back from sign-in or a set-up: at the place on the screen the
      // reader left it, else just clear of the bar.
      const top = takeReturnTop(location.pathname)
      if (top !== null) placeAtSoon(chosen, top)
      else if (!readerMoved) keepInViewSoon(chosen)
      return chosen
    },
    [choose]
  )
  // Each resumed intent once, once lines may change.
  const tipResumed = useRef<unknown>(null)
  useEffect(() => {
    if (!resumedTip || resumedTip.articleId !== article.id) return
    if (locked || tipResumed.current === resumedTip) return
    tipResumed.current = resumedTip
    if (resumedTip.passage) chooseLine(resumedTip.passage)
    onResumeCeiling(resumedTip.amount.cents)
  }, [resumedTip, article.id, chooseLine, onResumeCeiling, locked])
  const keepResumed = useRef<unknown>(null)
  useEffect(() => {
    if (!resumedKeep || resumedKeep.articleId !== article.id) return
    if (locked || keepResumed.current === resumedKeep) return
    keepResumed.current = resumedKeep
    const chosen = chooseLine(resumedKeep.passage)
    if (chosen) onKeep(lineOf(chosen))
    // Once per resumed intent, once lines may change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumedKeep, article.id, chooseLine, locked])

  return (
    <>
      {margin && tick
        ? createPortal(
            <span
              key={`${tick.kind}:${tick.top}`}
              className="qt-read__tick"
              data-kind={tick.kind}
              style={{ top: tick.top, height: tick.height }}
            />,
            margin
          )
        : null}
      <p className="qt-visually-hidden" aria-live="polite">
        {cursor ? cursor.text : ''}
      </p>
    </>
  )
}
