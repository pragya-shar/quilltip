'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  caretAt,
  choosePassage,
  lineSentences,
  rangeAt,
  type Passage,
} from './passageOffsets'
import { onReaderScrolled } from './readerScroll'

export type ChosenPassage = Passage & {
  /** How it was chosen: a tap, a native selection, the keyboard, or an
   * intent resumed after sign-in. */
  via: 'tap' | 'selection' | 'keyboard' | 'intent'
}

export type SelectionActivation = {
  nativeEvent: MouseEvent
  currentTarget: HTMLElement
}

type CapturedPassage = {
  passage: Passage
  pointerId: number
  control: HTMLElement
  released: boolean
  invalid: boolean
}

const SELECTION_SETTLE_MS = 180
/** A press that travels further than this is a scroll or a drag. */
const TAP_SLOP_PX = 10

function samePassage(a: Passage | null, b: Passage | null) {
  return (
    a !== null &&
    b !== null &&
    a.startOffset === b.startOffset &&
    a.endOffset === b.endOffset &&
    a.text === b.text
  )
}

let selectWords:
  | typeof import('./selectedPassage').selectedPassage
  | null
  | undefined

const wholeScreen = () => ({ top: 0, bottom: window.innerHeight })

/** The browser's live selection, if it touches the article. */
export function nativeRange(root: HTMLElement): Range | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0)
    return null
  const range = selection.getRangeAt(0)
  return range.intersectsNode(root) ? range : null
}

/**
 * A tap chooses a sentence. A settled native selection chooses words or
 * leaves the whole article as the target. Only the dock can send a tip.
 *
 * By keyboard, the body is one stop: the arrow keys (and Home, End) move a
 * sentence cursor through the lines in reading order, Enter or Space
 * chooses the sentence under it (again lets it go), and Escape lets the
 * chosen line go. `cursor` is that sentence, for the view to draw. The first
 * arrow goes on from the chosen line, or, once the reader has scrolled away
 * from it, starts at the first sentence on the screen.
 *
 * `keep` saves the chosen line as the reader's own (from the legacy
 * reader's `handleCreateHighlight`); it is given by the caller so this hook
 * needs no backend.
 */
export function usePassageSelection(
  body: () => HTMLElement | null,
  {
    enabled = true,
    onChoose,
    room = wholeScreen,
  }: {
    enabled?: boolean
    onChoose?: (passage: ChosenPassage) => void
    /** The part of the screen where the text is seen, between the page's
     * bars: from its top to its bottom, in px. The same function on every
     * call. */
    room?: () => { top: number; bottom: number }
  } = {}
) {
  const [passage, setPassage] = useState<ChosenPassage | null>(null)
  const [cursor, setCursor] = useState<Passage | null>(null)
  const current = useRef<ChosenPassage | null>(null)
  const dockPress = useRef<CapturedPassage | null>(null)
  /** The chosen line, once the reader has scrolled it off the screen. */
  const left = useRef<ChosenPassage | null>(null)
  const onChooseRef = useRef(onChoose)
  useEffect(() => {
    onChooseRef.current = onChoose
  }, [onChoose])

  const choose = useCallback((next: ChosenPassage | null) => {
    current.current = next
    setPassage(next)
    if (next) onChooseRef.current?.(next)
  }, [])

  const clear = useCallback(() => {
    if (dockPress.current) dockPress.current.invalid = true
    const root = body()
    if (root && nativeRange(root)) window.getSelection()?.removeAllRanges()
    choose(null)
  }, [body, choose])

  // A tap while a selection is still settling must never use a stale
  // target. Check against the target the dock actually rendered.
  const selectionMatches = useCallback(
    (shown: ChosenPassage | null, activation: SelectionActivation) => {
      const { nativeEvent, currentTarget } = activation
      const pointerDown =
        nativeEvent.type === 'pointerdown' &&
        nativeEvent instanceof PointerEvent &&
        nativeEvent.isPrimary &&
        nativeEvent.button === 0
          ? nativeEvent
          : null
      const pointerClick =
        nativeEvent.type === 'click' && nativeEvent.detail > 0
      const captured = dockPress.current
      if (pointerDown || pointerClick) dockPress.current = null
      else if (captured && !captured.released) return false
      const root = body()
      if (!root) return true
      const range = nativeRange(root)
      const selected = range && selectWords?.(root, range)
      if (pointerClick && captured) {
        return (
          captured.released &&
          !captured.invalid &&
          currentTarget === captured.control &&
          samePassage(shown, captured.passage) &&
          (!range || samePassage(selected ?? null, captured.passage))
        )
      }
      if (!range) {
        const chosen = current.current
        return (
          chosen?.via !== 'selection' &&
          (shown === chosen || samePassage(shown, chosen))
        )
      }
      if (selectWords === undefined) return false
      const matches = selected ? samePassage(selected, shown) : shown === null
      if (matches && pointerDown && shown?.via === 'selection')
        dockPress.current = {
          passage: shown,
          pointerId: pointerDown.pointerId,
          control: currentTarget,
          released: false,
          invalid: false,
        }
      return matches
    },
    [body]
  )

  useEffect(() => {
    const root = body()
    if (!root || !enabled) return
    let press: { x: number; y: number; id: number } | null = null
    let pointerDown = false
    let active = true
    let settle: ReturnType<typeof setTimeout> | undefined

    const fromSelection = async () => {
      // A pending handle edit must not release a live dock activation.
      const captured = dockPress.current
      if (captured && !captured.released) return
      // If release produces no click, settle the display. Keep the rejected
      // activation until the next pointerdown so a late click cannot retarget.
      if (captured) captured.invalid = true
      if (!nativeRange(root)) {
        if (current.current?.via === 'selection') choose(null)
        return
      }
      if (selectWords === undefined) {
        try {
          selectWords = (await import('./selectedPassage')).selectedPassage
        } catch {
          selectWords ??= null
        }
      }
      if (!active || pointerDown || dockPress.current?.released === false)
        return
      const range = nativeRange(root)
      if (!range) return
      const next = selectWords?.(root, range) ?? null
      if (
        current.current?.via === 'selection' &&
        samePassage(next, current.current)
      )
        return
      if (next || current.current)
        choose(next ? { ...next, via: 'selection' } : null)
    }

    const onPointerDown = (event: PointerEvent) => {
      if (dockPress.current) dockPress.current.invalid = true
      pointerDown = true
      press = { x: event.clientX, y: event.clientY, id: event.pointerId }
    }
    const onPointerUp = (event: PointerEvent) => {
      const captured = dockPress.current
      if (captured && captured.pointerId === event.pointerId) {
        captured.released = true
        captured.invalid ||=
          event.type === 'pointercancel' ||
          !(
            event.target instanceof Node &&
            captured.control.contains(event.target)
          )
      }
      pointerDown = false
      clearTimeout(settle)
      settle = setTimeout(fromSelection, SELECTION_SETTLE_MS)
    }
    const onSelectionChange = () => {
      const range = nativeRange(root)
      const chosen = current.current
      const selected = chosen && range && selectWords?.(root, range)
      const captured = dockPress.current
      if (captured && (!captured.released || !captured.invalid)) {
        // A collapse is expected. A different range cancels this activation.
        if (range && !samePassage(selected ?? null, captured.passage))
          captured.invalid = true
        return
      }
      if (
        chosen &&
        (range
          ? selectWords !== undefined && !selected
          : chosen.via === 'selection')
      ) {
        choose(null)
      }
      // While a finger or the mouse is down the selection is still moving;
      // touch handles move it with no pointer events, so settle on a pause.
      if (pointerDown) return
      clearTimeout(settle)
      settle = setTimeout(fromSelection, SELECTION_SETTLE_MS)
    }
    const onClick = (event: MouseEvent) => {
      // A double click selects a word: the selection path handles it.
      if (event.defaultPrevented || event.button !== 0) return
      const target = event.target as Element | null
      if (target?.closest('a, button, input, textarea, select, label')) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed) return
      if (
        press &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) >
          TAP_SLOP_PX
      )
        return
      const caret = caretAt(document, event.clientX, event.clientY)
      if (!caret) return
      const next = choosePassage(root, caret)
      if (!next) return
      if (samePassage(next, current.current)) choose(null)
      else choose({ ...next, via: 'tap' })
    }

    root.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointercancel', onPointerUp)
    document.addEventListener('selectionchange', onSelectionChange)
    root.addEventListener('click', onClick)
    onSelectionChange()
    return () => {
      active = false
      clearTimeout(settle)
      root.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointercancel', onPointerUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      root.removeEventListener('click', onClick)
    }
  }, [body, choose, enabled])

  // The keyboard path: a sentence cursor while the body has focus.
  useEffect(() => {
    const root = body()
    if (!root || !enabled) return
    let list: Passage[] | null = null
    let index = -1
    const sentences = () => (list ??= lineSentences(root))
    /** The first sentence on screen, where the cursor starts. */
    // The first sentence on the screen. Sentences are in reading order, so
    // their bottoms only grow: a binary search, not one measure each.
    const firstInView = (all: Passage[]) => {
      let low = 0
      let high = all.length - 1
      let found = -1
      while (low <= high) {
        const mid = (low + high) >> 1
        const p = all[mid]!
        const bottom = rangeAt(
          root,
          p.startOffset,
          p.endOffset
        ).getBoundingClientRect().bottom
        if (bottom > 0) {
          found = mid
          high = mid - 1
        } else low = mid + 1
      }
      return found === -1 ? 0 : found
    }
    const inView = (chosen: Passage) => {
      const { top, bottom } = rangeAt(
        root,
        chosen.startOffset,
        chosen.endOffset
      ).getBoundingClientRect()
      const seen = room()
      return bottom > seen.top && top < seen.bottom
    }
    const stopWatching = onReaderScrolled(() => {
      const chosen = current.current
      left.current = chosen && !inView(chosen) ? chosen : null
    })
    /**
     * The chosen line's place, also off the screen: Tab moves the page to the
     * start of the text. Not where the reader left it. It can be a few words
     * or several sentences: on from its end, back from its start.
     */
    const atChosen = (all: Passage[], on: boolean) => {
      const chosen = current.current
      if (!chosen || (chosen === left.current && !inView(chosen))) return -1
      const at = on ? chosen.endOffset - 1 : chosen.startOffset
      return all.findIndex((p) => p.startOffset <= at && at < p.endOffset)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target !== root ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey
      )
        return
      const all = sentences()
      if (all.length === 0) return
      const chosen = current.current
      if (index === -1 && event.key.startsWith('Arrow'))
        index = atChosen(all, /Down|Right/.test(event.key))
      switch (event.key) {
        case 'ArrowDown':
        case 'ArrowRight':
          index =
            index === -1
              ? firstInView(all)
              : Math.min(all.length - 1, index + 1)
          break
        case 'ArrowUp':
        case 'ArrowLeft':
          index = index === -1 ? firstInView(all) : Math.max(0, index - 1)
          break
        case 'Home':
          index = 0
          break
        case 'End':
          index = all.length - 1
          break
        case 'Enter':
        case ' ': {
          const at = all[index]
          if (!at) return
          event.preventDefault()
          if (samePassage(at, chosen)) choose(null)
          else choose({ ...at, via: 'keyboard' })
          return
        }
        case 'Escape':
          if (!chosen) return
          event.preventDefault()
          clear()
          return
        default:
          return
      }
      event.preventDefault()
      setCursor(all[index] ?? null)
    }
    const onBlur = () => {
      index = -1
      setCursor(null)
    }
    root.addEventListener('keydown', onKeyDown)
    root.addEventListener('blur', onBlur)
    return () => {
      stopWatching()
      root.removeEventListener('keydown', onKeyDown)
      root.removeEventListener('blur', onBlur)
      setCursor(null)
    }
  }, [body, choose, clear, enabled, room])

  /**
   * Saves the chosen line as the reader's own. With `clearAfter`, the line
   * is let go once saved; a Keep toggle leaves it chosen.
   */
  const keep = useCallback(
    async (
      save: (passage: Passage) => Promise<unknown>,
      { clearAfter = true }: { clearAfter?: boolean } = {}
    ) => {
      const chosen = current.current
      if (!chosen) return false
      const saved = await save(chosen)
      if (saved === null || saved === false) return false
      if (clearAfter) clear()
      return true
    },
    [clear]
  )

  return { passage, cursor, clear, keep, choose, selectionMatches }
}
