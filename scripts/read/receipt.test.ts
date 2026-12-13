// @vitest-environment happy-dom
// The receipt states the split the server applies: 97.5% to the writer and
// 2.5% to Quilltip, each written exactly, plus where it came from and that
// it is final.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import Receipt from '@/components/read/sheets/Receipt'
import type { Id } from '@/convex/_generated/dataModel'
import { tipAmount } from '@/lib/payments/money'

const query = vi.fn()
const client = { query }
vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useConvex: () => client,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
  useQuery_experimental: () => ({ status: 'pending' }),
}))
vi.mock('@/components/read/sheets/receipt.css', () => ({}))

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  query.mockReset().mockResolvedValue(null)
})

function rows(cents: number, line: string | null, onLeave?: () => void) {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() =>
    root.render(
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
        close: onLeave ?? (() => {}),
      })
    )
  )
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
