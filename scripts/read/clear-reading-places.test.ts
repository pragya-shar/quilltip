// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  OPENED_COOKIE,
  READING_PLACE_KEY,
  clearReadingPlaces,
  cookieIds,
  markOpened,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'

describe('reading places belong to the browser', () => {
  it('records opened and finished articles, and clears all of it', () => {
    localStorage.setItem('quilltip:reading-progress:v1', '[]')
    markOpened('a1')
    markOpened('a2')
    savePlace({
      articleId: 'a2',
      href: '/t/a2',
      title: 'A2',
      sentence: 'S.',
      percent: 1,
      updatedAt: 1,
      finished: true,
    })
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual(['a2', 'a1'])
    expect(cookieIds(document.cookie, 'qt_finished')).toEqual(['a2'])
    expect(readPlaces()).toHaveLength(1)

    clearReadingPlaces()
    expect(localStorage.getItem(READING_PLACE_KEY)).toBeNull()
    expect(localStorage.getItem('quilltip:reading-progress:v1')).toBeNull()
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
    expect(cookieIds(document.cookie, 'qt_finished')).toEqual([])
  })
})

describe('sign-out clears the reading places', () => {
  it('and what this tab keeps of each visit', async () => {
    const { VISITS_KEY, noteVisit, visit } = await import('@/hooks/read/visit')
    const { cleanups } = await import('@/shell/signOut/read')
    history.replaceState({ __NA: true }, '')
    noteVisit({ landed: 1, reader: 'text' })
    expect(sessionStorage.getItem(VISITS_KEY)).toContain('text')
    const cleanup = cleanups.find((c) => c.name === 'reading places')!
    await cleanup.run({ unfinished: [] })
    expect(sessionStorage.getItem(VISITS_KEY)).toBeNull()
    expect(visit()?.reader).toBeUndefined()
  })

  it('runs through the shell sign-out registry', async () => {
    const { cleanups } = await import('@/shell/signOut/read')
    markOpened('a1')
    localStorage.setItem(READING_PLACE_KEY, '[]')
    const cleanup = cleanups.find((c) => c.name === 'reading places')!
    await cleanup.run({ unfinished: [] })
    expect(localStorage.getItem(READING_PLACE_KEY)).toBeNull()
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
  })
})

it('a cookie-only clear also invalidates suspended visits and the no-storage history fallback', async () => {
  const { noteVisit, visit, VISITS_KEY } = await import('@/hooks/read/visit')
  const { VISIT_FIELD } = await import('@/system/modalHistory')
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState({ __NA: true }, '')
  markOpened('first')
  noteVisit({ reader: 'text', place: { ratio: 0.55, offset: 0.3 } })
  const stale = visit()
  expect(stale?.reader).toBe('text')
  expect(localStorage.getItem(READING_PLACE_KEY)).toBeNull()
  expect(clearReadingPlaces()).toBe(true)
  expect(visit()).toBeNull()
  history.replaceState({ __NA: true, [VISIT_FIELD]: stale }, '')
  expect(visit()).toBeNull()
  noteVisit({ reader: 'top' })
  expect(visit()?.place).toBeUndefined()
  expect(history.state.__NA).toBe(true)
  expect(JSON.parse(sessionStorage.getItem(VISITS_KEY)!)).toHaveLength(1)
})
