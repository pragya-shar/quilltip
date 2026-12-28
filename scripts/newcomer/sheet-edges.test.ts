// @vitest-environment happy-dom
import { act, createElement as h, Suspense } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTipWriter } from '@/shell/firstTip'
import {
  NewcomerError,
  installNewcomerServices,
  type GiftResult,
  type NewcomerServices,
  type OpenedAccount,
  type Prepared,
} from '@/components/newcomer/services'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {}, back() {} }),
  usePathname: () => '/tomas/ledger',
  useSearchParams: () => new URLSearchParams(),
}))

const money = (cents: number) => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
  short: `$${cents / 100}`,
})
const intentOf = (cents: number) =>
  tipIntent({
    path: '/tomas/ledger',
    articleId: 'a1',
    passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
    amount: money(cents),
    writer: 'Tomás Reyes',
  })!

const answer = {
  prepare: async (): Promise<Prepared> => ({
    create: 'c',
    mode: 'grant',
    gift: money(500),
    perTip: money(500),
  }),
  grantGift: async (): Promise<GiftResult> => ({ ok: true }),
  openAccount: async (): Promise<OpenedAccount> => ({ account: 'a' }),
  signIn: null as null | (() => Promise<OpenedAccount>),
}
const services: NewcomerServices = {
  support: () => 'yes',
  prepare: () => answer.prepare(),
  // XLM's price at the press, USD.
  notePress: async () => 0.12,
  createPasskey: async () => ({ passkey: 'pk' }),
  openAccount: () => answer.openAccount(),
  deviceKey: async () => ({ publicKey: 'dev', extractable: false }),
  grantGift: () => answer.grantGift(),
  registerGiftKey: async () => ({ ok: true }),
  giftKey: async () => ({ held: false }) as const,
  account: () => 'a',
  forgetGiftKey: async () => {},
}
const defaults = { ...answer }

let FirstTip: (typeof import('@/components/newcomer/sheets/FirstTipBody'))['default']
beforeAll(async () => {
  installNewcomerServices(services)
  FirstTip = (await import('@/components/newcomer/sheets/FirstTipBody')).default
})
let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  Object.assign(answer, defaults)
  delete services.signInWithPasskey
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  document.body.innerHTML = ''
})
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  })
async function show(cents: number, extra: Record<string, unknown> = {}) {
  resetPageFlow()
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () =>
    root!.render(
      h(
        Suspense,
        { fallback: null },
        h(FirstTip, {
          props: { intent: intentOf(cents), ...extra },
          close: vi.fn(),
        })
      )
    )
  )
  await settle()
  return el
}
const text = (el: Element) => el.textContent ?? ''
const notice = (el: Element) =>
  el.querySelector('.qt-newcomer__notice')?.textContent ?? null

describe('the sheet at its edges', () => {
  it('no practice money: wallet, then Keep reading full width, the testnet sentence, I have an account; no passkey, no email, no form', async () => {
    answer.prepare = async () => ({
      create: 'c',
      mode: 'none',
      gift: money(500),
      perTip: money(500),
    })
    const el = await show(100)
    const actions = [
      ...el.querySelectorAll('.qt-newcomer__actions button'),
    ].map((b) => ({
      name: b.textContent?.trim(),
      block: b.getAttribute('data-block'),
    }))
    const all = [...el.querySelectorAll('button')].map((b) =>
      b.textContent?.trim()
    )
    const got = {
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      actions,
      all,
      fine: el.querySelector('.qt-newcomer__fine')?.textContent,
      testnet: (text(el).match(/testnet/g) ?? []).length,
      passkeyWord: /passkey/i.test(text(el)),
      email: /email/i.test(text(el)),
      inputs: el.querySelectorAll('input, form').length,
    }
    expect(got).toMatchObject({
      view: 'no-gift',
      actions: [
        { name: 'Create account, then wallet', block: 'true' },
        { name: 'Keep reading', block: 'true' },
      ],
      all: ['Create account, then wallet', 'Keep reading', 'I have an account'],
      testnet: 1,
      passkeyWord: false,
      email: false,
      inputs: 0,
    })
  })

  it('$50 while preparing, and $50 offline: no sentence with a sum', async () => {
    answer.prepare = () => new Promise<Prepared>(() => {})
    const preparing = await show(5000)
    const p = { notice: notice(preparing), text: text(preparing) }
    await act(async () => root?.unmount())
    answer.prepare = () => Promise.reject(new NewcomerError('network'))
    const offline = await show(5000)
    const o = { notice: notice(offline), text: text(offline) }
    // While it is read, only bars hold the sentence's place.
    expect({ p: p.notice, o: o.notice }).toEqual({ p: '', o: null })
    expect(p.text).not.toMatch(/of practice money|comes out of it/)
    expect(o.text).not.toMatch(/of practice money|comes out of it/)
  })

  it('the signed-in start: what it offers a reader who is already signed in', async () => {
    const el = await show(100, { signedIn: true })
    const got = {
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      buttons: [...el.querySelectorAll('button')].map((b) =>
        b.textContent?.trim()
      ),
    }
    expect(got.buttons).not.toContain('I have an account')
    expect(got.buttons).not.toContain(
      'Create an account, then link a Stellar wallet'
    )
  })

  it('the sign-in prompt of Try again: what the sheet shows while it is up', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    let landed!: (v: OpenedAccount) => void
    services.signInWithPasskey = () =>
      new Promise<OpenedAccount>((r) => (landed = r))
    const el = await show(100)
    const flow = pageFlow(services)
    await act(async () => flow.create())
    await settle()
    // The first Try again sends the registration once more: no answer.
    await act(async () => flow.retry())
    await settle()
    const before = el.querySelector('[data-view]')?.getAttribute('data-view')
    await act(async () => flow.retry())
    await settle()
    const during = {
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      notice: notice(el),
      primary: el.querySelector('.qt-newcomer__actions .qt-button')
        ?.textContent,
    }
    landed({ account: 'a' })
    await settle()
    expect(before).toBe('account-failed')
    expect(during.view).toBe('prompting')
  })

  it('a session signed out in another tab: the page’s flow hears it, until it is let go', () => {
    const flow = pageFlow(services)
    const heard = vi.spyOn(flow, 'sessionChanged')
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(heard).toHaveBeenCalledTimes(1)
    resetPageFlow()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
