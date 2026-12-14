// @vitest-environment happy-dom
// "Tomás thanked you." for a screen reader (components/payments/ThanksNews):
// only what arrives while the tips are on screen, and for one account.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThanksNews } from '@/components/payments/ThanksNews'
import { paymentsStore } from '@/lib/payments/store'

type Props = Parameters<typeof ThanksNews>[0]
let host: HTMLElement
let root: Root
const draw = (props: Props) =>
  act(() => root.render(createElement(ThanksNews, props)))
const tips = (by: Record<string, string | null>) =>
  Object.entries(by).map(([id, by]) => ({ id, by }))
const region = () => host.querySelector('[role="status"]')!

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  paymentsStore.set({ auth: 'signed-in', session: 'reader1|s1' })
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

it('is there and empty before the tips are, and says nothing they came with', () => {
  draw({ tips: [], ready: false })
  expect(region().textContent).toBe('')
  draw({ tips: tips({ a: 'Tomás', b: null }) })
  expect(region().textContent).toBe('')
})

it('says each thanks that comes later, a second by the same writer too', () => {
  draw({ tips: tips({ a: null, b: null }) })
  const said = region()
  draw({ tips: tips({ a: 'Tomás', b: null }) })
  expect(region()).toBe(said)
  expect(said.textContent).toBe('Tomás thanked you.')
  expect(said.querySelector('bdi')!.textContent).toBe('Tomás')
  const words = said.firstChild
  draw({ tips: tips({ a: 'Tomás', b: 'Tomás' }) })
  expect(said.textContent).toBe('Tomás thanked you.')
  expect(said.firstChild).not.toBe(words)
})

it('a further page of tips brings its thanks without a word', () => {
  draw({ tips: tips({ a: null }) })
  draw({ tips: tips({ a: null, b: null }), settled: false })
  draw({ tips: tips({ a: null, b: 'Noor' }) })
  expect(region().textContent).toBe('')
})

it('says nothing of one account to another', () => {
  draw({ tips: tips({ a: null }) })
  draw({ tips: tips({ a: 'Tomás' }) })
  act(() => paymentsStore.set({ session: 'reader2|s1' }))
  expect(region().textContent).toBe('')
})
