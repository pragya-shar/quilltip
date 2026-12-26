// @vitest-environment happy-dom
/**
 * After a withdraw request that did not pay, in the sheet: what it says of
 * the money comes from Stellar testnet, asked until it answers, because
 * another tab can have finished the withdrawal. On the emulated wallet and
 * Stellar testnet of the browser fixture: no network, no keys.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  CHECKING_WITHDRAWAL,
  NOT_WAITING_ANY_MORE,
  NOT_WITHDRAWN_YET,
  REQUEST_CANCELLED,
  WAITS_AGAIN_MS,
} from '@/lib/pocket/balanceWithdraw'
import type { AddMoneyServices } from '@/lib/addMoney/services'
import {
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

const CONFIRM = 'Withdraw 4 XLM'
const sheet: Sheet = {
  name: 'withdraw',
  search: 'connected&closing',
  confirm: CONFIRM,
  async element(services, close) {
    const { createElement } = await import('react')
    const { BalanceWithdrawFlow } =
      await import('@/components/pocket/money/BalanceWithdrawFlow')
    return createElement(BalanceWithdrawFlow, { services, close })
  },
}
const said = () => document.body.textContent!
/** Sent, and nothing of it reaches the balance. */
const submit = async () => 'tx-withdraw'

/** What `withdrawalNow` was asked after, and its answers, one by one. */
type Now = Awaited<ReturnType<AddMoneyServices['withdrawalNow']>>
function answers(...now: Now[]) {
  const asked: unknown[] = []
  return {
    asked,
    withdrawalNow: async (address: string, sent?: unknown) => {
      asked.push([address, sent])
      return now.length > 1 ? now.shift()! : now[0]!
    },
  }
}

describe('a withdraw request that did not pay', () => {
  for (const [result, ending] of [
    ['FAILED', `${NOT_WAITING_ANY_MORE} This new request sent no money.`],
    ['TIMEOUT', NOT_WAITING_ANY_MORE],
    ['no result', NOT_WAITING_ANY_MORE],
  ] as const)
    it(`${result}: it is checking until the network answers, and asks again`, async () => {
      const network = answers(null, 'none')
      await open(sheet, () => ({
        submit,
        async poll() {
          if (result === 'no result') throw new Error('The poll broke.')
          return result
        },
        withdrawalNow: network.withdrawalNow,
      }))
      await press(CONFIRM)
      await until(() => expect(network.asked).toHaveLength(1))
      expect(said()).toContain(CHECKING_WITHDRAWAL)
      expect(said()).not.toMatch(/withdrawn|did not go through|timed out/i)
      expect(button('Close')).toBeDefined()
      expect(button('Try again')).toBeUndefined()
      await until(() => expect(network.asked).toHaveLength(2))
      await until(() => expect(said()).toContain(ending))
      expect(said()).not.toMatch(/nothing (has been|was) withdrawn/i)
      expect(button('Try again')).toBeUndefined()
      // Asked after the very request that was sent.
      const { emulatedServices } =
        await import('../../e2e/fixtures/add-money/emulated')
      const address = emulatedServices.reader()!.address
      for (const asked of network.asked)
        expect(asked).toEqual([
          address,
          { hash: 'tx-withdraw', maxTime: expect.any(Number) },
        ])
    })

  for (const result of ['FAILED', 'TIMEOUT', 'no result'] as const)
    it(`${result}, and the network shows that it paid: Withdrawn, with no second press`, async () => {
      const network = answers(null, 'paid')
      await open(sheet, () => ({
        submit,
        async poll() {
          // It reaches the balance; only its answer is lost here.
          window.__chain.withdrawnElsewhere()
          if (result === 'no result') throw new Error('The poll broke.')
          return result
        },
        withdrawalNow: network.withdrawalNow,
      }))
      await press(CONFIRM)
      await until(() =>
        expect(said()).toContain('Withdrawn. The money is in your wallet.')
      )
      expect(said()).not.toContain(NOT_WAITING_ANY_MORE)
      expect(log.asked).toEqual(['request 1'])
    })

  it('another reader while it is checking: the first answer says nothing, not in their own check either', async () => {
    const answer: ((now: Now) => void)[] = []
    await open(sheet, () => ({
      submit,
      poll: async () => 'FAILED',
      withdrawalNow: () => new Promise((done) => answer.push(done)),
    }))
    await press(CONFIRM)
    await until(() => expect(said()).toContain(CHECKING_WITHDRAWAL))
    const { emulatedServices } =
      await import('../../e2e/fixtures/add-money/emulated')
    const { address } = emulatedServices.reader()!
    await read({ userId: 'another', address })
    await until(() => expect(button(CONFIRM)).toBeDefined())
    // Their own request does not pay either, and is asked after.
    await press(CONFIRM)
    await until(() => expect(answer).toHaveLength(2))
    answer[0]!('none')
    await run(50)
    expect(said()).toContain(CHECKING_WITHDRAWAL)
    expect(said()).not.toContain(NOT_WAITING_ANY_MORE)
    answer[1]!('waiting')
    await until(() => expect(said()).toContain(NOT_WITHDRAWN_YET))
    expect(button('Try again')).toBeDefined()
    expect(log.asked).toEqual(['request 1', 'request 2'])
  })
})

describe('a withdraw request the reader did not approve', () => {
  const declined = async (now: Now) => {
    const network = answers(now)
    await open(sheet, () => ({
      async approve() {
        const { StepError } = await import('@/lib/addMoney/services')
        throw new StepError({ kind: 'cancelled' })
      },
      withdrawalNow: network.withdrawalNow,
    }))
    await press(CONFIRM)
    return network
  }

  it('the withdrawal still waits: back at the review, which says both', async () => {
    const network = await declined('waiting')
    await until(() =>
      expect(said()).toContain(`${REQUEST_CANCELLED} ${NOT_WITHDRAWN_YET}`)
    )
    expect(button(CONFIRM)).toBeDefined()
    // No request was sent, so none is asked after.
    expect(network.asked).toEqual([[expect.any(String), undefined]])
  })

  it('another tab finished it: said, and no second request is offered', async () => {
    await declined('none')
    await until(() =>
      expect(said()).toContain(`${REQUEST_CANCELLED} ${NOT_WAITING_ANY_MORE}`)
    )
    expect(button(CONFIRM)).toBeUndefined()
    expect(button('Try again')).toBeUndefined()
    expect(button('Close')).toBeDefined()
  })

  it('no answer: back at the review at once, which speaks of the request only', async () => {
    const network = await declined(null)
    await until(() => expect(button(CONFIRM)).toBeDefined())
    expect(said()).toContain(REQUEST_CANCELLED)
    expect(said()).not.toMatch(/withdrawn/i)
    await run(100)
    expect(network.asked).toHaveLength(1)
  })
})
