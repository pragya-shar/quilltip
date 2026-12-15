// @vitest-environment happy-dom
// Balance's receipt of a tip sent (components/pocket/sheets/Receipt.tsx):
// the writer's name cannot change the order of the words around it.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { fakePayments } from '@/lib/payments/fake'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

it('isolates the writer’s name in the label of the figure', () => {
  const tip = fakePayments('ready').readerActivity.items[0]!
  const item = {
    ...tip,
    counterparty: { ...tip.counterparty, name: 'ليلى حداد' },
  }
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    h(
      PocketSourceContext.Provider,
      { value: unwiredSource },
      h(Receipt, { props: { item }, close: () => {} })
    )
  )
  const name = [...host.querySelectorAll('.qt-pocket__slip bdi')].find(
    (each) => each.textContent === 'ليلى حداد'
  )
  expect(name?.parentElement!.textContent).toMatch(
    /^to ليلى حداد for (this line|the article)$/
  )
})
