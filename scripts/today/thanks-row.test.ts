// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest'
import { thankerName } from '../../lib/payments/thanks'
import { chooseOwn, keptForVisit } from '../../components/today/ownRows'
import {
  readRowsMemory,
  reservation,
  reserveScript,
  ROWS_MEMORY_KEY,
  writeRowsMemory,
  type ThanksWaiting,
} from '../../components/today/rowsMemory'
import {
  THANKS_SHOW_MS,
  thanksToShow,
} from '../../components/today/thanksNotice'
import {
  noteThanksSeen,
  onThanksSeen,
  THANKS_SEEN_KEY,
  thanksSeenAt,
} from '../../components/today/thanksSeen'
import { TIPS_SEEN_ACCOUNTS } from '../../components/today/tipsSeen'

const NOW = 50 * 24 * 60 * 60 * 1000
const AT = NOW - 60_000

const received = (over: object = {}) => ({
  newestAt: AT,
  receiptId: 'receipt1',
  writerName: 'Tomás Reyes',
  article: { title: 'A field of rye', href: '/tomas/a-field-of-rye' },
  ...over,
})

describe('which row fills the one space, with a thanks', () => {
  const row = {}

  test('a writer’s own unseen tips lead, then a thanks, then the rest', () => {
    expect(
      chooseOwn(
        { tips: row, thanks: row, latest: row, draft: row },
        undefined,
        false
      )
    ).toBe('tips')
    expect(
      chooseOwn(
        { tips: null, thanks: row, latest: row, draft: row },
        undefined,
        false
      )
    ).toBe('thanks')
    expect(
      chooseOwn(
        { tips: null, thanks: null, latest: row, draft: row },
        undefined,
        false
      )
    ).toBe('latest')
  })

  test('the latest article and the draft wait for the thanks answer', () => {
    const rows = { tips: null, thanks: undefined, latest: row, draft: row }
    expect(chooseOwn(rows, undefined, false)).toBeUndefined()
    expect(chooseOwn(rows, undefined, true)).toBe('latest')
  })

  test('a thanks that comes later never takes a row that shows', () => {
    expect(
      chooseOwn(
        { tips: null, thanks: row, latest: row, draft: null },
        'latest',
        true
      )
    ).toBe('latest')
  })

  test('a pressed thanks stays for the visit, only for its account', () => {
    const kept = { account: 'reader1', row: 'thanks' }
    expect(keptForVisit(null, kept, 'reader1')).toBe('thanks')
    expect(keptForVisit(null, kept, 'reader2')).toBeNull()
  })
})

describe('what the thanks row says', () => {
  test('the writer’s first name, the article and its link', () => {
    expect(thanksToShow(received(), null, NOW)).toEqual({
      writer: 'Tomás',
      title: 'A field of rye',
      href: '/tomas/a-field-of-rye',
      newestAt: AT,
      tip: 'receipt1',
    })
    // A server from before it said which receipt.
    expect(
      thanksToShow(received({ receiptId: undefined }), null, NOW)?.tip
    ).toBeNull()
    expect(
      thanksToShow(
        received({ writerName: 'Wilhelmina-Alexandra-Josephine Okonkwo' }),
        null,
        NOW
      )?.writer
    ).toBe('The writer')
    expect(thanksToShow(received({ writerName: '' }), null, NOW)?.writer).toBe(
      'The writer'
    )
  })

  test('it names the writer as every other “thanked you” does', () => {
    for (const writerName of [
      'Tomás Reyes',
      'mara',
      '🌿 Mara Ito',
      'tomas@example.test',
      'Wilhelmina-Alexandra Okonkwo',
      'Wilhelmina-Alexandra-Josephine Okonkwo',
      '',
      '   ',
    ])
      expect(thanksToShow(received({ writerName }), null, NOW)?.writer).toBe(
        thankerName(writerName)
      )
  })

  test('it shows only for a thanks later than the last one seen', () => {
    expect(thanksToShow(received(), AT, NOW)).toBeNull()
    expect(thanksToShow(received(), AT + 1, NOW)).toBeNull()
    expect(thanksToShow(received(), AT - 1, NOW)).not.toBeNull()
  })

  test('a thanks older than 30 days never shows', () => {
    const old = (age: number) => received({ newestAt: NOW - age })
    expect(thanksToShow(old(THANKS_SHOW_MS), null, NOW)).not.toBeNull()
    expect(thanksToShow(old(THANKS_SHOW_MS + 1), null, NOW)).toBeNull()
    expect(thanksToShow(old(40 * 24 * 60 * 60 * 1000), null, NOW)).toBeNull()
  })

  test('no answer is not "none"', () => {
    expect(thanksToShow(undefined, null, NOW)).toBeUndefined()
    expect(thanksToShow(null, null, NOW)).toBeNull()
  })
})

describe('the seen time on this device', () => {
  beforeEach(() => localStorage.clear())

  test('another account’s seen time never hides this account’s row', () => {
    noteThanksSeen('reader2', AT + 10)
    expect(thanksSeenAt('reader1')).toBeNull()
    expect(thanksToShow(received(), thanksSeenAt('reader1'), NOW)).not.toBe(
      null
    )
    expect(thanksToShow(received(), thanksSeenAt('reader2'), NOW)).toBeNull()
    expect(thanksSeenAt(null)).toBeNull()
    expect(thanksSeenAt(undefined)).toBeNull()
  })

  test('it only moves forward, and keeps as many accounts as tips do', () => {
    noteThanksSeen('reader1', 500)
    noteThanksSeen('reader1', 400)
    expect(thanksSeenAt('reader1')).toBe(500)
    for (let n = 2; n <= TIPS_SEEN_ACCOUNTS + 1; n++)
      noteThanksSeen(`reader${n}`, n)
    expect(thanksSeenAt('reader1')).toBeNull()
    expect(
      Object.keys(JSON.parse(localStorage.getItem(THANKS_SEEN_KEY)!))
    ).toHaveLength(TIPS_SEEN_ACCOUNTS)
  })

  /** Today left a thanks that waits. */
  const waits = (thanks: ThanksWaiting) =>
    writeRowsMemory(localStorage, {
      account: 'reader1',
      draft: false,
      latest: null,
      tips: false,
      thanks,
      followed: null,
    })

  test('a press tells this page and ends the space the next visit holds', () => {
    waits({ at: AT, tip: 'receipt1' })
    let told = 0
    const stop = onThanksSeen(() => told++)
    noteThanksSeen('reader1', AT)
    stop()
    expect(told).toBe(1)
    expect(readRowsMemory(localStorage).thanks).toBe(false)
    expect(localStorage.getItem(ROWS_MEMORY_KEY)).toBeNull()
  })

  test('only the thanks that waits, or a later one, ends the wait', () => {
    const newest = { at: AT, tip: 'receipt21' }
    waits(newest)
    noteThanksSeen('reader1', AT - 1)
    expect(thanksSeenAt('reader1')).toBe(AT - 1)
    expect(readRowsMemory(localStorage).thanks).toEqual(newest)
    // Today shows it at the next visit: it is later than the one seen.
    expect(thanksToShow(received(), thanksSeenAt('reader1'), NOW)).not.toBe(
      null
    )
    noteThanksSeen('reader1', AT + 1)
    expect(readRowsMemory(localStorage).thanks).toBe(false)
  })

  test('a record from before it kept the time ends with any thanks', () => {
    localStorage.setItem(
      ROWS_MEMORY_KEY,
      JSON.stringify({ account: 'reader1', thanks: true })
    )
    expect(readRowsMemory(localStorage).thanks).toEqual({ at: 0, tip: null })
    noteThanksSeen('reader1', 1)
    expect(readRowsMemory(localStorage).thanks).toBe(false)
  })

  test.each([
    [false, false],
    [null, false],
    ['receipt1', false],
    [7, false],
    [{ tip: 'receipt1' }, false],
    [{ at: '5', tip: 'receipt1' }, false],
    [{ at: 5 }, { at: 5, tip: null }],
    [
      { at: 5, tip: 9 },
      { at: 5, tip: null },
    ],
    [
      { at: 5, tip: 'receipt1', more: 1 },
      { at: 5, tip: 'receipt1' },
    ],
  ])('a stored %j reads as %j', (stored, read) => {
    localStorage.setItem(ROWS_MEMORY_KEY, JSON.stringify({ thanks: stored }))
    expect(readRowsMemory(localStorage).thanks).toEqual(read)
  })

  test('a stored record that is not ours reads as nothing seen', () => {
    localStorage.setItem(THANKS_SEEN_KEY, '{broken')
    expect(thanksSeenAt('reader1')).toBeNull()
    noteThanksSeen('reader1', AT)
    expect(thanksSeenAt('reader1')).toBe(AT)
  })
})

describe('the space the next visit holds for a thanks', () => {
  /** Runs Today's inline script over `memory` with a held session. */
  function scriptReserves(memory: object) {
    const attrs = new Map<string, string>([['data-session', 'held']])
    const root = {
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      getAttribute: (name: string) => attrs.get(name) ?? null,
    }
    const items: Record<string, string> = {
      [ROWS_MEMORY_KEY]: JSON.stringify(memory),
    }
    const store = { getItem: (key: string) => items[key] ?? null }
    new Function('localStorage', 'document', reserveScript('none'))(store, {
      documentElement: root,
      cookie: '',
    })
    return attrs.has('data-today-own')
  }

  beforeEach(() => localStorage.clear())

  test.each([
    [{ at: AT, tip: 'receipt1' }, true],
    [{ at: AT }, true],
    // From before it kept the time.
    [true, true],
    [false, false],
    [undefined, false],
    [null, false],
    [{ tip: 'receipt1' }, false],
    [{ at: 'x' }, false],
    [7, false],
  ])(
    'a remembered thanks of %j holds the space: %s, in the script and the island',
    (thanks, holds) => {
      const memory = { account: 'reader1', thanks }
      expect(scriptReserves(memory)).toBe(holds)
      localStorage.setItem(ROWS_MEMORY_KEY, JSON.stringify(memory))
      expect(reservation(true, localStorage, false, '').own).toBe(holds)
      expect(reservation(false, localStorage, false, '').own).toBe(false)
    }
  )
})
