// @vitest-environment happy-dom
// The receipt states the split the server applies: 97.5% to the writer and
// 2.5% to Quilltip, each written exactly, plus where it came from and that
// it is final.
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import Receipt from '@/components/read/sheets/Receipt'
import type { Id } from '@/convex/_generated/dataModel'
import { tipAmount } from '@/lib/payments/money'
import { paymentsStore } from '@/lib/payments/store'

const query = vi.fn()
const client = { query }
vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useConvex: () => client,
  useQuery_experimental: () => ({ status: 'pending' }),
}))
vi.mock('@/components/read/sheets/receipt.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  query.mockReset().mockResolvedValue(null)
  paymentsStore.set({ auth: 'signed-out', session: null })
})

const receipt = (
  cents = 100,
  line: string | null = null,
  close: () => void = () => {}
) =>
  createElement(Receipt, {
    props: {
      requestId: 'request-1',
      amount: tipAmount(cents),
      article: {
        id: 'a1' as Id<'articles'>,
        href: '/tomas/the-ledger',
        title: 'The Ledger',
        writer: {
          id: 'w1' as Id<'users'>,
          name: 'Tomás Reyes',
          firstName: 'Tomás',
          username: 'tomas',
        },
      },
      line:
        line === null
          ? null
          : {
              text: line,
              startOffset: 0,
              endOffset: line.length,
              anchor: 's-0-0',
            },
    },
    close,
  })

function rows(cents: number, line: string | null, onLeave?: () => void) {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(receipt(cents, line, onLeave)))
  const pairs = Array.from(host.querySelectorAll('.qt-receipt__row')).map(
    (row) => [
      row.querySelector('dt')!.textContent,
      row.querySelector('dd')!.textContent,
    ]
  )
  const text = host.textContent
  const more = host.querySelector<HTMLAnchorElement>('.qt-receipt__next a')
  const link = more && {
    name: more.textContent,
    href: more.getAttribute('href'),
  }
  if (more && onLeave) {
    // The test stays on its page: the link's own navigation is prevented
    // before React sees the click.
    const stay = (event: Event) => event.preventDefault()
    window.addEventListener('click', stay, { capture: true })
    act(() => more.click())
    window.removeEventListener('click', stay, { capture: true })
  }
  act(() => root.unmount())
  return { pairs, text, link }
}

it('a $1.00 tip on a line: $0.975 to the writer, $0.025 to Quilltip', () => {
  const { pairs, text } = rows(100, 'A line worth a dollar.')
  expect(pairs).toEqual([
    ['To Tomás', '$0.975 (97.5%)'],
    ['To Quilltip', '$0.025 (2.5%)'],
    ['From', 'Your balance'],
    ['Status', 'Final'],
  ])
  expect(text).toContain('to Tomás Reyes for this line')
  expect(text).toContain('A line worth a dollar.')
})

it('a $3.00 tip on the article splits the same way', () => {
  const { pairs, text } = rows(300, null)
  expect(pairs.slice(0, 2)).toEqual([
    ['To Tomás', '$2.925 (97.5%)'],
    ['To Quilltip', '$0.075 (2.5%)'],
  ])
  expect(text).toContain('to Tomás Reyes for “The Ledger”')
})

it('offers more from the writer, a link to their page that closes the receipt', () => {
  const close = vi.fn()
  const { link } = rows(100, null, close)
  expect(link).toEqual({ name: 'More from Tomás', href: '/tomas' })
  expect(close).toHaveBeenCalledTimes(1)
})

it('isolates the writer’s name, and keeps it in one box with the words before it', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(receipt()))
  expect(host.querySelector('.qt-receipt__to')!.innerHTML).toBe(
    'to <bdi>Tomás Reyes</bdi> for “The Ledger”'
  )
  expect(host.querySelector('.qt-receipt__next a')!.innerHTML).toBe(
    '<span>More from <bdi>Tomás</bdi></span>'
  )
  act(() => root.unmount())
})

it('holds the space of the longest supporter sentences from the start', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(receipt()))
  expect({
    ...host.querySelector<HTMLElement>('.qt-supporter')!.dataset,
  }).toEqual({
    first: 'You’re the first supporter of this article.',
    last: 'You’re supporter 2,000 of this article.',
  })
  act(() => root.unmount())
})

it('neither of them is drawn or read out: `visibility: hidden` on both', () => {
  const css = readFileSync('components/payments/supporter.css', 'utf8')
  for (const [pseudo, words] of [
    ['before', 'first'],
    ['after', 'last'],
  ])
    expect(css).toMatch(
      new RegExp(
        `\\.qt-supporter::${pseudo} \\{\\s*content: attr\\(data-${words}\\);\\s*visibility: hidden;\\s*\\}`
      )
    )
})

it('says that the receipt goes on while its end is out of view', () => {
  const told: Array<(entries: object[]) => void> = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(tell: (entries: object[]) => void) {
        told.push(tell)
      }
      observe = () => {}
      unobserve = () => {}
      disconnect = () => {}
    }
  )
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(receipt()))
  const foot = host.querySelector('.qt-receipt__foot')!
  const endInView = (isIntersecting: boolean) =>
    act(() => told.forEach((tell) => tell([{ isIntersecting }])))
  expect(told).not.toEqual([])
  endInView(false)
  expect(foot.hasAttribute('data-more')).toBe(true)
  endInView(true)
  expect(foot.hasAttribute('data-more')).toBe(false)
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

it('an open receipt says nothing of the reader once they are signed out', async () => {
  query.mockResolvedValue({ number: 12 })
  paymentsStore.set({ auth: 'signed-in', session: 'reader1|s1' })
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(receipt()))
  expect(host.textContent).toContain('You’re supporter 12 of this article.')
  // The number is said by a region that was there before it.
  expect(host.querySelector('.qt-supporter [role="status"]')).not.toBeNull()
  query.mockResolvedValue(null)
  await act(async () =>
    paymentsStore.set({ auth: 'signed-in', session: 'reader2|s1' })
  )
  expect(host.textContent).not.toContain('supporter')
  act(() => paymentsStore.set({ auth: 'signed-out', session: null }))
  expect(host.textContent).not.toContain('supporter')
  act(() => root.unmount())
})
