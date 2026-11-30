// @vitest-environment happy-dom
/**
 * Balance keeps practice money's key on this phone live
 * (components/pocket/practiceRenewal.ts): a quiet renewal once per visit
 * and reader, for a reader whose practice money started while grants are
 * on, in a build with the first tip; for nobody else.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BalanceView } from '@/lib/pocket/types'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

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
import { BalanceSourceContext } from '@/shell/balance'
import { A, B, tokenNames } from './sessionToken'

let root: Root | null = null
const SWITCH = process.env.NEXT_PUBLIC_FIRST_TIP
beforeEach(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  renew.mockClear()
  if (SWITCH === undefined) delete process.env.NEXT_PUBLIC_FIRST_TIP
  else process.env.NEXT_PUBLIC_FIRST_TIP = SWITCH
})

function Probe(props: { balance: BalanceView; owner: string | null }) {
  usePracticeKeyRenewal(props.balance, props.owner)
  return null
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })

async function render(balance: BalanceView, owner: string | null = 'u1|s1') {
  if (!root) {
    const el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
  }
  await act(async () => root!.render(h(Probe, { balance, owner })))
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

describe('the quiet practice key renewal from Balance', () => {
  it('runs once a visit for a reader whose practice money started', async () => {
    await render(ready(practice()))
    expect(renew).toHaveBeenCalledTimes(1)
    // Another render of the same visit asks nothing more.
    await render(ready(practice()))
    await render(ready(practice({ keyHere: false })))
    expect(renew).toHaveBeenCalledTimes(1)
  })

  it('runs again for another reader in the same visit', async () => {
    await render(ready(practice()), 'u1|s1')
    await render(ready(practice()), 'u2|s2')
    expect(renew).toHaveBeenCalledTimes(2)
  })

  it('also runs when this phone holds no live practice key', async () => {
    await render(ready(practice({ keyHere: false })))
    expect(renew).toHaveBeenCalledTimes(1)
  })

  it('never runs with no practice money, grants off, no reader, or before the balance is read', async () => {
    await render(ready(practice({ started: false, keyHere: false })))
    await render(ready(practice({ grantsOn: false })))
    await render(ready(null))
    await render(ready(practice()), null)
    await render({ status: 'loading' } as BalanceView)
    await render({ status: 'closing', practice: practice() } as BalanceView)
    expect(renew).not.toHaveBeenCalled()
  })

  it('never runs in a build without the first tip', async () => {
    delete process.env.NEXT_PUBLIC_FIRST_TIP
    await render(ready(practice()))
    expect(renew).not.toHaveBeenCalled()
  })
})

describe('Balance itself', () => {
  let detach: (() => void) | null = null
  afterEach(() => {
    detach?.()
    detach = null
    window.localStorage.clear()
    paymentsStore.setAuth('loading')
    paymentsStore.setSession(null)
  })

  /** The real Balance, claimed for reader A under `token`'s session, with
   * the fake's ready figures and this practice money. */
  async function renderBalance(p: BalanceView['practice'], token = A) {
    detach = paymentsStore.attachShell()
    tokenNames(token)
    paymentsStore.setAuth('signed-in')
    paymentsStore.claim(A)
    const v = fakePayments('ready', { now: Date.now() })
    const balance = { ...v.balance, practice: p }
    const el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    await act(async () =>
      root!.render(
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
    return el
  }

  it('renews once when read by a reader whose practice money started', async () => {
    const el = await renderBalance(practice())
    expect(renew).toHaveBeenCalledTimes(1)
    // Balance says nothing about it.
    expect(el.textContent ?? '').not.toMatch(/renew|practice key/i)
  })

  it('asks nothing when the reader’s practice money never started', async () => {
    await renderBalance(practice({ started: false, keyHere: false }))
    expect(renew).not.toHaveBeenCalled()
  })

  it('asks nothing while the session token names another reader', async () => {
    // The figures are reader A's; the token names B, so they are not shown.
    await renderBalance(practice(), B)
    expect(renew).not.toHaveBeenCalled()
  })
})
