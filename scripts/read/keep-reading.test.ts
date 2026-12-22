// @vitest-environment happy-dom
// Keep reading, the way on from a note that has the tip bar to itself: the
// note goes, the usual bar is back, and focus is on the bar's button.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { KeepReading } from '@/components/read/KeepReading'
import { useHeldChoice, type HoldInput } from '@/components/read/heldChoice'

const tip = (state: 'pending' | 'failed') => ({
  requestId: 'r1',
  articleId: 'a1',
  amountCents: 100,
  state,
  passage: null,
})
const input = (state: 'pending' | 'failed'): HoldInput => ({
  recent: [tip(state)],
  choice: { articleId: 'a1', line: null, amountCents: 100 },
  idle: true,
  session: 'u1|s',
  own: () => false,
})

let answer: (state: 'pending' | 'failed') => void
let leave: () => void
function Bar() {
  const [state, setState] = useState<'pending' | 'failed'>('pending')
  const [stays, setStays] = useState(true)
  answer = setState
  leave = () => setStays(false)
  const hold = useHeldChoice(input(state))
  return createElement(
    'div',
    { className: 'qt-read__dock', 'data-tight': '' },
    createElement(
      'div',
      { 'data-focus-slot': '' },
      createElement('button', { id: 'tip' }, 'Tip')
    ),
    hold.end && stays
      ? createElement(KeepReading, { onPress: hold.endRead })
      : null
  )
}

let root: Root
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  document.body.innerHTML = '<div id="at"></div><a id="link" href="#x">x</a>'
  root = createRoot(document.getElementById('at')!)
  act(() => root.render(createElement(Bar)))
  act(() => answer('failed'))
})
afterEach(() => act(() => root.unmount()))

const button = () =>
  document.querySelector<HTMLButtonElement>('.qt-read__keep-on')
const dock = () => document.querySelector('.qt-read__dock')!

it('a press ends the note, for good, and focus is on the button of the bar', () => {
  expect(button()!.textContent).toBe('Keep reading')
  // A tap in Safari: no focus from the press itself.
  act(() => button()!.click())
  expect(button()).toBeNull()
  expect(dock().hasAttribute('data-tight')).toBe(false)
  expect(document.activeElement).toBe(document.getElementById('tip'))
  // The same answer again says nothing more.
  act(() => answer('failed'))
  expect(button()).toBeNull()
})

it('the note goes by itself: focus that was here goes to the button', () => {
  button()!.focus()
  act(() => leave())
  expect(document.activeElement).toBe(document.getElementById('tip'))
})

it('the note goes by itself while the reader is elsewhere: focus stays', () => {
  const link = document.getElementById('link')!
  link.focus()
  act(() => leave())
  expect(document.activeElement).toBe(link)
})
