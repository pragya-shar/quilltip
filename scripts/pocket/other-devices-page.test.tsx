// @vitest-environment happy-dom
/**
 * Quick tips off on the reader's other devices, as the reader meets it on
 * the balance page (components/pocket/OtherDevices.tsx): only for practice
 * money, only where another device can tip, one ask for exactly the keys on
 * the page, and never another account's.
 */
import 'fake-indexeddb/auto'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/components/pocket/money/QuickTipsSection', () => ({
  QuickTipsSection: () => <p>The list of devices</p>,
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/pocket',
  useRouter: () => ({ push: () => {} }),
}))

import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { SpendableSection } from '@/components/pocket/SpendableSection'
import {
  PocketSourceContext,
  unwiredSource,
  type PocketSource,
} from '@/lib/pocket/source'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import type { BalanceView, OtherKeys } from '@/lib/payments/types'
import { createSigner } from '@/lib/payments/live/signer'
import { DAY_LEDGERS } from '@/lib/stellar/v2/tab/session-key'
import type { StopAnswer, StopKeys } from '@/lib/pocket/stopOthers'
import { installWebLocks } from '../browser/webLocks'
import { PASSPHRASE, READER, TAB } from '../tab/helpers'
import {
  practiceAndOwnSession,
  practiceSession,
  practiceSpentSession,
  practiceView,
} from '../../e2e/fixtures/pocket/practiceSessions'

installWebLocks()

const NOW = Date.UTC(2026, 11, 2, 18, 30, 0)
const LINE = 'Another device may still be able to tip from this balance.'
const DONE =
  'Other devices can no longer tip from this balance. They stay signed in, and tips already sent still go through.'
const PRESS = 'Stop tips from other devices'

const some = practiceView(practiceSession(NOW), NOW)
const spent = practiceView(practiceSpentSession(NOW), NOW)
const both = practiceView(practiceAndOwnSession(NOW), NOW)
const others = (...keyIds: number[]): OtherKeys => ({
  readerAddress: 'CREADER',
  keyIds,
})
const withOthers = (
  otherKeys: OtherKeys | null,
  balance: BalanceView = some
): BalanceView => ({ ...balance, otherKeys: otherKeys ?? undefined })

/** One sign-in's stop, answered when the test says. */
function account() {
  const asked: OtherKeys[] = []
  const answers: ((answer: StopAnswer) => void)[] = []
  const stop: StopKeys = (keys) => {
    asked.push(keys)
    return new Promise((resolve) => answers.push(resolve))
  }
  return {
    stop,
    asked,
    answer: (stopped: number[], why: StopAnswer['why'] = null) =>
      act(async () => answers.shift()!({ stopped, why })),
  }
}

let root: Root
let el: HTMLElement
/** The page's clock: it stands, and a press waits out the button's hold. */
let clock = 0
beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function show(
  balance: BalanceView,
  stop: StopKeys | null,
  quiet = false,
  passkey: boolean | null = true
) {
  const source: PocketSource = {
    ...unwiredSource,
    useWired: () => true,
    format: { money: formatMoney, token: formatTokenAmount },
    useBalance: () => balance,
    usePasskeyAccount: () => passkey,
    useStopKeys: () => stop,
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
const tap = () => act(async () => button()!.click())
const press = () => {
  clock += SELF_CLOSE_HOLD_MS
  return tap()
}

describe('where it is', () => {
  it('nothing of it with no other device, or while the keys here are not read', async () => {
    const { stop } = account()
    for (const quiet of [false, true]) {
      await show(some, null, quiet)
      const plain = text()
      for (const keys of [null, others()]) {
        await show(withOthers(keys), stop, quiet)
        expect(text()).toBe(plain)
        expect(button()).toBeNull()
        expect(line()).toBeUndefined()
      }
      // And where nothing can ask, though another device is known.
      await show(withOthers(others(3)), null, quiet)
      expect(text()).toBe(plain)
    }
  })

  it('while practice money is left: spent, there is nothing to tip there', async () => {
    const { stop } = account()
    await show(withOthers(others(3)), stop)
    expect(text()).toContain(LINE)
    expect(button()?.textContent).toBe(PRESS)
    expect(text()).not.toContain('The list of devices')
    // Also below a writer's earnings, where the empty balance is one line.
    for (const quiet of [false, true]) {
      await show(withOthers(others(3), spent), stop, quiet)
      expect(text()).not.toContain(LINE)
      expect(button()).toBeNull()
    }
  })

  it('for a passkey account, once it is known to be one', async () => {
    const { stop } = account()
    for (const passkey of [null, false]) {
      await show(withOthers(others(3)), stop, false, passkey)
      expect(text()).not.toContain(LINE)
      expect(button()).toBeNull()
    }
  })

  it('stays while the other key ends with the page open, for as long as it renews by itself', async () => {
    vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
    vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
    const { stop } = account()
    const start = { sequence: 1_000, closedAt: NOW }
    const end = start.sequence + 2 * DAY_LEDGERS
    const phone = {
      keyId: 3,
      publicKey: 'ab'.repeat(32),
      validUntilLedger: end,
      revoked: false,
      granted: true,
    }
    // This browser's own reading of the keys, at each ledger.
    const at = async (ledger: number) => {
      const now = NOW + (ledger - start.sequence) * 5_000
      const { otherKeyIds } = await createSigner(READER).deviceState(
        [phone],
        start,
        now
      )
      await show(
        withOthers({ readerAddress: READER, keyIds: otherKeyIds! }),
        stop
      )
    }
    for (const days of [-2, -1, 0, 7]) {
      await at(end + days * DAY_LEDGERS)
      expect(button()?.textContent).toBe(PRESS)
      expect(line()).toBe('')
    }
    await at(end + 7 * DAY_LEDGERS + 1)
    expect(button()).toBeNull()
    expect(line()).toBe(DONE)
  })

  it('not beside the list a reader with money of their own has', async () => {
    await show(withOthers(others(3), both), account().stop)
    expect(text()).toContain('The list of devices')
    expect(text()).not.toContain(LINE)
  })
})

describe('one press', () => {
  it('asks once, for the keys on the page and their reader', async () => {
    const reader = account()
    await show(withOthers(others(3, 5)), reader.stop)
    await press()
    expect(button()?.getAttribute('aria-busy')).toBe('true')
    await press()
    expect(reader.asked).toEqual([others(3, 5)])
    await reader.answer([3, 5])
    expect(line()).toBe(DONE)
    expect(button()).toBeNull()
    expect(text()).not.toContain(LINE)
  })

  it('two presses in one frame ask once', async () => {
    const reader = account()
    await show(withOthers(others(3)), reader.stop)
    clock += SELF_CLOSE_HOLD_MS
    await act(async () => {
      button()!.click()
      button()!.click()
    })
    expect(reader.asked).toHaveLength(1)
  })

  it('stays off while the balance is read again, and when it shows it', async () => {
    const reader = account()
    await show(withOthers(others(3)), reader.stop)
    await press()
    await reader.answer([3])
    for (const keys of [others(3), null, others()]) {
      await show(withOthers(keys), reader.stop)
      expect(line()).toBe(DONE)
      expect(button()).toBeNull()
    }
    // A key made there after the stop: the press again, for that key only.
    await show(withOthers(others(7)), reader.stop)
    expect(line()).toBe('')
    await press()
    expect(reader.asked.at(-1)).toEqual(others(7))
  })

  it('refused or not answered: said, and the next press names what is left', async () => {
    const reader = account()
    await show(withOthers(others(3, 5)), reader.stop)
    await press()
    await reader.answer([3], 'refused')
    expect(line()).toBe('Other devices can still tip. Try again.')
    await press()
    expect(reader.asked.at(-1)).toEqual(others(5))
    await reader.answer([], 'no-answer')
    expect(line()).toContain('other devices may still be able to tip')
    expect(button()?.textContent).toBe(PRESS)
  })

  it('a stop that fails in the page itself is no answer', async () => {
    await show(withOthers(others(3)), () => Promise.reject(new Error('gone')))
    await press()
    expect(line()).toContain('No answer came')
  })

  it('the answer takes the focus its button had', async () => {
    const reader = account()
    // The page lays nothing out here, so every element reads as shown.
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
      1,
    ] as never)
    await show(withOthers(others(3)), reader.stop)
    button()!.focus()
    await press()
    await reader.answer([3])
    expect(document.activeElement).toBe(el.querySelector('[role="status"]'))
  })

  it('a press in the second after the button came by itself asks nothing', async () => {
    const reader = account()
    await show(withOthers(null), reader.stop)
    await show(withOthers(others(3)), reader.stop)
    await tap()
    clock += SELF_CLOSE_HOLD_MS - 1
    await tap()
    expect(reader.asked).toEqual([])
    clock += 1
    await tap()
    expect(reader.asked).toHaveLength(1)
    await reader.answer([3])
    // Another one later comes by itself too.
    await show(withOthers(others(7)), reader.stop)
    await tap()
    expect(reader.asked).toHaveLength(1)
  })
})

/** A tap whose finger went up at `made`, on a page that was busy until
 * `handled`. `stamp` is the time the browser gives the click: its own, or on
 * an iPhone the time the page handled it. */
const lateTap = (made: number, handled: number, stamp = made) =>
  act(async () => {
    clock = handled
    const send = (event: Event, timeStamp: number) => {
      Object.defineProperty(event, 'timeStamp', { value: timeStamp })
      button()!.dispatchEvent(event)
    }
    send(new Event('pointerup', { bubbles: true }), made)
    send(new MouseEvent('click', { bubbles: true, detail: 1 }), stamp)
  })

describe('a press that a busy page handles late', () => {
  for (const [browser, stamped] of [
    ['a click with the time of the tap', false],
    ['a click with the time it was handled', true],
  ] as const)
    it(`counts from the tap: ${browser}`, async () => {
      const { stop, asked } = account()
      clock = 5_000
      await show(withOthers(others(3)), stop)
      const free = 5_000 + SELF_CLOSE_HOLD_MS
      const late = free + 400
      await lateTap(free - 1, late, stamped ? late : undefined)
      expect(asked).toHaveLength(0)
      expect(button()!.textContent).toBe(PRESS)
      // One made after the hold goes through, however late.
      await lateTap(late + 1, late + 900, stamped ? late + 900 : undefined)
      expect(asked).toHaveLength(1)
    })
})

describe('whose devices they are', () => {
  it('another sign-in starts anew: no line, no key and no answer of the last one', async () => {
    const first = account()
    const second = account()
    await show(withOthers(others(3)), first.stop)
    await press()
    // The next reader's keys are not read yet: nothing of the last one's.
    await show(withOthers(null), second.stop)
    expect(button()).toBeNull()
    expect(line()).toBeUndefined()
    const theirs = { readerAddress: 'COTHER', keyIds: [3] }
    await show(withOthers(theirs), second.stop)
    await first.answer([3])
    expect(line()).toBe('')
    expect(button()?.getAttribute('aria-busy')).not.toBe('true')
    await press()
    expect(second.asked).toEqual([theirs])
  })

  it('the same reader signed in again is not held by the press before', async () => {
    const before = account()
    const now = account()
    await show(withOthers(others(3)), before.stop)
    await press()
    await show(withOthers(others(3)), now.stop)
    expect(button()?.getAttribute('aria-busy')).not.toBe('true')
    await before.answer([], 'no-answer')
    expect(line()).toBe('')
    await press()
    expect(now.asked).toEqual([others(3)])
  })

  it('the same sign-in with another balance starts anew too', async () => {
    const reader = account()
    await show(withOthers(others(3)), reader.stop)
    await press()
    await reader.answer([3])
    expect(line()).toBe(DONE)
    await show(
      withOthers({ readerAddress: 'COTHER', keyIds: [3] }),
      reader.stop
    )
    expect(button()).not.toBeNull()
    expect(line()).toBe('')
  })
})
