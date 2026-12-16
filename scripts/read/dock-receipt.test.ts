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
import type { Id } from '@/convex/_generated/dataModel'
import { tipAmount } from '@/lib/payments/money'
import { TESTNET_NOTE_SHORT } from '@/system/components/TestnetNote'

vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useConvex: () => ({ query: vi.fn(async () => null) }),
  useQuery_experimental: () => ({ status: 'pending' }),
}))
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
  ...over
}: {
  cents?: number
  line?: string | null
  payer?: 'balance' | 'wallet'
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
      requestId: 'request-1',
      amount: tipAmount(cents),
      payer,
      article: {
        id: 'a1' as Id<'articles'>,
        href: '/tomas/the-ledger',
        title: 'The Ledger',
        writer: {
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

it('a $1 tip on a line: who, the line, and $0.975 to the writer', () => {
  draw()
  expect(host.querySelector('h2')!.textContent).toBe('Sent $1 to Tomás Reyes')
  expect(host.querySelector('blockquote')!.textContent).toBe(TEXT)
  expect(facts()).toContain('Tomás gets $0.975 (97.5%). On its way.')
})

it('a $5 tip on the article splits the same way, and names the article', () => {
  draw({ cents: 500, line: null })
  expect(host.querySelector('blockquote')!.textContent).toBe('The Ledger')
  expect(facts()).toContain('Tomás gets $4.875 (97.5%).')
})

it('a tip the wallet paid has arrived; the balance’s is on its way; nothing says Final', () => {
  draw({ payer: 'wallet' })
  expect(facts()).toContain('Arrived.')
  expect(facts()).not.toContain('On its way')
  draw()
  expect(facts()).toContain('On its way.')
  expect(text()).not.toContain('Final')
})

it('says it is testnet money, and what is left only when it is known', () => {
  draw({ left: '≈ $17.40' })
  expect(facts()).toContain('≈ $17.40 left to tip.')
  expect(facts()).toContain(TESTNET_NOTE_SHORT)
  draw()
  expect(facts()).not.toContain('left to tip')
})

it('Share is the first action', () => {
  draw({ onSave: vi.fn() })
  const names = [...host.querySelectorAll('button')].map((b) => b.textContent)
  expect(names[0]).toBe('Share this line')
  expect(names.at(-1)).toContain('Save with a passkey')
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
