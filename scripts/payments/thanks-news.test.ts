// @vitest-environment happy-dom
// "Tomás thanked you." for a screen reader (components/thanks/ThanksNews):
// only what arrives while the tips are on screen, and for one account.
import { act, createElement, Fragment, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThanksNews } from '@/components/thanks/ThanksNews'
import { activityLists } from '@/components/pocket/activityModel'
import { ActivitySection } from '@/components/pocket/ActivitySection'
import { TipsSection } from '@/components/shelf/TipsSection'
import { shelfTipsOf } from '@/hooks/shelf/tips'
import { statusCopy } from '@/lib/payments/copy'
import { fakePayments } from '@/lib/payments/fake'
import { paymentsStore } from '@/lib/payments/store'
import { NO_THANKS } from '@/lib/payments/thanks'
import type { ActivityItem } from '@/lib/payments/types'

vi.mock('convex/react', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

type Props = Parameters<typeof ThanksNews>[0]
let host: HTMLElement
let root: Root
const draw = (props: Props) =>
  act(() => root.render(createElement(ThanksNews, props)))
/** Each tip, and who thanked for it; what tells its writer apart is
 * `names`'s, or the name shown. */
const tips = (
  by: Record<string, string | null>,
  names: Record<string, string> = {}
) =>
  Object.entries(by).map(([id, by]) => ({
    id,
    by,
    writer: names[id] ?? by ?? '',
  }))
const region = () => host.querySelector('[role="status"]')!

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  paymentsStore.set({ auth: 'signed-in', session: 'reader1|s1' })
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

it('is there and empty before the tips are, and says nothing they came with', () => {
  draw({ tips: [], ready: false })
  expect(region().textContent).toBe('')
  draw({ tips: tips({ a: 'Tomás', b: null }) })
  expect(region().textContent).toBe('')
})

it('says each thanks that comes later, a second by the same writer too', () => {
  draw({ tips: tips({ a: null, b: null }) })
  const said = region()
  draw({ tips: tips({ a: 'Tomás', b: null }) })
  expect(region()).toBe(said)
  expect(said.textContent).toBe('Tomás thanked you.')
  expect(said.querySelector('bdi')!.textContent).toBe('Tomás')
  const words = said.firstChild
  draw({ tips: tips({ a: 'Tomás', b: 'Tomás' }) })
  expect(said.textContent).toBe('Tomás thanked you.')
  expect(said.firstChild).not.toBe(words)
})

const NONE = { a: null, b: null, c: null, d: null }
it.each([
  [{ a: 'Tomás', b: 'Wen' }, 'Tomás and Wen thanked you.', ['Tomás', 'Wen']],
  [{ a: 'Tomás', b: 'Tomás' }, 'Tomás thanked you.', ['Tomás']],
  [
    { a: 'Tomás', b: 'The writer' },
    'Tomás and the writer thanked you.',
    ['Tomás', 'the writer'],
  ],
  [{ a: 'Tomás', b: 'Wen', c: 'Noor' }, '3 writers thanked you.', []],
  [{ a: 'Tomás', b: 'Wen', c: 'Noor', d: 'Wen' }, '3 writers thanked you.', []],
])('one update, one sentence: %j', (by, words, names) => {
  draw({ tips: tips(NONE) })
  draw({ tips: tips({ ...NONE, ...by }) })
  expect(region().textContent).toBe(words)
  expect(
    [...region().querySelectorAll('bdi')].map((name) => name.textContent)
  ).toEqual(names)
})

it('two writers with one first name are two', () => {
  draw({ tips: tips(NONE) })
  draw({
    tips: tips(
      { a: 'Tomás', b: 'Tomás' },
      { a: 'Tomás Reyes', b: 'Tomás Ito' }
    ),
  })
  expect(region().textContent).toBe('Tomás and Tomás thanked you.')
})

/** The reader's tips as the two lists of them draw them. */
const lists: [string, (tips: ActivityItem[], thanked: boolean) => ReactNode][] =
  [
    [
      'Balance',
      (items, thanked) => {
        const { balance, readerActivity, writerActivity } =
          fakePayments('ready')
        return createElement(ActivitySection, {
          activity: activityLists({ ...readerActivity, items }, writerActivity),
          balance,
          thanks: {
            reader: {
              of: () => ({
                thanked,
                writerName: thanked ? 'Tomás Reyes' : null,
              }),
              settled: true,
            },
            writer: NO_THANKS,
          },
          headingLevel: 2,
        })
      },
    ],
    [
      'the Shelf',
      (items, thanked) =>
        createElement(TipsSection, {
          view: {
            status: 'ready',
            items: shelfTipsOf(items, statusCopy).map((tip) => ({
              ...tip,
              thankedBy: thanked ? 'Tomás' : null,
            })),
            receiptProps: () => null,
          },
          now: 0,
        }),
    ],
  ]
it.each(lists)(
  '%s tells writers apart by username, and by name where there is none',
  (_, list) => {
    const [tip] = fakePayments('ready').readerActivity.items
    const said = (...usernames: (string | null)[]) => {
      const items = usernames.map((username, index) => ({
        ...tip!,
        id: `tip-${index}`,
        requestId: `request-${index}`,
        counterparty: { name: 'Tomás Reyes', username },
      }))
      for (const thanked of [false, true])
        act(() =>
          root.render(
            createElement(
              Fragment,
              { key: usernames.join() },
              list(items, thanked)
            )
          )
        )
      return region().textContent
    }
    const two = 'Tomás and Tomás thanked you.'
    const one = 'Tomás thanked you.'
    expect(said('tomas', 'tomas_reyes')).toBe(two)
    expect(said('tomas', 'tomas')).toBe(one)
    expect(said('tomas', 'tomas_reyes', 'tomas')).toBe(two)
    expect(said(null, 'tomas')).toBe(two)
    expect(said(null, null)).toBe(one)
  }
)

it('a further page of tips brings its thanks without a word', () => {
  draw({ tips: tips({ a: null }) })
  draw({ tips: tips({ a: null, b: null }), settled: false })
  draw({ tips: tips({ a: null, b: 'Noor' }) })
  expect(region().textContent).toBe('')
})

it('says nothing of one account to another', () => {
  draw({ tips: tips({ a: null }) })
  draw({ tips: tips({ a: 'Tomás' }) })
  act(() => paymentsStore.set({ session: 'reader2|s1' }))
  expect(region().textContent).toBe('')
})
