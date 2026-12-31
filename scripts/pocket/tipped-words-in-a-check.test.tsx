// @vitest-environment happy-dom
/**
 * "Words readers tipped" while the page asks again whether the writer's
 * sign-in stands. Afterwards the same tips are listed and the opened line is
 * open, from the server's new answer, which is asked for as many tips as were
 * shown and for no more than it gives at a time. Nothing of the list is on the
 * page before that answer, and nothing of it outlives the account.
 */
import { createElement as h, useState } from 'react'
import { ConvexProvider } from 'convex/react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { useLiveTippedWords, WORDS_PAGE } from '@/lib/pocket/liveTippedWords'
import type { WordsEntry } from '@/lib/pocket/tippedWords'
import { preloadSheet } from '@/shell/sheets/loadSheet'
import { sheetStack } from '@/shell/sheetStack'
import {
  ANOTHER,
  CHECKED,
  HERE,
  NEW_SESSION,
  OUT,
  PRESSES,
  become,
  button,
  closePage,
  covered,
  dialog,
  document_,
  frames,
  inOneCommit,
  liveReads,
  open,
  openPage,
  wait,
} from '../system/account-page'

vi.mock('convex/react', async (actual) => ({
  ...(await actual<typeof import('convex/react')>()),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
}))

vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/pocket/words/words.css', () => ({}))

const FERRY = 'article-ferry'
const LEDGER = 'article-ledger'
/** The words of the tip that came `n`th. */
const words = (n: number) => `Crossing number ${n}.`

const tip = (n: number, article = FERRY): WordsEntry => ({
  id: `tip-${n}` as WordsEntry['id'],
  requestId: null,
  role: 'writer',
  counterparty: { name: 'A reader', username: null },
  article: {
    id: article as WordsEntry['article']['id'],
    title: 'What the ferry cost',
    slug: 'ferry',
    authorUsername: null,
  },
  passage: words(n),
  amountCents: 10,
  netCents: 9.75,
  paidCents: 10,
  paidNetCents: 9.75,
  feeCents: 0.25,
  unpaidCents: 0,
  unpaidNetCents: 0,
  state: 'on-chain',
  notPaidReason: null,
  at: n,
  txHash: null,
  baseUnits: { token: 'XLM', gross: '4000000', net: '3900000' },
  on: 'words',
  line: `line-${n}`,
  start: n,
  out: false,
  paidNetUnits: '3900000',
})

/** The writer's tips, newest first. */
let tips: WordsEntry[]
/** Where the words of a tip stand now. */
let place: unknown
let reads: ReturnType<typeof liveReads>
/** How many tips each question asked for, and from which one on. */
const asked = () =>
  reads.asked
    .filter(({ name }) => name === 'activity:tippedWords')
    .map(({ args }) => {
      const { numItems, cursor } = args.paginationOpts as {
        numItems: number
        cursor: string | null
      }
      return [numItems, cursor === null ? 0 : Number(cursor)]
    })

beforeAll(async () => {
  await import('@/components/pocket/wordsSheet')
  await preloadSheet('tipped-words')
}, 60_000)
beforeEach(async () => {
  tips = Array.from({ length: 80 }, (_, n) => tip(80 - n))
  place = { at: 'here', href: '/ferry#w-then' }
  reads = liveReads(({ name, args }) => {
    if (name !== 'activity:tippedWords') return place
    const { numItems, cursor } = args.paginationOpts as {
      numItems: number
      cursor: string | null
    }
    const own = tips.filter(
      ({ article }) => !args.articleId || article.id === args.articleId
    )
    // As the server: 50 at most, and done only where fewer were left.
    const from = Number(cursor ?? 0)
    const page = own.slice(from, from + Math.min(50, numItems))
    return {
      page,
      isDone: page.length < numItems,
      continueCursor: String(from + page.length),
    }
  })
  openPage((page) => h(ConvexProvider, { client: reads as never }, page))
  await become(HERE)
})
afterEach(closePage)

const openList = async (articleId: string | null = null) => {
  await open('tipped-words', articleId ? { articleId } : {})
  await wait(0)
}
const older = async () => {
  await PRESSES.finger(button('Show older tips')!)
  await wait(0)
}
const listed = () =>
  [...document.querySelectorAll('.qt-words__words')].map((el) => el.textContent)
/** The words of the tips from the `first`th to the `last`th, newest first. */
const from = (first: number, last: number) =>
  Array.from({ length: first - last + 1 }, (_, n) => words(first - n))
const line = (n: number) => button(words(n))!

const check = async (after = 1_000) => {
  await become(CHECKED)
  reads.after = () => after
  reads.asked.length = 0
}

describe('the same writer', () => {
  it.each([
    ['in the same session', HERE],
    ['in a new session', NEW_SESSION],
  ])(
    'finds the older tips and the opened line, from the new answer, %s',
    async (_, back) => {
      await openList()
      expect(asked()).toEqual([[25, 0]])
      await older()
      expect(listed()).toEqual(from(80, 31))
      await PRESSES.finger(line(40))
      expect(line(40).getAttribute('aria-expanded')).toBe('true')

      await check()
      // One more tip meanwhile.
      tips = [tip(81), ...tips]
      frames.length = 0
      inOneCommit(back)
      await wait(999)
      expect(covered()).toBe(true)
      for (const frame of frames) expect(frame).not.toContain('Crossing number')

      await wait(1)
      expect(covered()).toBe(false)
      expect(asked()).toEqual([[50, 0]])
      expect(listed()).toEqual(from(81, 32))
      expect(line(40).getAttribute('aria-expanded')).toBe('true')
    }
  )

  it('is asked for as many as were shown and no more, first a page', async () => {
    await openList()
    await check()
    await become(HERE)
    await wait(1_000)
    expect(asked()).toEqual([[WORDS_PAGE, 0]])
    expect(listed()).toEqual(from(80, 56))
  })

  it('is asked for a page also where no tip was listed', async () => {
    tips = []
    await openList()
    expect(dialog()!.textContent).toContain('No tips are listed here yet.')
    await check(0)
    tips = [tip(1)]
    await become(HERE)
    await wait(0)
    expect(asked()).toEqual([[WORDS_PAGE, 0]])
    expect(listed()).toEqual([words(1)])
  })

  it('reads 50 at most, and an older page goes on from there with no tip twice', async () => {
    await openList()
    await older()
    await older()
    expect(listed()).toEqual(from(80, 6))
    await check(0)
    await become(HERE)
    await wait(0)
    expect(listed()).toEqual(from(80, 31))
    await wait(1_000)
    await older()
    expect(asked()).toEqual([
      [50, 0],
      [25, 50],
    ])
    expect(listed()).toEqual(from(80, 6))
    // The 51st, and nothing twice.
    expect(listed()[50]).toBe(words(30))
    expect(new Set(listed()).size).toBe(75)
  })

  it('is not offered older tips where all were listed', async () => {
    tips = tips.slice(0, 30)
    await openList()
    await older()
    expect(listed()).toHaveLength(30)
    expect(button('Show older tips')).toBeUndefined()
    await check(0)
    await become(HERE)
    await wait(0)
    expect(listed()).toHaveLength(30)
    expect(button('Show older tips')).toBeUndefined()
  })

  it('reads where the words stand anew: the article can have changed', async () => {
    await openList(FERRY)
    await PRESSES.finger(line(80))
    await wait(0)
    expect(document_()).toContain('/ferry#w-then')
    await check(0)
    place = { at: 'gone', href: '/ferry' }
    await become(HERE)
    await wait(0)
    await wait(0)
    expect(line(80).getAttribute('aria-expanded')).toBe('true')
    expect(document_()).not.toContain('/ferry#w-then')
    expect(dialog()!.textContent).toContain(
      'These words are not in the article now.'
    )
  })

  it.each(Object.entries(PRESSES))(
    'presses nothing by %s as the list comes back',
    async (_, press) => {
      await openList()
      await check(0)
      await become(HERE)
      await wait(0)
      await press(line(80))
      await press(button('Show older tips')!)
      expect(line(80).getAttribute('aria-expanded')).toBe('false')
      expect(asked()).toEqual([[25, 0]])
    }
  )
})

describe('the list is one account’s', () => {
  it.each([
    ['nobody', OUT],
    ['another account', ANOTHER],
  ])('the check ends with %s: no frame holds it', async (_, end) => {
    await openList()
    await check(0)
    frames.length = 0
    inOneCommit(end)
    expect(sheetStack.isOpen('tipped-words')).toBe(false)
    await wait(2_000)
    for (const frame of [...frames, document_()])
      expect(frame).not.toContain('Crossing number')
  })

  it('the next opening asks for one page, for whoever and whatever it is', async () => {
    await openList(FERRY)
    await older()
    await check(0)
    await become(ANOTHER)
    await wait(1_000)
    reads.asked.length = 0
    await openList(FERRY)
    expect(asked()).toEqual([[25, 0]])
  })
})

it('the number shown is one account’s and one article’s', async () => {
  let turn: (articleId: string) => void = () => {}
  let more: () => void = () => {}
  let count = 0
  function List() {
    const [articleId, setArticleId] = useState(FERRY)
    const view = useLiveTippedWords(articleId)
    turn = setArticleId
    more = view.loadMore
    count = view.entries.length
    return null
  }
  await closePage()
  openPage(() => h(ConvexProvider, { client: reads as never }, h(List)))
  const step = async (change: () => void) => {
    const { act } = await import('react')
    await act(async () => change())
    await wait(0)
  }
  tips = [...tips, ...Array.from({ length: 60 }, (_, n) => tip(60 - n, LEDGER))]
  await become(HERE)
  await wait(0)
  await step(() => more())
  expect(count).toBe(50)

  reads.asked.length = 0
  await step(() => turn(LEDGER))
  expect(asked()).toEqual([[25, 0]])
  await step(() => more())
  expect(count).toBe(50)

  reads.asked.length = 0
  await become(OUT)
  await become(ANOTHER)
  await wait(0)
  expect(asked().every(([numItems]) => numItems === 25)).toBe(true)
  expect(asked().length).toBeGreaterThan(0)
})
