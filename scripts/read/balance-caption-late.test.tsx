// @vitest-environment happy-dom
/**
 * The bar's balance caption is one part, with its figure, out of the page's
 * first load (components/read/TipBar.tsx, components/read/BalanceCaption.tsx).
 * Its code loads once the reader is signed in, before the balance reading
 * arrives; until it is here the note's line is empty, and a refused load is
 * tried again with nothing left unhandled. Once here, it draws the full
 * figure at its first draw.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoneyValue } from '@/system/money/figure'
import { noKeep } from './lineActsFirst'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
type Reading = {
  auth: 'loading' | 'signed-out' | 'signed-in'
  available: MoneyValue | null
  status: 'loading' | 'ready'
}
const reading: { value: Reading } = {
  value: { auth: 'loading', available: null, status: 'loading' },
}
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => reading.value,
}))

const exact: MoneyValue = {
  cents: 1840,
  display: '$18.40',
  spoken: '18 dollars 40',
}
const converted: MoneyValue = {
  cents: 1840,
  display: '$18.40',
  converted: true,
  spoken: 'about 18 dollars 40',
}

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
}
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
const props = () =>
  ({
    article: ARTICLE,
    firstPaint: FIRST,
    live: null,
    passage: null,
    keep: noKeep,
    onLockChange: () => {},
    onSent: () => {},
  }) as never

/** The caption's code, asked for (`asked` counts the loads), held until
 * the test lets it arrive, or refused. The file itself is read first, so a
 * case waits for the hold alone, and not for a busy machine. */
async function captionCode() {
  const caption = await vi.importActual('@/components/read/BalanceCaption')
  const code = {
    asked: 0,
    arrive: () => {},
    refuse: () => {},
  }
  const gate = () =>
    new Promise<void>((resolve, reject) => {
      code.arrive = resolve
      code.refuse = () => reject(new Error('chunk did not load'))
    })
  vi.doMock('@/components/read/BalanceCaption', async () => {
    code.asked++
    await gate()
    return caption
  })
  return code
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  reading.value = { auth: 'loading', available: null, status: 'loading' }
  vi.resetModules()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.doUnmock('@/components/read/BalanceCaption')
  vi.useRealTimers()
})

const tipBar = async () => (await import('@/components/read/TipBar')).TipBar
const line = () => host.querySelector('.qt-read__note-line')
/** The line's money, which stands before who wrote the article. */
const money = () => {
  const [first] = line()?.children ?? []
  return first?.matches('.qt-read__by') ? '' : first?.textContent
}
const who = () => line()?.querySelector('.qt-read__by')?.textContent
const caption = () => host.querySelector('.qt-balance-caption')

/** Lets settled imports and their state updates through. */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
}
/** Waits until the caption's code was asked for `times` times: a retry and
 * a busy machine take their own time. */
async function askedFor(code: { asked: number }, times: number) {
  await vi.waitFor(
    async () => {
      await settle()
      expect(code.asked).toBe(times)
    },
    { timeout: 8_000 }
  )
}
/** Lets the caption's code arrive, and the bar draw it. */
async function arrived(code: { arrive: () => void }) {
  code.arrive()
  await settle()
}

describe('the caption at its first draw', () => {
  it('draws the full figure, with the "≈" for a converted value and its words, or "Balance" with none', async () => {
    const { BalanceCaption } = await import('@/components/read/BalanceCaption')
    const { sheetStack } = await import('@/shell/sheetStack')
    const open = vi.spyOn(sheetStack, 'open').mockImplementation(() => true)
    const seen: Record<string, unknown> = {}
    for (const [name, value] of [
      ['exact', exact],
      ['converted', converted],
      ['marked by the money layer', { ...exact, display: '≈ $18.40' }],
      ['none', null],
    ] as const) {
      act(() =>
        root.render(createElement(BalanceCaption, { available: value }))
      )
      seen[name] = {
        figure: (
          host.querySelector('.qt-money__digits') ??
          host.querySelector('.qt-money__figure')
        )?.textContent,
        words: host.querySelector('.qt-money__label')?.textContent ?? null,
        // The figure's own spoken words: only the figure's code draws them.
        spoken:
          host.querySelector('.qt-money__figure .qt-visually-hidden')
            ?.textContent ?? null,
        name: host.querySelector('button')?.getAttribute('aria-label'),
      }
    }
    expect(seen).toEqual({
      exact: {
        figure: '$18.40',
        words: 'ready to tip',
        spoken: '18 dollars 40',
        name: '18 dollars 40 ready to tip. Open balance',
      },
      converted: {
        figure: '≈$18.40',
        words: 'ready to tip',
        spoken: 'about 18 dollars 40',
        name: 'about 18 dollars 40 ready to tip. Open balance',
      },
      'marked by the money layer': {
        figure: '≈$18.40',
        words: 'ready to tip',
        spoken: '18 dollars 40',
        name: '18 dollars 40 ready to tip. Open balance',
      },
      none: {
        figure: 'Balance',
        words: null,
        spoken: null,
        name: 'Balance. Open balance',
      },
    })
    act(() => host.querySelector('button')!.click())
    expect(open).toHaveBeenCalledWith('pocket')
  })
})

describe("the caption's load in the bar", () => {
  it('is not asked for before the reader is known to be signed in, nor for a signed-out reader', async () => {
    const code = await captionCode()
    const TipBar = await tipBar()
    act(() => root.render(createElement(TipBar, props())))
    await settle()
    const loading = code.asked
    reading.value = { auth: 'signed-out', available: null, status: 'ready' }
    act(() => root.render(createElement(TipBar, props())))
    await settle()
    expect({ loading, signedOut: code.asked }).toEqual({
      loading: 0,
      signedOut: 0,
    })
  })

  it('starts once the reader is signed in, before the reading arrives, and the caption is drawn with the first amount', async () => {
    const code = await captionCode()
    const TipBar = await tipBar()
    act(() => root.render(createElement(TipBar, props())))
    reading.value = { auth: 'signed-in', available: null, status: 'loading' }
    act(() => root.render(createElement(TipBar, props())))
    await askedFor(code, 1)
    await arrived(code)
    // The reading arrives after the code: the caption comes with it.
    reading.value = { auth: 'signed-in', available: exact, status: 'ready' }
    act(() => root.render(createElement(TipBar, props())))
    expect({
      asked: code.asked,
      caption: caption()?.querySelector('.qt-money__digits')?.textContent,
    }).toEqual({ asked: 1, caption: '$18.40' })
  })

  it('leaves the place of the money empty until the code is here, then draws the caption in it', async () => {
    const code = await captionCode()
    reading.value = { auth: 'signed-in', available: exact, status: 'ready' }
    const TipBar = await tipBar()
    act(() => root.render(createElement(TipBar, props())))
    await askedFor(code, 1)
    const before = { who: who(), money: money() }
    await arrived(code)
    expect({
      before,
      after: caption()?.querySelector('.qt-money__digits')?.textContent,
    }).toEqual({
      before: { who: 'By Tomás Reyes', money: '' },
      after: '$18.40',
    })
  })

  it('when the code is refused: its place stays empty, nothing is unhandled, and it is tried again', async () => {
    const code = await captionCode()
    reading.value = { auth: 'signed-in', available: exact, status: 'ready' }
    const TipBar = await tipBar()
    const unhandled: unknown[] = []
    const take = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', take)
    try {
      act(() => root.render(createElement(TipBar, props())))
      await askedFor(code, 1)
      code.refuse()
      await settle()
      const refused = { money: money(), asked: code.asked }
      // The first retry (PART_RETRY_MS), then the code arrives.
      await askedFor(code, 2)
      await arrived(code)
      expect({
        refused,
        unhandled,
        asked: code.asked,
        after: caption()?.querySelector('.qt-money__digits')?.textContent,
      }).toEqual({
        refused: { money: '', asked: 1 },
        unhandled: [],
        asked: 2,
        after: '$18.40',
      })
    } finally {
      process.off('unhandledRejection', take)
    }
  })
})
