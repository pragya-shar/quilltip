import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { TabTipRow } from '../../components/tab/TabTipRow'
import type { TabTipRow as Row } from '../../lib/tab-ui/types'

vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))
vi.mock('@/components/tab/tab.css', () => ({}))

test('Tab history shows the stored title and amount when there is no article link', () => {
  const tip: Row = {
    receiptId: 'receipt',
    status: 'ACCEPTED',
    amount: '10000000',
    writer: 'writer',
    keyId: 0,
    seq: 1,
    articleTitle: 'Stored title',
    articleSlug: 'stored-slug',
    authorName: 'Writer name',
    authorUsername: null,
    highlight: false,
    acceptedAt: 1,
    settledTxHash: null,
  }
  const render = (row: Row) =>
    renderToStaticMarkup(createElement(TabTipRow, { tip: row }))
  const archived = render(tip)
  expect(archived).toContain('Stored title')
  expect(archived).toContain('XLM')
  expect(archived).not.toContain('<a ')
  expect(render({ ...tip, authorUsername: 'writer' })).toContain(
    'href="/writer/stored-slug"'
  )
})
