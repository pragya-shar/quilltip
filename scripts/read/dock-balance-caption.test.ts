// @vitest-environment happy-dom
// The balance in the dock says "ready to tip": it is drawn only where the
// article offers a tip. On an article that takes no tip, and has no tip from
// a wallet either, the bar shows no balance, as it shows no testnet line.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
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

import { noKeep } from './lineActsFirst'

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

/** The signed-in reader's bar, drawn by a build with Tip from wallet on or
 * off (a build constant, read when the module loads). */
async function bar(article: object, walletTip: boolean) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_WALLET_TIP', walletTip ? 'on' : '')
  const { TipBar } = await import('@/components/read/TipBar')
  const props = {
    article,
    firstPaint: FIRST,
    live: null,
    passage: null,
    keep: noKeep,
    onLockChange: () => {},
    onSent: () => {},
  } as never
  const host = document.createElement('div')
  host.innerHTML = renderToString(createElement(TipBar, props))
  return host
}

const caption = (host: HTMLElement) =>
  host.querySelector('.qt-read__note-line .qt-balance-caption')

afterEach(() => {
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

  it('is drawn on an article that takes no tip from a balance but takes one from a wallet', async () => {
    const host = await bar(
      { ...ARTICLE, tippable: false, walletTippable: true },
      true
    )
    expect(caption(host)?.textContent).toContain('$18.40')
  })
})
