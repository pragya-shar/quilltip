// @vitest-environment happy-dom
/**
 * Practice money again on the balance page, as the reader meets it
 * (components/pocket/SpendableSection.tsx, PracticeRefill.tsx): nothing of
 * it while the server offers none, one ask for the offer that was pressed,
 * an answer that stays, and never another account's answer.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/components/pocket/money/QuickTipsSection', () => ({
  QuickTipsSection: () => null,
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/pocket',
  useRouter: () => ({ push: () => {} }),
}))

import { SpendableSection } from '@/components/pocket/SpendableSection'
import {
  PocketSourceContext,
  unwiredSource,
  type PocketSource,
} from '@/lib/pocket/source'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import type { BalanceView } from '@/lib/payments/types'
import type { RefillAnswer, RefillAsk } from '@/lib/pocket/practiceRefill'
import {
  practiceSession,
  practiceSpentSession,
  practiceView,
} from '../../e2e/fixtures/pocket/practiceSessions'

const NOW = Date.UTC(2026, 11, 2, 18, 30, 0)
/** What the page says of a spent passkey reader's money with no refill. */
const PLAIN =
  'Adding your own money comes later. Stellar testnet. No cash value.'

const spent = practiceView(practiceSpentSession(NOW), NOW)
const some = practiceView(practiceSession(NOW), NOW)
const over = (
  balance: BalanceView,
  practice: Partial<NonNullable<BalanceView['practice']>>
): BalanceView => ({
  ...balance,
  practice: { ...balance.practice!, ...practice },
})
const offers = (refillFor: string, balance = spent) =>
  over(balance, { refillFor })

/** One account's ask, answered when the test says. */
function account() {
  const asked: string[] = []
  const answers: ((answer: RefillAnswer) => void)[] = []
  const ask: RefillAsk = ({ refillFor }) => {
    asked.push(refillFor)
    return new Promise((resolve) => answers.push(resolve))
  }
  return {
    ask,
    asked,
    answer: (answer: RefillAnswer) => act(async () => answers.shift()!(answer)),
    refuse(code: string | null) {
      return this.answer({ ok: false, code })
    },
  }
}

let root: Root
let el: HTMLElement
beforeEach(() => {
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function show(
  balance: BalanceView,
  ask: RefillAsk | null,
  { passkey = true, quiet = false }: { passkey?: boolean; quiet?: boolean } = {}
) {
  const source: PocketSource = {
    ...unwiredSource,
    useWired: () => true,
    format: { money: formatMoney, token: formatTokenAmount },
    useBalance: () => balance,
    usePasskeyAccount: () => passkey,
    usePracticeAsk: () => ask,
  }
  await act(async () =>
    root.render(
      <PocketSourceContext.Provider value={source}>
        <SpendableSection balance={balance} compact={quiet} quiet={quiet} />
      </PocketSourceContext.Provider>
    )
  )
}

const text = () => (el.textContent ?? '').replace(/\s+/g, ' ')
const button = () => el.querySelector<HTMLButtonElement>('button')
const line = () => el.querySelector('[role="status"]')?.textContent
const press = () => act(async () => button()!.click())

describe('the server offers none', () => {
  it('no button and no word of a refill, on every kind of practice balance', async () => {
    const { ask, asked } = account()
    for (const [balance, quiet] of [
      [spent, false],
      [some, false],
      [spent, true],
    ] as const) {
      await show(balance, ask, { quiet })
      const offered = text()
      expect(button()).toBeNull()
      expect(line()).toBeUndefined()
      expect(offered).not.toMatch(/refill|get practice|today|tomorrow|again/i)
      expect(offered).toContain(
        quiet ? 'Adding your own money comes later.' : PLAIN
      )
      // The same words as where no refill can be asked for at all.
      await show(balance, null, { quiet })
      expect(text()).toBe(offered)
    }
    expect(asked).toEqual([])
  })

  it('an offer that goes with nothing pressed takes its button and its words with it', async () => {
    const { ask } = account()
    await show(spent, ask)
    const before = text()
    await show(offers('one'), ask)
    expect(button()?.textContent).toBe('Get practice money')
    // Testnet and no cash value are said once, by the refill's own line.
    expect(text().match(/testnet/gi)).toHaveLength(1)
    expect(text().match(/no cash value/gi)).toHaveLength(1)
    expect(text()).toContain('Adding your own money comes later.')
    await show(spent, ask)
    expect(button()).toBeNull()
    expect(text()).toBe(before)
  })

  it('a wallet account is offered none, even with an offer in the answer', async () => {
    await show(offers('one'), account().ask, { passkey: false })
    expect(text()).not.toContain('Get practice money')
  })
})

describe('one press', () => {
  it('asks once, for the offer that was on the page', async () => {
    const reader = account()
    await show(offers('one'), reader.ask)
    await press()
    expect(button()?.getAttribute('aria-busy')).toBe('true')
    // The balance moves on while it asks: still the same one ask.
    await show(offers('two'), reader.ask)
    await press()
    expect(reader.asked).toEqual(['one'])
  })

  it('granted: on its way until the balance shows it, then nothing of it', async () => {
    const reader = account()
    await show(offers('one'), reader.ask)
    await press()
    await reader.answer({ ok: true, ready: true })
    expect(line()).toBe('Your practice money is on its way.')
    expect(button()).toBeNull()
    await show(some, reader.ask)
    expect(line()).toBeUndefined()
    expect(text()).toContain('$4.00')
    expect(text()).toContain(PLAIN)
  })

  it('a grant that waits for the index is said once', async () => {
    const reader = account()
    await show(offers('one'), reader.ask)
    await press()
    await reader.answer({ ok: true, ready: false })
    await show(over(spent, { grantWaiting: true }), reader.ask)
    expect(text().match(/on its way/g)).toHaveLength(1)
    // Met on a page opened after the press: the account's own line.
    await act(async () => root.unmount())
    root = createRoot(el)
    await show(over(spent, { grantWaiting: true }), reader.ask)
    expect(text().match(/Your practice money is on its way\./g)).toHaveLength(1)
    expect(button()).toBeNull()
  })
})

describe('the answer stays when the offer goes', () => {
  it('a final "no" keeps its own words', async () => {
    for (const [code, words] of [
      ['PRACTICE_TODAY_USED', 'You have had today’s practice money.'],
      [
        'PRACTICE_CAP_REACHED',
        'You have had all the practice money for this account.',
      ],
      ['PRACTICE_KEY_NEEDED', 'This device can’t get more practice money.'],
      [
        'PRACTICE_BUSY',
        'There isn’t enough in the shared practice budget for this refill.',
      ],
    ] as const) {
      const reader = account()
      await show(offers('one'), reader.ask)
      await press()
      await reader.refuse(code)
      for (const balance of [offers('one'), spent]) {
        await show(balance, reader.ask)
        expect(line(), code).toBe(words)
        expect(button(), code).toBeNull()
      }
    }
  })

  it('a final "no" ends with another offer, also with no "none" read between', async () => {
    const reader = account()
    await show(offers('one'), reader.ask)
    await press()
    await reader.refuse('PRACTICE_KEY_NEEDED')
    expect(button()).toBeNull()
    // This phone's key was made anew: the offer names the new one.
    await show(offers('two'), reader.ask)
    expect(line()).toBe('')
    await press()
    expect(reader.asked).toEqual(['one', 'two'])
  })

  it('one that can pass has the press back only while there is an offer', async () => {
    for (const [code, words, gone] of [
      [
        'PRACTICE_RATE_LIMITED',
        'Too many requests for practice money right now.',
        'No practice money was added.',
      ],
      [
        'PRACTICE_PAUSED',
        'Practice money is not available right now.',
        'No practice money was added.',
      ],
      [
        'PRACTICE_PRICE_UNAVAILABLE',
        'No dollar price right now, so practice money is paused.',
        'No practice money was added.',
      ],
      [
        null,
        'No answer came. Check your connection and try again.',
        'No answer came.',
      ],
    ] as const) {
      const reader = account()
      await show(offers('one'), reader.ask)
      await press()
      await reader.refuse(code)
      expect(line(), String(code)).toBe(words)
      expect(button()?.textContent, String(code)).toBe('Get practice money')
      await show(spent, reader.ask)
      expect(line(), String(code)).toBe(gone)
      expect(button(), String(code)).toBeNull()
      // A new offer is newer than the "no".
      await show(offers('two'), reader.ask)
      expect(line(), String(code)).toBe('')
      await press()
      expect(reader.asked, String(code)).toEqual(['one', 'two'])
    }
  })

  it('an answer that comes after the offer went is still said', async () => {
    const reader = account()
    await show(offers('one'), reader.ask)
    await press()
    await show(spent, reader.ask)
    expect(button()?.getAttribute('aria-busy')).toBe('true')
    await reader.refuse('PRACTICE_REFILL_CHANGED')
    expect(line()).toBe('Something changed first, so this press added nothing.')
    expect(button()).toBeNull()
  })

  it('a changed offer: no press for the old one, then one for the new', async () => {
    const reader = account()
    await show(offers('one'), reader.ask)
    await press()
    await reader.refuse('PRACTICE_REFILL_CHANGED')
    expect(line()).toBe('Something changed first, so this press added nothing.')
    expect(button()).toBeNull()
    await show(offers('two'), reader.ask)
    expect(line()).toBe('Something changed first, so this press added nothing.')
    await press()
    expect(reader.asked).toEqual(['one', 'two'])
  })

  it('no answer, and the money came: nothing says it did not', async () => {
    const reader = account()
    await show(offers('one'), reader.ask)
    await press()
    await reader.refuse(null)
    await show(some, reader.ask)
    expect(line()).toBeUndefined()
    expect(text()).toContain(PLAIN)
  })
})

describe('another account on the same page', () => {
  it("never sees the first one's answer, and can press while it is still out", async () => {
    const first = account()
    const second = account()
    await show(offers('first'), first.ask)
    await press()
    await show(offers('second'), second.ask)
    expect(button()?.getAttribute('aria-busy')).not.toBe('true')
    await press()
    expect(second.asked).toEqual(['second'])
    await first.refuse('PRACTICE_CAP_REACHED')
    expect(line()).toBe('')
    expect(button()?.getAttribute('aria-busy')).toBe('true')
    await second.refuse('PRACTICE_TODAY_USED')
    expect(line()).toBe('You have had today’s practice money.')
    await show(spent, first.ask)
    expect(line()).toBeUndefined()
  })
})
