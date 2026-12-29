// @vitest-environment happy-dom
/**
 * R75 editor cover during sign-in re-check (A's 5 rulings + D's 8 points):
 * 1. Keeps the editor mounted (`visibility: hidden` + `inert`), preserving
 *    caret/Undo/scroll/menus, while hiding title, body, Read it, notices,
 *    toolbar, and top-bar status + Read it / Publish buttons (Close stays).
 * 2. Shows a blank cover immediately and the `role="status"` notice after ~1 s
 *    with exact stored vs unstored copy (no extra button, no `notSavedText()`).
 * 3. Restores focus on desktop `(pointer: fine)` and never calls `.focus()` by
 *    code on a touch phone `(pointer: coarse)`.
 * 4. Pauses autosave, image upload, claim, and new publish while covered;
 *    finishing keystrokes/IME go to the device only; confirming sends one save
 *    with the newest words.
 * 5. Unmounts the editor and closes PublishSheet with zero uncovered frame if
 *    the check settles signed out or on another account.
 * 6. Keeps native `<dialog>` sheets (`LinkSheet`, `PublishSheet`) mounted and
 *    covered inside; holds unsent Publish until confirmed (or `not-saved` after
 *    `PUBLISH_WAIT_MS`) and delivers already-dispatched Publish results +
 *    `session.forget()` after the cover lifts.
 * 7. Never covers a valid offline session, a normal token renewal, or an
 *    unowned signed-out draft.
 */
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProvider } from 'convex/react'
import type { JSONContent } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newLocalId, type DraftRecord } from '@/lib/drafts/record'
import { emergencyCopies } from '@/lib/drafts/deviceStore'
import { DraftSession } from '@/lib/drafts/session'
import { PUBLISH_WAIT_MS } from '@/lib/drafts/publishWhenSaved'
import {
  CHECK_COVER_STORED,
  CHECK_COVER_TITLE,
  CHECK_COVER_UNSTORED,
  CHECK_NOTICE_DELAY_MS,
} from '@/components/write/editor/EditorCover'
import { LinkSheet } from '@/components/write/editor/LinkSheet'
import { sheetStack } from '@/shell/sheetStack'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const hoisted = vi.hoisted(() => ({
  store: null as Awaited<ReturnType<typeof freshStore>>['store'] | null,
  storage: null as MemoryStorage | null,
  account: null as FakeAccount | null,
  auth: {
    loading: false,
    userId: 'user-b' as string | null,
    user: { _id: 'user-b', name: 'Writer B', username: 'writerb' } as {
      _id: string
      name?: string
      username?: string
    } | null,
  },
  onBodyChange: null as ((next: JSONContent) => void) | null,
  onImageFile: null as ((file: File) => void) | null,
  uploadSpy: vi.fn(),
  surfaceMounts: 0,
  surfaceUnmounts: 0,
  finePointer: true,
  publishMutation: vi.fn(),
  updateProfileMutation: vi.fn(),
  keepFirstMutation: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    back: vi.fn(),
    replace: vi.fn(),
  }),
}))

vi.mock('convex/react', async (original) => ({
  ...(await original<typeof import('convex/react')>()),
  useMutation: (fn: unknown) => {
    const name = (fn as Record<symbol, string>)[Symbol.for('functionName')]
    if (name === 'write:publish') return hoisted.publishMutation
    if (name === 'users:updateProfile') return hoisted.updateProfileMutation
    if (name === 'handles:keepFirstProfile') return hoisted.keepFirstMutation
    return vi.fn()
  },
}))

vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: vi.fn(), signOut: vi.fn() }),
  useAuthToken: () => null,
}))

vi.mock('@/hooks/write/useWriterAuth', () => ({
  useWriterAuth: () => hoisted.auth,
}))

vi.mock('@/hooks/auth/useBoundAccount', () => ({
  useBoundAccount: () => hoisted.auth.userId,
}))

vi.mock('@/hooks/write/useSessionQuery', () => ({
  useSessionQuery: (fn: unknown) => {
    if (hoisted.auth.loading) return undefined
    if (!hoisted.auth.userId) return null
    const name = (fn as Record<symbol, string>)[Symbol.for('functionName')]
    if (name === 'users:getCurrentUser') return hoisted.auth.user
    if (name === 'walletLink:getMyWalletLink') return { state: 'verified' }
    return null
  },
}))

vi.mock('@/lib/convex/useSteadyQuery', () => ({
  useSteadyQuery: () => null,
}))

vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: false }),
}))

vi.mock('@/hooks/write/passkeyTips', () => ({
  useMyPasskeyAccount: () => ({ stage: 'none' }),
  useWriterPasskeyAvailability: () => ({ turnOnTips: false }),
  usePasskeyTipsClosed: () => false,
}))

vi.mock('@/hooks/auth/useResumedIntent', () => ({
  useResumedIntentWithOrigin: () => null,
}))

vi.mock('@/hooks/write/useBodyImageUpload', () => ({
  useBodyImageUpload: () => ({
    state: { kind: 'idle' },
    upload: hoisted.uploadSpy,
    refuse: vi.fn(),
    stop: vi.fn(),
    dismiss: vi.fn(),
  }),
}))

vi.mock('@/hooks/write/useCaretPlace', () => ({
  useCaretPlace: () => {},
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

vi.mock('@/hooks/write/accountPort', async (original) => ({
  ...(await original<typeof import('@/hooks/write/accountPort')>()),
  makeAccountPort: () => hoisted.account!,
}))

vi.mock('@/components/write/editor/AccountRowWatch', () => ({
  AccountRowWatch: () => null,
}))

vi.mock('@/components/write/editor/WritingSurface', () => ({
  WritingSurface: ({
    initial,
    onChange,
    onImageFile,
  }: {
    initial: JSONContent
    onChange: (next: JSONContent) => void
    onImageFile: (file: File) => void
  }) => {
    hoisted.onBodyChange = onChange
    hoisted.onImageFile = onImageFile
    const mounted = useRef(false)
    if (!mounted.current) {
      mounted.current = true
      hoisted.surfaceMounts += 1
    }
    const text =
      initial.content
        ?.flatMap((node) => node.content ?? [])
        .map((leaf) => leaf.text ?? '')
        .join(' ') ?? ''
    return createElement(
      'div',
      {
        'data-testid': 'writing-surface',
        tabIndex: 0,
        contentEditable: true,
        suppressContentEditableWarning: true,
      },
      text
    )
  },
}))

vi.mock('@/components/write/editor/WritingToolbar', () => ({
  WritingToolbar: () =>
    createElement('div', { 'data-testid': 'writing-toolbar' }, 'Toolbar'),
}))

vi.mock('@/components/write/editor/ReadIt', () => ({
  ReadIt: ({ title }: { title: string }) =>
    createElement('div', { 'data-testid': 'read-it' }, title),
}))

const fakeConvex = {
  retired: false,
  connectionState: () => ({ isWebSocketConnected: true }),
} as never

let root: Root | null = null
let container: HTMLDivElement | null = null

async function seedOwnedDraft(
  localId: string,
  ownerId: string | null,
  title: string,
  bodyText: string,
  extra: Partial<DraftRecord> = {}
) {
  const record: DraftRecord = {
    localId,
    serverId: null,
    ownerId,
    title,
    doc: doc(bodyText),
    rev: 1,
    baseUpdatedAt: null,
    baseFingerprint: null,
    shareLine: null,
    savedAt: Date.now(),
    syncedRev: null,
    ...extra,
  }
  await hoisted.store!.write(record, null)
}

async function flush(ms = 20) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

beforeEach(async () => {
  hoisted.finePointer = true
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches:
        query === '(pointer: fine)'
          ? hoisted.finePointer
          : !hoisted.finePointer,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  })
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      ready: Promise.resolve(),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
  }
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '')
    }
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open')
    }
  }
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  hoisted.store = store
  hoisted.storage = storage
  hoisted.account = new FakeAccount()
  hoisted.auth = {
    loading: false,
    userId: 'user-b',
    user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
  }
  hoisted.onBodyChange = null
  hoisted.onImageFile = null
  hoisted.uploadSpy.mockReset()
  hoisted.surfaceMounts = 0
  hoisted.surfaceUnmounts = 0
  hoisted.publishMutation.mockReset()
  hoisted.updateProfileMutation.mockReset()
  hoisted.keepFirstMutation.mockReset()
  sheetStack.close('write-publish')
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  sheetStack.close('write-publish')
  vi.useRealTimers()
  if (root) {
    await act(async () => {
      root!.unmount()
    })
  }
  container?.remove()
  root = null
  container = null
})

describe('R75 editor cover during sign-in re-check', () => {
  it('keeps the editor mounted under visibility:hidden + inert, delays status notice 1 s, and restores focus on desktop but not phone', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(
      localId,
      'user-b',
      'Private Title',
      'Opening paragraph'
    )
    window.history.replaceState(null, '', `/write/${localId}`)

    const { default: EditorApp } =
      await import('@/components/write/editor/EditorApp')
    const render = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(EditorApp, {
              address: { kind: 'local', localId },
            })
          )
        )
      })

    await render()
    await flush()

    const surface = container!.querySelector<HTMLElement>(
      '[data-testid="writing-surface"]'
    )!
    expect(surface).not.toBeNull()
    expect(hoisted.surfaceMounts).toBe(1)
    surface.focus()
    expect(document.activeElement).toBe(surface)

    // Session enters checking: cover starts immediately with no flash of text.
    hoisted.auth = { loading: true, userId: null, user: null }
    await render()

    const coveredBody = container!.querySelector<HTMLElement>(
      '.qt-write__covered-body'
    )!
    expect(coveredBody.hasAttribute('data-covered')).toBe(true)
    expect(coveredBody.hasAttribute('inert')).toBe(true)
    expect(coveredBody.getAttribute('aria-hidden')).toBe('true')
    // Top-bar status and actions (Read it, Publish) are hidden & inert; Close stays active.
    const statusBar =
      container!.querySelector<HTMLElement>('.qt-write__status')!
    const actionsBar =
      container!.querySelector<HTMLElement>('.qt-write__actions')!
    expect(statusBar.hasAttribute('data-covered')).toBe(true)
    expect(statusBar.hasAttribute('inert')).toBe(true)
    expect(actionsBar.hasAttribute('data-covered')).toBe(true)
    expect(actionsBar.hasAttribute('inert')).toBe(true)
    expect(
      container!.querySelector(
        'button[aria-label="Close the editor"], a[aria-label="Close the editor"]'
      )
    ).not.toBeNull()
    // WritingSurface stayed mounted (same DOM node, mount count unchanged).
    expect(container!.querySelector('[data-testid="writing-surface"]')).toBe(
      surface
    )
    expect(hoisted.surfaceMounts).toBe(1)
    // No text flash at 0 ms.
    expect(
      container!.querySelector('[role="status"]')?.textContent ?? ''
    ).not.toContain(CHECK_COVER_TITLE)

    // Wait > 1 s: role="status" notice appears with exact stored wording and no extra button.
    await flush(CHECK_NOTICE_DELAY_MS + 60)
    const notice = container!.querySelector(
      '[data-write-cover] [role="status"]'
    )
    expect(notice).not.toBeNull()
    expect(notice!.textContent).toContain(CHECK_COVER_TITLE)
    expect(notice!.textContent).toContain(CHECK_COVER_STORED)
    expect(notice!.querySelector('button, a')).toBeNull()

    // Confirm same writer on desktop (pointer: fine): cover lifts, same surface node, focus restored.
    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    await render()
    expect(coveredBody.hasAttribute('data-covered')).toBe(false)
    expect(coveredBody.hasAttribute('inert')).toBe(false)
    expect(hoisted.surfaceMounts).toBe(1)
    expect(document.activeElement).toBe(surface)

    // Repeat on a touch phone (pointer: coarse): cover lifts without calling focus() by code.
    hoisted.finePointer = false
    const focusSpy = vi.spyOn(surface, 'focus')
    surface.focus()
    focusSpy.mockClear()
    hoisted.auth = { loading: true, userId: null, user: null }
    await render()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    await render()
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('shows the unstored notice text when the device store refuses writes while covered', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Initial')
    window.history.replaceState(null, '', `/write/${localId}`)

    const { default: EditorApp } =
      await import('@/components/write/editor/EditorApp')
    const render = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(EditorApp, {
              address: { kind: 'local', localId },
            })
          )
        )
      })

    await render()
    await flush()

    // Block device store writes so latest edit cannot be confirmed stored.
    hoisted.store!.write = vi.fn(async () => ({
      ok: false as const,
      reason: 'unavailable' as const,
    }))
    hoisted.storage!.setItem = () => {
      throw new Error('QuotaExceeded')
    }
    await act(async () => {
      hoisted.onBodyChange!(doc('Unsaved on device'))
    })
    hoisted.auth = { loading: true, userId: null, user: null }
    await render()
    await flush(CHECK_NOTICE_DELAY_MS + 60)

    const notice = container!.querySelector(
      '[data-write-cover] [role="status"]'
    )
    expect(notice?.textContent).toContain(CHECK_COVER_TITLE)
    expect(notice?.textContent).toContain(CHECK_COVER_UNSTORED)
    expect(notice?.textContent).not.toContain('copy')
  })

  it('pauses autosave and uploads while covered, stores finishing IME words to device only, then sends one save on confirmation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Autosave Title', 'Start')
    window.history.replaceState(null, '', `/write/${localId}`)

    const { default: EditorApp } =
      await import('@/components/write/editor/EditorApp')
    const render = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(EditorApp, {
              address: { kind: 'local', localId },
            })
          )
        )
      })

    await render()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500)
    })
    const callsBeforeCover = hoisted.account!.calls.length

    // Type, enter checking immediately, and simulate a finishing IME update as the cover arrives.
    await act(async () => {
      hoisted.onBodyChange!(doc('Typed right before cover'))
    })
    hoisted.auth = { loading: true, userId: null, user: null }
    await render()
    await act(async () => {
      hoisted.onBodyChange!(doc('Typed right before cover + IME'))
      hoisted.onImageFile!(new File(['x'], 'pic.png', { type: 'image/png' }))
    })

    // Advance 5 full seconds (past the 2 s autosave delay) while covered:
    // zero server saves and zero uploads start.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(hoisted.account!.calls.length).toBe(callsBeforeCover)
    expect(hoisted.uploadSpy).not.toHaveBeenCalled()

    // Finishing IME words are persisted on this device under user-b, even if
    // the page reloads immediately without waiting for confirmation.
    const stored = await hoisted.store!.get(localId)
    const inSlot = emergencyCopies(hoisted.storage!).find(
      (r) => r.localId === localId
    )
    expect(JSON.stringify((stored ?? inSlot)?.doc)).toContain(
      'Typed right before cover + IME'
    )
    const reopened = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: [],
        onChange: () => {},
      },
      { kind: 'local', localId }
    )
    expect(JSON.stringify(reopened.record.doc)).toContain(
      'Typed right before cover + IME'
    )
    await reopened.close()

    // Same writer confirmed -> one save goes out with the newest words.
    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    await render()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    const newCalls = hoisted.account!.calls.slice(callsBeforeCover)
    expect(newCalls.length).toBe(1)
    expect(JSON.stringify(newCalls[0])).toContain(
      'Typed right before cover + IME'
    )
  })

  it('unmounts the editor and closes PublishSheet with zero uncovered frame when checking settles signed out or on another account', async () => {
    for (const nextAuth of [
      {
        loading: false,
        userId: null,
        user: null,
        expected: 'You are signed out',
      },
      {
        loading: false,
        userId: 'user-other',
        user: { _id: 'user-other', name: 'Other', username: 'other' },
        expected: 'This draft is not here.',
      },
    ]) {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Keep hidden')
      window.history.replaceState(null, '', `/write/${localId}`)
      hoisted.auth = {
        loading: false,
        userId: 'user-b',
        user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
      }

      const { default: EditorApp } =
        await import('@/components/write/editor/EditorApp')
      const render = () =>
        act(async () => {
          root!.render(
            createElement(
              ConvexProvider,
              { client: fakeConvex },
              createElement(EditorApp, {
                key: localId,
                address: { kind: 'local', localId },
              })
            )
          )
        })

      await render()
      await flush()
      sheetStack.open('write-publish', {
        session: {} as never,
        shareLineLost: false,
      })

      // Enter checking: editor covered, PublishSheet stays mounted (not closed yet).
      hoisted.auth = { loading: true, userId: null, user: null }
      await render()
      expect(
        container!
          .querySelector('.qt-write__covered-body')
          ?.hasAttribute('data-covered')
      ).toBe(true)
      expect(
        sheetStack.get().some((e) => e.id === 'write-publish' && e.open)
      ).toBe(true)

      // Settle signed out or on another account: editor unmounts and sheet closes with no uncovered frame.
      hoisted.auth = {
        loading: nextAuth.loading,
        userId: nextAuth.userId,
        user: nextAuth.user,
      }
      await render()
      await flush()

      expect(
        container!.querySelector('[data-testid="writing-surface"]')
      ).toBeNull()
      expect(container!.textContent).not.toContain('Keep hidden')
      expect(container!.textContent).toContain(nextAuth.expected)
      expect(
        sheetStack.get().some((e) => e.id === 'write-publish' && e.open)
      ).toBe(false)
    }
  })

  it('covers LinkSheet inside its native dialog while keeping it mounted and blocking submit', async () => {
    const onLink = vi.fn()
    const onUnlink = vi.fn()
    const renderSheet = (covered: boolean) =>
      act(async () => {
        root!.render(
          createElement(LinkSheet, {
            open: true,
            current: 'https://example.com/secret-source',
            covered,
            stored: true,
            onClose: vi.fn(),
            onLink,
            onUnlink,
          })
        )
      })

    await renderSheet(false)
    const input = container!.querySelector<HTMLInputElement>('input')!
    expect(input.value).toBe('https://example.com/secret-source')

    // Cover LinkSheet: same input node stays mounted, body is inert & hidden, submit is blocked.
    await renderSheet(true)
    const body = container!.querySelector<HTMLElement>(
      '.qt-write__covered-body'
    )!
    expect(body.hasAttribute('data-covered')).toBe(true)
    expect(body.hasAttribute('inert')).toBe(true)
    expect(container!.querySelector('input')).toBe(input)
    await act(async () => {
      container!
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onLink).not.toHaveBeenCalled()

    // Uncover: exact URL input is still there.
    await renderSheet(false)
    expect(body.hasAttribute('data-covered')).toBe(false)
    expect(container!.querySelector<HTMLInputElement>('input')?.value).toBe(
      'https://example.com/secret-source'
    )
  })

  it('PublishSheet holds an unsent Publish during checking and delivers an already-dispatched Publish result after the cover lifts', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Ready Draft', 'Body words', {
      serverId: 'art-1',
      baseUpdatedAt: 1000,
      syncedRev: 1,
    })
    const session = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: [],
        onChange: () => {},
      },
      { kind: 'local', localId }
    )
    sheetStack.open('write-publish', { session, shareLineLost: false })

    const { default: PublishSheet } =
      await import('@/components/write/sheets/PublishSheet')
    const renderPublish = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(PublishSheet, {
              id: 'write-publish',
              open: true,
              close: () => sheetStack.close('write-publish'),
              props: { session, shareLineLost: false },
            })
          )
        )
      })

    // Case 1: Publish already dispatched, then checking starts before server answers ->
    // stays mounted and covered; session.forget() runs; TipsStep shown once confirmed.
    let resolvePublish!: (v: { slug: string }) => void
    hoisted.publishMutation.mockImplementationOnce(
      () => new Promise((r) => (resolvePublish = r))
    )
    const forgetSpy = vi.spyOn(session, 'forget')
    await renderPublish()
    await flush()

    const publishBtn = Array.from(container!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Publish'
    )!
    expect(publishBtn).toBeDefined()
    await act(async () => {
      publishBtn.click()
    })
    await flush()
    expect(hoisted.publishMutation).toHaveBeenCalledTimes(1)

    // Cover goes up while publishDraft is in flight.
    hoisted.auth = { loading: true, userId: null, user: null }
    await renderPublish()
    expect(
      container!
        .querySelector('.qt-write__covered-body')
        ?.hasAttribute('data-covered')
    ).toBe(true)

    // Server accepts while covered: session.forget() runs; sheet stays mounted and covered.
    await act(async () => {
      resolvePublish({ slug: 'ready-draft' })
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(forgetSpy).toHaveBeenCalledTimes(1)

    // Same writer confirms: cover lifts and published result (TipsStep) is visible.
    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    await renderPublish()
    expect(
      container!
        .querySelector('.qt-write__covered-body')
        ?.hasAttribute('data-covered')
    ).toBe(false)
    expect(container!.textContent).toContain('Published')

    await session.close()

    // Case 2: Unsent Publish held when checking exceeds PUBLISH_WAIT_MS -> never sent, shows not-saved.
    vi.useFakeTimers()
    const localId2 = newLocalId()
    await seedOwnedDraft(localId2, 'user-b', 'Second Draft', 'Words two', {
      serverId: 'art-2',
      baseUpdatedAt: 2000,
      syncedRev: 1,
    })
    const session2 = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: [],
        onChange: () => {},
      },
      { kind: 'local', localId: localId2 }
    )
    sheetStack.open('write-publish', {
      session: session2,
      shareLineLost: false,
    })
    hoisted.publishMutation.mockClear()
    const renderPublish2 = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(PublishSheet, {
              key: 'second',
              id: 'write-publish',
              open: true,
              close: () => sheetStack.close('write-publish'),
              props: { session: session2, shareLineLost: false },
            })
          )
        )
      })

    // Hold session2's saveNow so checking starts BEFORE publishDraft is sent.
    let releaseSave!: () => void
    const saveNowSpy = vi
      .spyOn(session2, 'saveNow')
      .mockImplementation(() => new Promise((r) => (releaseSave = r)))
    await renderPublish2()
    const btn2 = Array.from(container!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Publish'
    )!
    await act(async () => {
      btn2.click()
    })
    expect(saveNowSpy).toHaveBeenCalledTimes(1)

    // Enter checking before saveNow resolves, then release saveNow: publishDraft must NOT leave.
    hoisted.auth = { loading: true, userId: null, user: null }
    await renderPublish2()
    await act(async () => {
      releaseSave()
    })
    expect(hoisted.publishMutation).not.toHaveBeenCalled()

    // Exceed PUBLISH_WAIT_MS while still checking: still never sent, sheet records not-saved failure.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PUBLISH_WAIT_MS + 100)
    })
    expect(hoisted.publishMutation).not.toHaveBeenCalled()

    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    await renderPublish2()
    expect(container!.textContent).toContain(
      'Your latest words are not saved to your account yet. Nothing was published.'
    )
    await session2.close()

    // Case 3: Unsent Publish held during checking, then same writer confirms
    // within PUBLISH_WAIT_MS -> sends once after confirmation and publishes.
    const localId3 = newLocalId()
    await seedOwnedDraft(localId3, 'user-b', 'Third Draft', 'Words three', {
      serverId: 'art-3',
      baseUpdatedAt: 3000,
      syncedRev: 1,
    })
    const session3 = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: [],
        onChange: () => {},
      },
      { kind: 'local', localId: localId3 }
    )
    sheetStack.open('write-publish', {
      session: session3,
      shareLineLost: false,
    })
    hoisted.publishMutation.mockReset()
    hoisted.publishMutation.mockResolvedValueOnce({ slug: 'third-draft' })
    const renderPublish3 = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(PublishSheet, {
              key: 'third',
              id: 'write-publish',
              open: true,
              close: () => sheetStack.close('write-publish'),
              props: { session: session3, shareLineLost: false },
            })
          )
        )
      })

    let releaseSave3!: () => void
    vi.spyOn(session3, 'saveNow').mockImplementationOnce(
      () => new Promise((r) => (releaseSave3 = r))
    )
    await renderPublish3()
    const btn3 = Array.from(container!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Publish'
    )!
    await act(async () => {
      btn3.click()
    })
    // Enter checking before saveNow finishes, pausing account sync.
    hoisted.auth = { loading: true, userId: null, user: null }
    session3.setAccount('user-b', null)
    await renderPublish3()
    await act(async () => {
      releaseSave3()
    })
    expect(hoisted.publishMutation).not.toHaveBeenCalled()

    // Same writer confirms within PUBLISH_WAIT_MS and session sync restores ->
    // publish proceeds once.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500)
    })
    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    session3.setAccount('user-b', hoisted.account!)
    await renderPublish3()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(hoisted.publishMutation).toHaveBeenCalledTimes(1)
    expect(container!.textContent).toContain('Published')
    await session3.close()
  })

  it('hides Read it under the same cover when checking starts while previewing', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Preview Title', 'Preview body')
    window.history.replaceState(null, '', `/write/${localId}`)

    const { default: EditorApp } =
      await import('@/components/write/editor/EditorApp')
    const render = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(EditorApp, {
              address: { kind: 'local', localId },
            })
          )
        )
      })

    await render()
    await flush()

    const readItBtn = Array.from(container!.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Read it')
    )!
    expect(readItBtn).toBeDefined()
    await act(async () => {
      readItBtn.click()
    })
    const preview = container!.querySelector('[data-testid="read-it"]')!
    expect(preview).not.toBeNull()

    hoisted.auth = { loading: true, userId: null, user: null }
    await render()
    const coveredBody = container!.querySelector<HTMLElement>(
      '.qt-write__covered-body'
    )!
    expect(coveredBody.contains(preview)).toBe(true)
    expect(coveredBody.hasAttribute('data-covered')).toBe(true)
    expect(coveredBody.hasAttribute('inert')).toBe(true)
  })

  it('never covers a valid offline session, a normal token renewal, or a signed-out unowned draft', async () => {
    // 1. Valid offline session + normal token renewal (auth.loading stays false)
    const ownedId = newLocalId()
    await seedOwnedDraft(ownedId, 'user-b', 'Valid Offline', 'Start')
    window.history.replaceState(null, '', `/write/${ownedId}`)
    hoisted.account!.mode = 'offline'

    const { default: EditorApp } =
      await import('@/components/write/editor/EditorApp')
    const renderOwned = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(EditorApp, {
              address: { kind: 'local', localId: ownedId },
            })
          )
        )
      })
    await renderOwned()
    await flush()

    await act(async () => {
      hoisted.onBodyChange!(doc('Typed offline with valid session'))
    })
    // Simulate a normal online token renewal (same user, loading stays false).
    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    await renderOwned()
    await flush(50)

    expect(container!.querySelector('[data-write-cover]')).toBeNull()
    expect(
      container!
        .querySelector('.qt-write__covered-body')
        ?.hasAttribute('data-covered')
    ).toBe(false)

    // 2. Signed-out unowned draft: never covered by this owned-draft cover.
    const unownedId = newLocalId()
    await seedOwnedDraft(unownedId, null, 'Guest Draft', 'Guest words')
    window.history.replaceState(null, '', `/write/${unownedId}`)
    hoisted.auth = { loading: false, userId: null, user: null }

    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: fakeConvex },
          createElement(EditorApp, {
            key: unownedId,
            address: { kind: 'local', localId: unownedId },
          })
        )
      )
    })
    await flush()

    hoisted.auth = { loading: true, userId: null, user: null }
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: fakeConvex },
          createElement(EditorApp, {
            key: unownedId,
            address: { kind: 'local', localId: unownedId },
          })
        )
      )
    })
    await flush()

    expect(container!.querySelector('[data-write-cover]')).toBeNull()
    expect(
      container!
        .querySelector('.qt-write__covered-body')
        ?.hasAttribute('data-covered')
    ).toBe(false)
  })
})
