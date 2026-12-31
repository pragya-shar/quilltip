// @vitest-environment happy-dom
/**
 * Quick tips and Turn off, after a request that did not do its work as far
 * as the page saw. Another tab can have sent the very same request, and
 * another tab or device can have turned the approval off, so the network is
 * asked before a sheet says that nothing was set up here, or that an
 * approval is still on. On the emulated wallet and Stellar testnet of the
 * browser fixture: no network, no keys.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SLOW_MS } from '@/hooks/addMoney/useSlow'
import { WAITS_AGAIN_MS } from '@/lib/pocket/askNetwork'
import type { AddMoneyServices, StepFailure } from '@/lib/addMoney/services'
import type { WhichDevice } from '@/lib/addMoney/turnOffWords'
import {
  GETTING_REQUEST_READY,
  STILL_GETTING_REQUEST_READY,
} from '@/lib/addMoney/words'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import {
  act,
  again,
  button,
  buttons,
  leave,
  log,
  mount,
  open,
  press,
  read,
  reader,
  run,
  signOut,
  tap,
  until,
  words,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
/** The pause before it asks again, short here, and the time after which a
 * wait is slow, short where a case says so. Every other timer as it is. */
const timer = globalThis.setTimeout
let slowAfter = SLOW_MS
vi.stubGlobal('setTimeout', (run: () => void, ms?: number) =>
  timer(run, ms === WAITS_AGAIN_MS ? 50 : ms === SLOW_MS ? slowAfter : ms)
)
afterEach(() => {
  slowAfter = SLOW_MS
})

const failing = async (failure: StepFailure): Promise<never> => {
  const { StepError } = await import('@/lib/addMoney/services')
  throw new StepError(failure)
}
const never = () => new Promise<never>(() => {})
const status = () =>
  document.querySelector('[role="status"]')?.textContent?.trim()
/** What the network was asked, and its answers, one by one; the last one
 * stays. */
function answers<T>(...now: T[]) {
  const asked: unknown[][] = []
  return {
    asked,
    answer: async (...with_: unknown[]) => {
      asked.push(with_)
      return now.length > 1 ? now.shift()! : now[0]!
    },
  }
}
const SENT = { hash: expect.any(String), maxTime: expect.any(Number) }
const SLOW =
  'This is taking longer than usual. Nothing is sent until you approve it in your wallet. You can wait, or close this and open it again.'

type RequestNow = Awaited<ReturnType<AddMoneyServices['requestNow']>>
type ApprovalNow = Awaited<ReturnType<AddMoneyServices['approvalNow']>>

const quickTips: Sheet = {
  name: 'set up quick tips',
  search: 'balance=40&device=none&connected',
  confirm: 'Set up quick tips',
  async element(services, close) {
    const { createElement } = await import('react')
    const { QuickTipsFlow } =
      await import('@/components/pocket/money/QuickTipsFlow')
    return createElement(QuickTipsFlow, {
      services,
      heading: 'Set up quick tips on this device',
      tip: null,
      limitReached: false,
      close,
    })
  },
}
const addMoney: Sheet = {
  name: 'add money',
  search: 'connected',
  first: 'Review $10',
  confirm: 'Add $10',
  async element(services, close) {
    const { createElement } = await import('react')
    const { AddMoneyFlow } =
      await import('@/components/pocket/money/AddMoneyFlow')
    return createElement(AddMoneyFlow, { services, need: null, close })
  },
}
const turnOff = (device: WhichDevice = 'this'): Sheet => ({
  name: 'turn off quick tips',
  search: 'connected&device=ready&other-key',
  confirm: 'Turn off quick tips',
  known: 'paid by your wallet',
  async element(services, close) {
    const { createElement } = await import('react')
    const { TurnOffFlow } =
      await import('@/components/pocket/money/TurnOffFlow')
    const keyId = device === 'this' ? 0 : 1
    return createElement(TurnOffFlow, { services, keyId, device, close })
  },
})

describe('quick tips that the network did not take', () => {
  const REFUSED =
    'This did not go through, so it set up nothing on this device.'

  it('says that it set up nothing once the network has answered, and of this request only', async () => {
    const network = answers<RequestNow>(null, 'over')
    await open(quickTips, () => ({
      submit: () => failing({ kind: 'failed' }),
      requestNow: network.answer,
    }))
    await press(quickTips.confirm)
    await until(() => expect(network.asked).toEqual([[SENT]]))
    expect(words()).not.toMatch(/did not go through|set up nothing/)
    expect(button('Try again')).toBeUndefined()
    await until(() => expect(words()).toContain(REFUSED))
    expect(network.asked).toEqual([[SENT], [SENT]])
    expect(buttons()).toEqual(['Try again', 'Cancel'])
    expect(words()).not.toMatch(/nothing changed|Nothing was/)
  })

  for (const kind of ['failed', 'expired'] as const)
    it(`${kind} as it was sent, and it went through from another tab: quick tips are on, with no second press`, async () => {
      const network = answers<RequestNow>(null, 'paid')
      await open(quickTips, (emulated) => ({
        async submit(signed, prepared) {
          // The other tab's send is in: the balance reads its key.
          await emulated.submit(signed, prepared)
          return failing({ kind })
        },
        requestNow: network.answer,
      }))
      await press(quickTips.confirm)
      await until(() =>
        expect(words()).toMatch(/Quick tips are on for this device until/)
      )
      expect(words()).not.toMatch(/did not go through|timed out/)
      expect(log.asked).toEqual(['request 1'])
      expect(network.asked).toHaveLength(2)
    })

  it('failed on the network: its own answer is enough', async () => {
    const network = answers<RequestNow>('paid')
    await open(quickTips, () => ({
      poll: async () => 'FAILED' as const,
      requestNow: network.answer,
    }))
    await press(quickTips.confirm)
    await until(() => expect(words()).toContain(REFUSED))
    expect(network.asked).toEqual([])
  })
})

// The network does not take a request, and the sheet is gone by then.
describe('a sheet that is closed', () => {
  for (const sheet of [quickTips, addMoney]) {
    it(`${sheet.name}, while its request is on the way, which is then refused: the network is not asked`, async () => {
      const network = answers<RequestNow>(null)
      let refuse = () => {}
      await open(sheet, () => ({
        submit: () =>
          new Promise<void>((go) => (refuse = go)).then(() =>
            failing({ kind: 'failed' })
          ),
        requestNow: network.answer,
      }))
      await press(sheet.confirm)
      const before = refuse
      await until(() => expect(refuse).not.toBe(before))
      await again()
      await act(async () => refuse())
      await run(200)
      expect(network.asked).toEqual([])
    })

    it(`${sheet.name}, while the network is asked: it is asked no more`, async () => {
      const network = answers<RequestNow>(null)
      await open(sheet, () => ({
        submit: () => failing({ kind: 'failed' }),
        requestNow: network.answer,
      }))
      await press(sheet.confirm)
      await until(() => expect(network.asked.length).toBeGreaterThan(1))
      await again()
      const asked = network.asked.length
      await run(200)
      expect(network.asked).toHaveLength(asked)
    })
  }
})

describe('a check before the review that takes long', () => {
  for (const [sheet, line, held] of [
    [quickTips, 'Checking this device.', { prepare: never }],
    [addMoney, 'Checking your wallet.', { facts: never }],
  ] as const)
    it(`${sheet.name}: it says so with a way out, and a press meant for Close is held as the review arrives`, async () => {
      slowAfter = 300
      let answer = () => {}
      const what = Object.keys(held)[0] as 'prepare' | 'facts'
      const holds = (e: AddMoneyServices) => ({
        [what]: async (...of: never[]) => {
          await new Promise<void>((go) => (answer = go))
          return (e[what] as (...of: never[]) => unknown)(...of)
        },
      })
      // Signed out first: that time is no part of the wait.
      await open(sheet, holds, true)
      await run(400)
      await read(null)
      expect(status()).toBe(line)
      expect(buttons()).toEqual([])
      await until(() => expect(status()).toBe(`${line} ${SLOW}`))
      expect(buttons()).toEqual(['Close'])
      const next = sheet.first ?? (sheet.confirm as string)
      await act(async () => answer())
      await until(() => expect(button(next)).toBeDefined())
      expect(words()).not.toContain('longer than usual')
      const was = words()
      await tap(button(next)!)
      expect(words()).toBe(was)
      expect(log.asked).toEqual([])
    })

  it('turn off quick tips: it says so, and nothing of the wallet, which its press does not ask first', async () => {
    slowAfter = 100
    await open(turnOff())
    await read('unknown')
    await again()
    await until(() =>
      expect(words().trim()).toBe(
        'Checking. This is taking longer than usual. You can wait, or close this and open it again.Close'
      )
    )
    await press('Close')
    expect(log.closed).toBe(1)
    expect(log.stopped).toEqual([])
  })
})

// The request is prepared once more, for the money only.
describe('add money from a tip, where this browser keeps no key for quick tips', () => {
  const fromTip: Sheet = {
    ...addMoney,
    search: 'connected&device=none',
    async element(services, close) {
      const { createElement } = await import('react')
      const { AddMoneyFlow } =
        await import('@/components/pocket/money/AddMoneyFlow')
      const need = { cents: 100, display: '$1.00' }
      return createElement(AddMoneyFlow, { services, need, close })
    },
  }
  const NO_KEY: StepFailure = { kind: 'no-key', cause: 'engine' }
  /** Holds every request back until the test answers it. */
  function requests() {
    const asked: {
      withQuickTips: boolean
      answer: (failure?: StepFailure) => void
    }[] = []
    const holds = (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
      async prepare(op, address) {
        const withQuickTips = op.kind === 'add' && op.withQuickTips
        const failure = await new Promise<StepFailure | undefined>((answer) =>
          asked.push({ withQuickTips, answer })
        )
        return failure ? failing(failure) : emulated.prepare(op, address)
      },
    })
    return { asked, holds }
  }
  /** Up to the second try, after a first one that took long. */
  async function slowThenNoKey() {
    const { asked, holds } = requests()
    await mount(fromTip, holds)
    await until(() => expect(button('Review $10')).toBeDefined())
    // The check before the amounts is a wait of its own.
    slowAfter = 100
    await press('Review $10')
    await until(() => expect(status()).toBe(STILL_GETTING_REQUEST_READY))
    // From now on no timer of this case brings a Close back.
    slowAfter = SLOW_MS
    const close = button('Close')!
    close.focus()
    await act(async () => asked[0]!.answer(NO_KEY))
    await until(() => expect(asked).toHaveLength(2))
    expect(asked.map((one) => one.withQuickTips)).toEqual([true, false])
    return { asked, close }
  }

  it('a wait that took long goes on saying so in the second try, and Close keeps its place and its focus', async () => {
    const { close } = await slowThenNoKey()
    expect(status()).toBe(STILL_GETTING_REQUEST_READY)
    expect(buttons()).toEqual(['Close'])
    expect(button('Close')).toBe(close)
    expect(document.activeElement).toBe(close)
    await tap(close)
    expect(log.closed).toBe(1)
    expect(log.asked).toEqual([])
  })

  it('a press meant for that Close is held as the review arrives', async () => {
    const { asked } = await slowThenNoKey()
    // Long after the press that asked for the review.
    await run(1_100)
    // The button alone holds a press for its first 400 ms, so this one comes
    // near the end of the longer hold. Its time is set, for a busy machine.
    const made = performance.now() + SELF_CLOSE_HOLD_MS - 10
    await act(async () => asked[1]!.answer())
    await until(() => expect(button('Add $10')).toBeDefined())
    await run(Math.max(0, made - performance.now()) + 5)
    const was = words()
    const late = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 1,
    })
    Object.defineProperty(late, 'timeStamp', { value: made })
    await act(async () => {
      button('Add $10')!.dispatchEvent(late)
    })
    expect(log.asked).toEqual([])
    expect(words()).toBe(was)
    await run(1_100)
    await tap(button('Add $10')!)
    await until(() => expect(log.asked).toHaveLength(1))
  })

  it('a second try after a short wait says nothing of it', async () => {
    const { asked, holds } = requests()
    await mount(fromTip, holds)
    await press('Review $10')
    await until(() => expect(asked).toHaveLength(1))
    await act(async () => asked[0]!.answer(NO_KEY))
    await until(() => expect(asked).toHaveLength(2))
    expect(status()).toBe(GETTING_REQUEST_READY)
    expect(buttons()).toEqual([])
  })

  it('the next request after a slow one starts with its plain words', async () => {
    const { asked } = await slowThenNoKey()
    const refused: StepFailure = { kind: 'refused', message: 'No.' }
    await act(async () => asked[1]!.answer(refused))
    await press('Try again')
    await until(() => expect(asked).toHaveLength(3))
    expect(asked[2]!.withQuickTips).toBe(false)
    expect(status()).toBe(GETTING_REQUEST_READY)
    expect(buttons()).toEqual([])
  })
})

describe('turning quick tips off, when the network has not said that it did', () => {
  const off = (device: WhichDevice) =>
    `Quick tips are off for ${device} device in Quilltip.`
  const NOT_YET =
    'Your wallet has not confirmed it on Stellar testnet, so it is not recorded there yet.'
  const CHECKING = 'Checking whether Stellar testnet has recorded it.'
  const STILL =
    'Still checking whether Stellar testnet has recorded it. It is taking longer than usual. You can wait, or close this. If it is not recorded, you can finish it in Balance.'
  const DONE = 'Quick tips are off for this device.'
  const forgotten = () => window.__wallet.log.forgotten

  /** The ways a sent request ends with no word that it did its work. */
  const ENDS: [string, string, Partial<AddMoneyServices>][] = [
    [
      'refused as it was sent',
      'This did not go through.',
      { submit: () => failing({ kind: 'failed' }) },
    ],
    [
      'out of time as it was sent',
      'This timed out.',
      { submit: () => failing({ kind: 'expired' }) },
    ],
    [
      'failed on the network',
      'This did not go through.',
      { poll: async () => 'FAILED' },
    ],
    [
      'not seen in its time',
      'This timed out.',
      { poll: async () => 'TIMEOUT' },
    ],
    [
      'the network out of reach',
      'This timed out.',
      {
        poll: async () => {
          throw new Error('the network could not be reached')
        },
      },
    ],
  ]
  for (const [what, note, end] of ENDS) {
    it(`${what}: not known at first, then still on. It says that, and the wallet is asked for a new request`, async () => {
      const network = answers<ApprovalNow>(null, 'on')
      await open(turnOff(), () => ({ ...end, approvalNow: network.answer }))
      const { address } = await reader()
      await press('Turn off quick tips')
      await until(() => expect(words()).toContain(CHECKING))
      expect(words().trim()).toBe(`${off('this')} ${CHECKING}Close`)
      await until(() => expect(words()).toContain(NOT_YET))
      expect(network.asked).toEqual([
        [address, 0, SENT],
        [address, 0, SENT],
      ])
      expect(words()).toContain(off('this'))
      expect(words()).toContain(note)
      expect(words()).not.toMatch(/nothing changed|set up nothing|Nothing was/)
      await until(() => expect(words()).toContain('paid by your wallet'))
      expect(log.prepared).toHaveLength(2)
      await press('Confirm in wallet')
      expect(log.asked).toEqual(['request 1', 'request 2'])
      expect(log.stopped).toHaveLength(1)
    })

    for (const by of ['paid', 'ended'] as const)
      it(`${what}, and the approval is off on the network (${by}): it says off, with no second press`, async () => {
        const network = answers<ApprovalNow>(null, by)
        await open(turnOff(), () => ({ ...end, approvalNow: network.answer }))
        await press('Turn off quick tips')
        await until(() => expect(buttons()).toEqual(['Done']))
        expect(words()).toContain(DONE)
        expect(words()).not.toMatch(/did not go through|timed out|recorded/)
        expect(log.asked).toEqual(['request 1'])
        expect(forgotten()).toEqual([0])
      })
  }

  it('declined, and another tab had turned it off: it says off', async () => {
    const network = answers<ApprovalNow>('ended')
    await open(turnOff(), () => ({
      approve: () => failing({ kind: 'cancelled' }),
      approvalNow: network.answer,
    }))
    await press('Turn off quick tips')
    await until(() => expect(buttons()).toEqual(['Done']))
    expect(words()).toContain(DONE)
    expect(network.asked).toEqual([[expect.any(String), 0, undefined]])
    expect(forgotten()).toEqual([0])
  })

  it('declined, and it is still on: the same request can be approved, with no word of a failure', async () => {
    await open(turnOff())
    window.__wallet.next = 'decline'
    await press('Turn off quick tips')
    await until(() => expect(words()).toContain(NOT_YET))
    expect(words()).not.toMatch(/did not go through|timed out|cancel/i)
    expect(log.prepared).toHaveLength(1)
    await press('Confirm in wallet')
    await until(() => expect(buttons()).toEqual(['Done']))
    expect(words()).toContain(DONE)
  })

  it('no wallet is chosen: the network is asked before it says that it is not recorded', async () => {
    const network = answers<ApprovalNow>(null, 'ended')
    await open(turnOff(), () => ({
      connection: () => null,
      connect: () => failing({ kind: 'cancelled' }),
      approvalNow: network.answer,
    }))
    await press('Turn off quick tips')
    await press(/Albedo/)
    await until(() => expect(words()).toContain(CHECKING))
    expect(words()).not.toContain(NOT_YET)
    await until(() => expect(buttons()).toEqual(['Done']))
    expect(words()).toContain(DONE)
    expect(log.asked).toEqual([])
  })

  it('opened on an approval that Quilltip stopped before, and off on the network since: it says off, and asks no wallet', async () => {
    const network = answers<ApprovalNow>('on', 'ended')
    await open(turnOff(), () => ({ approvalNow: network.answer }))
    const { readingNow } = await import('../../e2e/fixtures/add-money/emulated')
    const keys = readingNow().keys.map((k) => ({
      ...k,
      revoked: k.keyId === 0,
    }))
    await read({ keys })
    await again()
    await until(() => expect(words()).toContain(NOT_YET))
    await again()
    await until(() => expect(buttons()).toEqual(['Done']))
    expect(words()).toContain(DONE)
    expect(log.asked).toEqual([])
    expect(log.stopped).toEqual([])
  })

  it('no request ready at the press, and off on the network already: it says off', async () => {
    const network = answers<ApprovalNow>('ended')
    await open({ ...turnOff(), known: undefined }, () => ({
      prepare: () => failing({ kind: 'refused', message: 'No.' }),
      approvalNow: network.answer,
    }))
    await press('Turn off quick tips')
    await until(() => expect(buttons()).toEqual(['Done']))
    expect(words()).toContain(DONE)
  })

  it('a request too old for the wallet: it is built again, and it says that it is not recorded only once the network has said so', async () => {
    let now = Date.now()
    const network = answers<ApprovalNow>(null, 'on')
    await open(turnOff(), () => ({
      now: () => now,
      approvalNow: network.answer,
    }))
    now += 10 * 60_000
    await press('Turn off quick tips')
    await until(() => expect(words()).toContain(CHECKING))
    expect(words()).not.toContain(NOT_YET)
    await until(() => expect(words()).toContain(NOT_YET))
    expect(log.prepared).toHaveLength(2)
    expect(log.asked).toEqual([])
  })

  it('Quilltip did not take the stop: the check never says that it did', async () => {
    slowAfter = 300
    await open(turnOff(), () => ({
      stopKey: () => failing({ kind: 'refused', message: 'No.' }),
      submit: () => failing({ kind: 'failed' }),
      approvalNow: async () => null,
    }))
    await press('Turn off quick tips')
    await until(() => expect(words().trim()).toBe(`${CHECKING}Close`))
    await until(() => expect(words().trim()).toBe(`${STILL}Close`))
  })

  it('Quilltip gave no answer to the stop, and the wallet cannot be asked: it says so at once, whatever the network does', async () => {
    await open({ ...turnOff('that'), known: undefined }, () => ({
      stopKey: () =>
        failing({ kind: 'refused', message: 'No.', unreached: true }),
      prepare: () =>
        failing({ kind: 'refused', message: 'No.', unreached: true }),
      approvalNow: never,
    }))
    await press('Turn off quick tips')
    await until(() =>
      expect(words()).toContain(
        'Quilltip got no answer, so quick tips may still be on for that device. Try again.'
      )
    )
    expect(buttons()).toEqual(['Try again', 'Not now'])
  })

  it('one wait, from the send on: after its time it says so, with a way out, whatever it waits for. The next one starts anew', async () => {
    slowAfter = 500
    let refuse = () => {}
    let now: ApprovalNow = null
    await open(turnOff(), () => ({
      submit: () =>
        new Promise<void>((go) => (refuse = go)).then(() =>
          failing({ kind: 'failed' })
        ),
      approvalNow: async () => now,
    }))
    await press('Turn off quick tips')
    await until(() => expect(words().trim()).toBe('Turning off.'))
    expect(buttons()).toEqual([])
    await until(() =>
      expect(words().trim()).toBe(`${off('this')} ${STILL}Close`)
    )
    // The network is asked now: the wait is the same one.
    await act(async () => refuse())
    await run(100)
    expect(words().trim()).toBe(`${off('this')} ${STILL}Close`)
    now = 'on'
    await until(() => expect(words()).toContain('paid by your wallet'))
    await run(1_100)
    await tap(button('Confirm in wallet')!)
    await until(() => expect(words().trim()).toBe('Turning off.'))
    await act(async () => refuse())
    await until(() => expect(words()).toContain(NOT_YET))
  })

  // After a decline the same request is asked for again.
  for (const [what, end, next, last] of [
    [
      'refused',
      { submit: () => failing({ kind: 'failed' }) },
      ['request 1', 'request 2'],
      'Close',
    ],
    ['declined', {}, ['request 1', 'request 1'], 'Done'],
  ] as [string, Partial<AddMoneyServices>, string[], string][])
    it(`${what}: a press meant for Close is held as the network answers that it is still on`, async () => {
      let answer = (_: ApprovalNow) => {}
      await open(turnOff(), () => ({
        ...end,
        approvalNow: () =>
          new Promise<ApprovalNow>((said) => {
            answer = said
          }),
      }))
      if (what === 'declined') window.__wallet.next = 'decline'
      await press('Turn off quick tips')
      await until(() => expect(buttons()).toEqual(['Close']))
      // Long after the press that asked the wallet.
      await run(1_100)
      await act(async () => answer('on'))
      await until(() => expect(words()).toContain('paid by your wallet'))
      await tap(button('Confirm in wallet')!)
      expect(log.asked).toEqual(['request 1'])
      await run(1_100)
      await tap(button('Confirm in wallet')!)
      expect(log.asked).toEqual(next)
      // Its answer is this case's own, not the next one's.
      await until(() => expect(buttons()).toEqual([last]))
    })

  for (const how of ['closed', 'signed out'] as const)
    it(`${how} while the network is asked: it is asked no more`, async () => {
      const network = answers<ApprovalNow>(null)
      await open(turnOff(), () => ({
        submit: () => failing({ kind: 'failed' }),
        approvalNow: network.answer,
      }))
      await press('Turn off quick tips')
      await until(() => expect(network.asked.length).toBeGreaterThan(1))
      if (how === 'closed') leave()
      else await signOut()
      const asked = network.asked.length
      await run(200)
      expect(network.asked).toHaveLength(asked)
    })
})
