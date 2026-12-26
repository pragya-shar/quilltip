// @vitest-environment happy-dom
/**
 * The saved first tip's own sheet (components/newcomer/sheets/SavedTip.tsx):
 * it names an amount in dollars, so it says once that Quilltip runs on
 * testnet and that tips have no cash value, as the first tip's sheet does.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
import SavedTipSheet from '@/components/newcomer/sheets/SavedTip'
import { words } from '@/components/newcomer/words'
import { firstTipState } from '@/shell/firstTipState'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const TESTNET = 'Quilltip runs on Stellar testnet. Tips have no cash value.'

let root: Root
let el: HTMLElement
beforeEach(() => {
  el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
  firstTipState.write({
    phase: 'saved',
    id: 'press-1',
    reader: 'reader-1',
    articleId: 'a1',
    path: '/tomas/ledger',
    passage: null,
    amount: { cents: 100, display: '$1.00', short: '$1' },
    about: { amount: '$1', writer: 'Tomás Reyes', title: 'The ledger' },
    endsAt: Date.now() + 86_400_000,
  })
})
afterEach(async () => {
  await act(async () => root.unmount())
  firstTipState.write({ phase: 'idle' })
  document.body.innerHTML = ''
})

it.each([
  ['on its article', { on: 'a1' }],
  ['from the balance', { on: null }],
])('says once what its amount is worth, opened %s', async (_, props) => {
  await act(async () =>
    root.render(<SavedTipSheet props={props} close={vi.fn()} />)
  )
  expect(el.textContent).toContain('$1 to Tomás Reyes')
  expect(el.textContent!.split(TESTNET)).toHaveLength(2)
  expect(el.textContent!.match(/testnet/gi)).toHaveLength(1)
  // The first tip's sheet says the same.
  expect(words.fine).toContain(TESTNET)
})
