// @vitest-environment happy-dom
/**
 * The first tip's sheet is opened for its flow in the step that first draws
 * it. Drawn first and opened a moment later, its button stood ready before
 * the flow was, and a press in that moment was dropped with no word.
 */
import {
  act,
  createElement as h,
  Suspense,
  useLayoutEffect,
  type ReactNode,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTipWriter } from '@/shell/firstTip'
import { DISPOSE_AFTER_MS } from '@/components/newcomer/flow'
import {
  installNewcomerServices,
  type NewcomerServices,
} from '@/components/newcomer/services'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import { resetPresses } from '@/system/pressGuard'
import { tokenNames } from '../payments/sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {}, back() {} }),
  usePathname: () => '/tomas/ledger',
  useSearchParams: () => new URLSearchParams(),
}))

const money = (cents: number) => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
  short: `$${cents / 100}`,
})
const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
  amount: money(100),
  writer: 'Tomás Reyes',
})!
const SAVE = 'Save this $1 with a passkey'

/** The system's prompt, which nobody answers here. */
const createPasskey = vi.fn(() => new Promise<never>(() => {}))
const services = {
  support: () => 'yes',
  // A tip that is only saved: the bar opens the sheet for its press.
  prepare: async () => ({
    create: 'c',
    mode: 'save',
    gift: money(500),
    perTip: money(500),
  }),
  notePress: async () => 0.12,
  createPasskey,
  account: () => null,
} as unknown as NewcomerServices

let FirstTip: (typeof import('@/components/newcomer/sheets/FirstTipBody'))['default']
beforeAll(async () => {
  installNewcomerServices(services)
  FirstTip = (await import('@/components/newcomer/sheets/FirstTipBody')).default
})

let root: Root | null = null
beforeEach(() => {
  tokenNames(null)
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  vi.restoreAllMocks()
  createPasskey.mockClear()
  resetPresses()
  localStorage.clear()
  document.body.innerHTML = ''
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
  })
/** Runs in the step that draws the sheet, after the sheet's own part of it
 * and before anything is painted. */
function InTheSameStep({ run }: { run: () => void }): ReactNode {
  useLayoutEffect(() => {
    run()
  }, [run])
  return null
}
const nothing = () => {}
/** The sheet's body (`body`: which one; another replaces the one there). */
async function shows(body: string, inTheSameStep: () => void = nothing) {
  await act(async () =>
    root!.render(
      h(
        Suspense,
        { fallback: null },
        h(FirstTip, { key: body, props: { intent }, close: vi.fn() }),
        h(InTheSameStep, { key: `step-${body}`, run: inTheSameStep })
      )
    )
  )
  await settle()
}
const primary = () => {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === SAVE
  )
  if (!found) throw new Error(`no "${SAVE}": ${document.body.textContent}`)
  return found
}
/** A click with no pointer, as Enter on the button gives one. */
const byKey = () =>
  new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })

/** A signed-out reader chose a line and pressed the bar: the offer is here,
 * the tip is only saved, so the bar opens the sheet. */
async function pressedOnTheBar() {
  const flow = pageFlow(services)
  await act(async () => flow.arm())
  expect(flow.pressNow(intent)).toBe(false)
  return flow
}

describe('the first tip sheet is opened before it is painted', () => {
  it('the flow has opened it in the step that draws it', async () => {
    const flow = await pressedOnTheBar()
    const open = vi.spyOn(flow, 'open')
    const seen: { opened: number; view: string; button: string }[] = []
    await shows('a', () =>
      seen.push({
        opened: open.mock.calls.length,
        view: flow.get().name,
        button: primary().textContent!.trim(),
      })
    )
    expect(seen).toEqual([{ opened: 1, view: 'start', button: SAVE }])
  })

  it('a press in that step asks for the passkey, once', async () => {
    const flow = await pressedOnTheBar()
    await shows('a', () => primary().dispatchEvent(byKey()))
    expect({
      asked: createPasskey.mock.calls.length,
      view: flow.get().name,
    }).toEqual({ asked: 1, view: 'prompting' })
  })

  it('one body goes as another comes: the old one is let go first, and a press on the new one asks once', async () => {
    const flow = await pressedOnTheBar()
    await shows('a')
    const order: string[] = []
    for (const name of ['open', 'sheetShown', 'dismiss'] as const) {
      const real = flow[name].bind(flow) as (...args: unknown[]) => unknown
      vi.spyOn(flow, name).mockImplementation(((...args: unknown[]) => {
        order.push(name)
        return real(...args)
      }) as never)
    }
    await shows('b')
    expect(order).toEqual(['dismiss', 'open', 'sheetShown'])
    // Past the time after which a dismissed sheet lets its place go.
    await act(async () => {
      await new Promise((r) => setTimeout(r, DISPOSE_AFTER_MS + 100))
    })
    await act(async () => {
      primary().dispatchEvent(byKey())
    })
    await settle()
    expect({
      asked: createPasskey.mock.calls.length,
      view: flow.get().name,
    }).toEqual({ asked: 1, view: 'prompting' })
  })
})
