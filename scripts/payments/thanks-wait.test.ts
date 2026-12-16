// @vitest-environment happy-dom
// How long a list of tips waits for its thanks (hooks/payments/useThanksWait).
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useThanksWait } from '@/hooks/payments/useThanksWait'

let root: Root
let ready = false
function Probe(props: { listed: boolean; settled: boolean }) {
  ready = useThanksWait(props.listed, props.settled)
  return null
}
const draw = (listed: boolean, settled: boolean) =>
  act(() => root.render(createElement(Probe, { listed, settled })))
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('waits one second from when the tips are here, and not a moment more', () => {
  draw(false, false)
  pass(5_000)
  expect(ready).toBe(false)
  draw(true, false)
  pass(999)
  expect(ready).toBe(false)
  pass(1)
  expect(ready).toBe(true)
})

it('an answer ends the wait at once, and nothing starts it again', () => {
  draw(true, false)
  pass(200)
  draw(true, true)
  expect(ready).toBe(true)
  pass(0)
  draw(true, false)
  expect(ready).toBe(true)
})
