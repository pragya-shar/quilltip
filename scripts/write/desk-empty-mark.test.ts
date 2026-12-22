// @vitest-environment happy-dom
/** The desk takes the mark of its first paint away at the right moment
 * (hooks/write/useDeskEmptyMark.ts), also as React runs it in development. */
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useDeskEmptyMark } from '@/hooks/write/useDeskEmptyMark'
import { DESK_EMPTY_ATTR } from '@/lib/drafts/draftsHere'

const html = document.documentElement
const marked = () => html.hasAttribute(DESK_EMPTY_ATTR)

function Desk({ undecided }: { undecided: boolean }) {
  useDeskEmptyMark(undecided)
  return null
}

let root: Root
const draw = (undecided: boolean, strict: boolean) =>
  act(async () => {
    const desk = createElement(Desk, { undecided })
    root.render(strict ? createElement(StrictMode, null, desk) : desk)
  })

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  html.setAttribute(DESK_EMPTY_ATTR, '')
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(async () => root.unmount()))

describe.each([
  ['in production', false],
  ['in development', true],
])('the mark of an empty first paint, %s', (_, strict) => {
  it('stays until the desk knows its drafts', async () => {
    await draw(true, strict)
    expect(marked()).toBe(true)
    await draw(false, strict)
    expect(marked()).toBe(false)
  })

  it('goes when the writer leaves before that', async () => {
    await draw(true, strict)
    await act(async () => root.unmount())
    expect(marked()).toBe(false)
    root = createRoot(document.createElement('div'))
  })
})
