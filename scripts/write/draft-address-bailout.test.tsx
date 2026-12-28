// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProvider } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DraftSession } from '@/lib/drafts/session'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const hoisted = vi.hoisted(() => ({
  store: null as Awaited<ReturnType<typeof freshStore>>['store'] | null,
  storage: null as MemoryStorage | null,
  account: null as FakeAccount | null,
}))

vi.mock('@/lib/drafts/openStore', () => ({
  newDraftStore: async () => hoisted.store!,
  writeStore: async () => hoisted.store!,
}))

vi.mock('@/lib/drafts/deviceStore', async (original) => ({
  ...(await original<typeof import('@/lib/drafts/deviceStore')>()),
  safeLocalStorage: () => hoisted.storage!,
}))

vi.mock('@/lib/drafts/maintenance', () => ({
  holdOpen: () => () => {},
}))

vi.mock('@/hooks/write/accountPort', () => ({
  makeAccountPort: () => hoisted.account!,
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  window.history.replaceState(null, '', '/write/new')
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount()
    })
    root = null
  }
  container?.remove()
  container = null
  vi.restoreAllMocks()
})

describe('useDraft address rename across bailed-out renders', () => {
  it('moves the address to /write/<articleId> when addToAccount confirms while an async device write is in flight', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const account = new FakeAccount('u1')

    // Reproduces the exact interleaving in DraftSession.addToAccount():
    // 1. `flushDevice()` writes rev 2 and fires `onChange()` -> `setVersion`
    //    commits (leaving `alternate.lanes !== 0`).
    // 2. `addToAccount()` fires `this.onChange()` again with the same screenKey
    //    (no `setVersion`), then starts `this.push()`.
    // 3. `write:saveDraft` answers quickly and `confirmed()` mutates
    //    `this.record.serverId = id` before awaiting `store.update()`.
    // 4. Any no-op state update queued in step 2 (such as an unguarded
    //    `setSaveStalled(false)`) runs a bailed-out render while `store.update()`
    //    is pending.
    // 5. `store.update()` finishes and `confirmed()` fires `this.onChange()`
    //    (`setVersion` advances).
    const origUpdate = store.update.bind(store)
    let holdConfirm = false
    let releaseConfirm: (() => void) | null = null
    let enteredConfirm: (() => void) | null = null
    const confirmWaiting = new Promise<void>((r) => {
      enteredConfirm = r
    })
    store.update = async (id, fn) => {
      if (holdConfirm) {
        holdConfirm = false
        enteredConfirm?.()
        await new Promise<void>((r) => {
          releaseConfirm = r
        })
      }
      return origUpdate(id, fn)
    }

    hoisted.store = store
    hoisted.storage = storage
    hoisted.account = account

    const { useDraft } = await import('@/hooks/write/useDraft')
    const fakeClient = {} as never

    let liveSession: DraftSession | null = null
    let renderCount = 0
    function Editor({ userId }: { userId: string | null }) {
      renderCount += 1
      const handle = useDraft({ kind: 'new' }, { loading: false, userId })
      liveSession = handle.session
      return null
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: fakeClient },
          createElement(Editor, { userId: null })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull())
    expect(window.location.pathname).toMatch(/^\/write\/l-/)

    await act(async () => {
      liveSession!.change({
        title: 'The shelf',
        doc: doc('Written signed out.'),
      })
      await liveSession!.flushDevice()
    })

    // Sign in before addToAccount (both Publish-sheet resume and plain add).
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: fakeClient },
          createElement(Editor, { userId: 'u1' })
        )
      )
    })

    // Intercept `flushDevice` so we commit its `onChange()` (`setVersion`)
    // before `addToAccount()` continues to its second `this.onChange()` + `push()`.
    const origFlush = liveSession!.flushDevice.bind(liveSession!)
    let holdAfterFlush = true
    let releaseAfterFlush: (() => void) | null = null
    let flushReturned: (() => void) | null = null
    const flushDone = new Promise<void>((r) => {
      flushReturned = r
    })
    liveSession!.flushDevice = async () => {
      await origFlush()
      if (holdAfterFlush) {
        holdAfterFlush = false
        flushReturned?.()
        await new Promise<void>((r) => {
          releaseAfterFlush = r
        })
      }
    }

    const origSave = account.save.bind(account)
    account.save = async (input) => {
      const res = await origSave(input)
      holdConfirm = true
      return res
    }

    let adding!: Promise<void>
    await act(async () => {
      adding = liveSession!.addToAccount()
      await flushDone
    })

    // `flushDevice()` committed `setVersion` (so `alternate.lanes !== 0`).
    // Release `addToAccount()` so its second `onChange()` + `push()` run up
    // to `store.update()` inside `confirmed()`.
    const rendersBeforeSecondOnChange = renderCount
    await act(async () => {
      releaseAfterFlush?.()
      await confirmWaiting
    })

    // Resolve `store.update()` so `confirmed()` calls `this.onChange()` (`bump`).
    await act(async () => {
      releaseConfirm?.()
      await adding
    })

    const serverId = liveSession!.serverId
    expect(serverId).toBeTruthy()
    expect(window.location.pathname).toBe(`/write/${serverId}`)
    // Guarding `setSaveStalled(false)` also prevents the spurious bailed-out render.
    expect(renderCount).toBe(rendersBeforeSecondOnChange + 1)
  })

  it('moves the address even when an unrelated bailed-out render reads the new serverId before bump increments version', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const account = new FakeAccount('u1')

    const origUpdate = store.update.bind(store)
    let holdConfirm = false
    let releaseConfirm: (() => void) | null = null
    let enteredConfirm: (() => void) | null = null
    const confirmWaiting = new Promise<void>((r) => {
      enteredConfirm = r
    })
    store.update = async (id, fn) => {
      if (holdConfirm) {
        holdConfirm = false
        enteredConfirm?.()
        await new Promise<void>((r) => {
          releaseConfirm = r
        })
      }
      return origUpdate(id, fn)
    }

    hoisted.store = store
    hoisted.storage = storage
    hoisted.account = account

    const { useDraft } = await import('@/hooks/write/useDraft')
    const fakeClient = {} as never

    let liveSession: DraftSession | null = null
    let setNoop!: (v: boolean) => void
    let renderCount = 0
    function Editor({ userId }: { userId: string | null }) {
      renderCount += 1
      const [, setFlag] = useState(false)
      setNoop = setFlag
      const handle = useDraft({ kind: 'new' }, { loading: false, userId })
      liveSession = handle.session
      return null
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: fakeClient },
          createElement(Editor, { userId: 'u1' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull())

    await act(async () => {
      liveSession!.change({ title: 'Plain add', doc: doc('Body text.') })
      await liveSession!.flushDevice()
    })

    const origSave = account.save.bind(account)
    let releaseSave!: () => void
    let enteredSave!: () => void
    const saveStarted = new Promise<void>((r) => {
      enteredSave = r
    })
    account.save = async (input) => {
      enteredSave()
      await new Promise<void>((r) => {
        releaseSave = r
      })
      const res = await origSave(input)
      holdConfirm = true
      return res
    }

    let saving!: Promise<void>
    await act(async () => {
      saving = liveSession!.saveNow()
      await saveStarted
    })

    // While `account.save` is in flight (serverId is still null), commit one
    // real state update (`false -> true`) so `alternate.lanes` is non-zero.
    await act(async () => {
      setNoop(true)
    })

    // Let `account.save` resolve so `confirmed()` sets `serverId` and pauses
    // at `store.update()` BEFORE `bump()` runs.
    await act(async () => {
      releaseSave()
      await confirmWaiting
    })

    // Now `session.serverId` is ALREADY mutated in place, while `version` has
    // NOT bumped yet. Trigger a bailed-out render (`didReceiveUpdate === false`)!
    const beforeBailout = renderCount
    await act(async () => {
      setNoop(true)
    })
    expect(renderCount).toBeGreaterThan(beforeBailout)

    // Now resolve `store.update()` so `confirmed()` calls `onChange()` -> `bump()`.
    await act(async () => {
      releaseConfirm?.()
      await saving
    })

    const serverId = liveSession!.serverId
    expect(serverId).toBeTruthy()
    expect(window.location.pathname).toBe(`/write/${serverId}`)
  })
})
