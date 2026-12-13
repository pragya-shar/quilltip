import { describe, expect, test } from 'vitest'
import { skipListHere } from '../../components/today/finished'
import { latestToShow } from '../../components/today/latestRow'
import {
  chooseOwn,
  keptForVisit,
  ownAnswer,
} from '../../components/today/ownRows'
import { paymentsStore, type PaymentsState } from '../../lib/payments/store'

const PAIR = 'user1|session1'

/** The store as the payments shell leaves it, signed in, with `patch`. */
const signedIn = (patch: Partial<PaymentsState>): PaymentsState => ({
  ...paymentsStore.get(),
  auth: 'signed-in',
  ...patch,
})

describe('a row of the person’s own', () => {
  test('is known while the store is bound to the token’s session', () => {
    const bound = signedIn({ owner: PAIR, session: PAIR, engine: 'ready' })
    expect(ownAnswer(bound, 'row')).toBe('row')
    expect(ownAnswer(bound, null)).toBeNull()
    expect(ownAnswer(bound, undefined)).toBeUndefined()
  })

  test('is not known while the store is not bound, even with an answer', () => {
    // Not claimed yet, or claimed for another session than the token's.
    for (const unbound of [
      signedIn({ owner: null, session: PAIR, engine: 'loading' }),
      signedIn({ owner: 'user2|session2', session: PAIR, engine: 'ready' }),
      signedIn({ owner: PAIR, session: null, engine: 'ready' }),
    ])
      expect(ownAnswer(unbound, 'row')).toBeUndefined()
  })

  test('is absent when the payments engine failed and never binds', () => {
    const failed = signedIn({ owner: null, session: PAIR, engine: 'failed' })
    expect(ownAnswer(failed, 'row')).toBeNull()
  })
})

describe('which row fills the one space', () => {
  const row = {}

  test('the followed writer’s article, then the draft, then none', () => {
    expect(
      chooseOwn({ tips: null, latest: row, draft: row }, undefined, false)
    ).toBe('latest')
    expect(
      chooseOwn({ tips: null, latest: null, draft: row }, undefined, false)
    ).toBe('draft')
    expect(
      chooseOwn({ tips: null, latest: null, draft: null }, undefined, false)
    ).toBeNull()
  })

  test('tips the writer has not seen come first', () => {
    expect(
      chooseOwn({ tips: row, latest: row, draft: row }, undefined, false)
    ).toBe('tips')
    expect(
      chooseOwn({ tips: undefined, latest: row, draft: row }, undefined, false)
    ).toBeUndefined()
  })

  test('it waits for an answer that would come first, and not for ever', () => {
    const rows = { tips: null, latest: undefined, draft: row }
    expect(chooseOwn(rows, undefined, false)).toBeUndefined()
    expect(chooseOwn(rows, undefined, true)).toBe('draft')
    // Nothing to show yet, and one not known: the space is not given back.
    expect(
      chooseOwn({ tips: null, latest: undefined, draft: null }, undefined, true)
    ).toBeUndefined()
  })

  test('a row that shows is not replaced while it has something to say', () => {
    expect(
      chooseOwn({ tips: null, latest: row, draft: row }, 'draft', true)
    ).toBe('draft')
    expect(
      chooseOwn({ tips: null, latest: row, draft: null }, 'draft', true)
    ).toBe('latest')
  })
})

describe('the tips row stays for the visit', () => {
  const kept = { owner: PAIR, row: 'A field of rye' }

  test('after Balance showed the tips, or while the answer is read again', () => {
    expect(keptForVisit(null, kept, PAIR)).toBe('A field of rye')
    expect(keptForVisit(undefined, kept, PAIR)).toBe('A field of rye')
  })

  test('a newer tip takes its words', () => {
    expect(keptForVisit('The long road', kept, PAIR)).toBe('The long road')
  })

  test('never for another person, or for no one', () => {
    expect(keptForVisit(null, kept, 'user2|session2')).toBeNull()
    expect(keptForVisit(undefined, kept, 'user2|session2')).toBeUndefined()
    expect(keptForVisit(null, kept, null)).toBeNull()
    expect(keptForVisit(null, { owner: null, row: 'x' }, null)).toBeNull()
  })

  test('nothing showed: nothing stays', () => {
    expect(keptForVisit(null, null, PAIR)).toBeNull()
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
    })
    expect(
      latestToShow({
        ...answer,
        writer: { name: 'Wilhelmina-Alexandra-Josephine Okonkwo' },
      })?.writer
    ).toBe('the writer')
    expect(latestToShow(null)).toBeNull()
    expect(latestToShow(undefined)).toBeUndefined()
  })
})
