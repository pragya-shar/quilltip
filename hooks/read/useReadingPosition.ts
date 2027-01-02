'use client'

import { useEffect } from 'react'
import {
  readReadingProgress,
  saveReadingProgress,
  type ReadingPosition,
} from '@/lib/articles/readingProgress'
import { movedFromPut } from '@/components/read/landedBefore'
import { READ_ON_PX } from '@/components/read/readingInput'
import { readingStopped } from './clearReading'
import { FINISHED_AT } from './readingPlace'
import { atTop } from './atTop'
import { ownScroll } from './ownScroll'
import {
  READING_LINE,
  positionIn,
  scrollDeltaFor,
  shouldRestore,
} from './readingPosition'
import { pruneVisits, noteVisit, returnedBack, visit } from './visit'
import {
  readingGeneration,
  readingWasCleared,
  READING_PLACE_KEY,
  placeMayWait,
  placesReadable,
  resumePlaces,
  readPlaces,
} from './readingPlace'

const IMAGE_LAYOUT_WAIT_MS = 2000
/** How long the return waits for a font. The reading font comes in the first
 * 100 ms or not at all (`font-display: optional`). */
const FONT_WAIT_MS = 200
/** How long the place holds against a scroll the browser brings back. */
const HOLD_MS = 1000
const SCROLL_KEYS = new Set([
  ' ',
  'ArrowDown',
  'ArrowUp',
  'PageDown',
  'PageUp',
  'Home',
  'End',
])

type Options = {
  /** The article body, as rendered by the server. */
  body: () => HTMLElement | null
  /** Called once the reader is back at their place, and whether that is the
   * saved sentence: by now the page can stand elsewhere. */
  onRestored?: (atPlace: boolean) => void
  /** Called with each place saved, for stores beside this one. */
  onSave?: (position: ReadingPosition) => void
  /**
   * In place of `onSave` while the reader has not come above the end that the
   * page landed at: for Back and a reload of this visit, and for no store.
   */
  onStay?: (position: ReadingPosition) => void
  /**
   * The saved sentence to return to, when there is one: it is on the reading
   * line after the return, whatever the width, the font or the images above
   * it. Without it, the saved scroll share is used alone.
   */
  sentence?: () => Range | null
  /** How far below the reading line that sentence began: beside a picture, the
   * reader's place is the picture and the sentence is the next one. */
  gap?: () => number
  /**
   * Whether that sentence is where it was already. On a scrolled page
   * the browser then put the reader back itself, to the pixel, and the page
   * is not moved.
   */
  there?: () => boolean
  /**
   * Whether this open returns to a line the view chooses itself (an intent
   * kept across sign-in or a set-up): then the place is not restored, and
   * the page stays where the browser put it.
   */
  held?: () => boolean
  /**
   * Where the reader was on this same visit, before a reload or Back: it wins
   * over the line or section the address names, and over the article's place.
   */
  visited?: () => Omit<ReadingPosition, 'id'> | undefined
  /** Called with each scroll, and once more (`still`) as the page comes to
   * rest: at its top, or below it. */
  onScrolled?: (top: boolean, still: boolean) => void
  /**
   * Whether the reader has read on before this ran: the text can be read,
   * and scrolled, before the view's own code has loaded.
   */
  readOn?: () => boolean
  /** Whether the reader has touched the page: else, a scroll is not theirs.
   * Left out, they have. */
  touched?: () => boolean
}

/**
 * Keeps the reader's place in an article and returns them to it on the
 * next open (extracted from the legacy reader). The place is saved while
 * scrolling and on leaving, where the reader scrolled and not the browser as
 * the text was laid out again (`noteScroll` tells the two apart). On open,
 * the page scrolls back once the body has its height, waits a bounded time
 * for eager images to take their space, and gives up the moment the reader
 * scrolls, taps or presses a scroll key. A reader who read on before this ran
 * stays where they are. That place is saved at once only when there is none to
 * return to: an older one is kept until they scroll again. Nothing is chosen:
 * `onRestored` is where the view shows its quiet margin tick.
 */
export function useReadingPosition(
  id: string,
  {
    body,
    onRestored,
    onSave,
    onStay,
    sentence,
    gap,
    there,
    held,
    visited,
    onScrolled,
    readOn,
    touched,
  }: Options
) {
  useEffect(() => {
    const path = location.pathname
    const navigation = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined
    const hasPlace = (places: ReturnType<typeof readPlaces>) =>
      places.some((place) => place.articleId === id)
    let watching = Boolean(onSave && hasPlace(resumePlaces()))
    const previous = visited?.()
    // A tab can reload after a removal elsewhere. Do not treat the
    // browser's own restored scroll as a new move by the reader.
    const entry = visit()
    const forgotVisit = Boolean(
      (previous || entry?.back || entry?.place) &&
      onSave &&
      !watching &&
      !entry?.alone &&
      placesReadable()
    )
    const here = forgotVisit ? undefined : previous
    // Shelf owns retention. Ignore an orphaned offset from an older tab or
    // a previous version, including after a single removal or eviction.
    const saved =
      here ??
      (!onSave || watching
        ? readReadingProgress().find((entry) => entry.id === id)
        : undefined)
    const position =
      !held?.() &&
      shouldRestore({
        hash: location.hash,
        navigationType: navigation?.type,
        aimed: new URLSearchParams(location.search).has('highlight'),
        placed: !atTop() && !touched?.(),
        sameVisit: Boolean(here),
      })
        ? saved
        : undefined
    const further = Boolean(readOn?.())
    let restoring = Boolean(position) && !further
    let frame = 0
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    let pending: ReadingPosition | undefined
    /** That place is for `onStay`. */
    let staying = false
    /** That place may be stored (`placeMayWait`). Else this visit keeps it. */
    let storable = false
    let imageTimer: ReturnType<typeof setTimeout> | undefined
    let imageWaitExpired = false
    let fontTimer: ReturnType<typeof setTimeout> | undefined
    let fontWaitExpired = false
    let fontWaitFrom: number | undefined
    let restoredWhileWaiting = false
    let announced = false
    let relaid = false
    let relaidFrame = 0
    let height: number | undefined
    let moved = false
    let moveFrom: number | undefined
    // When the address lands at the end, going up to start reading must
    // not count as finishing. Wait until the end is ahead of the reader.
    let leftLanding: string | undefined
    let fromEnd = false
    // Where the page was at its last scroll that was not the browser's own,
    // and in which visit: a link inside the page can begin one of its own.
    let last = 0
    let on: string | undefined
    // How tall the page is, and how much that has changed since `last`: every
    // change added up, whichever way it went.
    let tall = 0
    let changed = 0
    const measure = () => {
      const now = document.documentElement.scrollHeight
      changed += Math.abs(now - tall)
      tall = now
    }
    /**
     * Notes where the page is now, and gives whether the reader jumped there:
     * Tab to a link, find in page, a click on the scroll bar's track. No input
     * tells of such a jump. Where the page takes other room, the browser
     * scrolls no further than that room, so a jump goes further: by what
     * counts as reading on, since lines can move both ways in one change.
     */
    const noteScroll = () => {
      measure()
      const way = Math.abs(window.scrollY - last)
      const jumped = way >= changed + READ_ON_PX && (touched?.() ?? true)
      changed = 0
      last = window.scrollY
      on = visit()?.id
      return jumped
    }
    noteScroll()
    let stay: (() => void) | undefined
    let returnHold: typeof stay
    let leftBeforeFinish = false
    // After the browser's one scroll correction, only a new layout can
    // move the line again. Even a scrollbar drag with no input wins.
    let correctedY: number | undefined
    const leftCorrection = () =>
      correctedY !== undefined &&
      stay === returnHold &&
      window.scrollY !== correctedY
    /** How far the page is from where the saved sentence begins on the line,
     * or as far below it as it began. */
    const fromStart = () => {
      const line = sentence?.()?.getBoundingClientRect()
      return line?.height
        ? line.top - window.innerHeight * READING_LINE - (gap?.() ?? 0)
        : undefined
    }
    /** Whether the page is at the saved sentence. One that begins inside a row
     * shares it with the end of the sentence before: once its start is on the
     * line, `there` finds that other one. */
    const atPlace = () =>
      Boolean(there?.()) || Math.abs(fromStart() ?? Infinity) <= 1
    let holdTimer: ReturnType<typeof setTimeout> | undefined
    // Whether Back closes a sheet with this step: it gives its focus back.
    let closing = false
    const root = body()

    const stopped = readingStopped()
    let generation = readingGeneration()
    // A restored page or a closing sheet can scroll itself. Only resume
    // saving when the reader moves the article again after a reset.
    let waitingForReader = forgotVisit || returnedBack(id)
    function discard(all = true) {
      watching = false
      waitingForReader = true
      generation = readingGeneration()
      clearTimeout(saveTimer)
      clearTimeout(stopTimer)
      clearTimeout(holdTimer)
      pending = undefined
      moved = false
      stay = undefined
      on = undefined
      cancelRestore()
      if (all) pruneVisits()
    }
    function current(checkPlace = false) {
      if (generation !== readingGeneration()) {
        discard()
        return false
      }
      // A single removal in another tab can beat its storage event,
      // including while this page is suspended or waiting for images.
      if (checkPlace && watching && !hasPlace(readPlaces())) {
        discard(false)
        return false
      }
      return !stopped()
    }
    const forget = (event: StorageEvent) => {
      if (event.key === READING_PLACE_KEY) current(true)
      if (
        readingWasCleared(event) &&
        (event.key === null || readingGeneration() !== generation)
      )
        discard()
    }
    const checkPage = () => {
      current(true)
    }

    const save = () => {
      if (pending && current(true) && staying) {
        if (location.pathname === path) {
          onStay?.(pending)
          noteVisit({ alone: watching ? undefined : true })
        }
      } else if (pending && current(true)) {
        // Save the canonical place first. A late scroll cannot add a
        // twenty-first id when the view is already on the next article.
        if (location.pathname === path) {
          if (storable) onSave?.(pending)
          else onStay?.(pending)
          if (visit()?.alone) noteVisit({ alone: undefined })
        }
        if (onSave) watching = hasPlace(readPlaces())
        if (storable && (!onSave || watching)) saveReadingProgress(pending)
      }
      pending = undefined
      moved = false
    }

    // The browser brings back the scroll of the entry it comes to. Where the
    // reader closed a sheet and read on from its entry, that is the scroll
    // from before the sheet. It comes just after a step inside this visit,
    // and in Safari sometimes a moment after a page that loaded again had put
    // them back. It comes once: the place holds until then, for a second at
    // most, and not a moment longer than the reader leaves it.
    const hold = (there: () => boolean, back: () => void) => {
      let undone = false
      stay = () => {
        if (!there()) {
          undone = true
          back()
        } else if (undone && stay !== returnHold) letGo()
      }
      clearTimeout(holdTimer)
      holdTimer = setTimeout(letGo, HOLD_MS)
    }
    const letGo = () => {
      if (restoring && !announced) leftBeforeFinish = true
      stay = undefined
    }
    const onStep = () => {
      if (!current() || waitingForReader) return
      clearTimeout(saveTimer)
      save()
      if (!on || on !== visit()?.id) return letGo()
      closing = Boolean(document.querySelector('dialog[open]'))
      // Not where the page is now: for an address with a paragraph, Safari
      // goes to that paragraph before it says that there was a step.
      const y = last
      hold(
        () => Math.abs(window.scrollY - y) <= 1,
        () => {
          ownScroll()
          window.scrollTo({ top: y, behavior: 'instant' })
        }
      )
    }

    let stopTimer: ReturnType<typeof setTimeout> | undefined
    const onScroll = () => {
      if (location.pathname !== path || waitingForReader || !current()) return
      if (moved || leftCorrection()) letGo()
      const jumped = !stay && noteScroll()
      if (restoring) return
      if (stay) return stay()
      const entry = visit()
      const landing =
        entry?.put === undefined ? undefined : `${entry.id} ${entry.put}`
      if (leftLanding !== landing) {
        leftLanding = undefined
        fromEnd = false
      }
      // After a reload the visit says that they left the landing. It has no
      // place above the end where they have not been there yet.
      const left =
        entry?.reader === 'text' && !((entry.place?.ratio ?? 1) < FINISHED_AT)
      if (entry?.put !== undefined && !leftLanding && (!entry.reader || left)) {
        // Decide before onScrolled can mark a touch as reading. A smooth
        // landing can pause along the way, or land again for a late font.
        if (!left && !movedFromPut(moved && moveFrom === entry.put)) {
          clearTimeout(saveTimer)
          clearTimeout(stopTimer)
          pending = undefined
          moved = false
          return
        }
        // A scrollbar can come back to this very spot before the next
        // pause. From here on even that spot is the reader's own.
        leftLanding = landing
        // The browser can combine the landing with the first real scroll.
        // Use the landing's height even when it sent no event of its own.
        const box = body()?.getBoundingClientRect()
        fromEnd = Boolean(
          box?.height &&
          window.innerHeight - box.top + entry.put - window.scrollY >=
            FINISHED_AT * box.height
        )
      }
      if (atTop()) fromEnd = false
      onScrolled?.(atTop(), false)
      clearTimeout(stopTimer)
      stopTimer = setTimeout(() => {
        if (location.pathname === path && current()) onScrolled?.(atTop(), true)
      }, 150)
      if (atTop()) return
      const node = body()
      const bounds = node?.getBoundingClientRect()
      if (!bounds) return
      const other =
        node === root && Math.abs(bounds.height - (height ?? bounds.height)) > 1
      if ((relaid || other) && !moved && !jumped) return
      const next = positionIn(id, bounds, window.innerHeight)
      if (!next) return
      const stays = fromEnd && next.ratio >= FINISHED_AT
      if (!stays) {
        fromEnd = false
        // Once for each wait. A place for `onStay` is not stored at all.
        if (!pending || staying) storable = placeMayWait()
      }
      staying = stays
      pending = next
      clearTimeout(saveTimer)
      saveTimer = setTimeout(save, 150)
    }

    // A font and a picture can move the sentence in separate frames without
    // scrolling the page. Keep the original deadline.
    const follow = () => {
      if (!there || !stay || stay !== returnHold || moved || restoring) return
      if (leftCorrection()) letGo()
      else stay()
    }
    // Where the text takes other room (a font that came late, a picture), the
    // browser scrolls the page itself, and says so before this observer runs
    // or with the next frame. The place stays as the reader left it, unless
    // they have scrolled or jumped since it was saved. Chromium does this as a
    // page is left, when the reading font missed its first paint.
    const layout = new ResizeObserver(() => {
      measure()
      const first = height === undefined
      height = root?.getBoundingClientRect().height
      follow()
      if (first) return
      relaid = true
      cancelAnimationFrame(relaidFrame)
      relaidFrame = requestAnimationFrame(() => {
        relaid = false
      })
    })
    if (root) layout.observe(root)
    const off = new AbortController()
    const passive = { passive: true, signal: off.signal }
    // A font can move the sentence by a row in a text that stays as tall.
    // Safari's engine says that one begins to load, and not that it has come.
    const fonts = document.fonts
    const followFont = () =>
      void fonts?.ready.then(() => {
        if (!off.signal.aborted) follow()
      })
    fonts?.addEventListener('loading', followFont, passive)
    fonts?.addEventListener('loadingdone', follow, passive)
    if (fonts?.status === 'loading') followFont()
    const onMove = () => {
      // A sheet can close over this article after replacing the account.
      // No storage or pageshow event fires here. Retire the old gesture
      // before treating this one as a continuation.
      if (moved && !waitingForReader && current()) return
      if (document.querySelector('dialog[open]')) return
      if (!moved) current(true)
      if (stopped()) return
      waitingForReader = false
      moved = true
      moveFrom = visit()?.put
    }
    window.addEventListener('wheel', onMove, passive)
    window.addEventListener('touchmove', onMove, passive)
    window.addEventListener(
      'keydown',
      (event) => {
        if (SCROLL_KEYS.has(event.key)) onMove()
      },
      passive
    )
    window.addEventListener('keydown', letGo, passive)
    window.addEventListener('pointerdown', letGo, passive)
    // A screen reader moves the focus and sends no key. The focus that a sheet
    // gives back as it closes comes out of the sheet, or out of nowhere.
    window.addEventListener(
      'focusin',
      ({ relatedTarget: from }) => {
        const left = from instanceof Element && !from.closest('dialog')
        if (left || !closing) letGo()
      },
      passive
    )
    window.addEventListener('popstate', onStep, passive)

    const resize = new ResizeObserver(() => restore())
    function stopObservingLayout() {
      resize.disconnect()
      root?.removeEventListener('load', restore, true)
      root?.removeEventListener('error', restore, true)
      clearTimeout(imageTimer)
      clearTimeout(fontTimer)
    }
    function finish() {
      restoring = false
      noteScroll()
      if (announced) {
        if (!stay || stay !== returnHold || moved || !atPlace()) return letGo()
        correctedY = window.scrollY
        return
      }
      announced = true
      if (!leftBeforeFinish && (here || atPlace())) {
        hold(atPlace, () => {
          restoring = true
          restore()
        })
        // The browser brings no scroll back to a first visit: one that comes
        // with no new layout is the reader's.
        if (!here) correctedY = window.scrollY
      }
      returnHold = stay
      onRestored?.(atPlace())
    }
    function cancelRestore() {
      if (!restoring) return
      stopObservingLayout()
      cancelAnimationFrame(frame)
      restoring = false
    }
    function onKeyDown(event: KeyboardEvent) {
      if (SCROLL_KEYS.has(event.key)) cancelRestore()
    }

    function restore() {
      if (!restoring || !position || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!restoring || !current(true)) return
        // Focus may have moved before this frame.
        if (leftCorrection()) letGo()
        if (announced && (!stay || stay !== returnHold)) return cancelRestore()
        const node = body()
        const bounds = node?.getBoundingClientRect()
        if (!node || !bounds?.height) return
        // A font that comes just after the page was put at its place makes the
        // text taller, and Safari's engine then scrolls along by a part of it.
        // No scroll tells that from the reader's. So the font comes first.
        if (
          !announced &&
          !fontWaitExpired &&
          !restoredWhileWaiting &&
          fonts?.status === 'loading'
        ) {
          fontWaitFrom ??= window.scrollY
          fontTimer ??= setTimeout(() => {
            fontWaitExpired = true
            restore()
          }, FONT_WAIT_MS)
          void fonts.ready.then(() => {
            if (!off.signal.aborted) restore()
          })
          return
        }
        // On a first visit, who moved the page in that time was the reader. On
        // a return it can be the browser too, unless a key or a tap came first.
        const from = fontWaitFrom
        fontWaitFrom = undefined
        if (
          from !== undefined &&
          window.scrollY !== from &&
          (leftBeforeFinish || (!here && !waitingForReader))
        )
          return cancelRestore()
        const waiting = Array.from(node.querySelectorAll('img')).some(
          (img) => img.loading !== 'lazy' && !img.complete
        )
        if (waiting && !imageWaitExpired) {
          imageTimer ??= setTimeout(() => {
            imageWaitExpired = true
            restore()
          }, IMAGE_LAYOUT_WAIT_MS)
          return
        }
        if (waiting && restoredWhileWaiting) return
        restoredWhileWaiting = waiting
        if (!waiting) stopObservingLayout()
        // To the saved share of the body, which is the very place while the
        // text is as it was. Where the text has moved, and the saved sentence
        // is no longer where it was, its start goes to the line, or as far
        // below it as it began.
        const by = (delta: number) =>
          window.scrollTo({
            top: window.scrollY + delta,
            behavior: 'instant',
          })
        const alignSentence = () => {
          const delta = fromStart()
          if (delta !== undefined && !there?.()) by(delta)
        }
        if (atTop() || !there?.()) {
          ownScroll()
          by(scrollDeltaFor(position, bounds, window.innerHeight))
          alignSentence()
        }
        const placedY = window.scrollY
        if (correctedY !== undefined) correctedY = placedY
        // Correct once more when the remaining eager images settle, unless
        // the reader starts scrolling first.
        if (!waiting)
          frame = requestAnimationFrame(() => {
            frame = 0
            if (!current(true)) return
            // A reflow between the two frames can precede even the first
            // resize notification, or bring none where the text stays as
            // tall. Check before placing the margin tick.
            const still = window.scrollY === placedY
            if (
              there &&
              (announced
                ? still && stay && stay === returnHold
                : here || still) &&
              !leftBeforeFinish &&
              !moved &&
              !atPlace()
            )
              alignSentence()
            finish()
          })
      })
    }

    if (restoring && root) {
      resize.observe(root)
      root.addEventListener('load', restore, true)
      root.addEventListener('error', restore, true)
      window.addEventListener('wheel', cancelRestore, { passive: true })
      window.addEventListener('touchmove', cancelRestore, { passive: true })
      window.addEventListener('pointerdown', cancelRestore, { passive: true })
      window.addEventListener('keydown', onKeyDown)
      restore()
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pageshow', checkPage)
    window.addEventListener('storage', forget)
    window.addEventListener('pagehide', save)
    if (further && !saved) onScroll()
    return () => {
      save()
      clearTimeout(saveTimer)
      clearTimeout(stopTimer)
      clearTimeout(holdTimer)
      cancelAnimationFrame(frame)
      cancelAnimationFrame(relaidFrame)
      layout.disconnect()
      off.abort()
      stopObservingLayout()
      window.removeEventListener('wheel', cancelRestore)
      window.removeEventListener('touchmove', cancelRestore)
      window.removeEventListener('pointerdown', cancelRestore)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('pageshow', checkPage)
      window.removeEventListener('storage', forget)
      window.removeEventListener('pagehide', save)
    }
    // The options are read once per article.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
}
