import { describe, expect, test } from 'vitest'
import { skipListHere } from '../../components/today/finished'
import { latestToShow } from '../../components/today/latestRow'
import { FOLLOWED_MS } from '../../components/today/rowsMemory'
import { chooseOwn, keptForVisit } from '../../components/today/ownRows'

describe('which row fills the one space', () => {
  const row = {}

  test('the followed writer’s article, then the draft, then none', () => {
    expect(
      chooseOwn(
        { tips: null, thanks: null, latest: row, draft: row },
        undefined,
        false
      )
    ).toBe('latest')
    expect(
      chooseOwn(
        { tips: null, thanks: null, latest: null, draft: row },
        undefined,
        false
      )
    ).toBe('draft')
    expect(
      chooseOwn(
        { tips: null, thanks: null, latest: null, draft: null },
        undefined,
        false
      )
    ).toBeNull()
  })

  test('tips the writer has not seen come first', () => {
    expect(
      chooseOwn(
        { tips: row, thanks: null, latest: row, draft: row },
        undefined,
        false
      )
    ).toBe('tips')
    expect(
      chooseOwn(
        { tips: undefined, thanks: null, latest: row, draft: row },
        undefined,
        false
      )
    ).toBeUndefined()
  })

  test('it waits for an answer that would come first, and not for ever', () => {
    const rows = { tips: null, thanks: null, latest: undefined, draft: row }
    expect(chooseOwn(rows, undefined, false)).toBeUndefined()
    expect(chooseOwn(rows, undefined, true)).toBe('draft')
    // Nothing to show yet, and one not known: the space is not given back.
    expect(
      chooseOwn(
        { tips: null, thanks: null, latest: undefined, draft: null },
        undefined,
        true
      )
    ).toBeUndefined()
  })

  test('a row that shows is not replaced while it has something to say', () => {
    expect(
      chooseOwn(
        { tips: null, thanks: null, latest: row, draft: row },
        'draft',
        true
      )
    ).toBe('draft')
    expect(
      chooseOwn(
        { tips: null, thanks: null, latest: row, draft: null },
        'draft',
        true
      )
    ).toBe('latest')
  })
})

describe('the tips row stays for the visit', () => {
  const kept = { account: 'user1', row: 'A field of rye' }

  test('after Balance showed the tips, or while the answer is read again', () => {
    expect(keptForVisit(null, kept, 'user1')).toBe('A field of rye')
    expect(keptForVisit(undefined, kept, 'user1')).toBe('A field of rye')
  })

  test('a newer tip takes its words', () => {
    expect(keptForVisit('The long road', kept, 'user1')).toBe('The long road')
  })

  test('never for another person, or for no one', () => {
    expect(keptForVisit(null, kept, 'user2')).toBeNull()
    expect(keptForVisit(undefined, kept, 'user2')).toBeUndefined()
    expect(keptForVisit(null, kept, null)).toBeNull()
    expect(keptForVisit(undefined, kept, undefined)).toBeUndefined()
  })

  test('nothing showed: nothing stays', () => {
    expect(keptForVisit(null, null, 'user1')).toBeNull()
  })
})

describe('what the followed writer’s row asks and says', () => {
  const OPENED = 'k57opened000000001'
  const FINISHED = 'k57finished0000001'

  test('it leaves out what the server leaves out: finished, then opened', () => {
    expect(
      skipListHere(
        `theme=dark; qt_opened=${OPENED},${FINISHED}; qt_finished=${FINISHED}`
      )
    ).toEqual([FINISHED, OPENED])
    expect(skipListHere('')).toEqual([])
    expect(skipListHere('xqt_opened=k57opened000000001')).toEqual([])
  })

  const answer = {
    articleId: OPENED,
    title: 'What the river kept',
    href: '/tomas/what-the-river-kept',
    writer: { name: 'Tomás Rivera' },
  }

  test('it names the writer as a receipt does', () => {
    expect(latestToShow(answer)).toEqual({
      articleId: OPENED,
      title: 'What the river kept',
      href: '/tomas/what-the-river-kept',
      writer: 'Tomás',
      newest: true,
    })
    expect(
      latestToShow({
        ...answer,
        writer: { name: 'Wilhelmina-Alexandra-Josephine Okonkwo' },
      })?.writer
    ).toBe('the writer')
    expect(latestToShow({ ...answer, newest: false })?.newest).toBe(false)
    expect(latestToShow(null)).toBeNull()
    expect(latestToShow(undefined)).toBeUndefined()
  })

  test('an article opened already shows for a day after the follow, then not', () => {
    const opened = { ...answer, followedAt: 1_000 }
    expect(latestToShow(opened, 1_000 + FOLLOWED_MS - 1)?.title).toBe(
      answer.title
    )
    expect(latestToShow(opened, 1_000 + FOLLOWED_MS)).toBeNull()
  })
})
