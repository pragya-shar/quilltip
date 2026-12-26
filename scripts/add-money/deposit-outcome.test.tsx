// @vitest-environment happy-dom
/**
 * Add money, after a request that the network did not take. Two reviews
 * built within one ledger are the same transaction: refused here, it can
 * have gone through from another tab. So the network is asked after it
 * before the sheet says that it added nothing, and what it says is of this
 * request only. On the emulated wallet and Stellar testnet of the browser
 * fixture: no network, no keys.
 */
import { describe, expect, it, vi } from 'vitest'
import { WAITS_AGAIN_MS } from '@/lib/pocket/askNetwork'
import type { AddMoneyServices, StepFailure } from '@/lib/addMoney/services'
import {
  act,
  again,
  button,
  log,
  open,
  press,
  read,
  run,
  until,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
/** The pause before it asks again, short here; every other timer as it is. */
const timer = globalThis.setTimeout
vi.stubGlobal('setTimeout', (run: () => void, ms?: number) =>
  timer(run, ms === WAITS_AGAIN_MS ? 50 : ms)
)

const sheet: Sheet = {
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
const said = () => document.body.textContent!
const REFUSED = 'This did not go through, so it added no money.'
const CANCELLED = 'This request was cancelled, so it added no money.'

type Now = Awaited<ReturnType<AddMoneyServices['requestNow']>>
/** What the network was asked after, and its answers, one by one. */
function answers(...now: Now[]) {
  const asked: unknown[] = []
  return {
    asked,
    requestNow: async (sent: unknown) => {
      asked.push(sent)
      return now.length > 1 ? now.shift()! : now[0]!
    },
  }
}
const notTaken = (kind: 'failed' | 'expired') => async () => {
  const { StepError } = await import('@/lib/addMoney/services')
  throw new StepError({ kind } as StepFailure)
}

describe('a deposit that the network did not take', () => {
  it('says that it added nothing once the network has answered, with the balance as it reads then', async () => {
    const network = answers(null, 'over')
    await open(sheet, () => ({
      submit: notTaken('failed'),
      requestNow: network.requestNow,
    }))
    await press(sheet.confirm)
    await until(() => expect(network.asked).toHaveLength(1))
    expect(said()).toContain('Adding $10.')
    expect(said()).not.toMatch(/did not go through|added no money/)
    expect(button('Try again')).toBeUndefined()
    await until(() => expect(said()).toContain(REFUSED))
    expect(network.asked).toEqual([
      { hash: expect.any(String), maxTime: expect.any(Number) },
      { hash: expect.any(String), maxTime: expect.any(Number) },
    ])
    expect(said()).toMatch(
      /Your balance shows ≈ \$[\d.]+, and it can take a while to update\./
    )
    expect(button('Try again')).toBeDefined()
    // Another tab's deposit is read meanwhile: the sheet names it at once.
    await read({ available: '1000000000' })
    expect(said()).toMatch(/Your balance shows ≈ \$1[\d.]+, and/)
    // No balance in dollars is read: none is named.
    await read({ priceUsd: null })
    expect(said()).toContain(REFUSED)
    expect(said()).not.toContain('Your balance shows')
    // Not known at all.
    await read('unknown')
    expect(said()).not.toContain('Your balance shows')
  })

  for (const kind of ['failed', 'expired'] as const)
    it(`${kind} as it was sent, and it went through from another tab: Added, with no second press`, async () => {
      const network = answers(null, 'paid')
      await open(sheet, () => ({
        submit: notTaken(kind),
        requestNow: network.requestNow,
      }))
      await press(sheet.confirm)
      await until(() => expect(said()).toContain('Added $10.'))
      expect(said()).not.toMatch(/did not go through|added no money|timed out/)
      expect(log.asked).toEqual(['request 1'])
      expect(network.asked).toHaveLength(2)
    })

  it('failed on the network: its own answer is enough', async () => {
    const network = answers('paid')
    await open(sheet, () => ({
      poll: async () => 'FAILED' as const,
      requestNow: network.requestNow,
    }))
    await press(sheet.confirm)
    await until(() => expect(said()).toContain(REFUSED))
    expect(network.asked).toEqual([])
  })

  it('closed before the network answers: it asks no more, and says nothing', async () => {
    const network = answers(null)
    await open(sheet, () => ({
      submit: notTaken('failed'),
      requestNow: network.requestNow,
    }))
    await press(sheet.confirm)
    await until(() => expect(network.asked.length).toBeGreaterThan(1))
    await again()
    const asked = network.asked.length
    await run(200)
    expect(network.asked).toHaveLength(asked)
    expect(said()).not.toContain('added no money')
  })
})

describe('a deposit the reader did not approve', () => {
  it('declined: the line is of this request only', async () => {
    const network = answers('over')
    await open(sheet, () => ({
      async approve() {
        const { StepError } = await import('@/lib/addMoney/services')
        throw new StepError({ kind: 'cancelled' })
      },
      requestNow: network.requestNow,
    }))
    await press(sheet.confirm)
    await until(() => expect(said()).toContain(CANCELLED))
    expect(network.asked).toEqual([])
  })

  it('cancelled in the sheet, and approved in the wallet later: dropped unsent, and the line stays true', async () => {
    let approve = () => {}
    await open(sheet, () => ({
      approve: () =>
        new Promise((done) => {
          approve = () => done({ kind: 'tx', signedXdr: 'LATE' } as never)
        }),
    }))
    await press(sheet.confirm)
    await press('Cancel')
    await until(() => expect(said()).toContain(CANCELLED))
    await act(async () => approve())
    await run(50)
    expect(log.sent).toEqual([])
    expect(log.dropped).toBe(1)
    expect(said()).toContain(CANCELLED)
  })
})
