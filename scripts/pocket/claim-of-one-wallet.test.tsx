// @vitest-environment happy-dom
/**
 * The writer's own wallet withdrawal belongs to one linked wallet, and so to
 * one writer. When another wallet is linked, or nobody is signed in, before
 * it is sent, no wallet is asked and nothing is sent: the Withdraw sheet
 * reads and reviews again for the wallet linked now, or says that the writer
 * is signed out. With no writer known it shows no amount and no wallet. On the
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
import { BalanceSourceContext, type BalanceReading } from '@/shell/balance'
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

/** The linked wallet the page reads; null with nobody signed in, undefined
 * while the signed-in account's own is not read yet. */
let linked: string | null | undefined = FIRST
/** The account that is signed in has no linked wallet, and that is known. */
let noWallet = false
/** The page's own sign-in, with no wallet read. */
let auth: BalanceReading['auth'] = 'signed-out'
/** What Quilltip's own withdrawal says; off: the writer's wallet withdraws;
 * undefined while it is not read yet. */
let quilltips: WithdrawalStatus | undefined = off
/** The client's own latest answer, when no render has shown it yet. */
let unseen: string | null | undefined
/** Until when the send has no answer; null: it is sent at once. */
let held: Promise<void> | null = null
/** What the contract holds for the writer now, in stroops; null: as at
 * first. */
let holds: string | null = null
const listeners = new Set<() => void>()
const link = (
  address: string | null | undefined,
  signIn: BalanceReading['auth'] = 'signed-out'
) =>
  act(async () => {
    linked = address
    auth = address === null ? signIn : 'signed-in'
    listeners.forEach((changed) => changed())
  })

const reads = (own: WithdrawalStatus | undefined) =>
  act(async () => {
    quilltips = own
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
  noWallet = false
  auth = 'signed-in'
  quilltips = off
  unseen = undefined
  held = null
  holds = null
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

/** The network took the claim: nothing of it is written after the test. */
const taken = () =>
  until(() => expect(host.textContent).toMatch(/Withdrawn|confirmed it/))

/** Opens the sheet up to its review, with the first writer's wallet
 * connected. */
async function open(over: Partial<ClaimServices> = {}) {
  await show(over)
  await toReview()
  expect(log.prepared).toEqual([FIRST])
}

async function show(over: Partial<ClaimServices> = {}) {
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
      if (holds === '0') return { amount: '0', prepared: null }
      const ready = await emulated.prepareClaim(FIRST)
      return ready.prepared && holds ? { ...ready, amount: holds } : ready
    },
    approve(prepared, address) {
      log.asked.push(prepared.requestId)
      return emulated.approve(prepared, address)
    },
    async submit(signed, prepared) {
      if (held) await held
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
              const subscribe = (changed: () => void) => {
                listeners.add(changed)
                return () => listeners.delete(changed)
              }
              const walletAddress = useSyncExternalStore(
                subscribe,
                () => linked
              )
              const own = useSyncExternalStore(subscribe, () => quilltips)
              return walletAddress === null
                ? null
                : {
                    status: own,
                    entry: own,
                    latest: own,
                    walletAddress: noWallet ? null : walletAddress,
                    walletNow: () =>
                      unseen !== undefined ? unseen : noWallet ? null : linked,
                    updating: false,
                    receipt: null,
                    open() {},
                    start: async () => {},
                  }
            },
          },
        },
        createElement(
          BalanceSourceContext.Provider,
          { value: useSignIn },
          createElement(Withdraw, {
            props: {},
            close: () => {
              log.closed++
            },
          })
        )
      )
    )
  )
}

const useSignIn = (): BalanceReading => ({
  auth: useSyncExternalStore(
    (changed) => {
      listeners.add(changed)
      return () => listeners.delete(changed)
    },
    () => auth
  ),
  available: null,
  status: 'unavailable',
})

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

const CHECKING = 'Checking your sign-in.'
const SIGNED_OUT = 'You are signed out. Sign in to see your earnings.'
/** Of a withdrawal that Quilltip itself has. */
const QUILLTIP_HAS_IT = 'Sign in to see where this withdrawal stands.'
const signIn = () =>
  [...host.querySelectorAll('a')].find((a) => a.textContent === 'Sign in')
/** No amount and no wallet of the writer who was here. */
const namesNothing = () =>
  expect(host.textContent).not.toMatch(/XLM|\$|GABC|WXYZ/)

it('signed out at the review: it says so, with no amount and no wallet, and reviews again after a sign-in', async () => {
  await open()
  expect(host.textContent).toMatch(/XLM.*GABC/)
  await link(null)
  namesNothing()
  expect(host.textContent).toContain(SIGNED_OUT)
  expect(signIn()).toBeDefined()
  expect(withdraw()).toBeUndefined()
  expect(log.closed).toBe(0)
  await link(FIRST)
  expect(withdraw()).toBeUndefined()
  await toReview()
  expect(log.prepared).toEqual([FIRST, FIRST])
  expect(log.asked).toEqual([])
})

for (const known of ['loading', 'signed-in'] as const)
  it(`a sign-in that is being checked (${known}): no amount, no wallet and no word of a sign-out, then the same review`, async () => {
    await open()
    await link(null, known)
    namesNothing()
    expect(host.textContent).toContain(CHECKING)
    expect(host.textContent).not.toContain('signed out')
    expect(signIn()).toBeUndefined()
    await link(FIRST)
    expect(withdraw()).toBeDefined()
    expect(log.prepared).toEqual([FIRST])
  })

for (const known of ['signed-out', 'loading'] as const)
  it(`the wallet approves while nobody is known to be here (${known}): it is dropped unsent`, async () => {
    await open()
    await press()
    expect(log.asked).toEqual(['claim-1'])
    await link(null, known)
    namesNothing()
    await until(() => expect(log.dropped).toBe(1))
    expect(log.sent).toEqual([])
    namesNothing()
    expect(host.textContent).toContain(
      known === 'loading' ? CHECKING : SIGNED_OUT
    )
    await link(FIRST)
    await toReview()
    expect(log.prepared).toEqual([FIRST, FIRST])
    expect(log.sent).toEqual([])
  })

it('a sign-in checked for a moment with the wallet open: what it approves is sent', async () => {
  await open()
  await press()
  await link(null, 'loading')
  await link(FIRST)
  await until(() => expect(log.sent).toEqual(['claim-1']))
  await taken()
  expect(log.prepared).toEqual([FIRST])
})

it('signed out after it was sent: it is followed, and nothing of it is said until the writer is back', async () => {
  let confirm = (_: 'SUCCESS') => {}
  const followed: string[] = []
  await open({
    poll(hash) {
      followed.push(hash)
      return new Promise((answer) => {
        confirm = answer
      })
    },
    paid: async () => '162000000',
  })
  await press()
  await until(() => expect(followed).toHaveLength(1))
  await link(null, 'loading')
  namesNothing()
  expect(host.textContent).toContain(CHECKING)
  await link(null)
  namesNothing()
  expect(host.textContent).toContain(SIGNED_OUT)
  expect(signIn()).toBeDefined()
  await act(async () => confirm('SUCCESS'))
  await run(50)
  namesNothing()
  expect(host.textContent).toContain(SIGNED_OUT)
  await link(FIRST)
  expect(host.textContent).toContain('Stellar testnet confirmed it.')
  expect(followed).toHaveLength(1)
  expect(log.sent).toEqual(['claim-1'])
  expect(log.prepared).toEqual([FIRST])
})

// Quilltip's own withdrawal: it signs and pays, no wallet is asked.
const ofQuilltip = (
  state: 'ready' | 'checking' | 'received'
): WithdrawalStatus => ({
  state,
  address: FIRST,
  amountBaseUnits: '162000000',
  jobId: state === 'ready' ? null : ('job' as never),
  reason: null,
  canRequest: state === 'ready',
})
for (const state of ['ready', 'checking', 'received'] as const)
  it(`Quilltip's own withdrawal, ${state}: no amount and no wallet while the writer is not known to be here`, async () => {
    quilltips = ofQuilltip(state)
    await show()
    const before = host.textContent
    if (state === 'ready') expect(before).toContain('GABC')
    await link(null, 'loading')
    namesNothing()
    expect(host.textContent).toContain(CHECKING)
    expect(host.textContent).not.toContain('signed out')
    await link(null)
    namesNothing()
    expect(host.textContent).toContain(
      state === 'ready' ? SIGNED_OUT : QUILLTIP_HAS_IT
    )
    expect(signIn()).toBeDefined()
    await link(FIRST)
    expect(host.textContent).toBe(before)
    expect(log.closed).toBe(0)
  })

it('signed in again before the linked wallet is read: no amount, no wallet and no Withdraw, then the same review', async () => {
  await open()
  await link(null, 'loading')
  // A withdrawal is read as soon as someone is signed in.
  await link(undefined)
  namesNothing()
  expect(host.textContent).toContain(CHECKING)
  expect(withdraw()).toBeUndefined()
  expect(signIn()).toBeUndefined()
  await link(FIRST)
  expect(host.textContent).toMatch(/XLM.*GABC/)
  expect(withdraw()).toBeDefined()
  expect(log.prepared).toEqual([FIRST])
})

it('signed in again with another wallet, or known to have none: nothing of the first review', async () => {
  await open()
  await link(undefined)
  await link(OTHER)
  await toReview()
  expect(host.textContent).not.toContain('GABC')
  expect(log.prepared).toEqual([FIRST, OTHER])
  await link(undefined)
  noWallet = true
  await link(FIRST)
  namesNothing()
  expect(host.textContent).not.toContain(CHECKING)
  expect(withdraw()).toBeUndefined()
  expect(log.asked).toEqual([])
})

/** The first writer's wallet, open until `answer` is called. */
function heldWallet() {
  const wallet = { answer: () => {} }
  const approve: ClaimServices['approve'] = async ({ requestId }) => {
    log.asked.push(requestId)
    await new Promise<void>((done) => {
      wallet.answer = done
    })
    return { requestId, kind: 'tx', signedXdr: 'signed' }
  }
  return { wallet, approve }
}

const COMES_ON =
  'Quilltip can withdraw your earnings for you now. Close this and withdraw from your earnings. No money was sent.'

// Signed in again: the linked wallet and Quilltip's own withdrawal are read
// one after the other. What is not read yet has not changed.
for (const unread of ['the wallet', 'the withdrawal', 'both'] as const)
  it(`the wallet approves before the page has read ${unread} again: it is dropped unsent, and the review comes back for a new press`, async () => {
    const { wallet, approve } = heldWallet()
    await open({ approve })
    await press()
    expect(log.asked).toEqual(['claim-1'])
    await link(null, 'loading')
    if (unread !== 'the wallet') await reads(undefined)
    await link(unread === 'the withdrawal' ? FIRST : undefined)
    namesNothing()
    expect(host.textContent).toContain(CHECKING)
    await act(async () => wallet.answer())
    expect(log.dropped).toBe(1)
    namesNothing()
    expect(host.textContent).toContain(CHECKING)
    // One of the two alone is not enough.
    if (unread === 'both') {
      await link(FIRST)
      await run(360)
      namesNothing()
      expect(host.textContent).toContain(CHECKING)
      expect(log.prepared).toEqual([FIRST])
    }
    await reads(off)
    await link(FIRST)
    await toReview()
    expect(log.prepared).toEqual([FIRST, FIRST])
    expect(log.asked).toEqual(['claim-1'])
    expect(log.sent).toEqual([])
    await press()
    expect(log.asked).toHaveLength(2)
    await act(async () => wallet.answer())
    await until(() => expect(log.sent).toHaveLength(1))
    await taken()
  })

it('the wallet approves before the page has read again, and Quilltip withdraws now: no wallet is asked again', async () => {
  const { wallet, approve } = heldWallet()
  await open({ approve })
  await press()
  await link(null, 'loading')
  await reads(undefined)
  await link(undefined)
  await act(async () => wallet.answer())
  expect(log.dropped).toBe(1)
  await link(FIRST)
  await reads(ofQuilltip('ready'))
  await toReview()
  await press()
  expect(host.textContent).toContain(COMES_ON)
  expect(log.asked).toEqual(['claim-1'])
  expect(log.sent).toEqual([])
})

it('the withdrawal is not read for a moment at the review: no amount, no wallet and no Withdraw, then the same review', async () => {
  await open()
  await reads(undefined)
  namesNothing()
  expect(host.textContent).toContain(CHECKING)
  expect(withdraw()).toBeUndefined()
  await reads(off)
  expect(withdraw()).toBeDefined()
  expect(log.prepared).toEqual([FIRST])
  expect(log.asked).toEqual([])
})

for (const asked of [false, true])
  it(`Quilltip's own withdrawal comes on ${asked ? 'while the wallet is open' : 'before the press'}: nothing was sent, and no word of whether the wallet was asked`, async () => {
    const { wallet, approve } = heldWallet()
    await open({ approve })
    if (asked) await press()
    await reads(ofQuilltip('ready'))
    if (asked) await act(async () => wallet.answer())
    else await press()
    expect(host.textContent).toContain(COMES_ON)
    expect(host.textContent!.match(/sent/g)).toHaveLength(1)
    expect(log.asked).toHaveLength(asked ? 1 : 0)
    expect(log.dropped).toBe(asked ? 1 : 0)
    expect(log.sent).toEqual([])
  })

it('sent, then the linked wallet is not read for a moment: it is followed all the same', async () => {
  await open()
  await press()
  await until(() => expect(log.sent).toEqual(['claim-1']))
  await link(undefined)
  namesNothing()
  expect(host.textContent).toContain(CHECKING)
  await until(() =>
    expect(sessionStorage.getItem('quilltip-earnings-claim-sent')).toBeNull()
  )
  namesNothing()
  await link(FIRST)
  await taken()
  expect(log.prepared).toEqual([FIRST])
})

// Sent, confirmed and found empty before the sheet is drawn once.
it('confirmed as it is sent, then signed out: no word of what was sent', async () => {
  await open({ poll: async () => 'SUCCESS', paid: async () => '0' })
  await press()
  await until(() => expect(host.textContent).toContain('already'))
  expect(log.sent).toEqual(['claim-1'])
  expect(sessionStorage.getItem('quilltip-earnings-claim-sent')).toBeNull()
  await link(null)
  namesNothing()
  expect(host.textContent).toContain(SIGNED_OUT)
})

const problem = () =>
  [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Try again'
  )

it('refused before it is sent, then signed out: no word of what was sent, and the refusal waits for its writer', async () => {
  await open({
    submit: async () => {
      throw new StepError({ kind: 'failed' })
    },
  })
  await press()
  await until(() => expect(problem()).toBeDefined())
  await link(null)
  namesNothing()
  expect(host.textContent).toContain(SIGNED_OUT)
  await link(FIRST)
  await act(async () => problem()!.click())
  await toReview()
  expect(log.prepared).toEqual([FIRST, FIRST])
})

const button = (name: RegExp) =>
  [...host.querySelectorAll('button')].find((b) =>
    name.test(b.textContent ?? '')
  )
const choose = async (name: RegExp) => {
  await until(() => expect(button(name), host.textContent!).toBeDefined())
  await act(async () => button(name)!.click())
}
/** Withdraw pressed, and the wallet chosen for it is on another account. */
async function wrongAccount() {
  await open({ connection: () => null })
  await press()
  window.__claim.next = 'wrong-account'
  await choose(/Freighter/)
  await until(() => expect(button(/Connect again/)).toBeDefined())
}
/** Withdraw pressed, and the wallet chosen for it cannot sign this. */
async function unsupported() {
  await open({
    connection: () => null,
    async connect() {
      throw new StepError({ kind: 'unsupported', wallet: 'Freighter' })
    },
  })
  await press()
  await choose(/Freighter/)
  await until(() => expect(button(/Choose another wallet/)).toBeDefined())
}

for (const [back, address, wallet] of [
  ['the same writer', FIRST, 'Freighter'],
  ['the same writer, with a web wallet', FIRST, 'Albedo'],
  ['another writer', OTHER, null],
] as const)
  it(`the wrong account in the wallet, then signed out, then ${back}: a new review, and no wallet is asked before a new press`, async () => {
    await wrongAccount()
    await link(null)
    namesNothing()
    await link(address)
    if (wallet) await choose(/Connect again/)
    await toReview()
    expect(log.prepared).toEqual([FIRST, address])
    if (!wallet) expect(host.textContent).not.toContain('GABC')
    await run(600)
    expect(log.asked).toEqual([])
    if (!wallet) return
    await press()
    await choose(RegExp(wallet))
    if (wallet === 'Freighter') {
      await until(() => expect(log.asked).toEqual(['claim-2']))
      return taken()
    }
    // A web wallet opens its window on a press of its own.
    await toReview()
    expect(host.textContent).toContain('Albedo is connected.')
    expect(log.asked).toEqual([])
  })

it('the wrong account in the wallet, then Connect again: a new review and a new press, then the wallets', async () => {
  await wrongAccount()
  await choose(/Connect again/)
  await toReview()
  expect(log.prepared).toEqual([FIRST, FIRST])
  await press()
  expect(log.asked).toEqual([])
  await choose(/Freighter/)
  await until(() => expect(log.asked).toEqual(['claim-2']))
  await taken()
  expect(log.sent).toEqual(['claim-2'])
})

// A claim pays what the contract holds as it lands, so a refusal is followed
// by a new review: of the amount held now, or of nothing left to withdraw.
for (const [way, refuse] of [
  [/Connect again/, wrongAccount],
  [/Choose another wallet/, unsupported],
] as const)
  for (const away of [false, true]) {
    const when = `after a refusal${away ? ' and a sign-out' : ''}, then ${way.source}`
    it(`earnings that changed ${when}: a new review with the new amount, and no wallet is asked`, async () => {
      await refuse()
      if (away) await link(null)
      holds = '197000000'
      if (away) await link(FIRST)
      await choose(way)
      await toReview()
      expect(host.textContent).toContain('19.7 XLM')
      expect(host.textContent).not.toContain('16.2 XLM')
      expect(log.prepared).toEqual([FIRST, FIRST])
      await run(600)
      expect(log.asked).toEqual([])
    })

    it(`earnings withdrawn elsewhere ${when}: nothing to withdraw, and no wallet is asked`, async () => {
      await refuse()
      if (away) await link(null)
      holds = '0'
      if (away) await link(FIRST)
      await choose(way)
      await until(() =>
        expect(host.textContent).toContain('Nothing is ready to withdraw')
      )
      expect(withdraw()).toBeUndefined()
      expect(button(/Freighter|Albedo/)).toBeUndefined()
      await run(600)
      expect(log.asked).toEqual([])
    })
  }

it('its send has no answer yet: the sheet does not say that it waits for Stellar testnet', async () => {
  let send = () => {}
  held = new Promise((go) => {
    send = go
  })
  await open()
  await press()
  await until(() =>
    expect(host.textContent).toMatch(/Withdrawing [^:]*\.Close/)
  )
  expect(host.textContent).not.toContain('Waiting for Stellar testnet')
  await act(async () => send())
  await until(() =>
    expect(host.textContent).toContain(
      'Waiting for Stellar testnet to confirm. You can close this;'
    )
  )
  await taken()
  expect(log.sent).toEqual(['claim-1'])
})

it('signed out at a review after a claim that failed: no word of what was sent, and reviews again', async () => {
  await open({
    // Sent, and refused by the network: the earnings are still there.
    submit: async (_, prepared) => {
      log.sent.push(prepared.requestId)
      return 'hash-refused'
    },
    poll: async () => 'FAILED',
  })
  await press()
  await until(() => expect(problem()).toBeDefined())
  await act(async () => problem()!.click())
  await toReview()
  await link(null)
  namesNothing()
  expect(host.textContent).toContain(SIGNED_OUT)
  await link(FIRST)
  await toReview()
  expect(log.prepared).toEqual([FIRST, FIRST, FIRST])
  expect(log.sent).toEqual(['claim-1'])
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
  await taken()
  expect(log.prepared).toEqual([FIRST])
  expect(log.dropped).toBe(0)
  expect(log.closed).toBe(0)
})
