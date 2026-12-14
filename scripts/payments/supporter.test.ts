// @vitest-environment happy-dom
// The reader's supporter number: its words, which tips count, and that it is
// asked once and never shows a problem.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSupporterNumber } from '@/hooks/payments/useSupporterNumber'
import { paymentsStore } from '@/lib/payments/store'
import { supporterWords, SUPPORTERS_COUNTED } from '@/lib/payments/supporter'
import { SUPPORTER_SCAN_LIMIT } from '@/convex/supporters'
import { tipCounts } from '@/lib/payments/tipCounts'

const query = vi.fn()
let client: { query: typeof query } | undefined = { query }
vi.mock('convex/react', () => ({ useConvex: () => client }))

describe('the words', () => {
  it('names the place, and the first reader as the first', () => {
    expect(supporterWords(12)).toBe('You’re supporter 12 of this article.')
    expect(supporterWords(2)).toBe('You’re supporter 2 of this article.')
    expect(supporterWords(1)).toBe(
      'You’re the first supporter of this article.'
    )
    expect(supporterWords(1999)).toBe('You’re supporter 1,999 of this article.')
  })
  it('knows the highest number the server gives', () => {
    expect(SUPPORTERS_COUNTED).toBe(SUPPORTER_SCAN_LIMIT)
    expect(supporterWords(SUPPORTERS_COUNTED)).toBe(
      'You’re supporter 2,000 of this article.'
    )
  })
  it('says nothing for no number, or one that is not a place', () => {
    for (const number of [null, 0, -1, 1.5, NaN, Infinity])
      expect(supporterWords(number)).toBeNull()
  })
})

describe('which tips count', () => {
  const tip = (status: Parameters<typeof tipCounts>[0]['status'], paid = 0) =>
    tipCounts({ status, paid: { cents: paid } })
  it('an accepted tip counts, paid out or not yet', () => {
    expect(tip('sent')).toBe(true)
    expect(tip('on-chain', 100)).toBe(true)
  })
  it('a tip not paid in full counts only for a part that was paid', () => {
    expect(tip('not-paid', 40)).toBe(true)
    expect(tip('not-paid', 0)).toBe(false)
  })
  it('a tip still being sent does not count', () => {
    expect(tip('sending')).toBe(false)
  })
})

describe('the read', () => {
  let root: Root
  let shown: number | null = null
  function Probe({ requestId }: { requestId: string | null }) {
    shown = useSupporterNumber(requestId)
    return null
  }
  const render = (requestId: string | null) =>
    act(async () => root.render(createElement(Probe, { requestId })))

  const signIn = (user: string) =>
    paymentsStore.set({ auth: 'signed-in', session: `${user}|s1` })
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    query.mockReset()
    client = { query }
    signIn('reader1')
    shown = null
    root = createRoot(document.createElement('div'))
  })
  afterEach(() => act(() => root.unmount()))

  it('asks once for the tip, however often the receipt renders', async () => {
    query.mockResolvedValue({ number: 12 })
    await render('request-1')
    await render('request-1')
    expect(shown).toBe(12)
    expect(query).toHaveBeenCalledTimes(1)
    const [ref, args] = query.mock.calls[0]!
    expect(getFunctionName(ref)).toBe('supporters:mine')
    expect(args).toEqual({ requestId: 'request-1' })
  })

  it('shows nothing for no number, a refusal, or a client that throws', async () => {
    query.mockResolvedValue(null)
    await render('request-1')
    expect(shown).toBeNull()
    query.mockRejectedValue(new Error('refused'))
    await render('request-2')
    expect(shown).toBeNull()
    query.mockImplementation(() => {
      throw new Error('closed')
    })
    await render('request-3')
    expect(shown).toBeNull()
    expect(query).toHaveBeenCalledTimes(3)
  })

  it('never shows one tip’s number on another', async () => {
    let answerFirst = (_: { number: number }) => {}
    query
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce({ number: 3 })
    await render('request-1')
    await render('request-2')
    await act(async () => answerFirst({ number: 12 }))
    expect(shown).toBe(3)
    query.mockReturnValueOnce(new Promise(() => {}))
    await render('request-3')
    expect(shown).toBeNull()
  })

  it('a number is the account’s that asked: gone at a sign-out, asked anew for another', async () => {
    query.mockResolvedValue({ number: 12 })
    await render('request-1')
    expect(shown).toBe(12)
    await act(async () =>
      paymentsStore.set({ auth: 'signed-out', session: null })
    )
    expect(shown).toBeNull()
    expect(query).toHaveBeenCalledTimes(1)
    query.mockResolvedValue(null)
    await act(async () => signIn('reader2'))
    expect(shown).toBeNull()
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('asks nothing without a request id or a client', async () => {
    await render(null)
    client = undefined
    await render('request-1')
    expect(shown).toBeNull()
    expect(query).not.toHaveBeenCalled()
  })
})
