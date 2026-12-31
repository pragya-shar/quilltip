// @vitest-environment happy-dom
/**
 * A step that asks the wallet comes when its request is ready, at a moment
 * the reader does not choose. A finger can be on its way then, to the
 * sheet's Close or to the page beside it, and land on the button that has
 * just come. So in every sheet that asks a wallet, that button takes no
 * finger or mouse until its words could be read; a key and assistive
 * technology ask at once, and the way out works at once. On the emulated
 * wallet and Stellar testnet of the browser fixtures: no network, no keys.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { START_WITHDRAWAL_CONFIRM } from '@/components/pocket/copy'
import { SETTLE_MS } from '@/hooks/addMoney/useSettlingPresses'
import { WALLET_WORDS } from '@/lib/pocket/earningsWallet'
import type { AddMoneyServices } from '@/lib/addMoney/services'
import {
  act,
  button,
  click,
  log,
  open,
  read,
  run,
  until,
  words,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
vi.mock('@/components/pocket/money/claim.css', () => ({}))

/** The page's clock, as the sheets' guards read it. It stands still, so how
 * fast the machine draws decides nothing. */
let clock = 0
beforeEach(() => {
  clock = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})

const NOT_NOW = 'Not now'
type Case = Sheet & {
  /** The button beside it that leaves the step. */
  out: string
  /** What that way out leads to, when it does not close the sheet. */
  after?: string
}

const CASES: Case[] = [
  {
    name: 'withdraw a balance',
    search: 'connected&closing',
    confirm: 'Withdraw 4 XLM',
    out: NOT_NOW,
    async element(services, close) {
      const { createElement } = await import('react')
      const { BalanceWithdrawFlow } =
        await import('@/components/pocket/money/BalanceWithdrawFlow')
      return createElement(BalanceWithdrawFlow, { services, close })
    },
  },
  {
    name: 'start a withdrawal',
    search: 'connected',
    confirm: START_WITHDRAWAL_CONFIRM,
    out: NOT_NOW,
    async element(services, close) {
      const { createElement } = await import('react')
      const { StartWithdrawalFlow } =
        await import('@/components/pocket/money/StartWithdrawalFlow')
      return createElement(StartWithdrawalFlow, { services, close })
    },
  },
  {
    name: 'add money',
    search: 'connected',
    first: 'Review $10',
    confirm: 'Add $10',
    out: NOT_NOW,
    async element(services, close) {
      const { createElement } = await import('react')
      const { AddMoneyFlow } =
        await import('@/components/pocket/money/AddMoneyFlow')
      return createElement(AddMoneyFlow, { services, need: null, close })
    },
  },
  {
    name: 'set up quick tips',
    search: 'connected&device=none',
    confirm: 'Set up quick tips',
    out: NOT_NOW,
    async element(services, close) {
      const { createElement } = await import('react')
      const { QuickTipsFlow } =
        await import('@/components/pocket/money/QuickTipsFlow')
      return createElement(QuickTipsFlow, {
        services,
        heading: 'Quick tips',
        tip: null,
        limitReached: false,
        close,
      })
    },
  },
  {
    name: 'turn off quick tips',
    search: 'connected&device=ready&other-key',
    confirm: 'Turn off quick tips',
    known: 'paid by your wallet',
    out: NOT_NOW,
    async element(services, close) {
      const { createElement } = await import('react')
      const { TurnOffFlow } =
        await import('@/components/pocket/money/TurnOffFlow')
      return createElement(TurnOffFlow, {
        services,
        keyId: 0,
        device: 'this',
        close,
      })
    },
  },
  {
    name: 'withdraw earnings',
    search: 'claim-connected',
    confirm: 'Withdraw',
    out: NOT_NOW,
    async element(_, close) {
      const { createElement } = await import('react')
      const { ClaimFlow } = await import('@/components/pocket/money/ClaimFlow')
      const { claimFixture } = await import('../../e2e/fixtures/pocket/claim')
      const { fakePayments } = await import('@/lib/payments/fake')
      const WRITER = 'GABC' + 'X'.repeat(48) + 'WXYZ'
      const emulated = claimFixture({
        address: WRITER,
        amount: '39000000',
        onIndexed() {},
        serverOn() {},
      })
      return createElement(ClaimFlow, {
        services: {
          ...emulated,
          approve(prepared, address) {
            log.asked.push(prepared.requestId)
            return emulated.approve(prepared, address)
          },
        },
        address: WRITER,
        who: 'here',
        linked: () => WRITER,
        earnings: fakePayments('ready').earnings,
        allowed: () => true,
        close,
      })
    },
  },
]

const event = (target: EventTarget, type: string, detail: number) => {
  const made = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    detail,
  })
  Object.defineProperty(made, 'timeStamp', { value: clock })
  target.dispatchEvent(made)
}
/** A finger's press on the button, `after` the moment it came. */
const finger = (name: string | RegExp, after: number) => {
  clock = 10_000 + after
  const target = button(name)!
  return act(async () => {
    event(target, 'pointerdown', 0)
    event(target, 'pointerup', 0)
    event(target, 'click', 1)
  })
}
/** A double tap: two of them at one place. */
const fingers = async (name: string | RegExp, after: number) => {
  await finger(name, after)
  if (button(name)) await finger(name, after)
}
/** The same sheet in the body that a sign-in check takes out of the page and
 * brings back (shell/sheets/KeptBody.tsx). */
let check: (away: boolean) => void = () => {}
const checked = <S extends Sheet>(sheet: S): S => ({
  ...sheet,
  async element(services: AddMoneyServices, close: () => void) {
    const { createElement, useState } = await import('react')
    const { KeptBody } = await import('@/shell/sheets/KeptBody')
    const body = await sheet.element(services, close)
    return createElement(function Checked() {
      const [away, setAway] = useState(false)
      check = setAway
      return createElement(KeptBody, { away, children: body })
    })
  },
})
/** The check, and its end at `clock` 20,000: long after the review came. */
const comesBack = async () => {
  clock = 19_000
  await act(async () => check(true))
  clock = 20_000
  await act(async () => check(false))
}
/** What asks: the wallet, and for quick tips Quilltip before it. */
const asked = () => log.asked.length + log.stopped.length

for (const sheet of CASES)
  describe(`${sheet.name}: a press as the sheet comes back from a sign-in check`, () => {
    it('the button that asks takes none for a second, by a finger or without one; then one press asks once', async () => {
      await open(checked(sheet))
      await comesBack()
      for (const after of [0, 120, 300, 500, 999]) {
        await fingers(sheet.confirm, 10_000 + after)
        await act(async () => event(button(sheet.confirm)!, 'click', 0))
      }
      await run(30)
      expect(asked()).toBe(0)
      await finger(sheet.confirm, 11_050)
      await until(() => expect(log.asked).toHaveLength(1))
    })

    it.each([0, 120, 300, 999])(
      'the way out works at %i ms, and nothing is asked',
      async (after) => {
        await open(checked(sheet))
        await comesBack()
        await finger(sheet.out, 10_000 + after)
        expect(log.closed).toBe(1)
        expect(asked()).toBe(0)
      }
    )
  })

it('a request that is open in the wallet can be cancelled as the sheet comes back', async () => {
  const sheet = CASES[0]!
  await open(checked(sheet), () => ({ approve: () => new Promise(() => {}) }))
  await click(button(sheet.confirm)!)
  await until(() => expect(button('Cancel'), words()).toBeDefined())
  await comesBack()
  await finger('Cancel', 10_120)
  expect(button('Cancel')).toBeUndefined()
  expect(log.sent).toEqual([])
})

for (const sheet of CASES)
  describe(`${sheet.name}: a press as the button comes`, () => {
    // No press came in the second before it, so the sheet itself holds none.
    it('a double tap in its first moment asks nothing; one press after it asks once', async () => {
      await open(sheet)
      for (const after of [0, 100, 200, 300, 350, 380])
        await fingers(sheet.confirm, after)
      await run(30)
      expect(asked()).toBe(0)
      expect(button(sheet.confirm)).toBeDefined()
      await finger(sheet.confirm, SETTLE_MS + 50)
      await until(() => expect(log.asked).toHaveLength(1))
    })

    it('a key, or assistive technology, asks at once', async () => {
      await open(sheet)
      await click(button(sheet.confirm)!)
      await until(() => expect(log.asked).toHaveLength(1))
    })

    it('the way out works at once, and nothing is asked', async () => {
      await open(sheet)
      await finger(sheet.out, 50)
      expect(log.closed).toBe(1)
      expect(asked()).toBe(0)
    })
  })

it('the very first review holds from the moment it is in the page, before anything after its first frame has run', async () => {
  vi.resetModules()
  const { createElement, useLayoutEffect, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { AskButton } = await import('@/components/pocket/money/AskButton')
  let asks = 0
  const host = document.body.appendChild(document.createElement('div'))
  const press = () => {
    const target = host.querySelector('button')!
    event(target, 'pointerdown', 0)
    event(target, 'pointerup', 0)
    event(target, 'click', 1)
  }
  // Presses as the button is drawn: a layout effect runs before the frame,
  // and before every effect that waits for it.
  function Review() {
    useLayoutEffect(press, [])
    return createElement(AskButton, {
      asks: 'review|1',
      onClick: () => asks++,
      children: 'Withdraw 1 XLM',
    })
  }
  const root = createRoot(host)
  await act(async () => root.render(createElement(Review)))
  expect(asks).toBe(0)
  clock += SETTLE_MS + 50
  await act(async () => press())
  expect(asks).toBe(1)
  act(() => root.unmount())
  host.remove()
})

it('a finger that went down before the review was there, and comes up after its hold, does nothing on it', async () => {
  vi.resetModules()
  const { createElement, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { AskButton } = await import('@/components/pocket/money/AskButton')
  let asks = 0
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(createElement('p', null, 'Checking')))
  event(host, 'pointerdown', 0)
  clock += 20
  await act(async () =>
    root.render(
      createElement(AskButton, {
        asks: 'review|1',
        onClick: () => asks++,
        children: 'Withdraw 1 XLM',
      })
    )
  )
  clock += SETTLE_MS + 20
  const target = host.querySelector('button')!
  event(target, 'pointerup', 0)
  await act(async () => event(target, 'click', 1))
  expect(asks).toBe(0)
  await act(async () => {
    event(target, 'pointerdown', 0)
    event(target, 'pointerup', 0)
    event(target, 'click', 1)
  })
  expect(asks).toBe(1)
  act(() => root.unmount())
  host.remove()
})

describe('a new amount under a review that stands', () => {
  it('is read first as well: a press on its way asks nothing', async () => {
    const sheet = CASES[0]!
    await open(sheet)
    clock = 20_000
    await read({ confirmed: '30000000', available: '30000000' })
    await until(() => expect(button('Withdraw 3 XLM')).toBeDefined())
    const press = (at: number) => finger('Withdraw 3 XLM', at - 10_000)
    await press(20_050)
    await run(30)
    expect(log.asked).toEqual([])
    await press(20_000 + SETTLE_MS + 50)
    await until(() => expect(log.asked).toHaveLength(1))
  })

  it('the same amount read again holds nothing', async () => {
    const sheet = CASES[0]!
    await open(sheet)
    clock = 20_000
    await read({ confirmed: '40000000', available: '40000000' })
    await finger(sheet.confirm, 10_000)
    await until(() => expect(log.asked).toHaveLength(1))
  })
})

// The balance can read a withdrawal the network has already ended. Once it
// reads that too, the review stands and its first button is another one:
// "Keep the withdrawal" asks no wallet, "Add $10" does.
it('add money: the button that asks the wallet is never the one that stood in its place', async () => {
  const add = CASES.find((sheet) => sheet.name === 'add money')!
  await open(
    { ...add, search: 'connected&closing', confirm: 'Keep the withdrawal' },
    (emulated) => ({
      async prepare(op, address) {
        const prepared = await emulated.prepare(op, address)
        return {
          ...prepared,
          funding: { ...prepared.funding!, unlockLedger: null },
        }
      },
    })
  )
  const before = button('Keep the withdrawal')!
  clock = 20_000
  await read({ status: 'open' })
  await until(() => expect(button(add.confirm), words()).toBeDefined())
  // React keeps an element for the same component at the same place, and a
  // key or a finger that is down on it would then come up on this one.
  expect(button(add.confirm)).not.toBe(before)
  expect(before.isConnected).toBe(false)
  await fingers(add.confirm, 10_050)
  await run(30)
  expect(log.asked).toEqual([])
  await finger(add.confirm, 10_000 + SETTLE_MS + 50)
  await until(() => expect(log.asked).toHaveLength(1))
})

it('the list of wallets comes once they are read: a press on its way opens none', async () => {
  let connects = 0
  await open({ ...CASES[0]!, search: 'closing' }, () => ({
    connect: () => {
      connects++
      return new Promise(() => {})
    },
  }))
  await click(button('Withdraw 4 XLM')!)
  await until(() => expect(button(/Albedo/), words()).toBeDefined())
  await fingers(/Albedo/, 0)
  await fingers(/Albedo/, 380)
  expect(connects).toBe(0)
  await finger(/Albedo/, SETTLE_MS + 50)
  expect(connects).toBe(1)
})

it('the wallets can be chosen again once one of them has said no: a press on its way opens none', async () => {
  let connects = 0
  let refuse = () => {}
  await open({ ...CASES[0]!, search: 'closing' }, () => ({
    connect: () => {
      connects++
      return new Promise((_, reject) => {
        refuse = () => reject(new Error('The wallet was closed'))
      })
    },
  }))
  await click(button('Withdraw 4 XLM')!)
  await until(() => expect(button(/Albedo/), words()).toBeDefined())
  await finger(/Albedo/, SETTLE_MS + 50)
  expect(connects).toBe(1)
  clock = 20_000
  await act(async () => refuse())
  await until(() =>
    expect(document.querySelector('.qt-add__wallet:disabled')).toBeNull()
  )
  await fingers(/Albedo/, 10_000)
  await fingers(/Albedo/, 10_380)
  expect(connects).toBe(1)
  await finger(/Albedo/, 10_000 + SETTLE_MS + 50)
  expect(connects).toBe(2)
})

it('a button that was busy is read first as it comes back by itself', async () => {
  let asks = 0
  let answer = () => {}
  await open({
    name: 'a busy button',
    search: 'connected',
    confirm: 'Add $10',
    async element() {
      const { createElement, useState } = await import('react')
      const { AskButton } = await import('@/components/pocket/money/AskButton')
      return createElement(function Busy() {
        const [loading, setLoading] = useState(false)
        answer = () => setLoading(false)
        return createElement(AskButton, {
          asks: 'review|$10',
          loading,
          onClick() {
            asks++
            setLoading(true)
          },
          children: 'Add $10',
        })
      })
    },
  })
  await finger('Add $10', SETTLE_MS + 50)
  expect(asks).toBe(1)
  clock = 20_000
  await act(async () => answer())
  await fingers('Add $10', 10_000)
  await fingers('Add $10', 10_380)
  expect(asks).toBe(1)
  await finger('Add $10', 10_000 + SETTLE_MS + 50)
  expect(asks).toBe(2)
})

// The first wallet takes the focus as the list comes. Enter that is still down
// from the button before it repeats there, and each repeat clicks.
it('the list of wallets comes while Enter is held from the button before it: none opens until Enter is pressed anew', async () => {
  let connects = 0
  await open({ ...CASES[0]!, search: 'closing' }, () => ({
    connect: () => {
      connects++
      return new Promise(() => {})
    },
  }))
  const enter = (at: number, repeat: boolean) =>
    act(async () => {
      clock = at
      const target = document.activeElement as HTMLElement
      // The browser clicks only for a key nobody stopped.
      const made = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        repeat,
      })
      Object.defineProperty(made, 'timeStamp', { value: at })
      if (target.dispatchEvent(made)) event(target, 'click', 0)
    })
  button('Withdraw 4 XLM')!.focus()
  await enter(10_000, false)
  clock = 10_200
  await until(() => expect(button(/Albedo/), words()).toBeDefined())
  const first = document.querySelector('.qt-add__wallet')
  expect(first).not.toBeNull()
  expect(document.activeElement).toBe(first)
  for (const at of [10_500, 10_550, 12_000]) await enter(at, true)
  expect(connects).toBe(0)
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }))
  })
  await enter(12_100, false)
  expect(connects).toBe(1)
})

// These two sign a short message and move no money, but the wallet opens.
const CONFIRMS: {
  name: string
  confirm: string
  first: (string | RegExp)[]
  /** What stands there again once its Cancel was pressed. */
  after: string | RegExp
  element: Sheet['element']
}[] = [
  {
    name: 'add money',
    confirm: 'Confirm wallet',
    first: [/Albedo/],
    after: /Albedo/,
    async element(services, close) {
      const { createElement } = await import('react')
      const { AddMoneyFlow } =
        await import('@/components/pocket/money/AddMoneyFlow')
      return createElement(AddMoneyFlow, { services, need: null, close })
    },
  },
  {
    name: 'the earnings wallet',
    confirm: WALLET_WORDS.confirm,
    first: [WALLET_WORDS.choose, /Albedo/],
    after: WALLET_WORDS.choose,
    async element(services, close) {
      const { createElement } = await import('react')
      const { EarningsWalletFlow } =
        await import('@/components/pocket/money/EarningsWalletFlow')
      const { PocketSourceContext, unwiredSource } =
        await import('@/lib/pocket/source')
      return createElement(
        PocketSourceContext.Provider,
        { value: { ...unwiredSource, usePasskeyAccount: () => false } },
        createElement(EarningsWalletFlow, { services, close })
      )
    },
  },
]
for (const { name, confirm, first, element } of CONFIRMS)
  it(`${name}: “${confirm}” comes when the wallet has answered, and is read first`, async () => {
    let links = 0
    await open(
      { name, search: 'linked=no', confirm: first[0]!, element },
      (): Partial<AddMoneyServices> => ({
        link: () => {
          links++
          return new Promise(() => {})
        },
      })
    )
    for (const press of first) {
      await until(() => expect(button(press), words()).toBeDefined())
      await click(button(press)!)
    }
    await until(() => expect(button(confirm), words()).toBeDefined())
    await fingers(confirm, 0)
    await fingers(confirm, 380)
    expect(links).toBe(0)
    await finger(confirm, SETTLE_MS + 50)
    expect(links).toBe(1)
  })

for (const { name, confirm, first, after, element } of CONFIRMS)
  it(`${name}: as the sheet comes back, “${confirm}” takes no press for a second, and Cancel works at once`, async () => {
    let links = 0
    await open(
      checked({ name, search: 'linked=no', confirm: first[0]!, element }),
      (): Partial<AddMoneyServices> => ({
        link: () => {
          links++
          return new Promise(() => {})
        },
      })
    )
    for (const press of first) {
      await until(() => expect(button(press), words()).toBeDefined())
      await click(button(press)!)
    }
    await until(() => expect(button(confirm), words()).toBeDefined())
    await comesBack()
    for (const at of [0, 120, 300, 500, 999]) {
      await fingers(confirm, 10_000 + at)
      await act(async () => event(button(confirm)!, 'click', 0))
    }
    expect(links).toBe(0)
    await finger('Cancel', 10_999)
    await until(() => expect(button(after), words()).toBeDefined())
    expect(button(confirm)).toBeUndefined()
    expect(links).toBe(0)
  })
