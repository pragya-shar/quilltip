'use client'

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import { sheetStack } from '@/shell/sheetStack'
import { parseReadAnchor, readAnchor } from '@/lib/tiptap/readAnchors'
import { atTop } from '@/hooks/read/atTop'
import { sentenceSpans } from '@/hooks/read/sentences'
import { normalizePassageText } from '@/lib/passages/sentences'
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
  OPENED_COOKIE,
  cookieIds,
  markOpened,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'
import { READING_LINE, positionIn } from '@/hooks/read/readingPosition'
import type { TippedLine } from '@/hooks/read/tippedLines'
import {
  nativeRange,
  usePassageSelection,
  type ChosenPassage,
  type SelectionActivation,
} from '@/hooks/read/usePassageSelection'
import { SCROLL_KEYS } from '@/hooks/read/readerScroll'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import type { ReadingPosition } from '@/lib/articles/readingProgress'
import {
  useResumedIntent,
  useResumedIntentWithAccount,
} from '@/hooks/read/useResumedIntent'
import {
  loadedAgain,
  noteReturnedBack,
  noteVisit,
  visit,
} from '@/hooks/read/visit'
import { takeLiveArrival } from './liveArrival'
import { holdBandIn, loadMotion, type BandHold } from './bandHold'
import {
  paintNativePassage,
  paintPassages,
  type PaintedSpan,
} from './paintPassages'
import { READ_BODY_ID, READ_KEYS_ID, READ_MARGIN_ID } from './readIds'
import type { IslandArticle } from './readModel'
import { intentWaitsFor, type IntentPassage } from './signInIntent'
import { takeReturnTop } from './returnLine'
import {
  landedAt,
  landHere,
  leftAtTop,
  markLanded,
  markPut,
  markReader,
  movedFromPut,
  placeOfVisit,
  staysPut,
} from './landedBefore'
import { readerMoved, readerReadOn } from './readingInput'
import { SHARED_LINE_ATTR } from '@/lib/share/sharedLinePlace'
import { takeHeaderRoom } from '@/shell/headerRoom'

type Tick = { top: number; height: number; kind: 'chosen' | 'place' }

/** A shared line's page's line, in the article's canonical offsets. */
export type SharedLine = {
  startOffset: number
  endOffset: number
  text: string
}

/** The chosen line as the tip bar holds it: with its anchor, when it has one. */
export type ChosenLine = ChosenPassage & { anchor: string | null }

/** What the island asks of the engine. */
export type LineEngineApi = {
  clear(): void
  selectionMatches(
    line: ChosenLine | null,
    activation: SelectionActivation
  ): boolean
  keepInView(span: PaintedSpan): void
  /**
   * Holds the band under a drawn line while a tip is on its way
   * (`bandHold.ts`): one handle from the first hold to Sent, `flood()` on
   * acceptance, `release()` otherwise. Null when the line has no mark
   * drawn: the caller works as without a band. `ms`: the expected wait.
   */
  holdBand(span: PaintedSpan, options?: { ms?: number }): BandHold | null
}

/** The space kept between a line and the tip bar, or the header. */
const BESIDE_PX = 8

const body = () => document.getElementById(READ_BODY_ID)

/**
 * Where an anchored block lands: its scroll margin plus the page's scroll
 * padding, the offset the browser itself uses for `#s-{p}-0` with no
 * script, so every landing is the same in every engine.
 */
function anchorTop(block: Element): number {
  const margin = parseFloat(getComputedStyle(block).scrollMarginTop) || 0
  return margin + scrollPadding()
}

const scrollPadding = () =>
  parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0

/** Where the text is seen now: under the header while that shows, over the
 * tip bar. */
function textRoom() {
  const header = document.querySelector('.qt-pushed__header:not([data-hidden])')
  const bar = document.querySelector('.qt-read__dock')?.getBoundingClientRect()
  return {
    top: Math.max(0, header?.getBoundingClientRect().bottom ?? 0),
    bottom: Math.min(
      window.innerHeight,
      bar?.height ? bar.top : window.innerHeight
    ),
  }
}

/** With no header above: at the page's scroll padding, or as much nearer to
 * the top of the screen as the whole line needs. */
function topAlone(tall: number, bottom: number): number {
  const padding = scrollPadding()
  return tall <= bottom ? Math.min(padding, bottom - tall) : padding
}

/**
 * Where a line `tall` px high may begin, over `bottom`: below the page's
 * scroll padding, and never above the foot of the header while that shows.
 * (WebKit can keep the padding it worked out for the usual text size when
 * the text is larger, and the header would cover the line's first row.) A
 * line with no room there begins close under the header; with none there
 * either, the header leaves, where that makes the room.
 */
function clearTop(tall: number, bottom: number): number {
  const header = document.querySelector('.qt-pushed__header:not([data-hidden])')
  if (!header) return topAlone(tall, bottom)
  const box = header.getBoundingClientRect()
  const close = box.bottom + BESIDE_PX
  const top = Math.max(scrollPadding(), close)
  if (tall <= bottom - top) return top
  if (tall <= bottom - close) return close
  return tall <= bottom - box.bottom + box.height && takeHeaderRoom()
    ? topAlone(tall, bottom)
    : top
}

/**
 * Keeps a line in view above the tip bar and its confirmation: a tip never
 * hides its line. The page moves only when the line would be covered (by
 * the bar as it is now, its rows included) or is above the top of the
 * screen; a line already clear stays where the reader's eye is. A line
 * too tall for the room is kept by its start. A bar in the
 * page's flow (large text) covers no line: with it on screen the reader is at
 * the bar, and the page stays there. The page moves to a place, not by a
 * distance: a second call before the first move has run (the bar's rows
 * arriving in the same frame) names the same place and is the same move,
 * where a distance would be added to the move under way (WebKit); a call
 * for another place takes the move there. A smooth move is asked once, and
 * checked once (`checkMove`). `now`: the move is instant.
 */
export function keepInView(span: PaintedSpan, now = false) {
  const root = body()
  if (!root) return
  const rect = rangeAt(
    root,
    span.startOffset,
    span.endOffset
  ).getBoundingClientRect()
  if (!rect.height) return
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  const dock = document.querySelector('.qt-read__dock')
  const bar = dock?.getBoundingClientRect()
  if (
    bar &&
    dock!.hasAttribute('data-in-flow') &&
    bar.top < window.innerHeight &&
    bar.bottom > 0
  )
    return
  // The receipt stands on the bar's foot and may still be rising: its own
  // height, not where it is drawn now.
  const receipt = document.querySelector<HTMLElement>('.qt-receipt')
  const bottom =
    (bar && bar.height
      ? Math.min(
          receipt ? bar.bottom - receipt.offsetHeight : bar.top,
          window.innerHeight
        )
      : window.innerHeight) - BESIDE_PX
  const top = clearTop(rect.height, bottom)
  // A line taller than the room between the header and the bar (a long
  // sentence on a short view) cannot all be seen: its start goes under the
  // header's room, so the reader sees where it begins and reads on.
  const delta =
    rect.height > bottom - top
      ? rect.top - top
      : rect.bottom > bottom
        ? rect.bottom - bottom
        : rect.top < top
          ? rect.top - top
          : 0
  // Over a capped bar (large text, page zoom) the move is short and
  // instant: a focus that comes into the bar as a smooth move starts can
  // make WebKit drop that move, and the line would stay under the bar. A
  // bar capped after a smooth move was asked changes its height, and the
  // call that follows (keepInViewSoon) asks the place again, instant.
  const instant = now || reduce || !!dock?.hasAttribute('data-capped')
  if (!delta) return
  const from = window.scrollY
  const to = from + delta
  markPut(to)
  if (instant) {
    dropCheck()
    window.scrollTo({ top: to, behavior: 'instant' })
    return
  }
  // The same place asked again before the page has begun to move is the
  // move already asked. WebKit can lose a smooth move asked twice before
  // its first step: the page does not move, and the line stays under the
  // bar.
  if (asked && Math.abs(asked.to - to) < 1 && Math.abs(asked.from - from) < 1)
    return
  window.scrollTo({ top: to, behavior: 'smooth' })
  checkMove(span, from, to)
}

/** The smooth move last asked, until its check. */
let asked: {
  span: PaintedSpan
  from: number
  to: number
  timer: ReturnType<typeof setTimeout>
  off: AbortController
} | null = null

/** Longer than a short smooth move takes to begin, in every engine. */
const CHECK_MS = 300

function dropCheck() {
  if (!asked) return
  clearTimeout(asked.timer)
  asked.off.abort()
  asked = null
}

/** A line let go is not checked: its move is no longer wanted. */
function dropCheckFor(span: PaintedSpan) {
  if (asked?.span === span) dropCheck()
}

/**
 * Once, a little after a smooth move was asked: a page that has not moved
 * from where it was lost that move (WebKit, rarely), and the line comes at
 * once. A page that moved, or that the reader took over (a wheel, a touch
 * that moves, a key that scrolls), is left where it is.
 */
function checkMove(span: PaintedSpan, from: number, to: number) {
  dropCheck()
  const off = new AbortController()
  const timer = setTimeout(() => {
    dropCheck()
    if (Math.abs(window.scrollY - from) < 1) keepInView(span, true)
  }, CHECK_MS)
  const passive = { passive: true, signal: off.signal }
  window.addEventListener('wheel', dropCheck, passive)
  window.addEventListener('touchmove', dropCheck, passive)
  // A key the page took for itself (the line cursor's arrows) scrolls
  // nothing: the cursor's next line is asked through here, as one move.
  window.addEventListener(
    'keydown',
    (event) => {
      if (SCROLL_KEYS.has(event.key) && !event.defaultPrevented) dropCheck()
    },
    { signal: off.signal }
  )
  asked = { span, from, to, timer, off }
}

let stopFollowing: (() => void) | null = null

/**
 * After the bar has drawn the rows a choice adds: two frames later, and
 * again on every change of the bar's height (on a busy page its rows can
 * arrive later than those two frames), until the reader scrolls, another
 * line is placed, or the line is let go.
 */
function keepInViewSoon(span: PaintedSpan) {
  stopFollowing?.()
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => keepInView(span))
  })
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
    dropCheckFor(span)
    cancelAnimationFrame(frame)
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

/**
 * The shared line's mark from the server HTML (`markSharedLine`), let go
 * once the engine has drawn its own mark over the same text (or chose
 * nothing): its text stays where it is, so no offset moves.
 */
function adoptSharedLine(root: HTMLElement) {
  for (const mark of root.querySelectorAll(`mark[${SHARED_LINE_ATTR}]`)) {
    const parent = mark.parentNode
    if (!parent) continue
    mark.replaceWith(...mark.childNodes)
    parent.normalize()
  }
}

/** Set once a returning line was placed: no landing moves it after. */
let placedOnReturn = false

const CHOSEN_MARK = 'mark.qt-mark[data-state="chosen"]'
/**
 * Brings the returning line back to `top`, its place on the screen as the
 * reader left. The reading font can arrive just after that, and the text
 * above then breaks into other lines: the line comes back once more, while
 * it is `still` the chosen line and the reader has not read on from there.
 */
export function bringBack(
  root: HTMLElement,
  line: PaintedSpan,
  top: number,
  still: () => boolean
) {
  const place = (mark: Element) => {
    window.scrollBy({
      top: mark.getBoundingClientRect().top - top,
      behavior: 'instant',
    })
    markPut()
  }
  const textAbove = (mark: Element) =>
    mark.getBoundingClientRect().top - root.getBoundingClientRect().top
  const mark = root.querySelector(CHOSEN_MARK)
  if (!mark) return
  place(mark)
  const put = window.scrollY
  const before = textAbove(mark)
  void document.fonts?.ready.then(() => {
    if (!root.isConnected || readerReadOn(root, put) || !still()) return
    const now = root.querySelector(CHOSEN_MARK)
    if (!now || Math.abs(textAbove(now) - before) < 1) return
    place(now)
    keepInViewSoon(line)
  })
}

/** How far below the reading line the sentence at `at` begins, in whole px: 0
 * while it is on the line. */
function gapAbove(root: HTMLElement, at: number): number {
  const { top } = rangeAt(root, at, at + 1).getBoundingClientRect()
  return Math.max(0, Math.round(top - window.innerHeight * READING_LINE))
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
  landing,
  api,
}: {
  article: IslandArticle
  /** A tip holds the chosen line: it can be neither changed nor let go. */
  locked: boolean
  /** Kept lines with their text: painted only where the text still reads it. */
  kept: (PaintedSpan & { text: string })[]
  /** Kept lines from the server, for `?highlight=`. */
  keptOnServer: (PaintedSpan & { id: string; text: string })[] | undefined
  tippedHere: TippedLine[]
  tippedBefore: TippedLine[]
  onPassage: (line: ChosenLine | null) => void
  /** A keep resumed after sign-in, for its line and the account that signed in. */
  onKeep: (line: ChosenLine, forAccount: string) => void
  onResumeCeiling: (cents: number) => void
  onArrival: (armed: boolean) => void
  /**
   * A shared line's page: this line is chosen once, where the text still
   * reads it, and kept at the reading line unless the reader has moved;
   * the server's mark of it (`markSharedLine`) is adopted. Null opens at
   * the top with nothing chosen. Either way the reader's saved place is not
   * restored.
   */
  landing?: SharedLine | null
  api: Ref<LineEngineApi>
}) {
  const [tick, setTick] = useState<Tick | null>(null)
  const [margin, setMargin] = useState<HTMLElement | null>(null)
  const [selecting, setSelecting] = useState(false)
  const unpaint = useRef<(() => void) | null>(null)
  useEffect(() => () => unpaint.current?.(), [])

  // `top`: its place on the screen; null keeps it clear of the bar; `stay`
  // moves nothing.
  const returning = useRef<{
    passage: ChosenPassage
    top: number | null | 'stay'
  } | null>(null)
  const onChoose = useCallback((chosen: ChosenPassage) => {
    // A returning line is placed once its mark has been drawn.
    if (chosen.via === 'intent') return
    // Native handles and the system callout stay where the reader placed
    // them. The dock can change as the reader adjusts the selection.
    if (chosen.via === 'selection') {
      stopFollowing?.()
      return
    }
    // A tap leaves the page where it is; a line under the bar comes up.
    keepInViewSoon(chosen)
  }, [])
  const { passage, cursor, clear, choose, selectionMatches } =
    usePassageSelection(body, { onChoose, enabled: !locked, room: textRoom })
  const passageNow = useRef(passage)
  passageNow.current = passage
  // A line let go is no longer kept above the bar.
  useEffect(() => {
    if (!passage) stopFollowing?.()
  }, [passage])
  // A chosen line may be tipped next: the band's motion loads now, so it
  // is there by the press.
  useEffect(() => {
    if (passage) void loadMotion().catch(() => {})
  }, [passage])
  useEffect(() => () => stopFollowing?.(), [])
  useImperativeHandle(
    api,
    () => ({
      clear,
      selectionMatches,
      keepInView(span) {
        const root = body()
        if (!root) return
        if (
          'text' in span &&
          textBetween(root, span.startOffset, span.endOffset) !== span.text
        )
          return
        keepInViewSoon(span)
      },
      holdBand: (span, options) => {
        const root = body()
        return root ? holdBandIn(root, span, options) : null
      },
    }),
    [clear, selectionMatches]
  )

  // The island holds the chosen line for the tip bar, with its anchor.
  const lineOf = useCallback((chosen: ChosenPassage): ChosenLine => {
    const root = body()
    return {
      ...chosen,
      anchor: root ? anchorAt(root, chosen.startOffset) : null,
    }
  }, [])
  // In the draw itself: the bar cancels a press while its line is not the
  // chosen one (`selectionMatches`). Told in a later task, a press soon after
  // the tap or key that chose the line came in between and did nothing.
  useLayoutEffect(() => {
    onPassage(passage ? lineOf(passage) : null)
  }, [passage, onPassage, lineOf])

  // This visit has its name before a sheet opens over the page: the sheet's
  // entry takes it along. Today's opening skips what this browser opened
  // (`qt_opened`): a page from before a clear or a sign-out that loads again
  // is no new opening (`back`), until the reader reads on (`onSave`).
  // Returning load whose entry kept no visit (a sign-out reload before
  // hydration, or a `#hash` / skip-link entry with `history.state === null`
  // where `noteVisit` returns early): `waitingOpen` holds `markOpened` until
  // the first save, and `waitingMove` / `kept.back` holds writes for a gesture.
  const waitingOpen = useRef(false)
  const waitingMove = useRef(false)
  const openChecked = useRef<string | null>(null)
  useEffect(() => {
    if (openChecked.current === article.id) {
      noteReturnedBack(waitingMove.current ? article.id : null)
      return () => noteReturnedBack(null)
    }
    openChecked.current = article.id
    // Another tab may have erased both cookies but had no room to
    // advance either counter. A returning visit can refresh an existing
    // id, never put a missing one back just because the page reloaded.
    const again = loadedAgain()
    const prior = visit()
    let back = prior?.back
    if ((prior || again) && !back) {
      try {
        if (!cookieIds(document.cookie, OPENED_COOKIE).includes(article.id))
          back = true
      } catch {
        // No way to tell whether the id survived. Wait for the reader.
        back = true
      }
    }
    noteVisit(back ? { back } : {})
    const deferred = Boolean(back || visit()?.back)
    const needsGesture = !prior && Boolean(again || visit()?.back)
    waitingOpen.current = deferred
    waitingMove.current = needsGesture
    noteReturnedBack(needsGesture ? article.id : null)
    if (!deferred) markOpened(article.id)
    return () => noteReturnedBack(null)
  }, [article.id])

  // `?live=1` and the publish token are read once and cleared, for every
  // visitor; the arrival runs only for the author (see liveArrival.ts).
  const arrivalChecked = useRef<string | null>(null)
  useEffect(() => {
    // Replaying this effect would consume the token twice and hide the card.
    if (arrivalChecked.current === article.id) return
    arrivalChecked.current = article.id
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
    const goToSentence = (from?: number) => {
      if (placedOnReturn) return
      const root = body()
      // `#w-…`: words the writer was tipped for, with code of its own.
      if (root && location.hash.startsWith('#w-'))
        void import('./landWords').then(
          (words) => words.landOnWords(root, from),
          () => {}
        )
      const anchor = parseReadAnchor(location.hash)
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
      landHere()
    }
    // Back on an entry that landed before, the reader stays where they were;
    // that goes for Back and Forward inside the page too.
    const onHash = () => {
      if (landedAt() === null) goToSentence(window.scrollY)
    }
    let moved = staysPut()
    if (!moved) goToSentence()
    // The reader had gone up to the title. As a reload ends, Safari can go to
    // the address's paragraph by itself and leave the page there.
    const toTitle = () => {
      if (leftAtTop() && !readerMoved(body()) && !atTop())
        window.scrollTo({ top: 0, behavior: 'instant' })
    }
    toTitle()
    window.addEventListener('load', toTitle)
    window.addEventListener('hashchange', onHash)
    // The fonts can reflow the text after the browser looked: land again
    // once they are in, unless the reader has moved by then.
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
      window.removeEventListener('load', toTitle)
      window.removeEventListener('hashchange', onHash)
      for (const type of MOVES) window.removeEventListener(type, onMove)
    }
  }, [article.id])

  // The margin layer is server HTML beside the body.
  useEffect(() => setMargin(document.getElementById(READ_MARGIN_ID)), [])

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

  // A wallet can report a tip from an earlier edition on this visit too.
  const tipped = useMemo(() => {
    if (!tippedBefore.length && !tippedHere.length) return []
    const root = body()
    if (!root) return []
    const all = linesStillRead(root, [...tippedBefore, ...tippedHere])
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
    const native = nativeRange(root)
    const releaseSelection = native ? paintNativePassage(root, passage) : null
    if (!native) {
      unpaint.current?.()
      unpaint.current = paintPassages(root, {
        chosen: passage,
        kept: keptNow,
        tipped,
        cursor,
      })
    }
    const saved = returning.current
    if (!native && saved && saved.passage === passage) {
      // The engine's own mark is drawn: the server's goes, unseen.
      adoptSharedLine(root)
      const mark = root.querySelector(CHOSEN_MARK)
      if (mark && saved.top !== 'stay' && !readerReadOn(root)) {
        if (saved.top !== null) {
          placedOnReturn = true
          bringBack(
            root,
            passage,
            saved.top,
            () => passageNow.current === passage
          )
        }
        keepInViewSoon(passage)
      }
      returning.current = null
    }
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
      releaseSelection?.()
    }
  }, [passage, keptNow, tipped, cursor, selecting])

  // A native selection that settles leaves the marks to the highlights;
  // once it collapses, the marks are drawn again in the text.
  useEffect(() => {
    const onChange = () => {
      const root = body()
      setSelecting(Boolean(root && nativeRange(root)))
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [])

  // The keyboard cursor stays in view, and is read once by its words.
  useEffect(() => {
    if (!cursor) return
    keepInView(cursor)
    return () => dropCheckFor(cursor)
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

  // Where the reader is now, for this visit; gives the sentence there.
  const noteHere = useCallback(
    ({ ratio, offset }: Pick<ReadingPosition, 'ratio' | 'offset'>) => {
      const root = body()
      const line = root
        ? sentenceAtLine(root, window.innerHeight * READING_LINE)
        : null
      const at = line
        ? { at: line.startOffset, gap: gapAbove(root!, line.startOffset) }
        : {}
      noteVisit({ place: { ratio, offset, ...at } })
      return { ...at, sentence: line?.text ?? '' }
    },
    []
  )
  // Back to the saved sentence, not a share of the scroll: the same line
  // whatever the width, the font or the images above it. This visit's own,
  // or on a new visit the article's.
  const savedPlace = useCallback(
    () =>
      placeOfVisit() ?? readPlaces().find((p) => p.articleId === article.id),
    [article.id]
  )
  // Back at the reader's place: a quiet tick beside that paragraph, and
  // nothing chosen. From an earlier visit's place, it is this one's too now:
  // the same sentence, which can share its first row with the one before.
  const onRestored = useCallback(
    (atPlace: boolean) => {
      const root = body()
      const now =
        root &&
        positionIn(article.id, root.getBoundingClientRect(), window.innerHeight)
      if (now && !placeOfVisit()) {
        const at = atPlace ? savedPlace()?.at : undefined
        if (at === undefined) noteHere(now)
        else {
          const { ratio, offset } = now
          noteVisit({ place: { ratio, offset, at, gap: gapAbove(root, at) } })
        }
      }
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
    },
    [article.id, noteHere, savedPlace]
  )
  // Today's "Your place" reads this: the sentence, the share read, and
  // whether the reader reached the end.
  const onSave = useCallback(
    (position: ReadingPosition) => {
      savePlace({
        articleId: article.id,
        href: article.href,
        title: article.title,
        ...noteHere(position),
        percent: position.ratio,
        updatedAt: Date.now(),
        finished: position.ratio >= FINISHED_AT,
      })
      waitingMove.current = false
      noteReturnedBack(null)
      if (waitingOpen.current || visit()?.back) {
        waitingOpen.current = false
        if (visit()?.back) noteVisit({ back: undefined })
        markOpened(article.id)
      }
    },
    [article.href, article.id, article.title, noteHere]
  )
  const savedSentence = useCallback(() => {
    const root = body()
    const at = savedPlace()?.at
    if (!root || at === undefined) return null
    const range = rangeAt(root, at, at + 1)
    return root.contains(range.startContainer) ? range : null
  }, [savedPlace])
  // Beside a picture the saved sentence is the next one, and so it is
  // anywhere along that picture: how far off it was counts as well.
  const savedGap = useCallback(() => savedPlace()?.gap ?? 0, [savedPlace])
  const atSavedSentence = useCallback(() => {
    const root = body()
    const { at, gap } = savedPlace() ?? {}
    const line = root && sentenceAtLine(root, window.innerHeight * READING_LINE)
    if (at === undefined || line?.startOffset !== at) return false
    return gap === undefined || Math.abs(gapAbove(root!, at) - gap) <= 2
  }, [savedPlace])
  useReadingPosition(article.id, {
    body,
    onRestored,
    onSave,
    onStay: noteHere,
    sentence: savedSentence,
    gap: savedGap,
    there: atSavedSentence,
    // Back from sign-in or a set-up, the line comes back; the place does not.
    // On a shared line's page the line does too, until the reader reads on.
    held: () =>
      intentWaitsFor(location.pathname) ||
      leftAtTop() ||
      (landing !== undefined && !placeOfVisit()),
    visited: placeOfVisit,
    onScrolled: (top, still) => {
      if (readerMoved(body()) || (still && movedFromPut()))
        markReader(top ? 'top' : 'text')
    },
    readOn: () => readerReadOn(body()),
    touched: () => readerMoved(body()),
  })

  // `?highlight=<id>` (a kept line, from the Shelf): land on that line,
  // with a quiet tick and nothing chosen. A reader who already read on, or
  // is back on this page, stays where they are; the tick still marks the
  // line.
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
    const range = () => rangeAt(root, line.startOffset, line.endOffset)
    const land = () => {
      window.scrollBy({
        top:
          range().getBoundingClientRect().top -
          window.innerHeight * READING_LINE,
        behavior: 'instant',
      })
      landHere()
    }
    const stay = staysPut() || readerReadOn(root)
    markLanded()
    if (!stay) land()
    const at = passagePlacement(range(), frame)
    if (at) setTick({ ...at, kind: 'place' })
    // The reading font can come after this, and lay the text out again. Where
    // the line did not move with it, the page stays as the reader has it.
    const downPage = () => range().getBoundingClientRect().top + window.scrollY
    const put = window.scrollY
    const before = downPage()
    void document.fonts?.ready.then(() => {
      if (!root.isConnected) return
      const moved = Math.abs(downPage() - before) >= 1
      if (moved && !stay && !readerReadOn(root, put)) land()
      const now = passagePlacement(range(), frame)
      if (now)
        setTick((current) =>
          current?.kind === 'place' ? { ...now, kind: 'place' } : current
        )
    })
  }, [keptOnServer, article.id])

  // After sign-in, on this page, once (the sign-in contract's resume): the
  // line the reader had chosen is chosen again, only where the text still
  // reads the same. A tip's amount is set within its ceiling (the tip bar);
  // nothing is sent. A keep is kept, since keeping is not money.
  const resumedTip = useResumedIntent('tip', article.href)
  const resumedKeepEntry = useResumedIntentWithAccount('keep', article.href)
  const resumedKeep = resumedKeepEntry?.intent ?? null
  // While a tip is taken or sending the line it captured stays: a resumed
  // intent waits until the bar lets lines change.
  const lockedNow = useRef(locked)
  lockedNow.current = locked
  const chooseLine = useCallback(
    (
      line: IntentPassage,
      top: number | null | 'stay' = takeReturnTop(location.pathname)
    ): ChosenPassage | null => {
      const root = body()
      if (!root || lockedNow.current) return null
      // The same words, whatever their spacing or accent form: a shared
      // line's text is normalised (`normalizePassageText`), the page's is
      // as written (a no-break space, a decomposed accent, two spaces).
      const read = textBetween(root, line.startOffset, line.endOffset)
      if (normalizePassageText(read) !== normalizePassageText(line.text))
        return null
      const chosen: ChosenPassage = {
        text: read,
        startOffset: line.startOffset,
        endOffset: line.endOffset,
        startContainerPath: `text.${line.startOffset}`,
        endContainerPath: `text.${line.endOffset}`,
        via: 'intent',
      }
      returning.current = { passage: chosen, top }
      choose(chosen)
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
  // A shared line's page: its line once, once lines may change, at the
  // reading line; back on the page after reading on, the line is chosen and
  // the reader stays where they are. A resumed intent (back from sign-in)
  // wins.
  const landed = useRef(false)
  useEffect(() => {
    if (landed.current || landing === undefined || locked) return
    landed.current = true
    const stay = staysPut()
    markLanded()
    if (!landing) return
    const root = body()
    const chosen =
      (resumedTip?.passage && resumedTip.articleId === article.id) ||
      resumedKeep?.articleId === article.id
        ? null
        : chooseLine(landing, stay ? 'stay' : window.innerHeight * READING_LINE)
    // Not chosen here (a resumed intent wins, or the text no longer reads
    // the line): the server's mark goes now.
    if (!chosen && root) adoptSharedLine(root)
  }, [landing, locked, chooseLine, resumedTip, resumedKeep, article.id])
  const keepResumed = useRef<unknown>(null)
  useEffect(() => {
    if (!resumedKeepEntry || resumedKeepEntry.intent.articleId !== article.id)
      return
    if (locked || keepResumed.current === resumedKeepEntry.intent) return
    keepResumed.current = resumedKeepEntry.intent
    const chosen = chooseLine(resumedKeepEntry.intent.passage)
    if (chosen) onKeep(lineOf(chosen), resumedKeepEntry.account)
    // Once per resumed intent, once lines may change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumedKeepEntry, article.id, chooseLine, locked])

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
        {passage?.via === 'selection' ? passage.text : (cursor?.text ?? '')}
      </p>
    </>
  )
}
