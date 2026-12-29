// @vitest-environment happy-dom
import { act, createElement as h, Suspense } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { FIRST_TIP_SHEET, firstTip, firstTipWriter } from '@/shell/firstTip'
import { firstTipTitle } from '@/components/newcomer/title'
import { words } from '@/components/newcomer/words'
import { sheetStack } from '@/shell/sheetStack'
import { BalanceSourceContext, type BalanceReading } from '@/shell/balance'
import {
  NewcomerError,
  installNewcomerServices,
  type GiftResult,
  type NewcomerServices,
  type Offer,
  type Prepared,
} from '@/components/newcomer/services'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import { PREPARED_MAX_MS } from '@/components/newcomer/flow'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// The stylesheet is read as text below; the unit runner has no CSS step.
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
// The Terms link is an app link; no app router is mounted here.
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

/** One services object for the file (the sheet loads its services once);
 * each test sets what it answers. */
const answer = {
  prepare: async (_onOffer?: (offer: Offer) => void): Promise<Prepared> => ({
    create: 'c',
    mode: 'grant',
    gift: money(500),
    perTip: money(500),
  }),
  support: () => 'yes' as 'yes' | 'in-app' | 'no',
  grantGift: async (): Promise<GiftResult> => ({ ok: true }),
  retryAccount: async () => false,
  // The account the passkey step signed in, naming the page's reader.
  openAccount: async () => ({ account: 'a', user: 'reader-1' }),
  signIn: async (_passkey?: unknown): Promise<{ account: string }> => ({
    account: 'a',
    ...{ user: 'reader-1' },
  }),
  nearby: false,
  // The press's held first tip: none, unless a test asks for one.
  hold: async (_input: unknown): Promise<null> => null,
}
const createPasskey = vi.fn(async () => ({ passkey: 'pk' }))
const signInWithPasskey = vi.fn((passkey: unknown) => answer.signIn(passkey))
const services: NewcomerServices = {
  support: () => answer.support(),
  prepare: (onOffer) => answer.prepare(onOffer),
  // XLM's price at the press, USD.
  notePress: async () => 0.12,
  createPasskey,
  openAccount: () => answer.openAccount(),
  signInWithPasskey: (passkey) =>
    signInWithPasskey(passkey) as ReturnType<
      NonNullable<NewcomerServices['signInWithPasskey']>
    >,
  nearbyPhone: () => answer.nearby,
  deviceKey: async () => ({ publicKey: 'dev', extractable: false }),
  grantGift: () => answer.grantGift(),
  retryAccount: () => answer.retryAccount(),
  registerGiftKey: async () => ({ ok: true }),
  giftKey: async () => ({ held: false }) as const,
  account: () => 'a',
  forgetGiftKey: async () => {},
  holdFirstTip: (input) => answer.hold(input),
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
  // No reader carried into the next test.
  const { paymentsStore } = await import('@/lib/payments/store')
  paymentsStore.setSession(null)
  Object.assign(answer, defaults)
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  document.body.innerHTML = ''
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  })

async function show(
  cents: number,
  extra: Record<string, unknown> = {},
  balance?: () => BalanceReading
) {
  resetPageFlow()
  // A reader signed in on this page, as after the passkey's own sign-in
  // (a test that signs someone in itself keeps its own).
  const { paymentsStore } = await import('@/lib/payments/store')
  if (!vi.isMockFunction(paymentsStore.readSession))
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  if (!paymentsStore.get().session) paymentsStore.setSession('reader-1|s1')
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  const sheet = h(
    Suspense,
    { fallback: null },
    h(FirstTip, {
      props: { intent: intentOf(cents), ...extra },
      close: vi.fn(),
    })
  )
  const redraw = () =>
    act(async () =>
      root!.render(
        balance
          ? h(
              BalanceSourceContext.Provider,
              // A new source each time: every reader reads again.
              { value: () => balance() },
              sheet
            )
          : sheet
      )
    )
  await redraw()
  await settle()
  return Object.assign(el, { redraw })
}
const text = (el: Element) => el.textContent ?? ''
const buttons = (el: Element) =>
  [...el.querySelectorAll('button')].map((b) => b.textContent?.trim())
const testnet = (el: Element) => (text(el).match(/testnet/g) ?? []).length
const notice = (el: Element) =>
  el.querySelector('.qt-newcomer__notice')?.textContent ?? ''

describe('true words on every view', () => {
  it('$1 of $5: the rest is promised, one testnet sentence', async () => {
    const el = await show(100)
    expect({
      notice: notice(el),
      primary: buttons(el)[0],
      testnet: testnet(el),
      sent: /\bSent\b/.test(text(el)),
    }).toEqual({
      notice:
        'A passkey gives you a Quilltip account and $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.',
      primary: 'Create a passkey and tip $1',
      testnet: 1,
      sent: false,
    })
  })

  it('$5 of $5: the tip uses all of it', async () => {
    const el = await show(500)
    expect(notice(el)).toBe(
      'A passkey gives you a Quilltip account and $5 of practice money. This tip uses all of it.'
    )
  })

  it('$50: no sum for this tip, "A first tip can be up to $5.", the primary off', async () => {
    const el = await show(5000)
    const primary = el.querySelector('.qt-newcomer__actions .qt-button')
    expect({
      notice: notice(el),
      limit: text(el).includes('A first tip can be up to $5.'),
      unavailable:
        primary?.getAttribute('aria-disabled') ??
        primary?.getAttribute('data-unavailable') ??
        primary?.hasAttribute('disabled'),
    }).toMatchObject({
      notice:
        'A passkey gives you a Quilltip account and $5 of practice money.',
      limit: true,
    })
  })

  it('a $2 per-tip limit under a $5 gift: $3 gets "up to $2", $2 gets the remainder sentence', async () => {
    answer.prepare = async () => ({
      create: 'c',
      mode: 'grant',
      gift: money(500),
      perTip: money(200),
    })
    const over = await show(300)
    const overText = text(over)
    await act(async () => root?.unmount())
    const under = await show(200)
    expect({
      over: overText.includes('A first tip can be up to $2.'),
      under: notice(under),
    }).toEqual({
      over: true,
      under:
        'A passkey gives you a Quilltip account and $5 of practice money. This $2 comes out of it, and the rest is ready to tip from this phone.',
    })
  })

  it('at a high network price: saved, not sent, is said before the passkey, and the wallet stays in view', async () => {
    const offer = {
      create: 'c',
      mode: 'save' as const,
      gift: money(500),
      perTip: money(100),
      days: 7,
    }
    answer.prepare = async () => offer
    const el = await show(100)
    const at = (words: string) => text(el).indexOf(words)
    expect(notice(el)).toBe(
      'This $1 will be saved, not sent. The network is too expensive for a first tip right now. When it is cheaper, Quilltip gives you $5 of practice money and sends this tip from it. If that does not happen within 7 days, or if you sign out here or link a wallet, the tip is dropped.'
    )
    expect(el.querySelector('.qt-newcomer__notice strong')?.textContent).toBe(
      'saved, not sent'
    )
    expect(buttons(el)[0]).toBe('Save this $1 with a passkey')
    expect(
      at('To tip now, create an account and link a Stellar wallet')
    ).toBeGreaterThan(at('Save this $1 with a passkey'))
    expect(testnet(el)).toBe(1)
    expect(createPasskey).not.toHaveBeenCalled()
    await act(async () => root?.unmount())

    const over = await show(200)
    expect(notice(over)).not.toContain('$2')
    expect(text(over)).toContain('A saved tip can be up to $1.')
  })

  it('a save that was refused: "not saved" and why, "may be saved" with no answer, and never "sent" or "open"', async () => {
    const offer = {
      create: 'c',
      mode: 'save' as const,
      gift: money(500),
      perTip: money(100),
      days: 7,
    }
    answer.prepare = async () => offer
    const seen: Record<string, unknown> = {}
    for (const reason of [
      'save-limit',
      'already-saved',
      'not-first',
      'article',
      'price',
      'network',
      'fee',
      'account-fee',
    ] as const) {
      const el = await show(100)
      const flow = pageFlow(services)
      const retry = vi.spyOn(flow, 'retry').mockImplementation(() => {})
      vi.spyOn(flow, 'get').mockReturnValue({ name: 'refused', reason })
      await act(async () => root?.render(null))
      await act(async () =>
        root!.render(
          h(
            Suspense,
            { fallback: null },
            h(FirstTip, { props: { intent: intentOf(100) }, close: vi.fn() })
          )
        )
      )
      await settle()
      expect(text(el).replace('Nothing was sent.', ''), reason).not.toMatch(
        /was sent|account is (open|ready)/
      )
      seen[reason] = [el.querySelector('h3')?.textContent, ...buttons(el)]
      if (reason === 'network' || reason.endsWith('fee')) {
        await act(async () => el.querySelector('button')!.click())
        expect(retry, reason).toHaveBeenCalledTimes(1)
      }
      vi.restoreAllMocks()
      await act(async () => root?.unmount())
    }
    const stop = ['Your tip was not saved', 'Keep reading']
    const saveNow = ['Your tip was not sent', 'Save this $1', 'Not now']
    expect(seen).toEqual({
      'save-limit': stop,
      'already-saved': stop,
      'not-first': stop,
      article: stop,
      price: stop,
      network: ['Your tip may be saved', 'Try again', 'Keep reading'],
      fee: saveNow,
      'account-fee': saveNow,
    })
  })

  it('while the sheet prepares, the notice states no empty sum', async () => {
    answer.prepare = () => new Promise<Prepared>(() => {})
    const el = await show(100)
    expect(notice(el)).not.toMatch(/and\s+of practice money|comes out of it/)
  })

  it('offline at open, the notice states no empty sum', async () => {
    answer.prepare = () => Promise.reject(new NewcomerError('network'))
    const el = await show(100)
    expect({
      note: text(el).includes('You are offline. Nothing was sent.'),
      notice: notice(el),
    }).toMatchObject({ note: true })
    expect(notice(el)).not.toMatch(/and\s+of practice money|comes out of it/)
  })

  it('on a retired page, the start says it is signed out and asks for a load', async () => {
    answer.prepare = () => Promise.reject(new NewcomerError('page-retired'))
    const el = await show(100)
    const note = el.querySelector('#qt-newcomer-note')
    expect(note?.textContent).toBe(
      'This page is signed out. Load it again to go on.'
    )
    expect(note?.textContent).toBe(words.pageRetired)
    expect(createPasskey).not.toHaveBeenCalled()
  })

  it('offline at open with $50 pressed: no sum this tip cannot take', async () => {
    answer.prepare = () => Promise.reject(new NewcomerError('network'))
    const el = await show(5000)
    expect(notice(el)).not.toMatch(/This \$50 comes out of it/)
  })

  it('no practice money: a wallet or Keep reading, no passkey offer, no email route', async () => {
    answer.prepare = async () => ({
      create: 'c',
      mode: 'none',
      gift: money(500),
      perTip: money(500),
    })
    const el = await show(100)
    const list = buttons(el)
    expect({
      passkey: list.some((b) => /passkey/i.test(b ?? '')),
      wallet: list.includes('Create account, then wallet'),
      keepReading: list.includes('Keep reading'),
      email: list.includes('Create an account with email'),
      testnet: testnet(el),
    }).toEqual({
      passkey: false,
      wallet: true,
      keepReading: true,
      email: false,
      testnet: 1,
    })
  })

  it('a first gift refused on this connection shows the local reset and only Keep reading', async () => {
    const resetAt = Date.UTC(2026, 11, 22)
    const grant = vi.fn(
      async (): Promise<GiftResult> => ({
        ok: false,
        reason: 'connection-limit',
        resetAt,
      })
    )
    answer.grantGift = grant
    const el = await show(100)
    await act(async () => pageFlow(services).create())
    await settle()
    expect(text(el)).toContain('Your tip was not sent')
    const time = new Date(resetAt).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    })
    const day = new Date(resetAt).toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
    })
    expect(notice(el)).toBe(
      `This connection has used up its practice money for new readers today. Your passkey is saved. Tip over another connection, such as mobile data, or here after ${time} on ${day}.`
    )
    expect(buttons(el)).toEqual(['Keep reading'])
    expect(grant).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no reset known', {}],
    ['a reset that is no time', { resetAt: 9e15 }],
  ])('a limit with %s names no time', async (_name, reset) => {
    answer.grantGift = async (): Promise<GiftResult> => ({
      ok: false,
      reason: 'connection-limit',
      ...reset,
    })
    const el = await show(100)
    await act(async () => pageFlow(services).create())
    await settle()
    expect(notice(el)).toBe(
      'This connection has used up its practice money for new readers today. Your passkey is saved. Tip over another connection, such as mobile data.'
    )
  })

  it('every refusal says "not sent" and never "Sent"', async () => {
    const seen: Record<string, unknown> = {}
    for (const reason of [
      'run-out',
      'had-today',
      'phones-today',
      'paused',
      'elsewhere',
      'network',
    ] as const) {
      // A refusal the server answered; no answer at all keeps waiting.
      answer.grantGift = async () => ({ ok: false, reason })
      const el = await show(100)
      const flow = pageFlow(services)
      await act(async () => flow.create())
      await settle()
      seen[reason] = {
        view: el.querySelector('[data-view]')?.getAttribute('data-view'),
        notSent: /not sent/.test(text(el)),
        sent: /\bSent\b/.test(text(el)),
        testnet: testnet(el),
      }
      await act(async () => root?.unmount())
      resetPageFlow()
      firstTipWriter.set({ phase: 'idle' })
    }
    for (const reason of Object.keys(seen))
      expect(seen[reason]).toMatchObject({
        view: 'refused',
        notSent: true,
        sent: false,
      })
  })

  it('practice money not checked this time: its sentence, Try again, Keep reading; Try again asks once more', async () => {
    let asks = 0
    answer.grantGift = async () => {
      asks += 1
      return { ok: false, reason: 'retry-later' }
    }
    const el = await show(100)
    await act(async () => pageFlow(services).create())
    await settle()
    const seen = {
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      title: el.querySelector('.qt-newcomer__title')?.textContent,
      notice: notice(el),
      buttons: buttons(el),
    }
    await act(async () => pageFlow(services).retry())
    await settle()
    expect({ ...seen, asks }).toEqual({
      view: 'refused',
      title: 'Your account is ready',
      notice:
        'Practice money could not be checked right now, so the tip was not sent.',
      buttons: ['Try again: tip $1', 'Keep reading'],
      asks: 2,
    })
  })

  it.each([
    [
      'fee',
      'Your account is ready',
      'Stellar testnet fees are higher than Quilltip can pay right now, so the tip was not sent.',
      ['Try again: tip $1', 'Keep reading'],
    ],
    [
      'account-fee',
      'Your account did not open',
      'Stellar testnet fees are higher than Quilltip can pay right now, so your account did not open and the tip was not sent. Your passkey is saved.',
      ['Try again', 'Keep reading'],
    ],
    [
      'not-open',
      'Your account is not open yet',
      'Stellar testnet has not opened your account yet, so the tip was not sent. Your passkey is saved.',
      ['Try again: tip $1', 'Not now'],
    ],
    [
      'unanswered',
      'Your tip was not sent',
      'There was no answer in time, so the tip was not sent.',
      ['Try again: tip $1', 'Not now'],
    ],
  ] as const)(
    'refused as %s: the account is called ready only where it is, the reason, and a way on',
    async (reason, title, sentence, ways) => {
      const el = await show(100)
      await act(async () =>
        pageFlow(services).refusedHere(intentOf(100), reason)
      )
      await settle()
      expect({
        title: el.querySelector('.qt-newcomer__title')?.textContent,
        notice: notice(el),
        buttons: buttons(el),
      }).toEqual({ title, notice: sentence, buttons: [...ways] })
    }
  )

  it('the account opens after its sheet said "not open yet": the sheet stops saying so once the money is there, and the way on stays', async () => {
    let reading: BalanceReading = {
      auth: 'signed-in',
      available: money(0),
      status: 'ready',
    }
    const el = await show(100, {}, () => reading)
    await act(async () =>
      pageFlow(services).refusedHere(intentOf(100), 'not-open')
    )
    await settle()
    const said = () => ({
      title: el.querySelector('.qt-newcomer__title')?.textContent,
      notice: notice(el),
      buttons: buttons(el),
    })
    expect(said().title).toBe('Your account is not open yet')
    reading = { ...reading, available: money(500) }
    await el.redraw()
    expect(said()).toEqual({
      title: 'Your tip was not sent',
      notice: 'There was no answer in time, so the tip was not sent.',
      buttons: ['Try again: tip $1', 'Not now'],
    })
  })

  it.each([false, true])(
    'asks for the gift again only if the account retry was scheduled (%s)',
    async (scheduled) => {
      const retry = vi.fn(async () => scheduled)
      answer.retryAccount = retry
      const ask = vi.fn(
        async (): Promise<GiftResult> => ({
          ok: false,
          reason: 'account-failed',
        })
      )
      answer.grantGift = ask
      const el = await show(100)
      await act(async () => pageFlow(services).create())
      await settle()
      expect(buttons(el)).toEqual(['Try again', 'Keep reading'])
      await act(async () => el.querySelector('button')!.click())
      await settle()
      expect(retry).toHaveBeenCalledOnce()
      expect(ask).toHaveBeenCalledTimes(scheduled ? 2 : 1)
      expect(notice(el)).toBe(words.refused['account-failed'])
      expect(buttons(el)).toEqual(['Keep reading'])
    }
  )

  it.each([
    ['account-failed', 'not open'],
    ['account-fee', 'not open'],
    ['account-failed', 'open since'],
  ] as const)(
    'the account did not open (%s, %s), also after Try again: once the bar offers the tip again, its press is a new start, never the old answer',
    async (reason, now) => {
      const asked: string[] = []
      answer.grantGift = async (): Promise<GiftResult> => {
        asked.push('gift')
        return { ok: false, reason }
      }
      answer.retryAccount = async () => {
        asked.push('account')
        return true
      }
      const el = await show(100)
      const flow = pageFlow(services)
      const tap = async (label: string) => {
        const button = [...el.querySelectorAll('button')].find(
          (b) => b.textContent?.trim() === label
        )
        await act(async () => button!.click())
        await settle()
      }
      await act(async () => flow.create())
      await settle()
      await tap('Try again')
      expect(buttons(el)).toEqual(['Keep reading'])
      expect(asked).toEqual(['gift', 'account', 'gift'])
      await act(async () => flow.dismiss())
      // The server's word: this reader may start again.
      const reader = { user: 'reader-1', credentialId: 'cred-1' }
      const unopened = now === 'not open' ? { unopened: true as const } : {}
      act(() => firstTipWriter.startAgain({ ...reader, ...unopened }, 'gift'))
      expect(firstTipWriter.unaskedCredential()).toMatchObject(reader)
      await act(async () => flow.open(intentOf(100), { signedIn: true }))
      await settle()
      expect({ notice: notice(el), primary: buttons(el)[0] }).toEqual({
        notice: `${unopened.unopened ? '' : 'Your account is ready. '}Quilltip gives you $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.`,
        primary: 'Get $5 and tip $1',
      })
      expect(asked).toHaveLength(3)
      // Its press asks for a closed account first, and has a Try again of its
      // own.
      await tap('Get $5 and tip $1')
      expect(asked.slice(3)).toEqual(
        unopened.unopened ? ['account', 'gift'] : ['gift']
      )
      expect(buttons(el)).toEqual(['Try again', 'Keep reading'])
      act(() => firstTipWriter.startAgain(null, 'gift'))
    }
  )

  it.each(['paused', 'price', 'refused'] as const)(
    'no practice money for now (%s): once the bar offers the tip again, its press is a new start, and one tip goes to the bar',
    async (reason) => {
      let asks = 0
      answer.grantGift = async (): Promise<GiftResult> =>
        ++asks === 1 ? { ok: false, reason } : { ok: true }
      const el = await show(100)
      const flow = pageFlow(services)
      await act(async () => flow.create())
      await settle()
      expect({ notice: notice(el), buttons: buttons(el) }).toEqual({
        notice: words.refused[reason],
        buttons: ['Keep reading'],
      })
      const made = createPasskey.mock.calls.length
      await act(async () => flow.dismiss())
      // The server's word, given only once the cause is over.
      const reader = { user: 'reader-1', credentialId: 'cred-1' }
      act(() => firstTipWriter.startAgain(reader, 'gift'))
      await act(async () => flow.open(intentOf(100), { signedIn: true }))
      await settle()
      expect({ notice: notice(el), primary: buttons(el)[0], asks }).toEqual({
        notice:
          'Your account is ready. Quilltip gives you $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.',
        primary: 'Get $5 and tip $1',
        asks: 1,
      })
      const ready: string[] = []
      const stop = firstTip.subscribe(() => {
        const now = firstTip.get()
        if (now.phase === 'ready' && ready.at(-1) !== now.id) ready.push(now.id)
      })
      await act(async () => el.querySelector('button')!.click())
      await settle()
      stop()
      expect({ asks, tips: ready.length }).toEqual({ asks: 2, tips: 1 })
      // Signed in: no second passkey for the same account.
      expect(createPasskey).toHaveBeenCalledTimes(made)
      act(() => firstTipWriter.startAgain(null, 'gift'))
    }
  )

  it.each([
    'the passkey is made',
    'Try again for the money',
    'Try again for the account',
  ])(
    'the tip goes on (%s) and the sheet closes: it keeps its last words, and offers no passkey again',
    async (how) => {
      const made = how === 'the passkey is made'
      answer.grantGift = async () => ({
        ok: false,
        reason: how.endsWith('money') ? 'retry-later' : 'account-failed',
      })
      answer.retryAccount = async () => true
      let make!: () => void
      createPasskey.mockImplementationOnce(
        () => new Promise((done) => (make = () => done({ passkey: 'pk' })))
      )
      const el = await show(100)
      const flow = pageFlow(services)
      await act(async () => flow.create())
      await settle()
      if (!made) {
        await act(async () => make())
        await settle()
        expect(buttons(el)[0]).toMatch(/^Try again/)
      }
      const before = text(el)
      expect(before).not.toContain('Create a passkey')
      // The bar waits for the money for as long as the sheet is in sight.
      answer.grantGift = () => new Promise(() => {})
      await act(async () => (made ? make() : flow.retry()))
      await settle()
      expect(flow.get()).toEqual({ name: 'away' })
      expect(sheetStack.isOpen(FIRST_TIP_SHEET)).toBe(false)
      expect(text(el)).toBe(before)
    }
  )

  it.each(['closing', 'reopened', 'unmounted'])(
    'does not resume a first tip on a late retry when the sheet is %s',
    async (state) => {
      let resolve!: (scheduled: boolean) => void
      answer.retryAccount = () => new Promise((done) => (resolve = done))
      const ask = vi.fn(
        async (): Promise<GiftResult> => ({ ok: false, reason: 'account-fee' })
      )
      answer.grantGift = ask
      const el = await show(100)
      const flow = pageFlow(services)
      await act(async () => flow.create())
      await settle()
      expect(sheetStack.isOpen(FIRST_TIP_SHEET)).toBe(true)
      await act(async () => el.querySelector('button')!.click())
      // Keep reading closes the entry before its body unmounts. Another
      // opening of the same tip also cannot inherit the old press.
      sheetStack.close(FIRST_TIP_SHEET)
      if (state === 'unmounted') await act(async () => flow.dismiss())
      if (state === 'reopened') {
        sheetStack.open(FIRST_TIP_SHEET, { intent: intentOf(100) })
        await act(async () => flow.open(intentOf(100)))
      }
      await act(async () => resolve(true))
      await settle()
      expect(ask).toHaveBeenCalledOnce()
      expect(sheetStack.isOpen(FIRST_TIP_SHEET)).toBe(state === 'reopened')
    }
  )

  it('practice money not for this account: one final sentence, Keep reading only', async () => {
    answer.grantGift = async () => ({ ok: false, reason: 'not-passkey' })
    const el = await show(100)
    await act(async () => pageFlow(services).create())
    await settle()
    expect({ notice: notice(el), buttons: buttons(el) }).toEqual({
      notice:
        'Practice money is not available for this account, so the tip was not sent.',
      buttons: ['Keep reading'],
    })
  })

  it('practice money not for this account: its own final sentence, Keep reading only', async () => {
    answer.grantGift = async () => ({ ok: false, reason: 'account-in-use' })
    const el = await show(100)
    await act(async () => pageFlow(services).create())
    await settle()
    expect({
      title: el.querySelector('.qt-newcomer__title')?.textContent,
      notice: notice(el),
      buttons: buttons(el),
    }).toEqual({
      title: 'Your account is ready',
      notice:
        'Practice money is not available for this account, so the tip was not sent.',
      buttons: ['Keep reading'],
    })
  })

  it('a browser that cannot keep the key: one sentence, no promise about another window', async () => {
    const { words } = await import('@/components/newcomer/words')
    expect(words.refused.device).toBe(
      'This browser cannot tip with practice money, so the tip was not sent.'
    )
  })

  it('no answer from the account: the waiting words, its title, Try again, one testnet sentence', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    const el = await show(100)
    const flow = pageFlow(services)
    await act(async () => flow.create())
    await settle()
    expect({
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      title: el.querySelector('h3')?.textContent,
      notice: notice(el),
      buttons: buttons(el),
      testnet: testnet(el),
      sent: /\bSent\b/.test(text(el)),
    }).toEqual({
      view: 'account-failed',
      title: 'Opening your account',
      notice:
        'Stellar testnet has not confirmed your account yet. Your passkey is saved. Nothing was sent.',
      buttons: ['Try again', 'Keep reading'],
      testnet: 1,
      sent: false,
    })
  })

  it('Try again on a page another account signed out: the reload line, Keep reading only, nothing sent', async () => {
    let calls = 0
    answer.openAccount = () =>
      Promise.reject(
        new NewcomerError(++calls === 1 ? 'network' : 'page-retired')
      )
    const signedInBefore = signInWithPasskey.mock.calls.length
    const el = await show(100)
    const flow = pageFlow(services)
    await act(async () => flow.create())
    await settle()
    await act(async () => flow.retry())
    await settle()
    expect({
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      notice: notice(el),
      buttons: buttons(el),
      sent: /\bSent\b/.test(text(el)),
      signIns: signInWithPasskey.mock.calls.length - signedInBefore,
    }).toEqual({
      view: 'page-retired',
      notice: 'This page is signed out. Load it again to go on.',
      buttons: ['Keep reading'],
      sent: false,
      signIns: 0,
    })
  })

  it('new accounts paused: no account was made, a wallet or Keep reading, no Try again', async () => {
    answer.openAccount = () =>
      Promise.reject(new NewcomerError('accounts-paused'))
    const el = await show(100)
    const flow = pageFlow(services)
    await act(async () => flow.create())
    await settle()
    expect(notice(el)).toBe(
      'New passkey accounts are paused right now. Nothing was sent.'
    )
    expect(buttons(el)).toEqual(['Create account, then wallet', 'Keep reading'])
  })

  it('a signed-in reader whose practice money never started: true words for an account, no passkey', async () => {
    const el = await show(100, { signedIn: true })
    expect(notice(el)).toBe(
      'Your account is ready. Quilltip gives you $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.'
    )
    expect(buttons(el)).toContain('Get $5 and tip $1')
    expect(text(el)).not.toContain('passkey')
  })

  for (const [cents, rest] of [
    [
      100,
      'This $1 comes out of it, and the rest is ready to tip from this phone.',
    ],
    [500, 'This tip uses all of it.'],
  ] as const)
    it(`a signed-in reader whose account did not open, ${cents} cents: it is never called ready`, async () => {
      const { firstTipWriter } = await import('@/shell/firstTip')
      const asked = vi
        .spyOn(firstTipWriter, 'unaskedCredential')
        .mockReturnValue({
          credentialId: 'cred-a',
          user: 'user-a',
          afterSaved: true,
        })
      try {
        const el = await show(cents, { signedIn: true })
        expect(notice(el)).toBe(
          `Quilltip gives you $5 of practice money. ${rest}`
        )
        expect(text(el)).not.toContain('account is ready')
      } finally {
        asked.mockRestore()
      }
    })

  it('a signed-in start before its offer answers: no passkey words, and nothing to press', async () => {
    answer.prepare = () => new Promise<Prepared>(() => {})
    const el = await show(100, { signedIn: true })
    expect(text(el)).not.toContain('passkey')
    expect(buttons(el).filter((b) => /tip \$1/.test(b ?? ''))).toEqual([])
  })

  it('a signed-in start that knows its gift and still prepares: no button until a press on it sends', async () => {
    const grants = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    answer.grantGift = grants
    let ready!: (answer: Prepared) => void
    answer.prepare = (onOffer) => {
      onOffer?.({ mode: 'grant', gift: money(500), perTip: money(500) })
      return new Promise<Prepared>((resolve) => (ready = resolve))
    }
    const el = await show(100, { signedIn: true })
    const primary = () =>
      [...el.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Get $5 and tip $1'
      )
    // The gift is said, and its place is held: nothing here to press yet.
    expect(notice(el)).toContain('Quilltip gives you $5')
    expect(el.querySelector('.qt-skeleton')).not.toBeNull()
    expect(primary()).toBeUndefined()
    await act(async () => ready(await defaults.prepare()))
    await settle()
    expect(el.querySelector('.qt-skeleton')).toBeNull()
    await act(async () => primary()!.click())
    await settle()
    expect(grants).toHaveBeenCalledTimes(1)
  })

  it('a signed-in start waiting for its offer says it is busy', async () => {
    answer.prepare = () => new Promise<Prepared>(() => {})
    const el = await show(100, { signedIn: true })
    expect(el.querySelector('.qt-skeleton')).not.toBeNull()
    expect(
      el.querySelector('.qt-newcomer__actions')?.getAttribute('aria-busy')
    ).toBe('true')
  })

  it('a signed-in start, before the flow opens it: no passkey words from its first paint', () => {
    // The render before the flow's open effect (no effects on the server).
    const html = renderToString(
      h(FirstTip, {
        props: { intent: intentOf(100), signedIn: true },
        close: vi.fn(),
      })
    )
    expect(html).not.toContain('passkey')
    expect(html).toContain('qt-skeleton')
  })

  it('a signed-in start whose offer aged and could not be asked again: a pressable Try again that sends nothing', async () => {
    const grants = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    answer.grantGift = grants
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
    })
    try {
      const el = await show(100, { signedIn: true })
      expect(buttons(el)).toContain('Get $5 and tip $1')
      // The offer is dropped at its age, and asked for again: no answer.
      answer.prepare = async () => {
        throw new NewcomerError('network')
      }
      await act(async () => {
        vi.advanceTimersByTime(PREPARED_MAX_MS + 1)
      })
      await settle()
      expect(el.querySelector('.qt-skeleton')).toBeNull()
      const retry = [...el.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Try again'
      )
      expect(retry, buttons(el).join(' | ')).toBeDefined()
      expect(retry!.disabled).toBe(false)
      // Its press asks again and sends nothing. The button stays, busy, with
      // the focus; the offer then names the gift once more.
      let arrives!: () => void
      const wait = new Promise<void>((done) => (arrives = done))
      answer.prepare = async () => {
        await wait
        return defaults.prepare()
      }
      retry!.focus()
      await act(async () => retry!.click())
      expect(retry!.getAttribute('aria-busy')).toBe('true')
      expect(retry!.textContent?.trim()).toBe('Try again')
      expect(document.activeElement).toBe(retry)
      await act(async () => arrives())
      await settle()
      expect(grants).not.toHaveBeenCalled()
      expect(retry!.textContent?.trim()).toBe('Get $5 and tip $1')
      expect(retry!.getAttribute('aria-busy')).toBeNull()
      expect(document.activeElement).toBe(retry)
    } finally {
      vi.useRealTimers()
    }
  })

  it('after a reload left the account without its grant: the signed-in start asks the grant once, opens no passkey prompt, and readies the tip', async () => {
    createPasskey.mockClear()
    signInWithPasskey.mockClear()
    const grants = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    answer.grantGift = grants
    const el = await show(100, { signedIn: true })
    const press = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Get $5 and tip $1'
    )!
    await act(async () => press.click())
    await settle()
    expect({
      grants: grants.mock.calls.length,
      passkeysMade: createPasskey.mock.calls.length,
      signIns: signInWithPasskey.mock.calls.length,
      tip: firstTip.get().phase,
    }).toEqual({ grants: 1, passkeysMade: 0, signIns: 0, tip: 'ready' })
  })

  /** A signed-in start from a reloaded page whose record named the passkey
   * that made the account, for the reader signed in as `user`. */
  async function signedInStartAs(user: string, credentialFor = user) {
    const { paymentsStore } = await import('@/lib/payments/store')
    const { firstTipWriter } = await import('@/shell/firstTip')
    paymentsStore.setSession(`${user}|s1`)
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    vi.spyOn(firstTipWriter, 'unaskedCredential').mockReturnValue({
      credentialId: 'cred-a',
      user: credentialFor,
    })
    const ready = vi.fn()
    services.readySignIn = ready
    signInWithPasskey.mockClear()
    createPasskey.mockClear()
    const el = await show(100, { signedIn: true })
    const tap = async (label: string) => {
      const b = [...el.querySelectorAll('button')].find(
        (x) => x.textContent?.trim() === label
      )!
      await act(async () => b.click())
      await settle()
    }
    return { el, tap, ready }
  }

  it('a signed-in start told to sign in again: "Sign in and tip" signs in with the passkey that made this account, then asks the grant once more', async () => {
    let asks = 0
    answer.grantGift = async (): Promise<GiftResult> =>
      ++asks === 1 ? { ok: false, reason: 'sign-in-again' } : { ok: true }
    answer.signIn = async () =>
      ({ account: 'cred-a', user: 'user-a' }) as { account: string }
    try {
      const { el, tap, ready } = await signedInStartAs('user-a')
      await tap('Get $5 and tip $1')
      expect(notice(el)).toBe(
        'Your tip was not sent. Sign in again with your passkey to send it.'
      )
      const offered = buttons(el)
      const prepared = ready.mock.calls.map((c) => c[0])
      await tap('Sign in and tip $1')
      expect({
        offered,
        prepared,
        signIns: signInWithPasskey.mock.calls.map((c) => c[0]),
        asks,
        passkeysMade: createPasskey.mock.calls.length,
        tip: firstTip.get().phase,
      }).toEqual({
        offered: ['Sign in and tip $1', 'Keep reading'],
        prepared: ['cred-a'],
        signIns: [{ passkey: { lost: 'cred-a' } }],
        asks: 2,
        passkeysMade: 0,
        tip: 'ready',
      })
    } finally {
      delete services.readySignIn
      vi.restoreAllMocks()
    }
  })

  it('signed in as another account at "Sign in and tip": nothing is asked or sent, it says so, and what was kept for the first reader goes', async () => {
    let asks = 0
    answer.grantGift = async (): Promise<GiftResult> => {
      asks += 1
      return { ok: false, reason: 'sign-in-again' }
    }
    answer.signIn = async () =>
      ({ account: 'cred-c', user: 'user-c' }) as { account: string }
    const forget = vi.spyOn(services, 'forgetGiftKey')
    try {
      const { el, tap } = await signedInStartAs('user-a')
      await tap('Get $5 and tip $1')
      await tap('Sign in and tip $1')
      expect({
        asks,
        notice: notice(el),
        offered: buttons(el),
        forgot: forget.mock.calls.length,
        tip: firstTip.get().phase,
      }).toEqual({
        asks: 1,
        notice: 'You signed in as another account. Nothing was sent.',
        offered: ['Keep reading'],
        forgot: 1,
        tip: 'refused',
      })
    } finally {
      delete services.readySignIn
      vi.restoreAllMocks()
    }
  })

  it('a sign-in whose session cannot be read yet: the same screen, nothing asked or sent, nothing cleared, and the next tap signs in again', async () => {
    let asks = 0
    answer.grantGift = async (): Promise<GiftResult> =>
      ++asks === 1 ? { ok: false, reason: 'sign-in-again' } : { ok: true }
    answer.signIn = async () => ({ account: 'cred-a' })
    const forget = vi.spyOn(services, 'forgetGiftKey')
    try {
      const { el, tap } = await signedInStartAs('user-a')
      await tap('Get $5 and tip $1')
      const before = { notice: notice(el), buttons: buttons(el) }
      await tap('Sign in and tip $1')
      const after = { notice: notice(el), buttons: buttons(el) }
      answer.signIn = async () =>
        ({ account: 'cred-a', user: 'user-a' }) as { account: string }
      await tap('Sign in and tip $1')
      expect({
        same: after,
        forgot: forget.mock.calls.length,
        signIns: signInWithPasskey.mock.calls.length,
        asks,
        tip: firstTip.get().phase,
      }).toEqual({
        same: before,
        forgot: 0,
        signIns: 2,
        asks: 2,
        tip: 'ready',
      })
    } finally {
      delete services.readySignIn
      vi.restoreAllMocks()
    }
  })

  it('Try again on the "signed in as another account" screen asks nothing and opens no prompt', async () => {
    let asks = 0
    answer.grantGift = async (): Promise<GiftResult> => {
      asks += 1
      return { ok: false, reason: 'sign-in-again' }
    }
    answer.signIn = async () =>
      ({ account: 'cred-c', user: 'user-c' }) as { account: string }
    try {
      const { tap } = await signedInStartAs('user-a')
      await tap('Get $5 and tip $1')
      await tap('Sign in and tip $1')
      const signIns = signInWithPasskey.mock.calls.length
      const flow = pageFlow(services)
      await act(async () => flow.retry())
      await settle()
      expect({
        view: flow.get(),
        asks,
        moreSignIns: signInWithPasskey.mock.calls.length - signIns,
        prompts: createPasskey.mock.calls.length,
      }).toEqual({
        view: { name: 'refused', reason: 'other-account' },
        asks: 1,
        moreSignIns: 0,
        prompts: 0,
      })
    } finally {
      delete services.readySignIn
      vi.restoreAllMocks()
    }
  })

  it('the passkey a reloaded page kept for another reader is never offered: no "Sign in and tip", and nothing is asked again', async () => {
    let asks = 0
    answer.grantGift = async (): Promise<GiftResult> => {
      asks += 1
      return { ok: false, reason: 'sign-in-again' }
    }
    try {
      const { el, tap, ready } = await signedInStartAs('user-a', 'user-b')
      await tap('Get $5 and tip $1')
      expect({
        offered: buttons(el),
        prepared: ready.mock.calls.length,
        signIns: signInWithPasskey.mock.calls.length,
        asks,
      }).toEqual({
        offered: ['Keep reading'],
        prepared: 0,
        signIns: 0,
        asks: 1,
      })
    } finally {
      delete services.readySignIn
      vi.restoreAllMocks()
    }
  })

  it('after "signed in as another account": its own title, Try again does nothing, and the account now signed in starts its own first tip at its next open', async () => {
    let asks = 0
    answer.grantGift = async (): Promise<GiftResult> =>
      ++asks === 1 ? { ok: false, reason: 'sign-in-again' } : { ok: true }
    answer.signIn = async () =>
      ({ account: 'cred-c', user: 'user-c' }) as { account: string }
    try {
      const { el, tap } = await signedInStartAs('user-a')
      await tap('Get $5 and tip $1')
      await tap('Sign in and tip $1')
      const title = el.querySelector('h3')?.textContent
      const flow = pageFlow(services)
      await act(async () => flow.retry())
      await settle()
      const asksAfterRetry = asks
      // The account now signed in opens the sheet again.
      await act(async () =>
        flow.open(intentOf(100) as never, { signedIn: true })
      )
      await settle()
      expect({
        title,
        asksAfterRetry,
        reopened: el.querySelector('[data-view]')?.getAttribute('data-view'),
        offered: buttons(el),
      }).toEqual({
        title: 'Signed in as another account',
        asksAfterRetry: 1,
        reopened: 'start',
        offered: expect.arrayContaining(['Get $5 and tip $1']),
      })
    } finally {
      delete services.readySignIn
      vi.restoreAllMocks()
    }
  })

  it('a signed-in start told to sign in again, with no way to sign in here: no "Sign in and tip", and nothing is asked again', async () => {
    let asks = 0
    answer.grantGift = async (): Promise<GiftResult> => {
      asks += 1
      return { ok: false, reason: 'sign-in-again' }
    }
    delete services.signInAnyPasskey
    const el = await show(100, { signedIn: true })
    const press = [...el.querySelectorAll('button')].find(
      (x) => x.textContent?.trim() === 'Get $5 and tip $1'
    )!
    await act(async () => press.click())
    await settle()
    const flow = pageFlow(services)
    await act(async () => flow.retry())
    await settle()
    expect({ offered: buttons(el), asks }).toEqual({
      offered: ['Keep reading'],
      asks: 1,
    })
  })

  it('Try again after an unknown outcome signs in, and says so on the button', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    // The sheet loads its services once: the sign-in joins them here.
    services.signInWithPasskey = async () => ({
      account: 'a',
      user: 'reader-1',
    })
    try {
      const el = await show(100)
      const flow = pageFlow(services)
      await act(async () => flow.create())
      await settle()
      // The first Try again sends the registration once more, no prompt.
      const title = () => el.querySelector('h3')?.textContent
      const first = { title: title(), notice: notice(el), buttons: buttons(el) }
      await act(async () => flow.retry())
      await settle()
      expect({
        first,
        second: { title: title(), notice: notice(el), buttons: buttons(el) },
      }).toEqual({
        first: {
          title: 'Opening your account',
          notice:
            'Stellar testnet has not confirmed your account yet. Your passkey is saved. Nothing was sent.',
          buttons: ['Try again', 'Keep reading'],
        },
        second: {
          title: 'Opening your account',
          notice:
            'Your account could not be confirmed. Your passkey is saved, and you can sign in with it. Nothing was sent.',
          buttons: ['Sign in and tip $1', 'Keep reading'],
        },
      })
    } finally {
      delete services.signInWithPasskey
    }
  })
})

describe('a reader change, or a sign-out elsewhere, says what happened', () => {
  /** A passkey start whose account opens while `meanwhile` changes the
   * session (another tab), then the sheet as it stands. */
  async function pressWhile(meanwhile: string | null) {
    const { paymentsStore } = await import('@/lib/payments/store')
    // A sign-in is there to offer (an earlier test may have removed it).
    services.signInWithPasskey = (passkey) =>
      signInWithPasskey(passkey) as ReturnType<
        NonNullable<NewcomerServices['signInWithPasskey']>
      >
    answer.openAccount = async () => {
      paymentsStore.setSession(meanwhile)
      return { account: 'a', user: 'reader-1' }
    }
    const el = await show(100)
    const press = el.querySelector('button')!
    await act(async () => press.click())
    await settle()
    return {
      title: el.querySelector('h3')?.textContent,
      notice: el.querySelector('.qt-newcomer__notice')?.textContent,
    }
  }

  it('another reader signed in: its own title and sentence', async () => {
    expect(await pressWhile('reader-2|s2')).toEqual({
      title: words.readerChangedTitle,
      notice: words.refused['reader-changed'],
    })
  })

  it('signed out in another tab: the sentence says so, not that opening took a while', async () => {
    expect(await pressWhile(null)).toEqual({
      title: words.readyTitle,
      notice: `${words.signInAgainWhy['signed-out']} ${words.signInToSend}`,
    })
  })

  it('a passkey answer that names nobody: nothing is asked for, whoever is signed in here', async () => {
    answer.openAccount = async () => {
      const { paymentsStore } = await import('@/lib/payments/store')
      paymentsStore.setSession('reader-2|s2')
      return { account: 'a' } as { account: string; user: string }
    }
    let asks = 0
    answer.grantGift = async () => {
      asks += 1
      return { ok: true }
    }
    const el = await show(100)
    await act(async () => el.querySelector('button')!.click())
    await settle()
    expect({
      notice: el.querySelector('.qt-newcomer__notice')?.textContent,
      asks,
    }).toEqual({
      notice: `${words.signInAgainWhy['no-reader']} ${words.signInToSend}`,
      asks: 0,
    })
  })

  it('a signed-in start whose reader signed out before the press, with no sign-in here: the sentence asks for no sign-in', async () => {
    const { paymentsStore } = await import('@/lib/payments/store')
    services.signInWithPasskey = (passkey) =>
      signInWithPasskey(passkey) as ReturnType<
        NonNullable<NewcomerServices['signInWithPasskey']>
      >
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('reader-1|s1')
    delete services.signInAnyPasskey
    const el = await show(100, { signedIn: true })
    paymentsStore.setSession(null)
    const press = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Get $5 and tip $1'
    )!
    await act(async () => press.click())
    await settle()
    expect({
      notice: el.querySelector('.qt-newcomer__notice')?.textContent,
      offered: buttons(el),
    }).toEqual({
      notice: words.signInAgainWhy['signed-out'],
      offered: ['Keep reading'],
    })
  })
})

describe('a press past the renewal window', () => {
  it("one passkey sign-in with the account's own passkey, then this phone's key: no first grant, no new passkey", async () => {
    const { paymentsStore } = await import('@/lib/payments/store')
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('reader-1|s1')
    const grants = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    answer.grantGift = grants
    const keys = vi.fn(async () => ({ ok: true }) as const)
    const ready = vi.fn()
    const saved = {
      registerGiftKey: services.registerGiftKey,
      account: services.account,
    }
    services.registerGiftKey = keys
    services.account = () => 'reader-1'
    services.accountPasskey = async () => 'cred-own'
    services.readySignIn = ready
    services.signInWithPasskey = (passkey) =>
      signInWithPasskey(passkey) as ReturnType<
        NonNullable<NewcomerServices['signInWithPasskey']>
      >
    signInWithPasskey.mockClear()
    createPasskey.mockClear()
    try {
      const el = await show(100, { refused: 'sign-in-again' })
      const before = {
        title: el.querySelector('h3')?.textContent,
        notice: notice(el),
        offered: buttons(el),
      }
      const confirm = [...el.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === words.confirmPasskey
      )!
      await act(async () => confirm.click())
      await settle()
      expect({
        before,
        readied: ready.mock.calls,
        signIns: signInWithPasskey.mock.calls,
        keyReaders: keys.mock.calls.map(
          (c) => ((c as unknown[])[0] as { reader?: string }).reader
        ),
        grants: grants.mock.calls.length,
        passkeysMade: createPasskey.mock.calls.length,
      }).toEqual({
        before: {
          title: words.renewalTitle,
          notice:
            'Your tip was not sent. Confirm with your passkey, then send it again.',
          offered: [words.confirmPasskey, 'Keep reading'],
        },
        readied: [['cred-own']],
        signIns: [[{ passkey: { lost: 'cred-own' } }]],
        keyReaders: ['reader-1'],
        grants: 0,
        passkeysMade: 0,
      })
    } finally {
      Object.assign(services, saved)
      delete services.accountPasskey
      delete services.readySignIn
      vi.restoreAllMocks()
    }
  })
})

describe("a press for this phone's key, with another account signed in by then", () => {
  it('the sheet says that the tip was not sent, and why: never the start of a new account', async () => {
    const el = await show(100, { refused: 'reader-changed', user: 'reader-1' })
    expect({
      title: el.querySelector('h3')?.textContent,
      notice: notice(el),
      offered: buttons(el),
    }).toEqual({
      title: words.readerChangedTitle,
      notice: words.refused['reader-changed'],
      offered: [words.keepReading],
    })
  })
})

describe("a press for this phone's key that the server refuses", () => {
  it.each([
    ['there is no practice money to give now', 'empty'],
    ['it could not be checked this time', 'retry-later'],
    ['this browser cannot protect the key', 'key-unprotected'],
    ['the account has no passkey', 'not-passkey'],
    ['practice money is closed for the account', 'account-in-use'],
    ['the server gives no reason this page knows', 'refused'],
    ['practice money is paused', 'paused'],
    ['there is no price', 'price'],
    ['there were too many tries', 'rate-limited'],
  ] as const)(
    '%s: the sheet says why the tip was not sent, with no start of a new account and no button that does nothing',
    async (_why, refused) => {
      const el = await show(100, { refused, user: 'reader-1' })
      expect({
        title: el.querySelector('h3')?.textContent,
        notice: notice(el),
        offered: buttons(el),
      }).toEqual({
        title: words.readyTitle,
        notice: words.refused[refused],
        offered: [words.keepReading],
      })
    }
  )
})

describe('a press past the renewal window, while it runs and with no passkey named', () => {
  async function renewalSheet(credential: string | null) {
    const { paymentsStore } = await import('@/lib/payments/store')
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('reader-1|s1')
    services.account = () => 'reader-1'
    services.accountPasskey = async () => credential
    services.readySignIn = vi.fn()
    services.signInWithPasskey = (passkey) =>
      signInWithPasskey(passkey) as ReturnType<
        NonNullable<NewcomerServices['signInWithPasskey']>
      >
    return show(100, { refused: 'sign-in-again', user: 'reader-1' })
  }
  afterEach(() => {
    services.account = () => 'a'
    delete services.accountPasskey
    delete services.readySignIn
    vi.restoreAllMocks()
  })

  it('while the passkey signs in: the renewal view, its button loading, never the start', async () => {
    let finish!: (opened: { account: string; user: string }) => void
    answer.signIn = () =>
      new Promise((resolve) => (finish = resolve)) as Promise<{
        account: string
      }>
    const el = await renewalSheet('cred-own')
    const confirm = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === words.confirmPasskey
    )!
    await act(async () => confirm.click())
    await settle()
    const during = {
      title: el.querySelector('h3')?.textContent,
      loading: confirm.getAttribute('aria-busy'),
      start: text(el).includes(words.haveAccount),
    }
    await act(async () => finish({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(during).toEqual({
      title: words.renewalTitle,
      loading: 'true',
      start: false,
    })
  })

  it('no passkey of this account named here: it says so, and offers the sign-in', async () => {
    const open = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    const el = await renewalSheet(null)
    const before = { notice: notice(el), offered: buttons(el) }
    const signIn = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === words.signIn
    )!
    await act(async () => signIn.click())
    expect({
      before,
      opened: open.mock.calls.map((c) => c[0]),
    }).toEqual({
      before: {
        notice: 'Your tip was not sent. Sign in, then send it again.',
        offered: [words.signIn, 'Keep reading'],
      },
      opened: ['sign-in'],
    })
  })
})

describe('the title, the stylesheet, testnet once', () => {
  const title = (writer: string, passage = false) =>
    firstTipTitle({
      kind: 'tip',
      writer,
      amount: money(100),
      ...(passage ? { passage: { text: 'x' } } : {}),
    })
  it('the title names the writer by firstName, or "the writer"', () => {
    expect({
      plain: title('Tomás Reyes'),
      emoji: title('🌿 Mara Ito'),
      email: title('mara@example.com'),
      long: title('Wolfeschlegelsteinhausenbergerdorff Smith'),
      fullwidthAt: title('mara＠example.com'),
      line: title('Tomás Reyes', true),
    }).toEqual({
      plain: 'Tip Tomás',
      emoji: 'Tip Mara',
      email: 'Tip the writer',
      long: 'Tip the writer',
      fullwidthAt: 'Tip the writer',
      line: 'Tip this line',
    })
  })

  it('the stylesheet begins with the layer order statement', () => {
    const css = readFileSync('components/newcomer/newcomer.css', 'utf8')
    const first = css.replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '').split('\n')[0]
    expect(first).toBe('@layer base, components, surfaces;')
  })
})

describe("an app's own browser: the link says only what it opens", () => {
  const inApp = async (extra: Record<string, unknown>) => {
    answer.support = () => 'in-app'
    const el = await show(100, extra)
    return notice(el)
  }
  it('a line with its anchor: the same line', async () => {
    expect(await inApp({ anchor: 's-3-1' })).toBe(
      "This app's browser cannot make a passkey. Your browser opens on this same line."
    )
  })
  it('no anchor, or a malformed one: the article', async () => {
    expect([
      await inApp({}),
      await inApp({ anchor: 'javascript:alert(1)' }),
      await inApp({ anchor: 7 }),
    ]).toEqual([
      "This app's browser cannot make a passkey. Your browser opens on this article.",
      "This app's browser cannot make a passkey. Your browser opens on this article.",
      "This app's browser cannot make a passkey. Your browser opens on this article.",
    ])
  })
  it('the address is this page with only the hash set', async () => {
    const { inAppHref } = await import('@/components/newcomer/InAppBrowser')
    expect([
      inAppHref('https://quilltip.example/tomas/ledger?ref=x#old', 's-3-1'),
      inAppHref('https://quilltip.example/tomas/ledger', null),
    ]).toEqual([
      'https://quilltip.example/tomas/ledger?ref=x#s-3-1',
      'https://quilltip.example/tomas/ledger',
    ])
  })
})

describe('a press while a first tip is under way names that tip', () => {
  it('on another article: the first tip, its writer and its title; Keep reading only', async () => {
    // The account is still opening: the first tip is under way.
    answer.openAccount = () => new Promise(() => {})
    const el = await show(100, { articleTitle: 'The Ledger' })
    await act(async () => pageFlow(services).create())
    await settle()
    const elsewhere = tipIntent({
      path: '/mara/notes',
      articleId: 'a2',
      passage: null,
      amount: money(1000),
      writer: 'Mara Ito',
    })!
    await act(async () =>
      root!.render(
        h(
          Suspense,
          { fallback: null },
          h(FirstTip, { props: { intent: elsewhere }, close: vi.fn() })
        )
      )
    )
    await settle()
    expect({ notice: notice(el), buttons: buttons(el) }).toEqual({
      notice:
        'Your first tip, $1 to Tomás Reyes for “The Ledger”, is still being sent. Nothing is sent from this press.',
      buttons: ['Keep reading'],
    })
  })

  it('on the same article, another line: the first tip by its line; Keep reading only', async () => {
    answer.openAccount = () => new Promise(() => {})
    const el = await show(100, { articleTitle: 'The Ledger' })
    await act(async () => pageFlow(services).create())
    await settle()
    await pressAgain({
      path: '/tomas/ledger',
      articleId: 'a1',
      passage: { text: 'Another line.', startOffset: 40, endOffset: 53 },
      amount: money(200),
      writer: 'Tomás Reyes',
    })
    expect({ notice: notice(el), buttons: buttons(el) }).toEqual({
      notice:
        'Your first tip, $1 for the line you chose first, is still being sent. Nothing is sent from this press.',
      buttons: ['Keep reading'],
    })
  })
})

const elsewhere = {
  path: '/mara/notes',
  articleId: 'a2',
  passage: null,
  amount: money(1000),
  writer: 'Mara Ito',
}
async function pressAgain(
  fields: Parameters<typeof tipIntent>[0],
  more: Record<string, unknown> = {}
) {
  await act(async () =>
    root!.render(
      h(
        Suspense,
        { fallback: null },
        h(FirstTip, {
          props: { intent: tipIntent(fields)!, ...more },
          close: vi.fn(),
        })
      )
    )
  )
  await settle()
}
const links = (el: Element) =>
  [...el.querySelectorAll('a.qt-button')].map((a) => ({
    text: a.textContent?.trim(),
    href: a.getAttribute('href'),
  }))

describe('a view about the first tip, opened from another article', () => {
  it('signed out in another tab, seen from another article: the first tip named, with the cause that holds', async () => {
    const { paymentsStore } = await import('@/lib/payments/store')
    services.signInWithPasskey = (passkey) =>
      signInWithPasskey(passkey) as ReturnType<
        NonNullable<NewcomerServices['signInWithPasskey']>
      >
    answer.openAccount = async () => {
      paymentsStore.setSession(null)
      return { account: 'a', user: 'reader-1' }
    }
    const el = await show(100, { articleTitle: 'The Ledger' })
    await act(async () => pageFlow(services).create())
    await settle()
    await pressAgain(elsewhere)
    // No sign-in is offered from another article: none is asked for.
    expect(notice(el)).toBe(
      words.yourFirstTip(words.signInAgainWhy['signed-out'])
    )
  })

  it('the account not confirmed: the first tip named, and the way to its article instead of Try again', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    // Pressed on a line: the way back opens on it.
    const el = await show(100, { articleTitle: 'The Ledger', anchor: 's-3-1' })
    await act(async () => pageFlow(services).create())
    await settle()
    await pressAgain(elsewhere)
    expect({
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      named: el.querySelector('.qt-newcomer__named')?.textContent,
      buttons: buttons(el),
      links: links(el),
    }).toEqual({
      view: 'account-failed',
      named: 'Your first tip: $1 to Tomás Reyes for “The Ledger”',
      buttons: ['Keep reading'],
      links: [{ text: 'Go to “The Ledger”', href: '/tomas/ledger#s-3-1' }],
    })
  })

  it('the practice money not answered: the first tip named, and the way to its article instead of Try again', async () => {
    answer.grantGift = async () => ({ ok: false, reason: 'network' })
    const el = await show(100, { articleTitle: 'The Ledger' })
    await act(async () => pageFlow(services).create())
    await settle()
    await pressAgain(elsewhere)
    expect({
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      named: el.querySelector('.qt-newcomer__named')?.textContent,
      notice: notice(el),
      buttons: buttons(el),
      links: links(el),
    }).toEqual({
      view: 'refused',
      named: 'Your first tip: $1 to Tomás Reyes for “The Ledger”',
      notice: 'Stellar testnet did not answer, so your first tip was not sent.',
      buttons: ['Keep reading'],
      links: [{ text: 'Go to “The Ledger”', href: '/tomas/ledger' }],
    })
  })

  it('on its own article: Try again, and nothing extra named', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    const el = await show(100, { articleTitle: 'The Ledger' })
    await act(async () => pageFlow(services).create())
    await settle()
    expect({
      named: el.querySelector('.qt-newcomer__named'),
      buttons: buttons(el),
      links: links(el),
    }).toEqual({
      named: null,
      buttons: ['Try again', 'Keep reading'],
      links: [],
    })
  })
})

describe("the way to the first tip's article", () => {
  it('names a title of up to 32 characters; a longer one or none says "that article"', async () => {
    const { words } = await import('@/components/newcomer/words')
    expect([
      words.backTo('The Ledger'),
      words.backTo('x'.repeat(32)),
      words.backTo('x'.repeat(33)),
      words.backTo(null),
      words.yourFirstTip('The tip was not sent.'),
      words.yourFirstTip('Too many tries, so the tip was not sent.'),
    ]).toEqual([
      'Go to “The Ledger”',
      `Go to “${'x'.repeat(32)}”`,
      'Go to that article',
      'Go to that article',
      'Your first tip was not sent.',
      'Too many tries, so your first tip was not sent.',
    ])
  })

  it('every sentence naming the first tip keeps one title rule: the title up to 32 characters, else none', async () => {
    const { words } = await import('@/components/newcomer/words')
    const fits = 'x'.repeat(32)
    const long = 'x'.repeat(33)
    expect([
      words.tipFor('$1', 'Tomás Reyes', fits),
      words.tipFor('$1', 'Tomás Reyes', long),
      words.stillSendingElsewhere('$1', 'Tomás Reyes', fits),
      words.stillSendingElsewhere('$1', 'Tomás Reyes', long),
    ]).toEqual([
      `Your first tip: $1 to Tomás Reyes for “${fits}”`,
      'Your first tip: $1 to Tomás Reyes',
      `Your first tip, $1 to Tomás Reyes for “${fits}”, is still being sent.`,
      'Your first tip, $1 to Tomás Reyes, is still being sent.',
    ])
  })

  it('the named first tip has its own line, never clamped', () => {
    const css = readFileSync('components/newcomer/newcomer.css', 'utf8')
    const rule = css.match(/\.qt-newcomer__named \{[^}]*\}/)?.[0] ?? ''
    expect({
      found: rule !== '',
      clamped: /clamp|ellipsis|overflow: hidden/.test(rule),
    }).toEqual({ found: true, clamped: false })
  })
})

describe('recovery: the system passkey sheet closed while the account is known', () => {
  /** The account's answer was lost twice, then Try again signs in with the
   * passkey just made, and the system sheet is closed (or finds no
   * passkey: the browser gives both the same answer). */
  const closedInRecovery = async () => {
    createPasskey.mockClear()
    signInWithPasskey.mockClear()
    // Earlier tests in this file set or remove it on the shared services.
    services.signInWithPasskey = (passkey) =>
      signInWithPasskey(passkey) as ReturnType<
        NonNullable<NewcomerServices['signInWithPasskey']>
      >
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    answer.signIn = () => Promise.reject(new NewcomerError('account-elsewhere'))
    const el = await show(100)
    const flow = pageFlow(services)
    await act(async () => flow.create())
    await settle()
    await act(async () => flow.retry())
    await settle()
    await act(async () => flow.retry())
    await settle()
    return { el, flow }
  }

  it('says the passkey was not used, offers Try again first, and the other device quietly', async () => {
    const { el } = await closedInRecovery()
    expect({
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      title: el.querySelector('h3')?.textContent,
      notice: notice(el),
      buttons: buttons(el),
      fine: el.querySelector('.qt-newcomer__fine')?.textContent,
      away: /not on this device/.test(text(el)),
    }).toEqual({
      view: 'account-elsewhere',
      title: 'Your account is ready',
      notice: 'Your passkey was not used, so nothing was sent.',
      buttons: ['Try again', 'Keep reading'],
      fine: 'If you saved it on another phone or computer, you can sign in there.',
      away: false,
    })
  })

  it('Try again opens the same passkey sign-in at once, and the same account sends the tip: no second account', async () => {
    const { el } = await closedInRecovery()
    answer.signIn = async () =>
      ({ account: 'a', user: 'reader-1' }) as { account: string }
    const again = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Try again'
    )!
    await act(async () => again.click())
    await settle()
    expect({
      signIns: signInWithPasskey.mock.calls.map((call) => call[0]),
      passkeysMade: createPasskey.mock.calls.length,
    }).toEqual({
      // The passkey made once, signed in with twice.
      signIns: [{ passkey: 'pk' }, { passkey: 'pk' }],
      passkeysMade: 1,
    })
  })

  it('Try again before its challenge arrived: the same view and words, and the next tap signs in', async () => {
    const { el } = await closedInRecovery()
    const before = { notice: notice(el), buttons: buttons(el) }
    answer.signIn = () => Promise.reject(new NewcomerError('not-ready'))
    const tryAgain = () =>
      [...el.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Try again'
      )!
    await act(async () => tryAgain().click())
    await settle()
    const early = {
      view: el.querySelector('[data-view]')?.getAttribute('data-view'),
      notice: notice(el),
      buttons: buttons(el),
    }
    answer.signIn = async () =>
      ({ account: 'a', user: 'reader-1' }) as { account: string }
    await act(async () => tryAgain().click())
    await settle()
    expect({
      early,
      notConfirmed: /not confirmed/.test(early.notice),
      signIns: signInWithPasskey.mock.calls.length,
      passkeysMade: createPasskey.mock.calls.length,
    }).toEqual({
      early: { view: 'account-elsewhere', ...before },
      notConfirmed: false,
      signIns: 3,
      passkeysMade: 1,
    })
  })

  it('Sign in with a passkey opens sign-in, never the create-account form', async () => {
    answer.nearby = true
    const { el } = await closedInRecovery()
    const { sheetStack } = await import('@/shell/sheetStack')
    const opened = vi.spyOn(sheetStack, 'open')
    const button = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Sign in with a passkey'
    )!
    await act(async () => button.click())
    expect(opened.mock.calls.at(-1)?.[1]).toMatchObject({ mode: 'sign-in' })
    opened.mockRestore()
  })

  it('Sign in with a passkey opens the passkey prompt inside its tap, with no form first, and the tip goes on', async () => {
    answer.nearby = true
    const { el } = await closedInRecovery()
    const { sheetStack } = await import('@/shell/sheetStack')
    const opened = vi.spyOn(sheetStack, 'open')
    const anyPasskey = vi.fn(async () => ({ account: 'a', user: 'reader-1' }))
    const grants = vi.fn(async (): Promise<GiftResult> => ({ ok: true }))
    services.signInAnyPasskey = anyPasskey
    answer.grantGift = grants
    try {
      const button = [...el.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Sign in with a passkey'
      )!
      let inTap = -1
      await act(async () => {
        button.click()
        inTap = anyPasskey.mock.calls.length
      })
      await settle()
      expect({
        inTap,
        signInSheets: opened.mock.calls.filter((c) => c[0] === 'sign-in')
          .length,
        passkeysMade: createPasskey.mock.calls.length,
        grants: grants.mock.calls.length,
      }).toEqual({ inTap: 1, signInSheets: 0, passkeysMade: 1, grants: 1 })
    } finally {
      delete services.signInAnyPasskey
      opened.mockRestore()
    }
  })

  it('Sign in with a passkey closed, or its challenge not here yet: the same view and words', async () => {
    answer.nearby = true
    const { el } = await closedInRecovery()
    const before = { notice: notice(el), buttons: buttons(el) }
    const seen: unknown[] = []
    for (const kind of ['cancelled', 'not-ready'] as const) {
      services.signInAnyPasskey = () => Promise.reject(new NewcomerError(kind))
      try {
        const button = [...el.querySelectorAll('button')].find(
          (b) => b.textContent?.trim() === 'Sign in with a passkey'
        )!
        await act(async () => button.click())
        await settle()
        seen.push({
          view: el.querySelector('[data-view]')?.getAttribute('data-view'),
          notice: notice(el),
          buttons: buttons(el),
        })
      } finally {
        delete services.signInAnyPasskey
      }
    }
    const same = { view: 'account-elsewhere', ...before }
    expect(seen).toEqual([same, same])
  })
})

describe('an ordinary sign-in from this sheet', () => {
  const HERE = window.location.href
  afterEach(() => window.history.replaceState(null, '', HERE))
  const whole = (over: Partial<Parameters<typeof tipIntent>[0]> = {}) =>
    tipIntent({
      path: '/tomas/ledger',
      articleId: 'a1',
      passage: null,
      amount: money(100),
      writer: 'Tomás Reyes',
      ...over,
    })!
  /** The sheet for a press made on `at`; what its sign-in is given, for
   * the words on the button pressed. */
  async function signsIn(
    label: string,
    at: string,
    props: Record<string, unknown>
  ) {
    window.history.replaceState(null, '', at)
    const opened = vi.spyOn(sheetStack, 'open')
    const el = await show(100, props, () => ({
      auth: 'signed-out',
      available: null,
      status: 'unavailable',
    }))
    await settle()
    const button = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === label
    )
    expect(button, el.textContent ?? '').toBeDefined()
    await act(async () => button!.click())
    const call = opened.mock.calls.find(([id]) => id === 'sign-in')
    opened.mockRestore()
    return call?.[1] as { intent: ReturnType<typeof whole>; mode: string }
  }

  it.each([
    ['sign-in', words.haveAccount],
    ['create', words.wallet],
  ])(
    'pressed on the writer page: %s comes back there, for the whole article and the amount pressed',
    async (mode, label) => {
      expect(
        await signsIn(label, '/tomas', { intent: whole(), from: '/tomas' })
      ).toEqual({ mode, intent: whole({ path: '/tomas' }) })
    }
  )

  it('the sheet is told the page the press was made on', async () => {
    const { openFirstTip } = await import('@/shell/firstTipBar')
    const enabled = vi.spyOn(firstTip, 'enabled').mockReturnValue(true)
    const opened = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    expect(openFirstTip(whole(), { from: '/tomas' })).toBe(true)
    expect(opened.mock.calls[0]).toEqual([
      FIRST_TIP_SHEET,
      expect.objectContaining({ intent: whole(), from: '/tomas' }),
    ])
    opened.mockRestore()
    enabled.mockRestore()
  })

  it('another article’s first tip, seen from this writer page: it keeps its own page', async () => {
    window.history.replaceState(null, '', '/mara')
    answer.openAccount = () =>
      Promise.reject(new NewcomerError('accounts-paused'))
    const el = await show(100, { intent: whole() })
    await act(async () => pageFlow(services).create())
    await settle()
    await pressAgain(elsewhere, { from: '/mara' })
    const opened = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    const wallet = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === words.useWallet
    )
    expect(wallet, text(el)).toBeDefined()
    await act(async () => wallet!.click())
    const call = opened.mock.calls.find(([id]) => id === 'sign-in')
    opened.mockRestore()
    expect((call?.[1] as { intent: unknown }).intent).toEqual(whole())
  })

  it('pressed on the article: it comes back to the article, with its line', async () => {
    expect(await signsIn(words.haveAccount, '/tomas/ledger', {})).toEqual({
      mode: 'sign-in',
      intent: intentOf(100),
    })
  })

  it('a page that is not the one shown now, or a chosen line, is never written in', async () => {
    const intent = whole()
    expect(
      await signsIn(words.haveAccount, '/ama', { intent, from: '/tomas' })
    ).toEqual({ mode: 'sign-in', intent })
    expect(
      await signsIn(words.haveAccount, '/tomas', { from: '/tomas' })
    ).toEqual({ mode: 'sign-in', intent: intentOf(100) })
  })
})

describe('a sheet closed and opened again', () => {
  it("the old body unmounting after the new one opened closes nothing: the open sheet's tip stays", async () => {
    answer.grantGift = async () => ({ ok: false, reason: 'empty' })
    const el = await show(100)
    const create = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Create a passkey and tip $1'
    )!
    await act(async () => create.click())
    await settle()
    const ended = firstTip.get().phase
    // The run opened the sheet again: a new body shows, then the old one
    // unmounts.
    const next = document.createElement('div')
    document.body.append(next)
    const nextRoot = createRoot(next)
    await act(async () =>
      nextRoot.render(
        h(
          Suspense,
          { fallback: null },
          h(FirstTip, { props: { intent: intentOf(100) }, close: vi.fn() })
        )
      )
    )
    await settle()
    await act(async () => root?.unmount())
    root = null
    await settle()
    const after = firstTip.get().phase
    await act(async () => nextRoot.unmount())
    expect({ ended, after }).toEqual({ ended: 'refused', after: 'refused' })
  })
})

describe('the writer the sheet was opened for', () => {
  it('goes with the press to its held first tip, and only as a string', async () => {
    const asked: unknown[] = []
    answer.hold = async (input) => (asked.push(input), null)
    await show(100, { payTo: 'GWRITERPAYEE' })
    await act(async () => pageFlow(services).create())
    await settle()
    expect((asked[0] as { payTo?: unknown }).payTo).toBe('GWRITERPAYEE')
    await act(async () => root?.unmount())
    root = null
    resetPageFlow()
    firstTipWriter.set({ phase: 'idle' })
    asked.length = 0
    await show(100, { payTo: 7 })
    await act(async () => pageFlow(services).create())
    await settle()
    expect((asked[0] as { payTo?: unknown }).payTo).toBeNull()
  })
})

describe('the focus when a press on the start ends without a passkey', () => {
  /** The start in an open dialog, its button in focus and pressed. */
  async function pressed(ends: () => void) {
    const el = await show(100)
    const dialog = document.createElement('dialog')
    dialog.innerHTML =
      '<h2 data-modal-title tabindex="-1">Tip this line</h2><button>Close</button>'
    document.body.append(dialog)
    dialog.append(el)
    dialog.showModal()
    const primary = el.querySelector<HTMLElement>(
      '.qt-newcomer__actions button'
    )!
    primary.focus()
    expect(document.activeElement).toBe(primary)
    ends()
    await act(async () => primary.click())
    await settle()
    return primary
  }

  it('the window was closed: the button stays, and keeps it', async () => {
    const primary = await pressed(() =>
      createPasskey.mockRejectedValueOnce(new NewcomerError('cancelled'))
    )
    expect(document.activeElement).toBe(primary)
  })

  // The button is gone: on words in the sheet, and never on another button:
  // the key that was pressed may still be down.
  it.each<[string, () => void, string]>([
    [
      'the account did not open',
      () => {
        createPasskey.mockRejectedValueOnce(new NewcomerError('network-full'))
      },
      words.accountFailedTitle,
    ],
    [
      'another tab has the first tip',
      () => {
        createPasskey.mockRejectedValueOnce(new NewcomerError('second-tab'))
      },
      'Tip this line',
    ],
    [
      'practice money ran out while the start stood open',
      () => {
        createPasskey.mockRejectedValueOnce(new NewcomerError('expired'))
        answer.prepare = async () => ({
          create: 'c',
          mode: 'none',
          gift: money(500),
          perTip: money(500),
        })
      },
      'Tip this line',
    ],
  ])('%s: it goes to a title in the sheet', async (_name, ends, at) => {
    const primary = await pressed(ends)
    expect(primary.isConnected).toBe(false)
    expect(document.activeElement?.textContent).toBe(at)
  })
})
