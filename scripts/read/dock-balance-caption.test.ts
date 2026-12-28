// @vitest-environment happy-dom
// The balance in the dock says "ready to tip": it is drawn only where a
// balance can tip the article. On an article that takes no tip from a
// balance, the bar shows no balance, also when a wallet can tip it, and also
// when the money layer says so after the page has loaded. The caption is a
// part the bar loads once the reader is signed in, so each look waits for
// its code first: a caption missing is not drawn, not on its way. The bar's
// other late parts are a chosen line's Keep and Share, here before the bar
// is drawn, and the wallet's own tip, which draws nothing in this file.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/WalletTipAction', () => ({
  WalletTipAction: () => null,
}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: { cents: 1840, display: '$18.40' },
    status: 'ready',
  }),
}))

import { heldWays } from '@/components/read/heldWays'
import {
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_FIGURE,
  PRICE_PAUSE_WORDS,
} from '@/lib/payments/pricePause'
import { lineActsFirst, lineActsLoaded, noKeep } from './lineActsFirst'

lineActsFirst()

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
}
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}

/** The bar's code, from a build with Tip from wallet on or off (a build
 * constant, read when the module loads). */
async function tipBar(walletTip: boolean) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_WALLET_TIP', walletTip ? 'on' : '')
  await lineActsLoaded()
  return (await import('@/components/read/TipBar')).TipBar
}
const props = (article: object, live: unknown = null, more: object = {}) =>
  ({
    article,
    firstPaint: FIRST,
    live,
    passage: null,
    keep: noKeep,
    onLockChange: () => {},
    onSent: () => {},
    ...more,
  }) as never

/** The caption's code, loaded by the bar once the reader is signed in:
 * here, and its draw applied. */
async function captionLoaded() {
  await import('@/components/read/BalanceCaption')
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

const drawnBars: (() => void)[] = []
/** The signed-in reader's bar as the browser draws it, with the caption's
 * code here. */
async function bar(
  article: object,
  walletTip: boolean,
  said: unknown = null,
  more: object = {}
) {
  const TipBar = await tipBar(walletTip)
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  drawnBars.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  act(() => root.render(createElement(TipBar, props(article, said, more))))
  await captionLoaded()
  return host
}

/** The money layer's tip control, with what it says of this article. */
const live = (unavailable: string | null) => ({
  tip: {
    state: { phase: 'idle' },
    amount: { cents: 100, display: '$1.00' },
    blocked: null,
    amounts: [],
    setAmount: () => {},
    tip: async () => {},
    reset: () => {},
    ready: true,
    warming: false,
    queued: false,
    missed: false,
    unavailable,
    signedOut: null,
  },
  balance: { status: 'ready', limits: null },
  short: (m: object) => m,
  outcome: null,
  keyHold: 'unknown',
  keyCause: null,
  ways: null,
  sent: () => '',
  pause: { before: '', atPress: '', figure: '' },
})

const caption = (host: HTMLElement) =>
  host.querySelector('.qt-read__note-line .qt-balance-caption')

afterEach(() => {
  for (const unmount of drawnBars.splice(0)) unmount()
  vi.unstubAllEnvs()
})

describe("the balance in a signed-in reader's bar", () => {
  it('is drawn on an article that takes tips', async () => {
    const host = await bar(ARTICLE, false)
    expect(caption(host)?.textContent).toContain('$18.40')
  })

  it('is not drawn on an article that takes no tip and has no tip from a wallet', async () => {
    const host = await bar({ ...ARTICLE, tippable: false }, false)
    expect(host.querySelector('.qt-read__note-line')).not.toBeNull()
    expect(caption(host)).toBeNull()
  })

  it('is not drawn on an article that takes a tip from a wallet only', async () => {
    const host = await bar(
      { ...ARTICLE, tippable: false, walletTippable: true },
      true
    )
    expect(host.querySelector('.qt-read__note-line')).not.toBeNull()
    expect(caption(host)).toBeNull()
  })

  it('is drawn by a build with Tip from wallet on, on an article that takes tips', async () => {
    const host = await bar(ARTICLE, true)
    expect(caption(host)?.textContent).toContain('$18.40')
  })

  it('is not drawn by a build with Tip from wallet on, on an article that takes no tip', async () => {
    const host = await bar({ ...ARTICLE, tippable: false }, true)
    expect(host.querySelector('.qt-read__note-line')).not.toBeNull()
    expect(caption(host)).toBeNull()
  })

  it('goes when the money layer says, after the page has loaded, that the article takes no tip', async () => {
    const TipBar = await tipBar(false)
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => root.render(createElement(TipBar, props(ARTICLE, live(null)))))
      await captionLoaded()
      expect(caption(host)?.textContent).toContain('$18.40')
      act(() =>
        root.render(createElement(TipBar, props(ARTICLE, live('not-tippable'))))
      )
      expect(host.querySelector('.qt-read__note-line')).not.toBeNull()
      expect(caption(host)).toBeNull()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})

describe("who wrote it, in a signed-in reader's bar", () => {
  const LINE = {
    text: 'The ledger was green.',
    startOffset: 0,
    endOffset: 21,
    anchor: 's-0-0',
  }
  const who = (host: HTMLElement) =>
    host.querySelector('.qt-read__note-line > .qt-read__by')?.textContent ??
    null
  const button = (host: HTMLElement) =>
    host.querySelector('.qt-read__control .qt-tip__button')?.textContent

  it('is said beside the balance, for the article and for a chosen line', async () => {
    const whole = await bar(ARTICLE, false)
    expect(who(whole)).toBe('By Tomás Reyes')
    expect(caption(whole)).not.toBeNull()
    const line = await bar(ARTICLE, false, live(null), { passage: LINE })
    expect(who(line)).toBe('By Tomás Reyes')
    expect(button(line)).toContain('Tip this line')
  })

  it('is said where only a wallet can tip', async () => {
    expect(
      who(
        await bar({ ...ARTICLE, tippable: false, walletTippable: true }, true)
      )
    ).toBe('By Tomás Reyes')
  })

  it.each([
    ['takes no tip', { ...ARTICLE, tippable: false }, null, {}],
    ["is the reader's own", ARTICLE, live('own-article'), {}],
    ['the bar is away from', ARTICLE, live(null), { away: true }],
  ])('is not said on an article that %s', async (_, article, said, more) => {
    expect(who(await bar(article, false, said, more))).toBeNull()
  })

  it('names the author of a text its account did not write, and the button who is paid', async () => {
    const paid = {
      ...ARTICLE,
      writer: { name: 'Quilltip', firstName: 'Quilltip', username: 'quilltip' },
    }
    const library = await bar(
      { ...paid, credit: { by: 'Joseph Conrad', library: true } },
      false,
      live(null),
      { passage: LINE }
    )
    expect(who(library)).toBe('By Joseph Conrad')
    expect(button(library)).toContain('Tip Quilltip')
    const sample = await bar(
      { ...paid, credit: { by: 'Quilltip sample', library: false } },
      false,
      live(null),
      { passage: LINE }
    )
    expect(who(sample)).toBe('Quilltip sample')
    expect(button(sample)).toContain('Tip Quilltip')
  })
})

describe("the price pause in a signed-in reader's bar", () => {
  /** The money layer's answer with the price pause met: the article takes
   * a tip from a balance by its live read, and the pause's own words. */
  const paused = () => ({
    ...live('price-paused'),
    ways: heldWays,
    pause: {
      before: PRICE_PAUSE_WORDS,
      atPress: PRICE_PAUSE_AT_PRESS,
      figure: PRICE_PAUSE_FIGURE,
    },
  })
  /** The bar drawn in the browser over the money layer's answer. */
  async function drawn(article: object, check: (host: HTMLElement) => void) {
    const TipBar = await tipBar(false)
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => root.render(createElement(TipBar, props(article, paused()))))
      await captionLoaded()
      check(host)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  }
  const off = (host: HTMLElement) =>
    host.querySelector('.qt-read__off > p')?.textContent

  it('says the pause, and the figure it uses, beside the balance it draws', async () => {
    await drawn(ARTICLE, (host) => {
      expect(off(host)).toBe(`${PRICE_PAUSE_WORDS} ${PRICE_PAUSE_FIGURE}`)
      expect(caption(host)?.textContent).toContain('$18.40')
    })
  })

  // The page was drawn with the article taking no tip, and the live read
  // then says it does (registered since, or on the reader's own chain).
  it('says the pause without a word of a figure where no balance is drawn', async () => {
    await drawn({ ...ARTICLE, tippable: false }, (host) => {
      expect(off(host)).toBe(PRICE_PAUSE_WORDS)
      expect(caption(host)).toBeNull()
    })
  })
})
