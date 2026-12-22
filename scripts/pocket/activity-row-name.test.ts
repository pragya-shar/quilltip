// @vitest-environment happy-dom
// The name of a Pocket row's button is all a screen reader says on Tab. A row
// that shows a status says it there too, in the same words, so a tip that
// waits for its reader never sounds like one that arrived.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PocketActivityRow } from '@/components/pocket/PocketActivityRow'
import { fakePayments } from '@/lib/payments/fake'
import type { ActivityItem } from '@/lib/pocket/types'

vi.mock('convex/react', () => ({ useMutation: () => async () => null }))
vi.mock('@/components/payments/supporter.css', () => ({}))

const NOW = 1_800_000_000_000
const tip = (role: 'reader' | 'writer', over: Partial<ActivityItem>) => {
  const v = fakePayments('sent', { now: NOW })
  const list = role === 'reader' ? v.readerActivity : v.writerActivity
  return { ...list.items[0]!, ...over }
}

function drawn(item: ActivityItem) {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    h(PocketActivityRow, { item, now: NOW })
  )
  return {
    name: host.querySelector('.qt-activity__link')!.getAttribute('aria-label'),
    status: host.querySelector('.qt-activity__status')?.textContent ?? null,
  }
}

describe('the name of a Pocket row', () => {
  it.each<[string, Partial<ActivityItem>]>([
    ['Waiting for you', { status: 'sending', waiting: true }],
    ['Checking your tip', { status: 'sending', checking: true }],
    ['Sending', { status: 'sending' }],
    ['On its way', { status: 'sent' }],
    ['On its way, slower than usual', { status: 'sent', lagging: true }],
  ])('a tip you sent, "%s": the status is in the name', (status, over) => {
    expect(drawn(tip('reader', over))).toEqual({
      name: `Wen Hsu, ${status}, minus 10 cents, open receipt`,
      status,
    })
  })

  it('a tip to you that is on its way says so', () => {
    expect(drawn(tip('writer', { status: 'sent' }))).toEqual({
      name: 'A reader, On its way, plus 9.75 cents, open receipt',
      status: 'On its way',
    })
  })

  it('a tip kept through a sign-out says that it waits for you', () => {
    const item = tip('reader', { status: 'sending', waiting: true, kept: true })
    expect(drawn(item)).toEqual({
      name: 'A tip from before you signed out, Waiting for you, minus 10 cents, open receipt',
      status: 'Waiting for you',
    })
  })

  it('a tip that arrived shows no status and says none', () => {
    expect(drawn(tip('reader', { status: 'on-chain' }))).toEqual({
      name: 'Wen Hsu, minus 10 cents, open receipt',
      status: null,
    })
    expect(drawn(tip('writer', { status: 'on-chain' }))).toEqual({
      name: 'A reader, plus 9.75 cents, open receipt',
      status: null,
    })
  })

  it('a tip whose amount has no spoken form still says its status', () => {
    const item = tip('reader', { status: 'sending', waiting: true })
    const amount = { ...item.amount, spoken: undefined, display: 'x' }
    const { name } = drawn({ ...item, amount } as ActivityItem)
    expect(name).toMatch(/^Wen Hsu, Waiting for you, /)
    expect(name).not.toContain('null')
  })
})
