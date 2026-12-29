// @vitest-environment happy-dom
// A line chosen by a reader who was just told why no tip can be sent: the
// reason stays until the engine has answered for that line, and no tip
// button is drawn in between.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useLineTip } from '@/components/read/lineTip'
import { tipAmount } from '@/lib/payments/money'
import { shellRuntime } from '@/lib/payments/runtime'
import { paymentsStore } from '@/lib/payments/store'
import type { TipController } from '@/lib/payments/types'

const A = 'reader-a|session-1'
const B = 'reader-b|session-9'
const META = { articleTitle: 'An article' } as never
const TARGETS = {
  article: { kind: 'article', articleId: 'a' },
  line: { kind: 'passage', articleId: 'a', passage: { startOffset: 4 } },
  other: { kind: 'article', articleId: 'b' },
} as const
type Name = keyof typeof TARGETS

let root: Root
let drawn: TipController[]
const now = () => drawn.at(-1)!

function Bar({ name }: { name: Name }) {
  const target = TARGETS[name] as never
  const tip = shellRuntime.useTip(target, META, name)
  drawn.push(useLineTip(tip, name, TARGETS[name].articleId))
  return null
}
const show = (name: Name) =>
  act(() => root.render(createElement(Bar, { name })))
/** The engine's controller for a target. */
const engine = (name: Name, over: Partial<TipController>) =>
  act(() =>
    paymentsStore.set({
      tips: {
        ...paymentsStore.get().tips,
        [name]: {
          target: TARGETS[name] as never,
          state: { phase: 'idle' },
          amount: null,
          blocked: null,
          amounts: [],
          setAmount: () => {},
          tip: async () => {},
          reset: () => {},
          ready: true,
          warming: false,
          queued: false,
          missed: false,
          unavailable: null,
          signedOut: null,
          ...over,
        },
      },
    })
  )
const signIn = (session: string) =>
  act(() => {
    paymentsStore.setAuth('signed-in')
    paymentsStore.setSession(session)
    paymentsStore.set({ owner: session, shells: 1, engine: 'ready' })
  })

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  drawn = []
  root = createRoot(document.createElement('div'))
  signIn(A)
})
afterEach(() => {
  act(() => root.unmount())
  act(() => {
    paymentsStore.setAuth('signed-out')
    paymentsStore.setSession(null)
    paymentsStore.set({ shells: 0 })
  })
})

describe('the tip of a line just chosen', () => {
  it.each([
    ['this phone has no key', { unavailable: 'device' }],
    ['there is no balance', { unavailable: 'no-balance' }],
    ['the balance is too small', { blocked: 'balance' }],
    ['it is the reader’s own article', { unavailable: 'own-article' }],
  ] as const)('%s: never drawn as a tip in between', (_, reason) => {
    show('article')
    engine('article', reason)
    drawn = []
    show('line')
    for (const tip of drawn) expect(tip).toMatchObject(reason)
    expect(drawn.length).toBeGreaterThan(0)
    // It cannot send yet, and the engine's own answer takes its place.
    expect(now().ready).toBe(false)
    engine('line', { amount: tipAmount(100) })
    expect(now()).toBe(paymentsStore.get().tips.line)
  })

  it('a reader who can tip: the stand-in as it is', () => {
    show('article')
    engine('article', { amount: tipAmount(200) })
    show('line')
    expect(now()).toMatchObject({
      ready: false,
      unavailable: null,
      blocked: null,
      amount: tipAmount(100),
    })
  })

  it.each([
    ['a price', { signedOut: true, amount: tipAmount(100), amounts: [] }],
    ['no price', null],
  ] as const)(
    'signed out, the engine said %s: said for the next line too, at once',
    (_, signedOut) => {
      act(() => {
        paymentsStore.setAuth('signed-out')
        paymentsStore.setSession(null)
      })
      show('article')
      engine('article', {
        unavailable: 'signed-out',
        signedOut: signedOut as never,
      })
      drawn = []
      show('line')
      expect(drawn.length).toBeGreaterThan(0)
      for (const tip of drawn)
        expect(tip).toMatchObject({
          ready: true,
          unavailable: 'signed-out',
          signedOut,
        })
      // Another article has its own first paint: nothing is carried there.
      show('other')
      expect(now()).toMatchObject({ ready: false, signedOut: null })
    }
  )

  it('nothing is carried to another article or another reader', () => {
    show('article')
    engine('article', { unavailable: 'device' })
    show('other')
    expect(now().unavailable).toBeNull()
    show('article')
    engine('article', { unavailable: 'device' })
    signIn(B)
    show('line')
    expect(now().unavailable).toBeNull()
  })

  it('the engine’s own “not ready yet” is never covered', () => {
    show('article')
    engine('article', { unavailable: 'device' })
    engine('article', { ready: false, unavailable: null })
    expect(now()).toBe(paymentsStore.get().tips.article)
  })

  it('is one object while nothing changes', () => {
    show('article')
    engine('article', { unavailable: 'device' })
    show('line')
    const held = now()
    show('line')
    expect(now()).toBe(held)
  })
})
