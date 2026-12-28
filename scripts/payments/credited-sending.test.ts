// @vitest-environment happy-dom
// A tip on a text that Quilltip put up itself, while it is still being sent:
// it says Quilltip is paid from the press on, in the words of its receipt
// once it is accepted. With no credit nothing changes.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const kept = vi.hoisted(() => ({ meta: [] as unknown[] }))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))
vi.mock('@/hooks/read/payments', () => ({
  formatMoney: (cents: number) => `$${cents / 100}`,
  tipTargetOf: () => ({ kind: 'article', articleId: 'a' }),
  useBalance: () => ({ status: 'loading' }),
  useTip: (_target: unknown, meta: unknown) => {
    kept.meta.push(meta)
    return { state: { phase: 'idle' }, unavailable: null }
  },
}))
vi.mock('@/components/read/RecentOutcomesRead', () => ({
  RecentOutcomesRead: () => null,
}))
vi.mock('@/hooks/profile/useProfile', () => ({
  useProfile: () => ({ status: 'loading' }),
}))

import { LiveTip } from '@/components/read/LiveTip'
import Receipt from '@/components/pocket/sheets/Receipt'
import { PocketActivityRow } from '@/components/pocket/PocketActivityRow'
import { ActivityRow } from '@/components/payments/ActivityRow'
import { createOutbox, type OutboxEntry } from '@/lib/payments/outbox'
import type { TipMeta } from '@/lib/payments/types'
import { sendingItemOf } from '@/lib/payments/views'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'

const NOW = 1_800_000_000_000
const ARTICLE = {
  id: 'article-1',
  title: 'Landfalls',
  href: '/camila/landfalls',
  writer: { name: 'Camila Nakamura', firstName: 'Camila', payTo: null },
}
const LIBRARY = { by: 'Joseph Conrad', library: true }

/** What the tip bar keeps with a tip on this article. */
async function metaOf(credit?: { by: string; library: boolean }) {
  kept.meta = []
  const root = createRoot(document.createElement('div'))
  const article = { ...ARTICLE, ...(credit ? { credit } : {}) } as never
  const draw = () =>
    act(async () =>
      root.render(h(LiveTip, { article, passage: null, onLive: () => {} }))
    )
  await draw()
  await draw()
  act(() => root.unmount())
  // One object through every draw: a new one registers the control again.
  expect(new Set(kept.meta).size).toBe(1)
  return kept.meta[0] as TipMeta
}

const sending = (
  meta: TipMeta,
  over: Partial<OutboxEntry> = {}
): OutboxEntry => ({
  requestId: 'r1',
  userId: 'reader-1',
  articleId: ARTICLE.id,
  passage: { text: 'The sea is the same.', startOffset: 0, endOffset: 20 },
  amountCents: 100,
  estimate: '10000000',
  createdAt: NOW - 1_000,
  meta,
  ...over,
})

function text(node: ReturnType<typeof h>) {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    h(PocketSourceContext.Provider, { value: unwiredSource }, node)
  )
  return host.textContent!.replace(/\s+/g, ' ')
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
})

describe('a tip still being sent', () => {
  it('on a library text: Quilltip is paid, for a line by its author', async () => {
    const item = sendingItemOf(sending(await metaOf(LIBRARY)), NOW)
    expect(item).toMatchObject({
      status: 'sending',
      counterparty: { name: 'Quilltip', username: null },
      credit: { kind: 'library', author: 'Joseph Conrad' },
    })
    const receipt = text(h(Receipt, { props: { item }, close: () => {} }))
    expect(receipt).toContain('to Quilltip for a line by Joseph Conrad')
    expect(receipt).toContain('Tips go to Quilltip, not to the author.')
    expect(receipt).not.toContain('Camila')
    for (const row of [
      text(h(PocketActivityRow, { item, now: NOW })),
      text(h(ActivityRow, { item, now: NOW })),
    ]) {
      expect(row).toContain('Quilltip')
      expect(row).not.toMatch(/Conrad|Camila/)
    }
  })

  it('on a sample: Quilltip is paid, and nobody is named as its author', async () => {
    const meta = await metaOf({ by: 'Quilltip sample', library: false })
    const item = sendingItemOf(sending(meta), NOW)
    expect(item.credit).toEqual({ kind: 'sample' })
    const receipt = text(h(Receipt, { props: { item }, close: () => {} }))
    expect(receipt).toContain('to Quilltip for this line')
    expect(receipt).not.toMatch(/Camila|sample/)
  })

  it('on any other article: its writer, and no credit', async () => {
    const meta = await metaOf()
    expect(meta).not.toHaveProperty('credit')
    const item = sendingItemOf(sending(meta), NOW)
    expect(item).not.toHaveProperty('credit')
    expect(item.counterparty.name).toBe('Camila Nakamura')
  })

  it('kept through a sign-out: the credit goes with the title and the name', async () => {
    const data = new Map<string, string>()
    const outbox = createOutbox(
      {
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => void data.set(key, value),
      },
      () => NOW
    )
    const submit = { prepareId: 'p', signature: 's' } as never
    outbox.put(sending(await metaOf(LIBRARY), { submit }), true)
    expect([...data.values()].join()).toContain('Conrad')
    outbox.leaveAtSignOut()
    expect([...data.values()].join()).not.toMatch(/Conrad|Landfalls|library/)
    const [left] = outbox.list('reader-1')
    expect(sendingItemOf(left!, NOW)).toMatchObject({
      kept: true,
      counterparty: { name: '' },
    })
  })
})
