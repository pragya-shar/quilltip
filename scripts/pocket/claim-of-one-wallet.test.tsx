// @vitest-environment happy-dom
/**
 * The writer's own wallet withdrawal belongs to one linked wallet, and so to
 * one writer. When another wallet is linked, or nobody is signed in, before
 * it is sent, no wallet is asked and nothing is sent: the Withdraw sheet
 * reads and reviews again for the wallet linked now, or it closes. On the
 * emulated wallet and Stellar testnet of the browser fixture: no network, no
 * keys.
 */
import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Withdraw from '@/components/pocket/sheets/Withdraw'
import { StepError } from '@/lib/addMoney/services'
import { fakePayments } from '@/lib/payments/fake'
import type { ClaimServices } from '@/lib/pocket/claim'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import type { WithdrawalStatus } from '@/lib/pocket/withdrawal'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
vi.mock('@/components/pocket/money/claim.css', () => ({}))

const FIRST = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const OTHER = 'GDEF' + 'X'.repeat(48) + 'QRST'
const { earnings } = fakePayments('ready')
const off: WithdrawalStatus = {
  state: 'off',
  address: null,
  amountBaseUnits: null,
  jobId: null,
  reason: null,
  canRequest: false,
}

/** The linked wallet the page reads; null with nobody signed in. */
let linked: string | null = FIRST
/** The client's own latest answer, when no render has shown it yet. */
let unseen: string | null | undefined
const listeners = new Set<() => void>()
const link = (address: string | null) =>
  act(async () => {
    linked = address
    listeners.forEach((changed) => changed())
  })

const log = {
  prepared: [] as string[],
  asked: [] as string[],
  sent: [] as string[],
  dropped: 0,
  closed: 0,
}
let host: HTMLDivElement
let leave = () => {}

beforeEach(() => {
  linked = FIRST
  unseen = undefined
  Object.assign(log, {
    prepared: [],
    asked: [],
    sent: [],
    dropped: 0,
    closed: 0,
  })
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  leave()
  host.remove()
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
const withdraw = () =>
  [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Withdraw'
  )
/** As a keyboard does: a click with no pointer is never held. */
const press = () => act(async () => withdraw()!.click())
const toReview = () => until(() => expect(withdraw()).toBeDefined())

/** Opens the sheet up to its review, with the first writer's wallet
 * connected. */
async function open(over: Partial<ClaimServices> = {}) {
  history.replaceState(null, '', '/?claim-connected')
  vi.resetModules()
  const { claimFixture } = await import('../../e2e/fixtures/pocket/claim')
  const emulated = claimFixture({
    address: FIRST,
    amount: '162000000',
    onIndexed() {},
    serverOn() {},
  })
  const claimServices: ClaimServices = {
    ...emulated,
    async prepareClaim(address) {
      log.prepared.push(address)
      return emulated.prepareClaim(FIRST)
    },
    approve(prepared, address) {
      log.asked.push(prepared.requestId)
      return emulated.approve(prepared, address)
    },
    submit(signed, prepared) {
      log.sent.push(prepared.requestId)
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
      createElement(
        PocketSourceContext.Provider,
        {
          value: {
            ...unwiredSource,
            claimServices,
            usePasskeyAccount: () => false,
            useEarnings: () => earnings,
            useWithdraw() {
              const walletAddress = useSyncExternalStore(
                (changed) => {
                  listeners.add(changed)
                  return () => listeners.delete(changed)
                },
                () => linked
              )
              return walletAddress === null
                ? null
                : {
                    status: off,
                    entry: off,
                    latest: off,
                    walletAddress,
                    walletNow: () => (unseen === undefined ? linked : unseen),
                    updating: false,
                    receipt: null,
                    open() {},
                    start: async () => {},
                  }
            },
          },
        },
        createElement(Withdraw, {
          props: {},
          close: () => {
            log.closed++
          },
        })
      )
    )
  )
  await toReview()
  expect(log.prepared).toEqual([FIRST])
}

it('another linked wallet before the press: the old review is gone at once', async () => {
  await open()
  expect(host.textContent).toContain('GABC')
  await link(OTHER)
  expect(withdraw()).toBeUndefined()
  await toReview()
  expect(log.prepared).toEqual([FIRST, OTHER])
  expect(host.textContent).not.toContain('GABC')
  // The wallet connected here is the first one: it is not asked.
  await press()
  await run(50)
  expect(log.asked).toEqual([])
})

it('another linked wallet while the first is open: what it approves is dropped unsent', async () => {
  await open()
  await press()
  expect(log.asked).toEqual(['claim-1'])
  await link(OTHER)
  await until(() => expect(log.dropped).toBe(1))
  await toReview()
  expect(log.prepared).toEqual([FIRST, OTHER])
  expect(log.sent).toEqual([])
})

it('a change no render has shown, at the press: no wallet is asked', async () => {
  await open()
  unseen = OTHER
  await press()
  await run(50)
  expect(log.asked).toEqual([])
  await toReview()
  expect(log.prepared).toHaveLength(2)
})

it('a change no render has shown, as the wallet answers: nothing is sent', async () => {
  await open()
  await press()
  expect(log.asked).toEqual(['claim-1'])
  unseen = OTHER
  await until(() => expect(log.dropped).toBe(1))
  await toReview()
  expect(log.sent).toEqual([])
})

it('nobody signed in: the press closes the sheet, and no wallet is asked', async () => {
  await open()
  await link(null)
  if (withdraw()) await press()
  await run(50)
  expect(log.asked).toEqual([])
  expect(log.closed).toBe(1)
})

// The first wallet's window is still open when another wallet is linked, and
// closes unanswered after that.
for (const listed of [false, true])
  it(`a wallet that refuses to connect after a change${listed ? ', with the wallets listed again' : ''}: the sheet stays where it is`, async () => {
    const waiting: ((why: unknown) => void)[] = []
    await open({
      connection: () => null,
      connect: () =>
        new Promise((_, refuse) => {
          waiting.push(refuse)
        }),
    })
    const row = () =>
      [...host.querySelectorAll('button')].find((b) =>
        /Albedo/.test(b.textContent ?? '')
      )
    const choose = async () => {
      await press()
      await until(() => expect(row()).toBeDefined())
      await act(async () => row()!.click())
    }
    await choose()
    expect(waiting).toHaveLength(1)
    await link(OTHER)
    await toReview()
    if (listed) {
      // Past the time in which a second press counts as the first one.
      await run(1_000)
      await choose()
      expect(waiting).toHaveLength(2)
    }
    const before = host.innerHTML
    await act(async () => waiting[0]!(new StepError({ kind: 'cancelled' })))
    await run(50)
    expect(host.innerHTML).toBe(before)
    expect(row() !== undefined).toBe(listed)
    expect(host.textContent).not.toContain('GABC')
  })

it('the same wallet read again changes nothing', async () => {
  await open()
  await link(FIRST)
  await press()
  await link(FIRST)
  await until(() => expect(log.sent).toEqual(['claim-1']))
  expect(log.prepared).toEqual([FIRST])
  expect(log.dropped).toBe(0)
  expect(log.closed).toBe(0)
  await run(100)
})
