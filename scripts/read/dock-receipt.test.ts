// @vitest-environment happy-dom
// The receipt in the dock: what was sent and to whom, the line, what the
// writer gets by the split the server applies (97.5%), the one word for where
// the money is, then Share, Follow and, with no account, the way to have one.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  DockReceipt,
  type DockReceiptProps,
} from '@/components/read/DockReceipt'
import type { IslandArticle } from '@/components/read/readModel'
import type { Id } from '@/convex/_generated/dataModel'
import { convertedMoney, money, tipAmount } from '@/lib/payments/money'
import type { BalanceView } from '@/lib/payments/types'
import { writerShareCents } from '@/convex/lib/authorEarnings'

/** The server's answers to a receipt's Share, in order. */
const codes = vi.hoisted(() => [] as string[])
vi.mock('convex/react', () => ({
  useMutation: () => async () => ({ code: codes.shift() }),
  useConvex: () => ({ query: vi.fn(async () => null) }),
  useQuery_experimental: () => ({ status: 'pending' }),
}))
/** The balance as the money layer has it, for the first tip's receipt. */
const balance = vi.hoisted(() => ({ view: {} as Partial<BalanceView> }))
vi.mock('@/hooks/read/payments', () => ({ useBalance: () => balance.view }))
vi.mock('@/hooks/auth/usePasskeyAuth', () => ({
  usePasskeyAuth: () => ({ run: vi.fn(), pending: false, state: 'ready' }),
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))
vi.mock('@/components/read/dockReceipt.css', () => ({}))

let root: Root
let host: HTMLElement
let outside: HTMLButtonElement
beforeEach(() => {
  balance.view = {}
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  outside = document.createElement('button')
  host = document.createElement('div')
  host.className = 'qt-dock'
  document.body.append(outside, host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  outside.remove()
})

const TEXT = 'A line worth a dollar.'
function draw({
  cents = 100,
  line = TEXT,
  payer = 'balance',
  credit,
  requestId = 'request-1',
  ...over
}: {
  requestId?: string
  cents?: number
  line?: string | null
  payer?: 'balance' | 'wallet'
  credit?: IslandArticle['credit']
} & Partial<DockReceiptProps> = {}) {
  const props: DockReceiptProps = {
    folded: false,
    onFold: vi.fn(),
    onShown: vi.fn(),
    say: vi.fn(),
    left: null,
    onSave: null,
    ...over,
    receipt: {
      requestId,
      amount: tipAmount(cents),
      payer,
      article: {
        id: 'a1' as Id<'articles'>,
        href: '/tomas/the-ledger',
        title: 'The Ledger',
        version: { contentVersion: 1 },
        credit,
        // Quilltip takes the tips for a text it put up itself.
        writer: credit
          ? { id: null, name: 'Quilltip', firstName: 'Quilltip' }
          : {
              id: 'w1' as Id<'users'>,
              name: 'Tomás Reyes',
              firstName: 'Tomás',
            },
      },
      line:
        line === null
          ? null
          : ({
              text: line,
              startOffset: 0,
              endOffset: line.length,
              anchor: 's-0-0',
            } as never),
    },
  }
  act(() => root.render(createElement(DockReceipt, props)))
  return props
}
const text = () => host.textContent ?? ''
const facts = () => host.querySelector('.qt-receipt__facts')!.textContent ?? ''

it('who it went to and their share, with no figure the bar did not show', () => {
  draw()
  expect(host.querySelector('h2')!.textContent).toBe('Sent $1 to Tomás Reyes')
  expect(facts()).toContain('97.5% goes to Tomás.')
  expect(facts()).not.toContain('$')
  // The line is marked on the page, above.
  expect(text()).not.toContain(TEXT)
  expect(text()).not.toMatch(/Final|On its way|Arrived/)
})

it('states the share the server pays out', () => {
  expect(writerShareCents(1000)).toBe(975)
})

it('says the same for a tip the wallet paid, and for the whole article', () => {
  draw({ payer: 'wallet', cents: 500, line: null })
  expect(host.querySelector('h2')!.textContent).toBe('Sent $5 to Tomás Reyes')
  expect(facts()).toContain('97.5% goes to Tomás.')
})

it('says it is testnet money, and what is left only when it is known', () => {
  draw({ left: '≈ $17.40' })
  expect(facts()).toContain('≈ $17.40 left.')
  expect(facts()).toContain('Practice money on testnet, no cash value.')
  draw()
  expect(facts()).not.toContain('left')
})

const FIRST = { requestId: 'request-1', gift: money(500) }

it('the first tip out of the gift says where the money came from', () => {
  balance.view = { available: money(400), onlyTip: FIRST }
  draw({ left: '$4.00' })
  expect(facts()).toContain(
    '$4.00 left of $5.00 from Quilltip. Practice money on testnet, no cash value.'
  )
})

it.each<[string, Partial<BalanceView>, Parameters<typeof draw>[0]]>([
  [
    'a later tip',
    { available: money(300), onlyTip: undefined },
    { left: '$3.00' },
  ],
  [
    'the only listed tip, after an older one the server lists no id for',
    { available: money(300), onlyTip: FIRST },
    { left: '$3.00' },
  ],
  [
    'another request',
    { available: money(400), onlyTip: { ...FIRST, requestId: 'request-0' } },
    { left: '$4.00' },
  ],
  [
    'a gift given again since',
    { available: money(900), onlyTip: FIRST },
    { left: '$9.00' },
  ],
  [
    'a figure the bar has and the money layer does not',
    { available: convertedMoney(400), onlyTip: FIRST },
    { left: '$4.00' },
  ],
])('%s says only what is left', (_, view, props) => {
  balance.view = view
  draw(props)
  expect(facts()).toContain(`${props!.left} left. Practice money`)
  expect(facts()).not.toContain('from Quilltip')
})

it('a tip the wallet paid names no gift, whatever the balance holds', () => {
  balance.view = { available: money(400), onlyTip: FIRST }
  draw({ payer: 'wallet' })
  expect(facts()).not.toContain('left')
  draw({ payer: 'wallet', left: '$4.00' })
  expect(facts()).not.toContain('from Quilltip')
})

it('Share is the first action', () => {
  draw({ onSave: vi.fn() })
  const names = [...host.querySelectorAll('button')].map((b) => b.textContent)
  expect(names[0]).toBe('Share this line')
  expect(names.at(-1)).toContain('Save with a passkey')
})

it('the next receipt in the same place shares its own line', async () => {
  const shared: ShareData[] = []
  Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: async (data: ShareData) => void shared.push(data),
  })
  codes.push('aaaa2345', 'bbbb2345')
  for (const [requestId, line] of [
    ['request-1', 'It rained.'],
    ['request-2', 'She wrote it down.'],
  ]) {
    draw({ requestId, line })
    await act(async () =>
      host.querySelector<HTMLElement>('.qt-button')!.click()
    )
  }
  expect(shared).toEqual([
    {
      url: `${location.origin}/p/aaaa2345`,
      text: '“It rained.” Tomás Reyes on Quilltip',
    },
    {
      url: `${location.origin}/p/bbbb2345`,
      text: '“She wrote it down.” Tomás Reyes on Quilltip',
    },
  ])
})

it('offers the account only to a reader with none', () => {
  draw({ onSave: vi.fn() })
  expect(text()).toContain('Save with a passkey')
  expect(text()).toContain('By saving you agree to the Terms.')
  draw()
  expect(text()).not.toContain('Save with a passkey')
})

it('isolates the writer’s name from the words around it', () => {
  draw()
  expect(host.querySelector('h2')!.innerHTML).toContain(
    '<bdi>Tomás Reyes</bdi>'
  )
})

it('its title takes focus, so it is read; from elsewhere the bar says it', () => {
  const ours = draw()
  expect(document.activeElement).toBe(host.querySelector('h2'))
  expect(ours.say).not.toHaveBeenCalled()
  expect(ours.onShown).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
  root = createRoot(host)
  outside.focus()
  const theirs = draw()
  expect(document.activeElement).toBe(outside)
  expect(theirs.say).toHaveBeenCalledTimes(1)
})

it('folded: one row that says what was tipped, with the way back', () => {
  const props = draw({ folded: true })
  expect(text()).toContain('You tipped this line $1')
  expect(host.querySelector('.qt-receipt')).toBeNull()
  act(() => host.querySelector('button')!.click())
  expect(props.onFold).toHaveBeenCalledWith(false)
  draw({ folded: true, line: null, cents: 200 })
  expect(text()).toContain('You tipped Tomás $2')
})

it('folded, for a line of a text Quilltip put up itself: names who was paid', () => {
  draw({ folded: true, credit: { by: 'Joseph Conrad', library: true } })
  expect(text()).toContain('You tipped Quilltip $1')
  expect(text()).not.toContain('this line')
})

it('a press in a dialog over the page does not fold it', () => {
  const props = draw()
  const dialog = document.createElement('dialog')
  const inside = dialog.appendChild(document.createElement('button'))
  document.body.append(dialog)
  act(() => inside.click())
  expect(props.onFold).not.toHaveBeenCalled()
  act(() => outside.click())
  expect(props.onFold).toHaveBeenCalledWith(true)
  dialog.remove()
})
