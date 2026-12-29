// @vitest-environment happy-dom
// A chosen line's Keep and Share (components/read/LineActs.tsx), drawn
// alone: a keep resumed after sign-in is carried out once, on its own line
// only, also when React runs effects twice (strict mode) or draws the part
// again before the island's update lands; on another line it waits; on its
// line it shows as saving; and a signed-out Keep only signs in.
import { StrictMode, act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mutations = vi.hoisted(() => ({
  keep: vi.fn(async () => 'h1'),
  remove: vi.fn(async () => true),
}))
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => mutations,
}))
vi.mock('@/hooks/auth/useBoundAccount', () => ({
  useBoundAccount: () => 'u1',
}))

import { LineActs, type LineKeep } from '@/components/read/LineActs'
import type { ChosenLine } from '@/components/read/LineEngine'

const ARTICLE = { id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345' } as never
const LINE = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  anchor: null,
} as unknown as ChosenLine

let root: Root
let host: HTMLElement
const draw = (
  keep: LineKeep,
  signIn: (() => void) | null = null,
  line: ChosenLine = LINE
) =>
  act(async () =>
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(LineActs, {
          article: ARTICLE,
          line,
          share: false,
          keep,
          signIn,
        })
      )
    )
  )
const state = (over: Partial<LineKeep> = {}): LineKeep => ({
  kept: [],
  setKept: vi.fn(),
  pending: false,
  setPending: vi.fn(),
  resumed: null,
  setResumed: vi.fn(),
  ...over,
})

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  mutations.keep.mockClear()
  mutations.remove.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("a chosen line's Keep, drawn alone", () => {
  it('carries out a keep resumed after sign-in once, under strict mode and through a redraw', async () => {
    const keep = state({ resumed: { line: LINE, forAccount: 'u1' } })
    await draw(keep)
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(
      'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
      LINE,
      { forAccount: 'u1', quietOnWrongAccount: true }
    )
    expect(keep.setResumed).toHaveBeenCalledWith(null)
    // Drawn again with the same waiting line, before the island's update
    // lands: not again.
    await draw({ ...keep })
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(keep.setKept).toHaveBeenCalledTimes(1)
  })

  it('a keep resumed for its line shows Saving from the first draw, before the island says so', async () => {
    mutations.keep.mockImplementation(() => new Promise(() => {}))
    // The island has not set pending, and its waiting keep is not cleared
    // yet: the line's Keep is busy all the same.
    await draw(state({ resumed: { line: LINE, forAccount: 'u1' } }))
    const keep = host.querySelector('.qt-keep')!
    expect(keep.getAttribute('aria-busy')).toBe('true')
    expect(keep.getAttribute('aria-disabled')).toBe('true')
  })

  it('a keep resumed for another line waits: this line is not kept, and the keep is not dropped', async () => {
    const other = { ...LINE, text: 'Another line.', startOffset: 40 }
    const keep = state({
      resumed: { line: other as ChosenLine, forAccount: 'u1' },
    })
    await draw(keep)
    expect(mutations.keep).not.toHaveBeenCalled()
    expect(keep.setResumed).not.toHaveBeenCalled()
    expect(keep.setPending).not.toHaveBeenCalled()
    expect(host.querySelector('.qt-keep')!.getAttribute('aria-busy')).toBeNull()
    // Drawn for its own line: carried out there, once.
    await draw(keep, null, other as ChosenLine)
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(
      'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
      other,
      { forAccount: 'u1', quietOnWrongAccount: true }
    )
    expect(keep.setResumed).toHaveBeenCalledWith(null)
  })

  it('signed out, Keep signs in and keeps nothing', async () => {
    const signIn = vi.fn()
    const keep = state()
    await draw(keep, signIn)
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.qt-keep')!.click()
    )
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(mutations.keep).not.toHaveBeenCalled()
    expect(keep.setPending).not.toHaveBeenCalled()
  })
})
