// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoneyValue } from '@/system/money/figure'
import type { TipControlPhase } from '@/system/money/tip'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// The words for a refusal are in no page's first load. On an article the
// payment code brings them before it can report one. Here a control stands
// where nothing has loaded them, as on a page with no payment code: it reads
// as checking and takes no press, asks for the words itself, and says them
// without a press.
const WORDS = '@/system/money/tipOutcome'
const one = { cents: 100, display: '$1.00', short: '$1' }
const two = { cents: 200, display: '$2.00', short: '$2' }

let root: Root
let host: HTMLDivElement
let pressed: MoneyValue[]
let asked: number
/** Lets the held file come; with `fail` it does not. */
let answer: (fail?: 'fail') => void

beforeEach(() => {
  // Nothing has registered the words: each case has modules of its own.
  vi.resetModules()
  asked = 0
  let come: () => void
  const held = new Promise<void>((done) => (come = done))
  let failed = false
  answer = (fail) => {
    failed = fail === 'fail'
    come()
  }
  vi.doMock(WORDS, async (original) => {
    asked++
    await held
    if (failed) throw new Error('the file did not come')
    return original()
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  pressed = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.doUnmock(WORDS)
})

/** Draws `state`; `first` looks at the very first draw of it, before anything
 * the control asks for can answer. */
async function draw(state: TipControlPhase, first?: () => void) {
  const { TipControl } = await import('@/system/components/TipControl')
  await act(async () => {
    flushSync(() =>
      root.render(
        createElement(TipControl, {
          state,
          amount: one,
          amounts: [one, two],
          onAmountChange: () => {},
          onTip: (amount) => pressed.push(amount),
          onShowBalance: () => pressed.push(one),
          onLeave: () => pressed.push(one),
          recipient: 'Jo Bell',
        })
      )
    )
    first?.()
  })
}
const note = () => host.querySelector('.qt-tip__note')?.textContent ?? null
const label = () => button().textContent?.trim()
const button = () => host.querySelector<HTMLButtonElement>('.qt-tip__button')!
/** The file comes, or fails to; whatever it changes is drawn. */
async function arrive(fail?: 'fail') {
  await act(async () => {
    answer(fail)
    // The control's own import, seen to its end.
    await import(WORDS).catch(() => {})
    await new Promise((done) => setTimeout(done))
  })
}
function expectChecking() {
  expect(note()).toBeNull()
  expect(label()).toBe('Checking this tip $1')
  // Nothing about money, and nothing to press: a second tip cannot start.
  expect(host.textContent).not.toMatch(
    /sent|complete|go through|charged|confirmed|found|Try again/
  )
  for (const each of host.querySelectorAll('button')) act(() => each.click())
  expect(pressed).toEqual([])
}

const HAS_WORDS: [string, TipControlPhase, string | null, string][] = [
  [
    'a refusal with no code',
    { phase: 'failed', amount: one },
    'That tip did not go through. You were not charged.',
    'Try again $1',
  ],
  [
    'a refusal with a code',
    { phase: 'failed', code: 'TAB_SELF_TIP', amount: one },
    'That tip did not go through. You were not charged.',
    'Try again $1',
  ],
  [
    'a refusal that makes no promise about a charge',
    { phase: 'failed', code: 'TAB_NOT_ACCEPTED', amount: one },
    'That tip did not complete.',
    'Try again $1',
  ],
  [
    'a refusal no retry can change',
    { phase: 'failed', amount: one, final: 'mismatch' },
    'Tips on this article are not working. You were not charged.',
    'Keep reading',
  ],
  [
    'a failure that is not known',
    { phase: 'failed', code: 'UNCONFIRMED', amount: one },
    null,
    'Checking this tip $1',
  ],
  [
    'a tip that could not be confirmed',
    { phase: 'unconfirmed', amount: one },
    'Not confirmed. If it went through, Balance lists it.',
    'Open Balance',
  ],
  [
    'an unconfirmed earlier tip',
    { phase: 'unconfirmed', amount: one, earlier: true },
    'We can’t confirm an earlier tip. Check Balance.',
    'Open Balance',
  ],
  [
    'an earlier receipt, of another amount',
    {
      phase: 'found',
      receipt: { amount: two, writerName: 'Mara', targetLabel: null },
    },
    'Previous tip found: $2 to Mara. Nothing more was sent.',
    'Tip Jo $1',
  ],
]

describe('a control whose words come after it is drawn', () => {
  it.each(HAS_WORDS)(
    '%s: checking, with no press taken; then its words, with no press made',
    async (_name, state, words, says) => {
      await draw(state)
      expectChecking()
      expect(asked).toBe(1)
      const before = button()
      await arrive()
      expect(note()).toBe(words)
      expect(label()).toBe(says)
      // One button all along, and the words stand above it.
      expect(button()).toBe(before)
      if (words !== null)
        expect(host.querySelector('.qt-tip__note')?.nextElementSibling).toBe(
          host.querySelector('.qt-tip__bar')
        )
      expect(pressed).toEqual([])
    }
  )

  it.each(HAS_WORDS)(
    '%s: the words never come, and it goes on as checking',
    async (_name, state) => {
      await draw(state)
      await arrive('fail')
      expectChecking()
    }
  )

  it.each(HAS_WORDS.filter(([, , words]) => words !== null))(
    '%s, after a press: focus waits on the button, then goes once to where the words send it',
    async (_name, state, words) => {
      const final = state.phase === 'failed' && Boolean(state.final)
      const went: (Element | null)[] = []
      host.addEventListener('focusin', (event) =>
        went.push(event.target as Element)
      )
      const status = () => host.querySelector('[role=status]')!.textContent
      await draw({ phase: 'idle' })
      await draw(state)
      expect(went).toEqual([button()])
      expect(status()).toBe('Checking this tip $1')
      await arrive()
      const reason = host.querySelector('.qt-tip__note')
      // A refusal no retry can change is said by the status, once, and focus
      // stays on the one way on; any other reason takes focus and is said by it.
      expect(document.activeElement).toBe(final ? button() : reason)
      expect(went.slice(1).filter((each) => each !== button())).toEqual(
        final ? [] : [reason]
      )
      expect(status()).toBe(final ? words : '')
    }
  )

  it('words the page has loaded since the control was mounted are in the first draw of a refusal', async () => {
    await draw({ phase: 'sending', amount: one })
    expect(asked).toBe(0)
    answer()
    await import(WORDS)
    expect(asked).toBe(1)
    const words = 'That tip did not go through. You were not charged.'
    let first: unknown[] = []
    await draw({ phase: 'failed', code: 'TAB_SELF_TIP', amount: one }, () => {
      first = [note(), label()]
    })
    // Not "Checking this tip" and then the words: focus goes to the note once.
    expect(first).toEqual([words, 'Try again $1'])
    expect(note()).toBe(words)
    expect(asked).toBe(1)
  })

  it.each<TipControlPhase>([
    { phase: 'idle' },
    { phase: 'sending', amount: one },
    { phase: 'sent', amount: one },
    { phase: 'checking', amount: one },
    { phase: 'offline', amount: one },
    { phase: 'needs-funds', amount: one, available: null },
  ])('$phase has no words of its own: nothing is asked', async (state) => {
    await draw(state)
    expect(asked).toBe(0)
    expect(note()).toBeNull()
  })
})
