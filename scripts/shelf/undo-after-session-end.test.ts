// @vitest-environment happy-dom
// Reading Undo on Shelf (`components/shelf/undo.ts`) must consult
// `readingStopped()` taken at `offerUndo`, at both the toast Undo press and
// Ctrl/Cmd+Z. When a full-store sign-out cannot write either generation
// counter and another reader saves a new place within 6 s, Undo must not
// re-insert the prior reader's place; normal Undo and non-reading Undo stay
// unaffected.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removePlace, restorePlace } from '@/components/shelf/places'
import {
  forgetReadingUndo,
  offerUndo,
  undoFromKey,
} from '@/components/shelf/undo'
import {
  LEGACY_PROGRESS_KEY,
  READING_PLACE_KEY,
  readingGeneration,
  stopReadingHere,
  stopReadingWhen,
} from '@/hooks/read/clearReading'
import { readPlaces, savePlace } from '@/hooks/read/readingPlace'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'
import { dismissToast, toastStore } from '@/system/toast'

const placed = () => readPlaces().map((place) => place.articleId)
const progressed = () => readReadingProgress().map((entry) => entry.id)

function seedPlace(articleId: string, updatedAt: number) {
  savePlace({
    articleId,
    href: `/kim/${articleId}`,
    title: `Title ${articleId}`,
    sentence: 'She lit the lamp.',
    percent: 0.45,
    updatedAt,
    finished: false,
  })
  saveReadingProgress({ id: articleId, ratio: 0.45, offset: 0.3 })
}

function clearToasts() {
  for (const item of [...toastStore.get()]) dismissToast(item.id)
}

function clickUndoAction() {
  const toast = toastStore.get().at(-1)
  expect(toast?.action?.label).toBe('Undo')
  toast!.action!.onAction()
}

function pressUndoKey(modifier: 'ctrl' | 'meta') {
  const event = new KeyboardEvent('keydown', {
    key: 'z',
    ctrlKey: modifier === 'ctrl',
    metaKey: modifier === 'meta',
    cancelable: true,
  })
  expect(undoFromKey(event)).toBe(true)
}

/**
 * Simulates sign-out in ANOTHER tab when localStorage is physically at quota
 * so both `quilltip:reading-sign-out:v1` and `quilltip:reading-reset:v1` fail
 * to write (generation stays unchanged and this tab's in-memory turn is not
 * incremented by the other tab), while the other tab removes both lists.
 */
function otherTabSignOutRefusingBothCounters() {
  const genBefore = readingGeneration()
  localStorage.removeItem(READING_PLACE_KEY)
  localStorage.removeItem(LEGACY_PROGRESS_KEY)
  expect(readingGeneration()).toBe(genBefore)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  stopReadingWhen(null)
  clearToasts()
})

afterEach(() => {
  forgetReadingUndo()
  clearToasts()
  stopReadingWhen(null)
  vi.restoreAllMocks()
})

describe('Shelf reading Undo after session end with both counters refused (U1)', () => {
  it.each(['click', 'ctrl', 'meta'] as const)(
    'after stopReadingHere() (retire) with both counters refused and another reader’s place written within 6 s, %s does not restore the old place',
    (trigger) => {
      seedPlace('lamp', 10)
      const removed = removePlace('lamp')!
      expect(removed).not.toBeNull()
      offerUndo({
        reading: true,
        title: 'Removed from Reading',
        description: removed.title,
        undo: () => restorePlace(removed),
      })

      // Another tab signs out under full storage (both counters refused),
      // this Shelf tab retires in memory, and a new reader saves `door`
      // within the 6 s Undo window (making READING_PLACE_KEY non-null again).
      otherTabSignOutRefusingBothCounters()
      stopReadingHere()
      seedPlace('door', 20)
      expect(placed()).toEqual(['door'])

      if (trigger === 'click') clickUndoAction()
      else pressUndoKey(trigger)

      expect(placed()).toEqual(['door'])
      expect(progressed()).toEqual(['door'])
    }
  )

  it.each(['click', 'ctrl', 'meta'] as const)(
    'before retire() via stopReadingWhen() (suspended Shelf tab) with both counters refused and another reader’s place written within 6 s, %s does not restore the old place',
    (trigger) => {
      let ended = false
      stopReadingWhen(() => ended)
      seedPlace('lamp', 10)
      const removed = removePlace('lamp')!
      offerUndo({
        reading: true,
        title: 'Removed from Reading',
        description: removed.title,
        undo: () => restorePlace(removed),
      })

      otherTabSignOutRefusingBothCounters()
      ended = true
      seedPlace('door', 20)

      if (trigger === 'click') clickUndoAction()
      else pressUndoKey(trigger)

      expect(placed()).toEqual(['door'])
      expect(progressed()).toEqual(['door'])
    }
  )
})

describe('normal reading Undo and non-reading Undo stay unaffected', () => {
  it.each(['click', 'ctrl', 'meta'] as const)(
    'normal reading Undo restores both stores via %s when no session ended',
    (trigger) => {
      seedPlace('lamp', 10)
      const removed = removePlace('lamp')!
      expect(placed()).toEqual([])
      expect(progressed()).toEqual([])
      offerUndo({
        reading: true,
        title: 'Removed from Reading',
        description: removed.title,
        undo: () => restorePlace(removed),
      })

      if (trigger === 'click') clickUndoAction()
      else pressUndoKey(trigger)

      expect(placed()).toEqual(['lamp'])
      expect(progressed()).toEqual(['lamp'])
    }
  )

  it.each(['click', 'ctrl', 'meta'] as const)(
    'Undo of a removal that is not about reading (e.g. kept line) still runs via %s even after stopReadingHere() and stopReadingWhen(() => true)',
    (trigger) => {
      const restoreKept = vi.fn()
      stopReadingWhen(() => true)
      offerUndo({
        title: 'Line removed',
        description: 'From your kept lines.',
        undo: restoreKept,
      })
      stopReadingHere()

      if (trigger === 'click') clickUndoAction()
      else pressUndoKey(trigger)

      expect(restoreKept).toHaveBeenCalledTimes(1)
    }
  )
})
