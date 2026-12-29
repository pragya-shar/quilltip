// @vitest-environment happy-dom
// The tip bar's row for a chosen line's Keep and Share, whose code loads
// after the page (components/read/lineActsPart.ts): the row is there with
// the line before its code, the same buttons in the same order once it is
// here, and a redraw keeps the reader's focus in it.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))
const actions = vi.hoisted(() => ({
  keep: vi.fn(async () => null),
  remove: vi.fn(async () => false),
}))
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => actions,
}))
// The part's file, held until the test lets it come.
const file = vi.hoisted(() => {
  let open = () => {}
  const here = new Promise<void>((resolve) => (open = resolve))
  return { here, open: () => open() }
})
vi.mock('@/components/read/lineActsLoader', () => ({
  loadLineActs: async () => {
    await file.here
    const { LineActs } = await import('@/components/read/LineActs')
    return LineActs
  },
}))

import { TipBar } from '@/components/read/TipBar'
import type { ChosenLine } from '@/components/read/LineEngine'
import { LineActsPart } from '@/components/read/lineActsPart'
import type { LineKeep } from '@/components/read/LineActs'

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
} as never
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
const LINE = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props
const setPending = vi.fn()
const KEEP: LineKeep = {
  kept: [],
  setKept: () => {},
  pending: false,
  setPending,
  resumed: null,
  setResumed: () => {},
}

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
const row = () => host.querySelector('[data-dock] .qt-read__top .qt-read__acts')
const names = (root: Element) =>
  [...root.querySelectorAll('button, a[href]')].map(
    (el) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''
  )

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: null,
    passage: null,
    onLockChange: () => {},
    onSent: () => {},
    keep: KEEP,
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

// In order: the first test runs before the part's file is here.
describe("a chosen line's Keep and Share in the tip bar", () => {
  it('before their code is here: the row is there with the line, empty, and asks for it', () => {
    render({ passage: LINE })
    expect(row()).not.toBeNull()
    expect(row()!.childElementCount).toBe(0)
    expect(LineActsPart.status()).toBe('loading')
    render({ passage: null })
    expect(row()).toBeNull()
  })

  it('once it is here: Keep then Share, named as before, in the same row, before the tip control', async () => {
    render({ passage: LINE })
    await act(async () => {
      file.open()
      await vi.dynamicImportSettled()
    })
    await vi.waitFor(() => expect(LineActsPart.status()).toBe('ready'))
    await act(async () => {})
    expect(names(row()!)).toEqual(['Keep this line', 'Share'])
    const keep = row()!.querySelector('.qt-keep')!
    expect(keep.getAttribute('aria-pressed')).toBe('false')
    // A press keeps the line with the part's own mutations, and Saving is
    // the island's.
    await act(async () => (keep as HTMLButtonElement).click())
    expect(actions.keep).toHaveBeenCalledTimes(1)
    expect(actions.keep).toHaveBeenCalledWith(
      'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
      LINE,
      { forAccount: undefined, quietOnWrongAccount: false }
    )
    expect(setPending.mock.calls).toEqual([[true], [false]])
    // The keyboard meets them before the tip control, as before.
    const order = names(host.querySelector('[data-dock]')!)
    const tip = order.findIndex((name) => /^Tip /.test(name))
    expect(tip).toBeGreaterThan(-1)
    expect(order.indexOf('Keep this line')).toBeLessThan(order.indexOf('Share'))
    expect(order.indexOf('Share')).toBeLessThan(tip)
  })

  it('a redraw of the row keeps focus on Keep: saving, kept, and the same line chosen again', () => {
    render({ passage: LINE })
    const keep = row()!.querySelector<HTMLButtonElement>('.qt-keep')!
    act(() => keep.focus())
    expect(document.activeElement).toBe(keep)
    render({ keep: { ...KEEP, pending: true } })
    expect(document.activeElement).toBe(keep)
    expect(keep.getAttribute('aria-busy')).toBe('true')
    render({
      keep: {
        ...KEEP,
        kept: [
          {
            startOffset: LINE.startOffset,
            endOffset: LINE.endOffset,
            text: LINE.text,
            id: 'h1' as never,
          },
        ],
      },
    })
    expect(document.activeElement).toBe(keep)
    expect(keep.getAttribute('aria-pressed')).toBe('true')
    // The same line chosen again (a new object): the row is not drawn anew.
    render({ passage: { ...LINE } })
    expect(document.activeElement).toBe(keep)
    expect(keep.isConnected).toBe(true)
  })
})
