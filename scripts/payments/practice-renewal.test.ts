// @vitest-environment happy-dom
/**
 * Balance asks for a quiet renewal of this browser's testnet practice key
 * (components/pocket/practiceRenewal.ts): for a reader whose practice money
 * started while grants are on, while the session token still names that
 * reader, in a build with the first tip; for nobody else. It asks each time
 * the reader becomes due; the renewal's own limit (shell/firstTipBar.ts)
 * decides what is sent.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type { BalanceView } from '@/lib/pocket/types'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// The switch is a build constant, read when the module loads.
const SWITCH = vi.hoisted(() => {
  const was = process.env.NEXT_PUBLIC_FIRST_TIP
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
  return was
})
const renew = vi.hoisted(() => vi.fn())
vi.mock('@/shell/firstTipBar', () => ({ renewPracticeKeyQuietly: renew }))
// Styles play no part here, and the unit config does not load CSS.
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/pocket',
  useRouter: () => ({ push: () => {} }),
}))

import { Pocket } from '@/components/pocket/Pocket'
import { usePracticeKeyRenewal } from '@/components/pocket/practiceRenewal'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import { fakePayments } from '@/lib/payments/fake'
import { paymentsStore } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import { BalanceSourceContext } from '@/shell/balance'
import { A, B, tokenNames, writeToken } from './sessionToken'

let root: Root | null = null
let detach: (() => void) | null = null
beforeEach(() => {
  detach = paymentsStore.attachShell()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  detach?.()
  detach = null
  window.localStorage.clear()
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  renew.mockClear()
  vi.unstubAllEnvs()
})
afterAll(() => {
  if (SWITCH === undefined) delete process.env.NEXT_PUBLIC_FIRST_TIP
  else process.env.NEXT_PUBLIC_FIRST_TIP = SWITCH
})

/** Signed in as `pair`, with the figures claimed for it. */
function signIn(pair: string) {
  tokenNames(pair)
  paymentsStore.setAuth('signed-in')
  paymentsActions.claim(pair)
}

function Probe(props: {
  balance: BalanceView
  owner: string | null
  hook?: typeof usePracticeKeyRenewal
}) {
  ;(props.hook ?? usePracticeKeyRenewal)(props.balance, props.owner)
  return null
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })

function mount(): Root {
  if (!root) {
    const el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
  }
  return root
}

async function render(
  balance: BalanceView,
  owner: string | null = A,
  hook?: typeof usePracticeKeyRenewal
) {
  await act(async () => mount().render(h(Probe, { balance, owner, hook })))
  await settle()
}

const practice = (
  over: Partial<NonNullable<BalanceView['practice']>> = {}
): NonNullable<BalanceView['practice']> => ({
  started: true,
  keyHere: true,
  grantsOn: true,
  grantWaiting: false,
  ...over,
})
const ready = (p: BalanceView['practice']) =>
  ({ status: 'ready', practice: p }) as BalanceView
const loading = { status: 'loading' } as BalanceView

describe('the quiet practice key renewal from Balance', () => {
  it('asks once while the reader stays due', async () => {
    signIn(A)
    await render(ready(practice()))
    expect(renew).toHaveBeenCalledTimes(1)
    // For the reader whose figures these are, by name.
    expect(renew).toHaveBeenCalledWith(expect.any(Number), A)
    await render(ready(practice()))
    await render(ready(practice({ keyHere: false })))
    expect(renew).toHaveBeenCalledTimes(1)
  })

  it('asks again each time the reader becomes due again: the renewal’s own limit decides', async () => {
    signIn(A)
    await render(ready(practice()))
    await render(loading)
    await render(ready(practice()))
    expect(renew).toHaveBeenCalledTimes(2)
  })

  it('asks for another reader in the same visit', async () => {
    signIn(A)
    await render(ready(practice()), A)
    signIn(B)
    await render(ready(practice()), B)
    expect(renew).toHaveBeenCalledTimes(2)
    expect(renew.mock.calls.map((c) => c[1])).toEqual([A, B])
  })

  it('also asks when this phone holds no live practice key', async () => {
    signIn(A)
    await render(ready(practice({ keyHere: false })))
    expect(renew).toHaveBeenCalledTimes(1)
  })

  it('never asks with no practice money, grants off, no reader, or before the balance is read', async () => {
    signIn(A)
    await render(ready(practice({ started: false, keyHere: false })))
    await render(ready(practice({ grantsOn: false })))
    await render(ready(null))
    await render(ready(practice()), null)
    await render(loading)
    await render({ status: 'closing', practice: practice() } as BalanceView)
    expect(renew).not.toHaveBeenCalled()
  })

  it('asks nothing when the token names another reader once its code has loaded', async () => {
    signIn(A)
    // The effect starts loading the code for reader A...
    act(() =>
      mount().render(h(Probe, { balance: ready(practice()), owner: A }))
    )
    // ...and before it has loaded, another reader signs in.
    tokenNames(B)
    await settle()
    expect(renew).not.toHaveBeenCalled()
  })

  it('never asks with no reader, signed in or not', async () => {
    paymentsStore.setAuth('signed-out')
    await render(ready(practice()), null)
    expect(renew).not.toHaveBeenCalled()
  })

  /** The hook as a build with the switch at `value` loads it, with its own
   * store signed in as reader A. */
  async function loadedWith(value: string) {
    vi.stubEnv('NEXT_PUBLIC_FIRST_TIP', value)
    vi.resetModules()
    const hook = await import('@/components/pocket/practiceRenewal')
    const { paymentsStore: store } = await import('@/lib/payments/store')
    const { paymentsActions: actions } =
      await import('@/lib/payments/storeActions')
    writeToken(A)
    store.readSession()
    store.setAuth('signed-in')
    actions.claim(A)
    return hook.usePracticeKeyRenewal
  }

  it('asks nothing in a build without the first tip', async () => {
    await render(ready(practice()), A, await loadedWith(''))
    expect(renew).not.toHaveBeenCalled()
  })

  it('asks in a build with the first tip on, loaded the same way', async () => {
    await render(ready(practice()), A, await loadedWith('passkey'))
    expect(renew).toHaveBeenCalledTimes(1)
  })
})

describe('Balance itself', () => {
  /** The real Balance, claimed for reader A under `token`'s session, with
   * the fake's ready figures and this practice money. */
  async function renderBalance(p: BalanceView['practice'], token = A) {
    tokenNames(token)
    paymentsStore.setAuth('signed-in')
    paymentsActions.claim(A)
    const v = fakePayments('ready', { now: Date.now() })
    const balance = { ...v.balance, practice: p }
    await act(async () =>
      mount().render(
        h(
          BalanceSourceContext.Provider,
          {
            value: () => ({
              auth: 'signed-in' as const,
              available: null,
              status: 'ready' as const,
            }),
          },
          h(
            PocketSourceContext.Provider,
            {
              value: {
                ...unwiredSource,
                useWired: () => true,
                useBalance: () => balance,
                useEarnings: () => v.earnings,
                useActivity: (role) =>
                  role === 'reader' ? v.readerActivity : v.writerActivity,
              },
            },
            h(Pocket)
          )
        )
      )
    )
    await settle()
    return document.body
  }

  it('asks once when read by a reader whose practice money started', async () => {
    const page = await renderBalance(practice())
    expect(renew).toHaveBeenCalledTimes(1)
    expect(renew).toHaveBeenCalledWith(expect.any(Number), A)
    // Balance says nothing about it.
    expect(page.textContent ?? '').not.toMatch(
      /renew|practice key|confirm it.s you|confirm with passkey/i
    )
  })

  it('asks nothing when the reader’s practice money never started', async () => {
    await renderBalance(practice({ started: false, keyHere: false }))
    expect(renew).not.toHaveBeenCalled()
  })

  it('names no reader, and asks nothing, while the session token names another reader', async () => {
    // The figures are reader A's; the token names B, so they are not shown
    // and Balance gives the hook no reader: it stops before it loads the
    // renewal's code, so it never checks reader A's binding either.
    const bound = vi.spyOn(paymentsActions, 'bound')
    try {
      await renderBalance(practice(), B)
      expect(bound).not.toHaveBeenCalledWith(A)
      expect(renew).not.toHaveBeenCalled()
    } finally {
      bound.mockRestore()
    }
  })
})
