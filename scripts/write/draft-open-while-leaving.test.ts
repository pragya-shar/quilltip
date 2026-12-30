// @vitest-environment happy-dom
/**
 * The editor opens its draft once the signed-in state is known. If a
 * navigation is under way by then (Back, a link), the address bar may name
 * the entry the person is going to, so the editor waits for it to end: it
 * opens nothing if its page is gone, and opens the draft if its page is
 * still drawn (the navigation was cancelled, or it arrived here).
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteLeaving, settleLeaving } from '../../shell/address'
import { useDraft } from '../../hooks/write/useDraft'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const open = vi.hoisted(() => vi.fn())

vi.mock('convex/react', () => ({ useConvex: () => ({}) }))
vi.mock('../../lib/drafts/openStore', () => ({
  writeStore: async () => ({}),
  newDraftStore: async () => ({}),
}))
vi.mock('../../lib/drafts/session', () => ({
  DraftSession: { open },
}))

const fakeSession = () => ({
  loading: true,
  serverId: null,
  localId: 'l-0',
  record: { ownerId: null },
  signedInAs: null,
  foreign: false,
  close: vi.fn(async () => {}),
  setAccount: vi.fn(),
  flushDevice: vi.fn(async () => {}),
  pageHidden: vi.fn(() => true),
  retryNow: vi.fn(),
})

type Auth = { loading: boolean; userId: string | null }
function Editor({ auth }: { auth: Auth }) {
  useDraft({ kind: 'new' }, auth)
  return null
}

let root: Root | null = null
const draw = async (auth: Auth) => {
  root ??= createRoot(document.createElement('div'))
  await act(async () => root!.render(h(Editor, { auth })))
}
const settled = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 0))
  })

beforeEach(() => {
  open.mockReset()
  open.mockImplementation(async () => fakeSession())
  window.history.replaceState(null, '', '/write/new')
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  settleLeaving()
})

describe('the editor’s first open', () => {
  it('opens the draft once the signed-in state is known', async () => {
    await draw({ loading: true, userId: null })
    expect(open).not.toHaveBeenCalled()
    await draw({ loading: false, userId: null })
    await settled()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('opens nothing when the person began to leave before that', async () => {
    await draw({ loading: true, userId: null })
    // Back to an earlier draft's entry, before auth answers.
    noteLeaving()
    window.history.replaceState(
      null,
      '',
      '/write/l-0b8a2c4e-5f61-4a7b-9c3d-2e1f0a9b8c7d'
    )
    await draw({ loading: false, userId: null })
    await settled()
    expect(open).not.toHaveBeenCalled()
    // The navigation arrives at the other page: this one is gone.
    await act(async () => root?.unmount())
    root = null
    settleLeaving()
    await settled()
    expect(open).not.toHaveBeenCalled()
  })

  it('opens the draft when the navigation arrives at this page', async () => {
    // Drawn by a Back while the flag of the page left is still set.
    noteLeaving()
    await draw({ loading: false, userId: null })
    await settled()
    expect(open).not.toHaveBeenCalled()
    settleLeaving()
    await settled()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('opens the draft when the navigation ends on this page', async () => {
    await draw({ loading: true, userId: null })
    noteLeaving()
    await draw({ loading: false, userId: null })
    await settled()
    expect(open).not.toHaveBeenCalled()
    settleLeaving({ stayed: true })
    await settled()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('a late wake-up does not cancel an open made meanwhile', async () => {
    const opened = fakeSession()
    // The open is still on its way when the wake-up runs.
    let finish!: () => void
    const done = new Promise<void>((resolve) => (finish = resolve))
    open.mockImplementation(async () => {
      await done
      return opened
    })
    noteLeaving()
    await draw({ loading: false, userId: null })
    // The navigation arrives here, and before its wake-up runs the page
    // opens by another way (the signed-in state answered again).
    settleLeaving()
    await draw({ loading: true, userId: null })
    await draw({ loading: false, userId: null })
    await settled()
    await act(async () => finish())
    await settled()
    expect(open).toHaveBeenCalledTimes(1)
    expect(opened.close).not.toHaveBeenCalled()
  })
})
