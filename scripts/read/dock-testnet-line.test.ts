// @vitest-environment happy-dom
// The dock's testnet line is in the server HTML for every reader of an
// article that takes tips, signed in or not, so a reader with no script sees
// it too, and the stylesheet never hides it by the session mark.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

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
const reading = vi.hoisted(() => ({
  value: { auth: 'signed-out', available: null, status: 'ready' } as {
    auth: string
    available: null
    status: string
  },
}))
vi.mock('@/shell/balance', () => ({ useBalanceReading: () => reading.value }))

import { ColdFine } from '@/components/read/ColdFine'
import { TipBar } from '@/components/read/TipBar'
import { noKeep } from './lineActsFirst'
import { TESTNET_SENTENCE } from '@/components/read/testnet'
import { TESTNET_NOTE_SHORT } from '@/system/components/TestnetNote'

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
} as never
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
type Props = Parameters<typeof TipBar>[0]

/** The bar as the server draws it, before any script. */
function serverHtml(over: Partial<Props> = {}) {
  const props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: null,
    passage: null,
    keep: noKeep,
    onLockChange: () => {},
    onSent: () => {},
    ...over,
  } as Props
  const host = document.createElement('div')
  host.innerHTML = renderToString(createElement(TipBar, props))
  return host
}

const shown = (host: HTMLElement) =>
  [...host.querySelectorAll('.qt-testnet')].filter(
    (el) => !el.hasAttribute('data-unseen')
  )

describe('the testnet line in the server HTML', () => {
  for (const auth of ['signed-out', 'signed-in']) {
    it(`${auth}: one line, the short form, in the dock with the tip control`, () => {
      reading.value = { auth, available: null, status: 'ready' }
      const host = serverHtml()
      const lines = shown(host)
      expect(lines).toHaveLength(1)
      expect(lines[0]!.textContent).toBe(TESTNET_NOTE_SHORT)
      expect(lines[0]!.classList.contains('qt-read__testnet-first')).toBe(true)
      const dock = host.querySelector('[data-dock]')!
      expect(dock.contains(lines[0]!)).toBe(true)
      // Both session regions are in the same dock; the line is outside
      // them, so it is drawn whichever one the session mark shows.
      expect(dock.querySelector('[data-when="signed-out"]')).not.toBeNull()
      expect(dock.querySelector('[data-when="held"]')).not.toBeNull()
      expect(lines[0]!.closest('[data-when]')).toBeNull()
    })
  }
})

// The bar writes the sentence out, so that the article page does not load
// the system's component for it first. This holds the copy to the original,
// and the bar's file to no import.
describe("the bar's own copy of the sentence", () => {
  it("is the system's short form, and its file loads no other file", () => {
    expect(TESTNET_SENTENCE).toBe(TESTNET_NOTE_SHORT)
    const code = readFileSync(
      path.resolve(__dirname, '../../components/read/testnet.ts'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '')
    expect(code).not.toMatch(/\bimport\b|\bfrom\s*['"]/)
  })
})

describe("the stylesheet's rules for the dock's line", () => {
  const css = readFileSync(
    path.resolve(__dirname, '../../components/read/read.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({
      selector: selector!.trim(),
      body: body!.trim(),
    }))
    .filter((rule) => rule.selector.includes('.qt-read__testnet-first'))
    // A newcomer's bar says it in the sentence under its button instead.
    .filter((rule) => !rule.selector.includes('[data-cold'))

  it("gives way only to the newcomer's sentence, which says the same", () => {
    expect(renderToString(createElement(ColdFine))).toContain(
      'Practice money on Stellar testnet, no cash value.'
    )
  })

  it('never hides it by the session mark, so it does not change under the reader', () => {
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules)
      expect(rule.selector, rule.selector).not.toContain('data-session')
  })

  it('hides it only by keeping its room unseen', () => {
    for (const rule of rules)
      expect(rule.body, rule.selector).not.toMatch(/display\s*:\s*none/)
    const unseen = rules.filter((rule) =>
      /visibility\s*:\s*hidden/.test(rule.body)
    )
    expect(unseen.map((rule) => rule.selector)).toEqual([
      '.qt-read__testnet-first[data-unseen]',
      ':root:has(dialog[open] .qt-newcomer__fine) .qt-read__testnet-first',
    ])
  })
})
