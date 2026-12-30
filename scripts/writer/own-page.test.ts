// @vitest-environment happy-dom
// Whose writer's page this is (components/writer/useOwnPage.ts): known from
// the page's own session, with nothing asked. What is for readers (the tip
// bar's place) and what is for the writer never show while it is not known.
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import { EditProfile } from '@/components/writer/EditProfile'
import { OthersOnly } from '@/components/writer/OthersOnly'
import { VisiblePair } from '@/lib/auth/privateView'
import { BalanceSourceContext, type BalanceReading } from '@/shell/balance'

const asked = vi.hoisted(() => vi.fn())
vi.mock('convex/react', async (actual) => ({
  ...(await actual<object>()),
  useQuery: asked,
  useQuery_experimental: asked,
}))

const WRITER = 'w1' as Id<'users'>
let host: HTMLElement
let root: Root
/** Times the readers' part came on the page. */
let came = 0
function Readers() {
  useEffect(() => void came++, [])
  return 'for readers'
}
const draw = (
  auth: BalanceReading['auth'],
  pair: string | null | undefined,
  writer = WRITER
) => {
  const source = () => ({
    auth,
    available: null,
    status: 'unavailable' as const,
  })
  act(() =>
    root.render(
      createElement(
        BalanceSourceContext.Provider,
        { value: source },
        createElement(
          VisiblePair.Provider,
          { value: pair },
          createElement(EditProfile, { userId: writer }),
          createElement(OthersOnly, {
            userId: writer,
            children: createElement(Readers),
          })
        )
      )
    )
  )
  return host.textContent
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  came = 0
  asked.mockClear()
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  expect(asked).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

it('is for readers when nobody is signed in', () => {
  expect(draw('signed-out', null)).toBe('for readers')
})
it('stays for readers, drawn once, from the first look through a sign-in', () => {
  // The bar in this place holds a press: drawn again, it would lose it.
  for (const [auth, pair] of [
    ['loading', null],
    ['signed-out', null],
    ['loading', 'u1|s1'],
    ['signed-in', 'u1|s1'],
    ['signed-in', 'u1|s2'],
  ] as const)
    expect(draw(auth, pair), `${auth} ${pair}`).toBe('for readers')
  expect(came).toBe(1)
})
it('is the writer’s once the sign-in stands, and nobody’s before it', () => {
  expect(draw('loading', 'w1|s1')).toBe('')
  expect(draw('signed-in', 'w1|s1')).toBe('Edit profile')
  expect(came).toBe(0)
})
it('is a reader’s page again for a writer whose session has ended', () => {
  draw('signed-in', 'w1|s1')
  expect(draw('signed-out', 'w1|s1')).toBe('for readers')
})
it('follows another account that signs in, and another writer’s page', () => {
  expect(draw('signed-in', 'u1|s1')).toBe('for readers')
  expect(draw('signed-in', 'w1|s2')).toBe('Edit profile')
  expect(draw('signed-in', 'w1|s2', 'w2' as Id<'users'>)).toBe('for readers')
})
it('shows neither for a session that names nobody', () => {
  expect(draw('signed-in', null)).toBe('')
  expect(draw('signed-in', undefined)).toBe('')
})
