// @vitest-environment happy-dom
/**
 * The buttons that send the first tip again, with the real flow and the real
 * stack of sheets (a sheet that closes is still drawn for a moment). The
 * views of again-press.test.tsx are given by a stand-in; this is the state
 * that only the flow itself draws: the same refusal a second time. Its key
 * is the same, so the hold does not come from the key: the flow closes the
 * sheet for the new run, and the refusal opens a new one with a new button.
 */
import { act, createElement as h, Suspense, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { FIRST_TIP_SHEET, firstTipWriter } from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
import { tokenNames, A } from '../payments/sessionToken'
import {
  installNewcomerServices,
  type GiftResult,
  type NewcomerServices,
} from '@/components/newcomer/services'
import { resetPageFlow } from '@/components/newcomer/pageFlow'
import { words } from '@/components/newcomer/words'
import { SELF_CLOSE_HOLD_MS, resetPresses } from '@/system/pressGuard'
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
let grant: () => Promise<GiftResult>
const grantGift = vi.fn(() => grant())
const services = {
  support: () => 'yes',
  prepare: async () => ({
    create: 'c',
    mode: 'grant',
    gift: money(500),
    perTip: money(500),
  }),
  notePress: async () => 0.12,
  createPasskey: async () => ({ passkey: 'pk' }),
  openAccount: async () => ({ account: 'cred-a', user: 'user-a' }),
  signInWithPasskey: () => new Promise(() => {}),
  readySignIn: () => {},
  deviceKey: async () => ({ publicKey: 'dev', extractable: false }),
  grantGift,
  registerGiftKey: async () => ({ ok: true }),
  giftKey: async () => ({ held: false }),
  account: () => 'user-a',
  forgetGiftKey: async () => {},
} as unknown as NewcomerServices
let FirstTip: (typeof import('@/components/newcomer/sheets/FirstTipBody'))['default']
beforeAll(async () => {
  installNewcomerServices(services)
  FirstTip = (await import('@/components/newcomer/sheets/FirstTipBody')).default
})
let clock = 0
let root: Root
const Host = () => {
  const entries = useSyncExternalStore(
    sheetStack.subscribe,
    sheetStack.get,
    sheetStack.get
  )
  return entries
    .filter((entry) => entry.id === FIRST_TIP_SHEET)
    .map((entry) =>
      h(
        'dialog',
        {
          key: entry.key,
          open: true,
          'data-entry': entry.key,
          'data-open': String(entry.open),
        },
        h(
          Suspense,
          { fallback: null },
          h(FirstTip, {
            props: entry.props,
            close: () => sheetStack.close(FIRST_TIP_SHEET),
            open: entry.open,
            openingKey: 1,
            footer: null,
          } as never)
        )
      )
    )
}
beforeEach(async () => {
  expect(sheetStack.get()).toEqual([])
  clock = 50_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  grantGift.mockClear()
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root.render(h(Host)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  resetPageFlow()
  sheetStack.closeAll()
  // A closed sheet leaves the stack after its exit: none goes into the next
  // case, where it would be drawn again and open the flow as its own.
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers()
  vi.useRealTimers()
  await new Promise((r) => setTimeout(r, 260))
  firstTipWriter.set({ phase: 'idle' })
  vi.restoreAllMocks()
  resetPresses()
  tokenNames(null)
  localStorage.clear()
  document.body.innerHTML = ''
})
const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
  })
const press = async (on: Element | undefined, by: 'pointer' | 'key') => {
  if (!on) return 'no button'
  await act(async () => {
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: by === 'pointer' ? 1 : 0,
    })
    Object.defineProperty(event, 'timeStamp', { value: clock })
    on.dispatchEvent(event)
  })
  await settle()
  return 'pressed'
}
const opensSheet = async (props: object) => {
  await act(async () => {
    sheetStack.open(FIRST_TIP_SHEET, { intent, ...props })
  })
  await settle()
  // The frame that paints the opening.
  await act(async () => new Promise((r) => setTimeout(r, 40)))
}

const AGAIN = words.tryTip('$1')
const asks = () => grantGift.mock.calls.length
/** The button with these words in the sheet that is open: the last one. */
const inOpenSheet = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('dialog[data-open="true"] button')]
    .filter((b) => b.textContent?.trim() === name)
    .at(-1)

it.each(['pointer', 'key'] as const)(
  'the same refusal a second time: the new "Try again" takes no press for a second (%s)',
  async (by) => {
    tokenNames(A)
    grant = async () => ({ ok: false, reason: 'network' }) as GiftResult
    await opensSheet({ signedIn: true })
    clock += SELF_CLOSE_HOLD_MS
    await press(inOpenSheet(words.getGift('$5', '$1')), by)
    const first = asks()
    // The reader saw "Try again" for a second, and presses it: refused again.
    clock += SELF_CLOSE_HOLD_MS
    await press(inOpenSheet(AGAIN), by)
    const second = asks()
    const held: number[] = []
    let since = 0
    for (const at of [120, 300, 600, SELF_CLOSE_HOLD_MS - 1]) {
      clock += at - since
      since = at
      await press(inOpenSheet(AGAIN), by)
      held.push(asks() - second)
    }
    clock += 1
    await press(inOpenSheet(AGAIN), by)
    expect({ first, second, held, then: asks() - second }).toEqual({
      first: 1,
      second: 2,
      held: [0, 0, 0, 0],
      then: 1,
    })
  }
)
