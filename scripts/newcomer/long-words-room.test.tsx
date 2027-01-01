// @vitest-environment happy-dom
/**
 * Long words give way in the sheet, so its buttons stay on the screen. That is
 * a rule of the stylesheet for the sheet's body around them, and it holds only
 * while it finds them from there, with no box between the two. Here the
 * sheets are drawn as the page draws them, with all that the shell lays
 * around their content.
 */
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import {
  installNewcomerServices,
  type NewcomerServices,
} from '@/components/newcomer/services'
import { resetPageFlow } from '@/components/newcomer/pageFlow'
import { firstTipState } from '@/shell/firstTipState'
import { LazySheet } from '@/shell/sheets/LazySheet'
import { resetPresses } from '@/system/pressGuard'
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
const passage = { text: 'It is the line.', startOffset: 0, endOffset: 15 }
const press = {
  path: '/tomas/ledger',
  articleId: 'a1',
  passage,
  amount: money(100),
}

/** What the sheet's body asks for in the rule that lets long words give way. */
const asked = [
  ...readFileSync('components/newcomer/newcomer.css', 'utf8').matchAll(
    /\.qt-modal__body:has\(([^)]*\[data-long\][^)]*)\)\s*\{/g
  ),
].map(([, inside]) => inside!.trim())

let root: Root
beforeAll(async () => {
  installNewcomerServices({
    support: () => 'yes',
    prepare: async () => ({
      ...{ create: 'c', mode: 'grant' },
      ...{ gift: money(500), perTip: money(1000) },
    }),
    giftKey: async () => ({ held: false }),
    account: () => null,
  } as unknown as NewcomerServices)
  // Loaded once, outside any test's time.
  await import('@/components/newcomer/sheets/FirstTipSheet')
  await import('@/components/newcomer/sheets/SavedTip')
}, 60_000)
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  firstTipState.write({
    ...{ phase: 'saved', id: 'press-1', reader: 'reader-1' },
    ...press,
    about: { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' },
    endsAt: Date.now() + 86_400_000,
  })
})
afterEach(async () => {
  await act(async () => root.unmount())
  firstTipState.write({ phase: 'idle' })
  resetPageFlow()
  resetPresses()
  document.body.innerHTML = ''
})

it.each([
  [
    'first-tip',
    { intent: tipIntent({ ...press, writer: 'Tomás Reyes' }), title: 'Tip' },
  ],
  ['saved-tip', { on: 'a1' }],
])(
  '%s: the sheet finds its long words, with no box between',
  async (id, props) => {
    await act(async () =>
      root.render(
        <LazySheet
          id={id}
          openingKey={1}
          open
          onClose={() => {}}
          props={props}
        />
      )
    )
    const line = await vi.waitFor(async () => {
      await act(async () => void (await new Promise((r) => setTimeout(r, 10))))
      const found = document.querySelector('.qt-newcomer__line')
      expect(found?.textContent).toBe(passage.text)
      return found!
    })
    // No layout here, so no rows to measure.
    line.setAttribute('data-long', '')
    const body = line.closest('.qt-modal__body')!
    expect(asked).toHaveLength(1)
    expect(body.querySelector(`:scope ${asked[0]}`)).toBe(line)
    const between: string[] = []
    const content = line.closest('.qt-newcomer')!
    for (let at = content.parentElement!; at !== body; at = at.parentElement!)
      between.push(getComputedStyle(at).display)
    expect(between.filter((display) => display !== 'contents')).toEqual([])
  }
)
