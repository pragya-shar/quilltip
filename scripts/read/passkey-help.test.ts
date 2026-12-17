// @vitest-environment happy-dom
// The passkey start in the wallet help ("No wallet yet"), on the page's real
// first-tip flow: what it offers a reader whose press was refused because this
// browser is signed in, until that session goes.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ session: true, auth: 'loading' }))
vi.mock('@/lib/passkey/signedInHere', () => ({
  signedInHere: () => page.session,
}))
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({ auth: page.auth }),
}))
vi.mock('@/components/read/firstTipParts', () => ({}))
vi.mock('@/components/read/signInPress', () => ({}))
vi.mock('@/shell/firstTipBar', () => ({
  firstTipStartable: () => true,
  startFirstTipHere: (take: (intent: unknown, options: object) => void) => {
    start = () => take(TIP, {})
    return () => {}
  },
}))

import { tipIntent } from '@/lib/auth/intent'
import { PasskeyHere } from '@/components/read/sheets/PasskeyHere'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import {
  installNewcomerServices,
  NewcomerError,
  type NewcomerServices,
} from '@/components/newcomer/services'

let start = () => {}
const TIP = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: null,
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
})!
const five = { cents: 500, display: '$5.00', short: '$5' }
const services = {
  support: () => 'yes',
  prepare: async () => ({
    create: 'challenge',
    mode: 'grant',
    gift: five,
    perTip: five,
    keys: 'yes',
  }),
  notePress: async () => 0.12,
  createPasskey: vi.fn(async () => {
    throw new NewcomerError('signed-in')
  }),
  account: () => null,
  dispose: () => {},
} as unknown as NewcomerServices

let root: Root
let host: HTMLElement
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) {
      await vi.dynamicImportSettled()
      await new Promise((done) => setTimeout(done, 0))
    }
  })
const draw = async () => {
  await act(async () =>
    root.render(
      createElement(PasskeyHere, {
        withoutWallet: { amountDisplay: '$1', start: () => start() } as never,
        shown: { articleId: 'a1', amountCents: 100, line: null },
        disabled: false,
        close: () => {},
      })
    )
  )
  await settle()
}
const button = () =>
  host.querySelector<HTMLButtonElement>('[data-wallet-help-passkey]')
const said = () => host.querySelector('[data-wallet-help-note]')?.textContent
const SIGNED_IN = 'You are already signed in. Nothing was sent.'

beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  page.session = true
  page.auth = 'loading'
  vi.mocked(services.createPasskey).mockClear()
  installNewcomerServices(services)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await draw()
  act(() => button()!.click())
  await settle()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  resetPageFlow()
})

describe('the wallet help after a press refused as signed in', () => {
  it('says so, and offers no passkey that would tip from that account, also when opened again', async () => {
    expect(said()).toBe(SIGNED_IN)
    expect(button()).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(host)
    await draw()
    expect(said()).toBe(SIGNED_IN)
    expect(button()).toBeNull()
    expect(services.createPasskey).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'signed out in another tab',
      () => window.dispatchEvent(new StorageEvent('storage', { key: null })),
    ],
    ['the page reads no session', () => void (page.auth = 'signed-out')],
  ])('%s: the passkey is offered again', async (_, how) => {
    page.session = false
    act(() => void how())
    await draw()
    expect(said()).toBeUndefined()
    expect(button()!.textContent).toBe('Create a passkey and tip $1')
    expect(button()!.disabled).toBe(false)
    expect(pageFlow(services).signedInStart()).toBe(false)
  })
})
