import { describe, expect, test } from 'vitest'
import { READING_PLACE_KEY } from '../../components/today/readingPlace'
import {
  FOLLOWED_MS,
  ROWS_MEMORY_KEY,
  reservation,
  reserveScript,
} from '../../components/today/rowsMemory'
import { PRE_PAINT_SCRIPT } from '../../shell/prePaint'
import { currentPlace } from '../../components/today/resume'
import { isSitePath, parsePlaces } from '../../components/today/readingPlace'

/** A storage over a plain record, as the inline script and the island see it. */
function storage(items: Record<string, string>): Storage {
  const keys = Object.keys(items)
  return {
    get length() {
      return keys.length
    },
    key: (i: number) => keys[i] ?? null,
    getItem: (k: string) => items[k] ?? null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
  }
}

/**
 * Runs the shell's pre-paint script, then Today's, as the page does, and
 * returns what Today reserved and whether the shell marked a session.
 */
function runScripts(
  items: Record<string, string>,
  cookie = '',
  notOffered?: string[]
) {
  const attrs = new Map<string, string>()
  const root = {
    dataset: {} as Record<string, string>,
    setAttribute: (name: string, value: string) => attrs.set(name, value),
    getAttribute: (name: string) => attrs.get(name) ?? null,
  }
  const document = { documentElement: root, cookie }
  const store = storage(items)
  new Function('localStorage', 'document', PRE_PAINT_SCRIPT)(store, document)
  new Function(
    'localStorage',
    'document',
    reserveScript(READING_PLACE_KEY, notOffered)
  )(store, document)
  return {
    sessionHeld: attrs.get('data-session') === 'held',
    reserved: {
      place: attrs.has('data-today-place'),
      own: attrs.has('data-today-own'),
    },
  }
}

const place = (over: object = {}) => ({
  articleId: 'k57a1b2c3d4e5f6g7',
  href: '/noor/kitchen',
  title: 'Notes on a borrowed kitchen',
  sentence: 'Every kitchen has a drawer.',
  percent: 0.46,
  updatedAt: 2,
  finished: false,
  ...over,
})

const LATEST = 'k57latest000000001'
const held = { __convexAuthJWT_x: 't' }

const cases: [string, Record<string, string>, string?][] = [
  ['nothing stored', {}],
  ['a started place', { [READING_PLACE_KEY]: JSON.stringify([place()]) }],
  [
    'a finished place',
    { [READING_PLACE_KEY]: JSON.stringify([place({ finished: true })]) },
  ],
  [
    'a title of spaces',
    { [READING_PLACE_KEY]: JSON.stringify([place({ title: '   ' })]) },
  ],
  [
    'a title of the letter s',
    { [READING_PLACE_KEY]: JSON.stringify([place({ title: 'ss' })]) },
  ],
  [
    'an off-site link',
    { [READING_PLACE_KEY]: JSON.stringify([place({ href: '//evil.test/x' })]) },
  ],
  [
    'a backslash link',
    {
      [READING_PLACE_KEY]: JSON.stringify([place({ href: '/\\evil.test/x' })]),
    },
  ],
  [
    'a tab link',
    {
      [READING_PLACE_KEY]: JSON.stringify([place({ href: '/\t/evil.test/x' })]),
    },
  ],
  [
    'a newline link',
    {
      [READING_PLACE_KEY]: JSON.stringify([place({ href: '/\n/evil.test/x' })]),
    },
  ],
  [
    '20 valid finished places before an unfinished one',
    {
      [READING_PLACE_KEY]: JSON.stringify([
        { bad: true },
        ...Array.from({ length: 20 }, (_, i) =>
          place({ articleId: `done${i}`, finished: true, percent: 1 })
        ),
        place(),
      ]),
    },
  ],
  [
    'an unfinished place after an invalid one',
    {
      [READING_PLACE_KEY]: JSON.stringify([
        place({ href: '/\\evil.test/x' }),
        place({ articleId: 'k2' }),
      ]),
    },
  ],
  [
    'not started',
    { [READING_PLACE_KEY]: JSON.stringify([place({ percent: 0 })]) },
  ],
  ['corrupt places', { [READING_PLACE_KEY]: '{not json' }],
  ['a remembered draft, signed out', { [ROWS_MEMORY_KEY]: '{"draft":true}' }],
  [
    'a remembered draft with a session',
    { [ROWS_MEMORY_KEY]: '{"draft":true}', __convexAuthJWT_x: 't' },
  ],
  ['a session, no draft shown before', { __convexAuthJWT_x: 't' }],
  [
    'a remembered article with a session',
    { [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST }), ...held },
    'qt_opened=k57other0000000001',
  ],
  [
    'a remembered article, signed out',
    { [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST }) },
  ],
  [
    'a remembered article opened since',
    { [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST }), ...held },
    `qt_opened=k57other0000000001,${LATEST}`,
  ],
  [
    'a remembered article opened since, and a draft',
    {
      [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST, draft: true }),
      ...held,
    },
    `qt_opened=${LATEST}`,
  ],
  [
    'a remembered article another cookie names',
    { [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST }), ...held },
    `theme=${LATEST}; xqt_opened=${LATEST}; qt_opened=k57other0000000001`,
  ],
  [
    'a remembered article inside a longer id',
    { [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST }), ...held },
    `qt_opened=${LATEST}0,0${LATEST}; qt_finished=x${LATEST}x`,
  ],
  [
    'a remembered article encoded, after a broken entry',
    { [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST }), ...held },
    `qt_finished=%E0%A4%A,NOT-AN-ID,%6B${LATEST.slice(1)}`,
  ],
  [
    'a remembered article past the twenty ids that are read',
    { [ROWS_MEMORY_KEY]: JSON.stringify({ latest: LATEST }), ...held },
    `qt_opened=${Array.from({ length: 20 }, (_, i) => `k57other00000000${10 + i}`).join()},${LATEST}`,
  ],
  [
    'a remembered article that is not an id',
    { [ROWS_MEMORY_KEY]: '{"latest":7}', ...held },
  ],
  [
    'remembered tips with a session',
    { [ROWS_MEMORY_KEY]: '{"tips":true}', ...held },
  ],
  ['remembered tips, signed out', { [ROWS_MEMORY_KEY]: '{"tips":true}' }],
  [
    'a thanks that waits',
    { [ROWS_MEMORY_KEY]: '{"thanks":{"at":5,"tip":"receipt1"}}', ...held },
  ],
  [
    'a thanks that waits, from before it kept the time',
    { [ROWS_MEMORY_KEY]: '{"thanks":true}', ...held },
  ],
  [
    'tips seen since, nothing else',
    { [ROWS_MEMORY_KEY]: '{"tips":false}', ...held },
  ],
  [
    'a follow a moment ago, its article opened',
    {
      [ROWS_MEMORY_KEY]: JSON.stringify({
        latest: LATEST,
        followed: Date.now(),
      }),
      ...held,
    },
    `qt_opened=${LATEST}`,
  ],
  [
    'a follow two days ago',
    {
      [ROWS_MEMORY_KEY]: JSON.stringify({
        followed: Date.now() - 2 * FOLLOWED_MS,
      }),
      ...held,
    },
  ],
  [
    'a follow that is no time',
    { [ROWS_MEMORY_KEY]: '{"followed":"x"}', ...held },
  ],
  ['rows memory that is not an object', { [ROWS_MEMORY_KEY]: '7', ...held }],
]

describe('the pre-paint script reserves what the rows island will show', () => {
  test.each(cases)('%s', (_, items, cookie) => {
    const { sessionHeld, reserved } = runScripts(items, cookie)
    const expected = reservation(
      sessionHeld,
      storage(items),
      currentPlace(parsePlaces(items[READING_PLACE_KEY] ?? null)) !== null,
      cookie ?? ''
    )
    expect(reserved).toEqual(expected)
  })

  test('the cases cover both rows reserved and not', () => {
    const results = cases.map(
      ([, items, cookie]) => runScripts(items, cookie).reserved
    )
    expect(results.some((r) => r.place)).toBe(true)
    expect(results.some((r) => r.own)).toBe(true)
    expect(results.some((r) => !r.place && !r.own)).toBe(true)
  })
})

describe('an article Today leads nobody to takes no space and no row', () => {
  const older = place({ articleId: 'k57older0000000001', updatedAt: 1 })
  const both = JSON.stringify([place(), older])

  test.each([
    ['nothing left out', [], place().articleId],
    ['the newest left out: the next one', [place().articleId], older.articleId],
    ['another article left out', ['k57other0000000001'], place().articleId],
    ['part of an id', [place().articleId.slice(1)], place().articleId],
    ['both left out', [place().articleId, older.articleId], null],
  ])('%s', (_, notOffered, shown) => {
    expect(currentPlace(parsePlaces(both), notOffered)?.articleId ?? null).toBe(
      shown
    )
    expect(
      runScripts({ [READING_PLACE_KEY]: both }, '', notOffered).reserved
    ).toEqual({ place: shown !== null, own: false })
  })
})

describe('what a remembered row still has to say', () => {
  const own = (memory: object, cookie: string) =>
    runScripts({ [ROWS_MEMORY_KEY]: JSON.stringify(memory), ...held }, cookie)
      .reserved.own

  test('a followed writer’s article keeps its space until it is opened here', () => {
    expect(own({ latest: LATEST }, '')).toBe(true)
    expect(own({ latest: LATEST }, `qt_opened=${LATEST}`)).toBe(false)
    expect(own({ latest: LATEST }, `qt_finished=${LATEST}`)).toBe(false)
  })

  test('only the reading cookies say what was opened, by the exact id', () => {
    expect(own({ latest: LATEST }, `session=${LATEST}`)).toBe(true)
    expect(own({ latest: LATEST }, `qt_opened=${LATEST}9`)).toBe(true)
    expect(
      own({ latest: LATEST }, `session=1; qt_opened=x,${LATEST}; theme=dark`)
    ).toBe(false)
  })

  test('a follow holds the space on the first visit after it, for a day', () => {
    const now = Date.now()
    expect(own({ followed: now }, '')).toBe(true)
    expect(own({ followed: now, latest: LATEST }, `qt_opened=${LATEST}`)).toBe(
      true
    )
    expect(own({ followed: now - FOLLOWED_MS - 1000 }, '')).toBe(false)
  })

  test('a draft keeps the space an opened article left', () => {
    expect(own({ latest: LATEST, draft: true }, `qt_opened=${LATEST}`)).toBe(
      true
    )
  })
})

describe('a stored link is used only when it stays on this site', () => {
  test.each([
    ['/noor/kitchen', true],
    ['/noor/kitchen?highlight=1#s-2-0', true],
    ['//evil.test/x', false],
    ['/\\evil.test/x', false],
    ['/\t/evil.test/x', false],
    ['/\n/evil.test/x', false],
    ['/\u0000/x', false],
    ['https://evil.test/x', false],
    ['javascript:alert(1)', false],
    ['noor/kitchen', false],
  ])('%j is a site path: %s', (href, ok) => {
    expect(isSitePath(href)).toBe(ok)
  })
})
