// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paymentsStore } from '@/lib/payments/store'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import FirstTipHandoff from '@/components/read/FirstTipHandoff'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/**
 * The tip bar's hand-off: it sends the store's ready tip once through the
 * bar's controller, for exactly the line and amount pressed, only from the
 * account's own user, and settles on Sent or a confirmed refusal only.
 */

const lineOne = { text: 'Line one.', startOffset: 0, endOffset: 9 }
const lineTwo = { text: 'Line two.', startOffset: 20, endOffset: 29 }
const amount = { cents: 100, display: '$1.00', short: '$1' }
const ready = {
  phase: 'ready' as const,
  // Pressed just now, whenever a case hands it over.
  get pressedAt() {
    return Date.now()
  },
  priceUsd: 0.12,
  id: 'first-tip-1',
  articleId: 'a1',
  passage: lineOne,
  amount,
  detail: 'Opening your account',
  account: 'user-new',
}

let root: Root | null = null
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  })

/** The bar's session: signed in as `user`. */
function signedInAs(user: string) {
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession(`${user}|s1`)
}

function mount(over: Partial<Parameters<typeof FirstTipHandoff>[0]> = {}) {
  const props = {
    article: { id: 'a1' } as never,
    onState: vi.fn(),
    ready: true,
    passage: lineOne as never,
    lineOf: (): never => undefined as never,
    tip: {
      target: {
        kind: 'passage',
        articleId: 'a1',
        passage: lineOne,
      } as never,
      amount: amount as never,
      setAmount: vi.fn(),
    },
    sendable: true,
    off: false,
    priceStopped: false,
    send: vi.fn(),
    onHanded: vi.fn(),
    phase: 'idle',
    checking: false,
    onSaid: vi.fn(),
    ...over,
  }
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  const render = (next: Partial<typeof props> = {}) =>
    act(async () => root!.render(h(FirstTipHandoff, { ...props, ...next })))
  return { props, render }
}

beforeEach(() => {
  firstTipWriter.set({ phase: 'idle' })
  signedInAs('user-new')
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  firstTipWriter.set({ phase: 'idle' })
  paymentsStore.setSession(null)
  vi.restoreAllMocks()
})

describe('the hand-off', () => {
  it('sends the ready tip once, for its own line', async () => {
    const m = mount()
    await m.render()
    await act(async () => firstTipWriter.set(ready))
    await settle()
    await m.render()
    await settle()
    expect({
      sends: (m.props.send as ReturnType<typeof vi.fn>).mock.calls.length,
      line: (
        (m.props.send as ReturnType<typeof vi.fn>).mock
          .calls[0]?.[0] as typeof lineOne
      )?.text,
      store: firstTip.get().phase,
    }).toEqual({ sends: 1, line: 'Line one.', store: 'handed' })
  })

  it('sends with the price and the time of its press, and never without a price', async () => {
    const pressed = Date.now() - 5_000
    const m = mount()
    await m.render()
    await act(async () => firstTipWriter.set({ ...ready, pressedAt: pressed }))
    await settle()
    await m.render()
    await settle()
    const [, sent] = (m.props.send as ReturnType<typeof vi.fn>).mock.calls[0]!
    firstTipWriter.set({ phase: 'idle' })
    const unpriced = { ...ready, id: 'first-tip-2' } as Record<string, unknown>
    delete unpriced.priceUsd
    await act(async () => firstTipWriter.set(unpriced as never))
    await settle()
    await m.render()
    await settle()
    expect({
      sent,
      sends: (m.props.send as ReturnType<typeof vi.fn>).mock.calls.length,
      store: firstTip.get(),
    }).toEqual({
      // Its time on the page's clock, where nobody noted it: not known.
      sent: {
        ...{ pressPriceUsd: 0.12, at: pressed, steady: null },
        ...{ seenRevision: null, waited: true },
      },
      sends: 1,
      store: expect.objectContaining({
        ...{ phase: 'refused', notSent: true, unconfirmed: true },
      }),
    })
  })

  it.each([
    ['of the first-tip sheet, which knows no number', undefined, null],
    ['of the bar’s own button, with the number of its beginning', 'a', 'a'],
  ])(
    'a press %s: sent with both its clocks, as one that waited',
    async (_, seenRevision, sent) => {
      const m = mount()
      await m.render()
      const down = { at: Date.now() - 3_000, steady: 41.5 }
      const { pressedAt: __, ...rest } = ready
      const state = { ...rest, pressedAt: down.at, steady: down.steady }
      await act(async () =>
        firstTipWriter.set({
          ...state,
          ...(seenRevision ? { seenRevision } : {}),
        })
      )
      await settle()
      await m.render()
      await settle()
      const calls = (m.props.send as ReturnType<typeof vi.fn>).mock.calls
      expect(calls.map(([, options]) => options)).toEqual([
        {
          ...{ pressPriceUsd: 0.12, ...down },
          ...{ seenRevision: sent, waited: true },
        },
      ])
    }
  )

  it('tipping off on the bar: a taken tip is left to its send, whoever asks', async () => {
    const m = mount()
    await m.render()
    await act(async () => firstTipWriter.set(ready))
    await settle()
    await m.render()
    await settle()
    const taken = firstTip.get().phase
    // The bar asks with tipping off; the store is asked directly, too.
    await m.render({ off: true })
    await settle()
    firstTip.endedOff(ready.id)
    expect({ taken, after: firstTip.get().phase }).toEqual({
      taken: 'handed',
      after: 'handed',
    })
  })

  it('tipping off on the bar before the tip is taken: it ends unsent, never sent', async () => {
    const m = mount({ off: true })
    await m.render()
    await act(async () => firstTipWriter.set(ready))
    await settle()
    expect(m.props.send).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it('another line shown: not sent, and the store says so for the bar', async () => {
    const m = mount({ passage: lineTwo as never })
    await m.render()
    await act(async () => firstTipWriter.set(ready))
    await settle()
    expect(m.props.send).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it("another user's session in this bar: not sent from it", async () => {
    signedInAs('someone-else')
    const m = mount()
    await m.render()
    await act(async () => firstTipWriter.set(ready))
    await settle()
    expect(m.props.send).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it('a ready tip that names no user: not sent from this bar', async () => {
    const m = mount()
    await m.render()
    await act(async () => firstTipWriter.set({ ...ready, account: null }))
    await settle()
    expect(m.props.send).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it('a failure still being checked keeps the hold; a confirmed one settles it', async () => {
    const m = mount()
    await m.render()
    await act(async () => firstTipWriter.set(ready))
    await settle()
    expect(firstTip.get().phase).toBe('handed')
    await m.render({ phase: 'failed', checking: true })
    await settle()
    expect(firstTip.get().phase).toBe('handed')
    await m.render({ phase: 'failed', checking: false })
    await settle()
    expect(firstTip.get().phase).toBe('idle')
  })

  it.each(['sending', 'offline'])(
    'its button free again after "%s", with nothing sent: over at once',
    async (phase) => {
      const m = mount()
      await m.render()
      await act(async () => firstTipWriter.set(ready))
      await settle()
      // Not yet begun: the moment between the hand-over and the send.
      await m.render({ checking: true })
      await m.render({ checking: false })
      expect(firstTip.get().phase).toBe('handed')
      await m.render({ phase })
      await settle()
      expect(firstTip.get().phase).toBe('handed')
      await m.render({ phase: 'idle' })
      await settle()
      expect(firstTip.get().phase).toBe('idle')
      expect(m.props.send).toHaveBeenCalledTimes(1)
      expect(m.props.onSaid).not.toHaveBeenCalled()
    }
  )
})

describe('an earlier first tip that was not sent', () => {
  const ended = {
    phase: 'refused' as const,
    id: 'first-tip-1',
    articleId: 'a1',
    notSent: true as const,
    about: { amount: '$1', writer: 'Mara Quinn', title: 'Hold Luggage' },
  }

  it('is over once this reader sends a tip: no bar says it again', async () => {
    firstTipWriter.set(ended)
    const m = mount()
    await m.render()
    await settle()
    expect(firstTip.get()).toMatchObject({ phase: 'refused' })
    await m.render({ phase: 'sending' })
    expect(firstTip.get()).toMatchObject({ phase: 'refused' })
    await m.render({ phase: 'sent' })
    await settle()
    expect(firstTip.get()).toEqual({ phase: 'idle' })
    expect(document.documentElement.hasAttribute('data-first-tip-end')).toBe(
      false
    )
  })

  it("another reader's end is not theirs to close", async () => {
    firstTipWriter.set(ended)
    // Signed in as someone else since the end was written.
    vi.spyOn(firstTip, 'endIsForReader').mockReturnValue(false)
    const m = mount()
    await m.render({ phase: 'sent' })
    await settle()
    expect(firstTip.get()).toMatchObject({ phase: 'refused' })
  })
})
