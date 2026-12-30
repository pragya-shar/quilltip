import { beforeEach, describe, expect, test } from 'vitest'
import {
  readingNow,
  readShelfPlaces,
  removePlace,
  restorePlace,
} from '../../components/shelf/places'
import { dayLabel } from '../../components/shelf/when'
import { READING_PLACE_KEY } from '../../components/today/readingPlace'

/** A storage over a plain record, for the browser store. */
function fakeStorage() {
  const items = new Map<string, string>()
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
    clear: () => items.clear(),
    key: (i: number) => [...items.keys()][i] ?? null,
    get length() {
      return items.size
    },
  } as Storage
}

const place = (id: string, over: object = {}) => ({
  articleId: id,
  href: `/w/${id}`,
  title: `Title ${id}`,
  sentence: 'A sentence.',
  percent: 0.4,
  updatedAt: 10,
  finished: false,
  ...over,
})

beforeEach(() => {
  globalThis.localStorage = fakeStorage()
})

describe('reading places on the Shelf', () => {
  test('removes the scroll offset too, restores it only on Undo and never overwrites newer work', async () => {
    const { saveReadingProgress, readReadingProgress } =
      await import('../../lib/articles/readingProgress')
    const a = place('a', { at: 43, gap: 107 })
    const pos = { id: 'a', offset: 0.25, ratio: 0.35 }
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify([a, place('b')]))
    saveReadingProgress(pos)
    const removed = removePlace('a')!
    expect(readReadingProgress()).toEqual([])
    restorePlace(removed)
    expect(readReadingProgress()).toEqual([pos])
    expect(JSON.parse(localStorage.getItem(READING_PLACE_KEY)!)[0]).toEqual(a)
    removePlace('a')
    localStorage.setItem(
      READING_PLACE_KEY,
      JSON.stringify([place('a', { updatedAt: 62 })])
    )
    saveReadingProgress({ ...pos, offset: 0.5 })
    restorePlace(removed)
    expect(readReadingProgress()[0]?.offset).toBe(0.5)
    expect(readShelfPlaces()[0]?.updatedAt).toBe(62)
  })

  test('retries the clear marker after a full store has made room', async () => {
    const { clearReadingPlaces, readingGeneration } =
      await import('../../hooks/read/readingPlace')
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify([place('a')]))
    const write = localStorage.setItem
    localStorage.setItem = (k, v) => {
      if (localStorage.getItem(READING_PLACE_KEY)) throw Error('quota')
      write(k, v)
    }
    expect(clearReadingPlaces()).toBe(true)
    expect(readingGeneration()).toBe(1)
  })

  test('shows started, unfinished places with a title, newest first as stored', () => {
    localStorage.setItem(
      READING_PLACE_KEY,
      JSON.stringify([
        place('a'),
        place('b', { finished: true, percent: 1 }),
        place('c', { percent: 0 }),
        place('d', { title: '  ' }),
        place('e', { href: '//evil.test/x' }),
        place('f'),
      ])
    )
    expect(readShelfPlaces().map((p) => p.articleId)).toEqual(['a', 'f'])
  })

  test('removing one article leaves every other exact position intact, including above a picture', () => {
    const positions = [
      place('first', { at: 0, gap: 0, updatedAt: 3 }),
      place('second', { at: 871, gap: 32.5, updatedAt: 1 }),
    ]
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify(positions))
    const removed = removePlace('first')!
    expect(readShelfPlaces()).toEqual(positions.slice(1))
    restorePlace(removed)
    expect(readShelfPlaces()).toEqual(positions)
    removePlace('first')
    localStorage.removeItem(READING_PLACE_KEY)
    restorePlace(removed)
    expect(localStorage.getItem(READING_PLACE_KEY)).toBeNull()
    const newer = place('first', { at: 451, updatedAt: 10 })
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify([newer]))
    restorePlace(removed)
    expect(readShelfPlaces()).toEqual([newer])
  })

  test('a corrupt store reads as nothing', () => {
    localStorage.setItem(READING_PLACE_KEY, '{not json')
    expect(readShelfPlaces()).toEqual([])
    expect(readingNow([])).toEqual([])
  })

  test('removing keeps every other entry exactly; restoring puts it back in order', () => {
    const stored = [
      place('a', { updatedAt: 30 }),
      place('b', { updatedAt: 20, finished: true, percent: 1 }),
      place('c', { updatedAt: 10 }),
    ]
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify(stored))
    const removed = removePlace('b')
    expect(removed?.articleId).toBe('b')
    expect(
      JSON.parse(localStorage.getItem(READING_PLACE_KEY)!).map(
        (p: { articleId: string }) => p.articleId
      )
    ).toEqual(['a', 'c'])
    restorePlace(removed!)
    expect(JSON.parse(localStorage.getItem(READING_PLACE_KEY)!)).toEqual(stored)
    expect(removePlace('missing')).toBeNull()
  })
})

describe('day labels', () => {
  const now = new Date(2026, 10, 28, 15).getTime()
  test.each([
    [new Date(2026, 10, 28, 1).getTime(), 'Today'],
    [new Date(2026, 10, 27, 23).getTime(), 'Yesterday'],
    [new Date(2026, 10, 25, 12).getTime(), 'Wed'],
    [new Date(2026, 10, 14, 12).getTime(), 'Nov 14'],
  ])('%s is %s', (at, label) => {
    expect(dayLabel(at, now)).toBe(label)
  })
})
