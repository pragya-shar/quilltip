// @vitest-environment happy-dom
// A tip from an earlier load of the page that was not sent: its row in
// Balance, and the receipt behind it. Both say that nothing was charged, and
// neither shows anything that only a tip that was taken has.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { PocketActivityRow } from '@/components/pocket/PocketActivityRow'
import { rowWords } from '@/components/pocket/copy'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import { notSentItemOf, sendingItemOf } from '@/lib/payments/views'
import { statusCopy } from '@/lib/payments/copy'
import { formatMoney } from '@/lib/payments/money'
import type { OutboxEntry } from '@/lib/payments/outbox'
import type { ActivityItem } from '@/lib/pocket/types'

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const entry = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'request-1',
  userId: 'reader-1',
  articleId: 'article-1',
  passage: { text: 'The sea is the same.', startOffset: 0, endOffset: 20 },
  amountCents: 100,
  estimate: '7853700',
  createdAt: NOW - 60_000,
  load: 'an-earlier-load',
  meta: {
    articleTitle: 'Landfalls',
    writerName: 'Tomás Reyes',
    href: '/tomas/landfalls',
  },
  ...over,
})

const supporterAsked: (string | null)[] = []
const source = {
  ...unwiredSource,
  format: { money: (cents: number) => formatMoney(cents), token: () => 'XLM' },
  useSupporterNumber: (requestId: string | null) => {
    supporterAsked.push(requestId)
    return requestId ? 7 : null
  },
}
const draw = (node: Parameters<typeof renderToStaticMarkup>[0]) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    h(PocketSourceContext.Provider, { value: source as never }, node)
  )
  return host
}
const receipt = (item: ActivityItem) => {
  supporterAsked.length = 0
  const host = draw(h(Receipt, { props: { item }, close: () => {} } as never))
  const labels = [...host.querySelectorAll('dt')].map((dt) => dt.textContent)
  return { host, labels, text: host.textContent ?? '' }
}

describe('a tip of an earlier page load that was not sent', () => {
  it.each<[string, Partial<OutboxEntry>]>([
    ['never signed', {}],
    [
      'signed, and closed before it arrived',
      { submit: { prepareId: 'p' } as never },
    ],
    ['marked as waiting before', { waiting: true }],
    ['shown as being checked before', { leftover: true }],
  ])('its row says so, also in its name: %s', (_name, over) => {
    const item = notSentItemOf(entry(over))
    // Its end is known: not being checked, and waiting for nobody.
    expect(item).not.toHaveProperty('checking')
    expect(item).not.toHaveProperty('waiting')
    const row = draw(h(PocketActivityRow, { item, now: NOW }))
    const link = row.querySelector('.qt-activity__link')!
    expect(link.getAttribute('aria-label')).toBe(
      'Tomás Reyes, Not sent, not charged, 1 dollar, open receipt'
    )
    expect(row.querySelector('.qt-activity__status')?.textContent).toBe(
      'Not sent, not charged'
    )
    expect(rowWords(item).long).toBe(
      'Your earlier tip was not sent. You were not charged.'
    )
    expect(statusCopy(item)).toMatchObject({
      label: 'Not sent, not charged',
      detail: 'Your earlier tip was not sent. You were not charged.',
    })
  })

  it('its receipt names no balance, tokens, share, record or supporter number', () => {
    const { host, labels, text } = receipt(notSentItemOf(entry()))
    expect(labels).toEqual(['Status', 'When'])
    expect(text).toContain('Not sent, not charged')
    expect(text).toContain(
      'Your earlier tip was not sent. You were not charged.'
    )
    expect(text).toContain('$1')
    expect(text).toContain('The sea is the same.')
    expect(text).not.toMatch(/balance|share|XLM|record|supporter/i)
    expect(supporterAsked).toEqual([null])
    // The way back to the article stays; there is nothing to send from here.
    expect(host.querySelector('a[href^="/tomas/landfalls"]')).not.toBeNull()
    expect(host.querySelector('button')).toBeNull()
  })

  it('of which nobody can tell whether it was sent: its row and receipt say that, and nothing of a charge', () => {
    const item = notSentItemOf(entry(), 'lost')
    const said = 'We can’t tell whether this tip was sent.'
    expect(item).not.toHaveProperty('notSent')
    expect(rowWords(item)).toMatchObject({ short: said, long: said })
    expect(statusCopy(item)).toMatchObject({ label: said, detail: said })
    const row = draw(h(PocketActivityRow, { item, now: NOW }))
    expect(row.querySelector('.qt-activity__status')?.textContent).toBe(said)
    const { host, labels, text } = receipt(item)
    expect(labels).toEqual(['Status', 'When'])
    expect(text).toContain(said)
    expect(`${row.textContent}${text}`).not.toMatch(
      /not sent|charged|balance|share|XLM|record|supporter/i
    )
    expect(supporterAsked).toEqual([null])
    expect(host.querySelector('button')).toBeNull()
  })

  it('whose "Send" was stopped: its row and receipt say that this press sent nothing, and nothing of a charge or of another press', () => {
    const item = notSentItemOf(entry({ waiting: true }), 'stopped')
    const said = 'This press sent nothing.'
    expect(rowWords(item)).toMatchObject({ short: 'Not sent', long: said })
    expect(statusCopy(item)).toMatchObject({ label: 'Not sent', detail: said })
    const row = draw(h(PocketActivityRow, { item, now: NOW }))
    expect(
      row.querySelector('.qt-activity__link')!.getAttribute('aria-label')
    ).toBe('Tomás Reyes, Not sent, 1 dollar, open receipt')
    const { host, labels, text } = receipt(item)
    expect(labels).toEqual(['Status', 'When'])
    expect(text).toContain(said)
    expect(`${row.textContent}${text}`).not.toMatch(
      /charge|again|balance|share|XLM|record|supporter/i
    )
    expect(supporterAsked).toEqual([null])
    expect(host.querySelector('button')).toBeNull()
  })

  it('before the server has answered, both say only that it is checked', () => {
    const item = sendingItemOf({ ...entry(), leftover: true }, NOW)
    const { labels, text } = receipt(item)
    expect(rowWords(item).short).toBe('Checking your tip')
    expect(labels).toContain('From')
    expect(text).toContain('Checking your tip')
    expect(text).not.toMatch(/not sent|not charged/i)
  })
})
