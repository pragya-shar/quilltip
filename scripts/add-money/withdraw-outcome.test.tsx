// @vitest-environment happy-dom
/**
 * After a request to start a withdrawal, or to withdraw, that did not go
 * through as far as the sheet saw: what it says of the withdrawal comes from
 * Stellar testnet, asked until it answers, because another tab can have
 * started or finished it. On the emulated wallet and Stellar testnet of the
 * browser fixture: no network, no keys.
 */
import { describe, expect, it, vi } from 'vitest'
import { START_WITHDRAWAL_CONFIRM } from '@/components/pocket/copy'
import { REQUEST_CANCELLED, WAITS_AGAIN_MS } from '@/lib/pocket/askNetwork'
import {
  CHECKING_WITHDRAWAL,
  NOT_WAITING_ANY_MORE,
  NOT_WITHDRAWN_YET,
} from '@/lib/pocket/balanceWithdraw'
import { ALREADY_STARTED, NONE_UNDER_WAY } from '@/lib/pocket/startWithdrawal'
import type { AddMoneyServices, WithdrawalNow } from '@/lib/addMoney/services'
import {
  act,
  again,
  button,
  log,
  open,
  press,
  read,
  ready,
  run,
  tap,
  until,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
/** The pause before it asks again, short here; every other timer as it is. */
const timer = globalThis.setTimeout
vi.stubGlobal('setTimeout', (run: () => void, ms?: number) =>
  timer(run, ms === WAITS_AGAIN_MS ? 50 : ms)
)

type Asks = 'withdrawalNow' | 'withdrawalAfterStart'
const SHEETS: {
  sheet: Sheet & { confirm: string }
  asks: Asks
  /** The request's transaction, by the name the fixture knows it by. */
  hash: string
  /** The network's answer when another request did the work, and what the
   * sheet says of it; `refused`: added to a request the network refused. */
  done: WithdrawalNow
  doneSaid: string
  refused: string
  /** Its answer when the work is still to be done. */
  still: WithdrawalNow
  stillSaid: string
  /** The balance once this very request went through. */
  through: () => void
  throughSaid: string
}[] = [
  {
    sheet: {
      name: 'withdraw',
      search: 'connected&closing',
      confirm: 'Withdraw 4 XLM',
      async element(services, close) {
        const { createElement } = await import('react')
        const { BalanceWithdrawFlow } =
          await import('@/components/pocket/money/BalanceWithdrawFlow')
        return createElement(BalanceWithdrawFlow, { services, close })
      },
    },
    asks: 'withdrawalNow',
    hash: 'tx-withdraw',
    done: 'none',
    doneSaid: NOT_WAITING_ANY_MORE,
    refused: ' This new request sent no money.',
    still: 'waiting',
    stillSaid: NOT_WITHDRAWN_YET,
    through: () => window.__chain.withdrawnElsewhere(),
    throughSaid: 'Withdrawn. The money is in your wallet.',
  },
  {
    sheet: {
      name: 'start',
      search: 'connected',
      confirm: START_WITHDRAWAL_CONFIRM,
      async element(services, close) {
        const { createElement } = await import('react')
        const { StartWithdrawalFlow } =
          await import('@/components/pocket/money/StartWithdrawalFlow')
        return createElement(StartWithdrawalFlow, { services, close })
      },
    },
    asks: 'withdrawalAfterStart',
    hash: 'tx-start',
    done: 'waiting',
    doneSaid: ALREADY_STARTED,
    refused: '',
    still: 'none',
    stillSaid: NONE_UNDER_WAY,
    through: () => window.__chain.startedElsewhere(),
    throughSaid: 'Withdrawal started.',
  },
]
const said = () => document.body.textContent!

/** How a request ends that is not seen to go through. The second is refused
 * by the network as it is sent. */
const ENDS = ['FAILED', 'refused', 'TIMEOUT', 'no result'] as const
type End = (typeof ENDS)[number]
const ends = (
  end: End,
  hash: string,
  before: () => void = () => {},
  /** The ledger's clock beside this device's, in ms, and the seconds the
   * ledger gives the request from now. */
  [ledgerOffset, lasts]: readonly [number, number] = [0, 300]
): Partial<AddMoneyServices> => ({
  async prepare(op, address) {
    const { emulatedServices } =
      await import('../../e2e/fixtures/add-money/emulated')
    const prepared = await emulatedServices.prepare(op, address)
    log.prepared.push(address)
    return {
      ...prepared,
      requestId: `request ${log.prepared.length}`,
      maxTime: Math.floor((Date.now() + ledgerOffset) / 1000) + lasts,
      ledgerOffset,
      payload: { kind: 'tx', xdr: 'UNSIGNED', hash },
    }
  },
  async submit() {
    if (end !== 'refused') return hash
    before()
    const { StepError } = await import('@/lib/addMoney/services')
    throw new StepError({ kind: 'failed' })
  },
  async poll() {
    before()
    if (end === 'no result') throw new Error('The poll broke.')
    return end === 'FAILED' ? 'FAILED' : 'TIMEOUT'
  },
})

/** What the network was asked after, and its answers, one by one. */
function answers(...now: WithdrawalNow[]) {
  const asked: unknown[] = []
  return {
    asked,
    ask: async (address: string, sent?: unknown) => {
      asked.push([address, sent])
      return now.length > 1 ? now.shift()! : now[0]!
    },
  }
}
async function address() {
  const { emulatedServices } =
    await import('../../e2e/fixtures/add-money/emulated')
  return emulatedServices.reader()!.address
}

for (const s of SHEETS) {
  const { sheet, asks, hash } = s

  describe(`${sheet.name}: a request that did not go through`, () => {
    for (const end of ENDS) {
      const refused = end === 'FAILED' || end === 'refused'

      it(`${end}: it is checking until the network answers, and asks again`, async () => {
        const network = answers(null, s.done)
        await open(sheet, () => ({
          ...ends(end, hash),
          [asks]: network.ask,
        }))
        await press(sheet.confirm)
        await until(() => expect(network.asked).toHaveLength(1))
        expect(said()).toContain(CHECKING_WITHDRAWAL)
        expect(said()).not.toMatch(
          /withdrawn|started|under way|did not go through|timed out/i
        )
        expect(button('Close')).toBeDefined()
        expect(button('Try again')).toBeUndefined()
        await until(() => expect(network.asked).toHaveLength(2))
        await until(() =>
          expect(said()).toContain(s.doneSaid + (refused ? s.refused : ''))
        )
        expect(said().includes('sent no money')).toBe(refused && !!s.refused)
        expect(said()).not.toContain(s.stillSaid)
        expect(button('Try again')).toBeUndefined()
        // Asked after the very request that the wallet approved.
        for (const asked of network.asked)
          expect(asked).toEqual([
            await address(),
            { hash, maxTime: expect.any(Number) },
          ])
      })

      it(`${end}, and it is still to be done: said, with Try again`, async () => {
        await open(sheet, () => ({
          ...ends(end, hash),
          [asks]: answers(s.still).ask,
        }))
        await press(sheet.confirm)
        await until(() => expect(said()).toContain(s.stillSaid))
        expect(said()).toContain(
          refused ? 'This did not go through.' : 'This timed out.'
        )
        expect(said()).not.toContain(s.doneSaid)
        await press('Try again')
        await until(() => expect(ready(sheet.confirm)).toBeDefined())
        expect(log.asked).toEqual(['request 1'])
      })

      it(`${end}, and the network shows that it went through: its normal end, with no second press`, async () => {
        const network = answers(null, 'paid')
        await open(sheet, () => ({
          // It reaches the balance; only its answer is lost here.
          ...ends(end, hash, s.through),
          [asks]: network.ask,
        }))
        await press(sheet.confirm)
        await until(() => expect(said()).toContain(s.throughSaid))
        expect(said()).not.toContain(s.doneSaid)
        expect(log.asked).toEqual(['request 1'])
      })
    }

    it('a press meant for Close, as it ends at Try again, does nothing', async () => {
      await open(sheet, () => ({
        ...ends('FAILED', hash),
        [asks]: answers(null, s.still).ask,
      }))
      await press(sheet.confirm)
      await until(() => expect(button('Close')).toBeDefined())
      expect(said()).toContain(CHECKING_WITHDRAWAL)
      await until(() => expect(button('Try again')).toBeDefined())
      await tap(button('Try again')!)
      await run(100)
      expect(said()).toContain(s.stillSaid)
      expect(log.prepared).toHaveLength(1)
      // A press a moment later is meant for it.
      await run(1_000)
      await tap(button('Try again')!)
      await until(() => expect(ready(sheet.confirm)).toBeDefined())
      expect(log.prepared).toHaveLength(2)
    })

    // The second: a clock three minutes fast is past the request's time
    // while the network can still take it for two minutes.
    for (const [clock, offset, passes] of [
      ['on time', 0, 0],
      ['three minutes fast', -180_000, 190_000],
    ] as const)
      it(`timed out on a device whose clock is ${clock}, closed while it can still land: the sheet opened again follows the same request`, async () => {
        const followed: string[] = []
        let now: WithdrawalNow = null
        await open(sheet, () => ({
          ...ends('TIMEOUT', hash, undefined, [offset, 300]),
          async poll(hash) {
            followed.push(hash)
            return 'TIMEOUT'
          },
          [asks]: async () => now,
        }))
        await press(sheet.confirm)
        await until(() => expect(said()).toContain(CHECKING_WITHDRAWAL))
        const real = Date.now
        vi.spyOn(Date, 'now').mockImplementation(() => real() + passes)
        try {
          await again()
          await until(() => expect(followed).toEqual([hash, hash]))
          await until(() => expect(said()).toContain(CHECKING_WITHDRAWAL))
          expect(button(sheet.confirm)).toBeUndefined()
          now = s.still
          await until(() => expect(said()).toContain(s.stillSaid))
          expect(log.prepared).toHaveLength(1)
          expect(log.asked).toEqual(['request 1'])
          // It can no longer land: now a new one is made.
          await press('Try again')
          await until(() => expect(ready(sheet.confirm)).toBeDefined())
          expect(log.prepared).toHaveLength(2)
          expect(followed).toHaveLength(2)
        } finally {
          vi.mocked(Date.now).mockRestore()
        }
      })

    it('another reader while it is checking: the first answer says nothing, not in their own check either', async () => {
      const answer: ((now: WithdrawalNow) => void)[] = []
      await open(sheet, () => ({
        ...ends('FAILED', hash),
        [asks]: () => new Promise((done) => answer.push(done)),
      }))
      await press(sheet.confirm)
      await until(() => expect(said()).toContain(CHECKING_WITHDRAWAL))
      await read({ userId: 'another', address: await address() })
      await until(() => expect(ready(sheet.confirm)).toBeDefined())
      // Their own request does not go through either, and is asked after.
      await press(sheet.confirm)
      await until(() => expect(answer).toHaveLength(2))
      answer[0]!(s.done)
      await run(50)
      expect(said()).toContain(CHECKING_WITHDRAWAL)
      expect(said()).not.toContain(s.doneSaid)
      answer[1]!(s.still)
      await until(() => expect(said()).toContain(s.stillSaid))
      expect(button('Try again')).toBeDefined()
      expect(log.asked).toEqual(['request 1', 'request 2'])
    })
  })

  describe(`${sheet.name}: a request the reader did not approve`, () => {
    const declined = async (now: WithdrawalNow) => {
      const network = answers(now)
      await open(sheet, () => ({
        async approve() {
          const { StepError } = await import('@/lib/addMoney/services')
          throw new StepError({ kind: 'cancelled' })
        },
        [asks]: network.ask,
      }))
      await press(sheet.confirm)
      return network
    }

    it('still to be done: back at the review, which says both', async () => {
      const network = await declined(s.still)
      await until(() =>
        expect(said()).toContain(`${REQUEST_CANCELLED} ${s.stillSaid}`)
      )
      expect(button(sheet.confirm)).toBeDefined()
      // No request was sent, so none is asked after.
      expect(network.asked).toEqual([[expect.any(String), undefined]])
    })

    it('another tab did it: said, and no second request is offered', async () => {
      await declined(s.done)
      await until(() =>
        expect(said()).toContain(`${REQUEST_CANCELLED} ${s.doneSaid}`)
      )
      expect(button(sheet.confirm)).toBeUndefined()
      expect(button('Try again')).toBeUndefined()
      expect(button('Close')).toBeDefined()
    })

    it('no answer: back at the review at once, which speaks of the request only', async () => {
      const network = await declined(null)
      await until(() => expect(ready(sheet.confirm)).toBeDefined())
      expect(said()).toContain(REQUEST_CANCELLED)
      for (const line of [s.doneSaid, s.stillSaid])
        expect(said()).not.toContain(line)
      await run(100)
      expect(network.asked).toHaveLength(1)
    })

    it('cancelled in the sheet, and approved in the wallet later: dropped unsent, and the line stays true', async () => {
      let approve = () => {}
      await open(sheet, () => ({
        approve: () =>
          new Promise((done) => {
            approve = () => done({ kind: 'tx', signedXdr: 'LATE' } as never)
          }),
        [asks]: answers(s.still).ask,
      }))
      await press(sheet.confirm)
      await press('Cancel')
      await until(() => expect(ready(sheet.confirm)).toBeDefined())
      await act(async () => approve())
      await run(50)
      expect(log.sent).toEqual([])
      expect(log.dropped).toBe(1)
      expect(said()).toContain(`${REQUEST_CANCELLED} ${s.stillSaid}`)
    })
  })
}
