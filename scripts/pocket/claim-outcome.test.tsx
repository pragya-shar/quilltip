// @vitest-environment happy-dom
/**
 * After a claim of earnings that did not pay as far as the sheet saw: what
 * it says of the money comes from what the contract holds, read until it
 * answers, because another tab can have collected the same earnings. On the
 * emulated wallet and Stellar testnet of the browser fixture: no network,
 * no keys.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClaimFlow } from '@/components/pocket/money/ClaimFlow'
import { StepError } from '@/lib/addMoney/services'
import { fakePayments } from '@/lib/payments/fake'
import { REQUEST_CANCELLED, WAITS_AGAIN_MS } from '@/lib/pocket/askNetwork'
import {
  CHECKING_EARNINGS,
  EARNINGS_PAID_ALREADY,
  SENT_CLAIM_KEY,
  clearSentClaim,
  type ClaimServices,
} from '@/lib/pocket/claim'
import { claimFixture } from '../../e2e/fixtures/pocket/claim'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// The fixture reads the page's address as it loads: a wallet is connected.
vi.hoisted(() => history.replaceState(null, '', '/?claim-connected'))
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
vi.mock('@/components/pocket/money/claim.css', () => ({}))
/** The pause before it asks again, short here; every other timer as it is. */
const timer = globalThis.setTimeout
vi.stubGlobal('setTimeout', (run: () => void, ms?: number) =>
  timer(run, ms === WAITS_AGAIN_MS ? 50 : ms)
)

const WRITER = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const { earnings } = fakePayments('ready')
const STILL_THERE = 'Stellar testnet shows 3.9 XLM ready for you to withdraw.'
const NONE = BigInt(0)
const HELD = BigInt(39_000_000)

let host: HTMLDivElement
let leave = () => {}
const log = { asked: 0, sent: 0, dropped: 0, closed: 0 }
beforeEach(() => {
  Object.assign(log, { asked: 0, sent: 0, dropped: 0, closed: 0 })
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  leave()
  host.remove()
  // The page keeps the note as well.
  const kept = note()
  if (kept) clearSentClaim(JSON.parse(kept).hash)
  sessionStorage.clear()
  localStorage.clear()
})

const run = (ms: number) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms))
  })
const until = (test: () => void) =>
  vi.waitFor(
    async () => {
      await run(20)
      test()
    },
    { timeout: 4_000, interval: 5 }
  )
const said = () => host.textContent!
/** A button that takes a press: not one that is busy. */
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(
    (b) =>
      b.textContent?.trim() === name && b.getAttribute('aria-busy') !== 'true'
  )
const press = (name: string) => act(async () => button(name)!.click())
const note = () => sessionStorage.getItem(SENT_CLAIM_KEY)

type Now = Awaited<ReturnType<ClaimServices['earningsNow']>>
/** What the contract was read after, and its answers, one by one. */
function answers(...now: Now[]) {
  const asked: unknown[] = []
  return {
    asked,
    earningsNow: async (address: string, sent?: unknown) => {
      asked.push([address, sent])
      return now.length > 1 ? now.shift()! : now[0]!
    },
  }
}

/** The sheet, opened. `ledgerOffset`: the ledger's clock beside this
 * device's, in ms. */
async function show(over: Partial<ClaimServices> = {}, ledgerOffset = 0) {
  const emulated = claimFixture({
    address: WRITER,
    amount: '39000000',
    onIndexed() {},
    serverOn() {},
  })
  const services: ClaimServices = {
    ...emulated,
    async prepareClaim(owner) {
      const { amount, prepared } = await emulated.prepareClaim(owner)
      if (!prepared) return { amount, prepared }
      const maxTime = prepared.maxTime + ledgerOffset / 1000
      return { amount, prepared: { ...prepared, maxTime, ledgerOffset } }
    },
    approve(prepared, address) {
      log.asked++
      return emulated.approve(prepared, address)
    },
    submit(signed, prepared) {
      log.sent++
      return emulated.submit(signed, prepared)
    },
    drop() {
      log.dropped++
    },
    ...over,
  }
  const root = createRoot(host)
  leave = () => act(() => root.unmount())
  await act(async () =>
    root.render(
      createElement(ClaimFlow, {
        services,
        address: WRITER,
        who: 'here',
        linked: () => WRITER,
        earnings,
        allowed: () => true,
        close: () => {
          log.closed++
        },
      })
    )
  )
}

/** The sheet at its review, and Withdraw pressed. */
async function withdraw(over: Partial<ClaimServices> = {}, ledgerOffset = 0) {
  await show(over, ledgerOffset)
  await until(() => expect(button('Withdraw')).toBeDefined())
  await press('Withdraw')
}

/** How a claim ends with no payment seen here. */
const ENDS: [string, Partial<ClaimServices>][] = [
  [
    'refused as it was sent',
    {
      submit: async () => {
        throw new StepError({ kind: 'failed' })
      },
    },
  ],
  ['refused by the network', { poll: async () => 'FAILED' }],
  ['timed out', { poll: async () => 'TIMEOUT' }],
  [
    'no answer',
    {
      poll: async () => {
        throw new Error('The poll broke.')
      },
    },
  ],
]

describe('a claim that did not pay', () => {
  for (const [what, end] of ENDS) {
    const refused = what.startsWith('refused')

    it(`${what}: it is checking until the contract answers, and reads it again`, async () => {
      const contract = answers(null, NONE)
      await withdraw({ ...end, earningsNow: contract.earningsNow })
      await until(() => expect(contract.asked).toHaveLength(1))
      expect(said()).toContain(CHECKING_EARNINGS)
      expect(said()).not.toMatch(/paid|did not go through|timed out|XLM/i)
      expect(button('Close')).toBeDefined()
      expect(button('Try again')).toBeUndefined()
      await until(() => expect(contract.asked).toHaveLength(2))
      await until(() => expect(said()).toContain(EARNINGS_PAID_ALREADY))
      expect(said().includes('This new request sent no money.')).toBe(refused)
      expect(button('Try again')).toBeUndefined()
      expect(button('Close')).toBeDefined()
      expect(note()).toBeNull()
      // Asked after the very claim that the wallet approved.
      for (const asked of contract.asked)
        expect(asked).toEqual([
          WRITER,
          { hash: expect.any(String), maxTime: expect.any(Number) },
        ])
    })

    it(`${what}, and the contract still holds the earnings: said, with Try again`, async () => {
      await withdraw({
        ...end,
        earningsNow: answers(HELD).earningsNow,
      })
      await until(() => expect(said()).toContain(STILL_THERE))
      expect(said()).toContain(
        refused ? 'This did not go through.' : 'This timed out.'
      )
      expect(said()).toContain('You can try again.')
      // The fixture kept the claim it was sent; this contract did not pay it.
      window.__claim.left = HELD.toString()
      await press('Try again')
      await until(() => expect(button('Withdraw')).toBeDefined())
      expect(log.asked).toBe(1)
    })

    it(`${what}, and the network shows that it paid: Withdrawn, with no second press`, async () => {
      await withdraw({
        ...end,
        earningsNow: answers(null, 'paid').earningsNow,
        paid: async () => '39000000',
      })
      // The earnings read back do not show it yet.
      await until(() =>
        expect(said()).toContain('Stellar testnet confirmed it.')
      )
      expect(said()).not.toMatch(/already paid|did not go through|timed out/)
      expect(button('Try again')).toBeUndefined()
      expect(note()).toBeNull()
      expect(log.asked).toBe(1)
    })
  }

  // The second: a clock three minutes fast is past the claim's time while
  // the network can still take it for two minutes.
  for (const [clock, ledgerOffset, passes] of [
    ['on time', 0, 0],
    ['three minutes fast', -180_000, 190_000],
  ] as const)
    it(`timed out on a device whose clock is ${clock}, closed while it is checking: the sheet opened again follows the same claim`, async () => {
      await withdraw(
        {
          poll: async () => 'TIMEOUT',
          earningsNow: answers(null).earningsNow,
        },
        ledgerOffset
      )
      await until(() => expect(said()).toContain(CHECKING_EARNINGS))
      await press('Close')
      expect(log.closed).toBe(1)
      const { hash } = JSON.parse(note()!)
      leave()
      const real = Date.now
      vi.spyOn(Date, 'now').mockImplementation(() => real() + passes)
      try {
        const followed: string[] = []
        await show({
          async poll(hash) {
            followed.push(hash)
            return 'TIMEOUT'
          },
          earningsNow: answers(HELD).earningsNow,
        })
        await until(() => expect(said()).toContain(STILL_THERE))
        expect(followed).toEqual([hash])
        expect(log).toMatchObject({ asked: 1, sent: 1 })
        expect(note()).toBeNull()
      } finally {
        vi.mocked(Date.now).mockRestore()
      }
    })

  it('a press meant for Close, as it ends at Try again, does nothing', async () => {
    const tap = () =>
      act(async () => {
        button('Try again')!.dispatchEvent(
          new MouseEvent('click', { bubbles: true, detail: 1 })
        )
      })
    await withdraw({
      poll: async () => 'FAILED',
      earningsNow: answers(null, HELD).earningsNow,
    })
    await until(() => expect(button('Close')).toBeDefined())
    expect(said()).toContain(CHECKING_EARNINGS)
    await until(() => expect(button('Try again')).toBeDefined())
    await tap()
    await run(100)
    expect(said()).toContain(STILL_THERE)
    // The fixture took the claim: the contract holds the earnings again.
    window.__claim.left = String(HELD)
    // A press a moment later is meant for it.
    await run(1_000)
    await tap()
    await until(() => expect(button('Withdraw')).toBeDefined())
  })

  it('closed before the contract answers: it asks no more', async () => {
    const contract = answers(null)
    await withdraw({
      poll: async () => 'FAILED',
      earningsNow: contract.earningsNow,
    })
    await until(() => expect(contract.asked.length).toBeGreaterThan(1))
    leave()
    leave = () => {}
    const asked = contract.asked.length
    await new Promise((done) => setTimeout(done, 200))
    expect(contract.asked).toHaveLength(asked)
  })
})

describe('a claim the writer did not approve', () => {
  const declined = async (now: Now) => {
    const contract = answers(now)
    await withdraw({
      async approve() {
        throw new StepError({ kind: 'cancelled' })
      },
      earningsNow: contract.earningsNow,
    })
    return contract
  }

  it('the contract still holds the earnings: back at the review, which says both', async () => {
    const contract = await declined(HELD)
    await until(() =>
      expect(said()).toContain(`${REQUEST_CANCELLED} ${STILL_THERE}`)
    )
    expect(button('Withdraw')).toBeDefined()
    // No claim was sent, so none is asked after.
    expect(contract.asked).toEqual([[WRITER, undefined]])
  })

  it('the contract holds more by now: the review shows that amount, in its row as in its line', async () => {
    await declined(BigInt(49_000_000))
    await until(() =>
      expect(said()).toContain(
        `${REQUEST_CANCELLED} Stellar testnet shows 4.9 XLM ready for you to withdraw.`
      )
    )
    expect(said()).toContain('Amount4.9 XLM')
    expect(said()).not.toContain('3.9 XLM')
    expect(button('Withdraw')).toBeDefined()
  })

  it('another tab collected them: said, and no second claim is offered', async () => {
    await declined(NONE)
    await until(() =>
      expect(said()).toContain(`${REQUEST_CANCELLED} ${EARNINGS_PAID_ALREADY}`)
    )
    expect(button('Withdraw')).toBeUndefined()
    expect(button('Try again')).toBeUndefined()
    expect(button('Close')).toBeDefined()
  })

  it('no answer: back at the review, which speaks of the request only', async () => {
    const contract = await declined(null)
    await until(() => expect(button('Withdraw')).toBeDefined())
    expect(said()).toContain(REQUEST_CANCELLED)
    expect(said()).not.toMatch(/already paid|ready for you/)
    await run(100)
    expect(contract.asked).toHaveLength(1)
  })

  it('cancelled here, and approved in the wallet later: dropped unsent, and the line stays true', async () => {
    let approve = () => {}
    await withdraw({
      approve: () =>
        new Promise((done) => {
          approve = () => done({ kind: 'tx', signedXdr: 'LATE' } as never)
        }),
      earningsNow: answers(HELD).earningsNow,
    })
    await press('Cancel')
    await until(() => expect(button('Withdraw')).toBeDefined())
    await act(async () => approve())
    await run(50)
    expect(log).toMatchObject({ sent: 0, dropped: 1 })
    expect(said()).toContain(`${REQUEST_CANCELLED} ${STILL_THERE}`)
  })
})
