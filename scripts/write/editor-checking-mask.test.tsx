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
 * 7. Never covers a valid offline session, a normal token renewal, or the
 *    unowned draft of someone who is signed out and stays signed out. A check
 *    that cannot be answered (offline, or no answer in CHECK_ANSWER_MS) covers
 *    nothing either; nothing is sent meanwhile.
 * 8. Another person's draft never comes into the page for a check, and the
 *    Publish sheet stays covered until it has left the page.
 * 9. A draft without an owner is covered while nobody can say who writes it,
 *    until the editor itself works for the account that was confirmed.
 * 10. The cover comes at once, also in the middle of a word. What the editor
 *    took before stays, letter for letter. Once the session is over, or this
 *    browser holds no sign-in of the writer's, nothing lifts it: not a letter
 *    that is still composed, not words that are still to be stored.
 * 11. A key or a tap meant for the covered draft shows the notice at once.
 * 12. The draw that says who is here now already covers the writer's words:
 *    the draft itself hears of it only after that draw.
 */
import {
  act,
  createElement,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProvider } from 'convex/react'
import type { JSONContent } from '@tiptap/core'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { isPrivateId, newLocalId, type DraftRecord } from '@/lib/drafts/record'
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
import { CHECK_ANSWER_MS } from '@/hooks/write/useCheckCover'
import { deferReload } from '@/lib/auth/reloadHold'
import {
  CHECKING_FOR_PICTURES,
  CHECKING_FOR_PUBLISH,
  OFFLINE_FOR_PICTURES,
  OFFLINE_WORDS,
} from '@/lib/drafts/checkWords'
import { sheetStack } from '@/shell/sheetStack'
import { toastStore } from '@/system/toast'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

const SOURCES = { storageOrigin: 'https://quiet-river-123.convex.cloud' }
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
  } as {
    loading: boolean
    userId: string | null
    user: { _id: string; name?: string; username?: string } | null
    confirming?: boolean
    ended?: boolean
    holds?: string | null
  },
  resumed: null as {
    intent: {
      kind: 'publish'
      draftId: string
      name?: string
      handle?: string
    }
    created: boolean
    account: string
  } | null,
  onBodyChange: null as ((next: JSONContent) => void) | null,
  onImageFile: null as ((file: File) => void) | null,
  uploadSpy: vi.fn(),
  refuseSpy: vi.fn(),
  surfaceMounts: 0,
  surfaceUnmounts: 0,
  finePointer: true,
  /** The page reaches the account (its connection stands). */
  connected: true,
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
  useConvexAuth: () => ({
    isLoading: hoisted.auth.loading,
    isAuthenticated: !!hoisted.auth.userId,
  }),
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
  useResumedIntentWithOrigin: () => hoisted.resumed,
}))

vi.mock('@/hooks/write/useBodyImageUpload', () => ({
  useBodyImageUpload: () => ({
    state: { kind: 'idle' },
    upload: hoisted.uploadSpy,
    refuse: hoisted.refuseSpy,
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
  connectionState: () => ({ isWebSocketConnected: hoisted.connected }),
} as never

const CLOCK_STEP_MS = 100
const BUBBLES = { bubbles: true }
/** Longer than a sheet takes to leave the page. */
const SHEET_LEAVES_MS = 300

let root: Root | null = null
let container: HTMLDivElement | null = null

/** An article's id, in the form the account gives (a store takes no other). */
const articleId = (n: number) => `${n}`.padStart(32, 'k')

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

/** Lets what has begun come to its end: late code and the store's own steps
 * (`setImmediate`). Counted in turns: a slow machine takes longer for them,
 * and the page is the same. */
async function settle() {
  await act(async () => {
    await vi.dynamicImportSettled()
    for (let turn = 0; turn < 5; turn++)
      await new Promise((done) => setImmediate(done))
  })
}

/** Moves the page's clock on, in small steps: what an effect starts in one is
 * heard in the next. It stands still between two calls. */
async function flush(ms = 20) {
  await settle()
  for (let left = ms; left > 0; left -= CLOCK_STEP_MS)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(left, CLOCK_STEP_MS))
    })
  await settle()
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  hoisted.finePointer = true
  hoisted.connected = true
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
  hoisted.account = new FakeAccount('user-b')
  hoisted.auth = {
    loading: false,
    userId: 'user-b',
    user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
  }
  hoisted.resumed = null
  hoisted.onBodyChange = null
  hoisted.onImageFile = null
  hoisted.uploadSpy.mockReset()
  hoisted.refuseSpy.mockReset()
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
  // A sheet leaves the stack by a timer.
  sheetStack.close('write-publish')
  await flush(SHEET_LEAVES_MS)
  if (root) {
    await act(async () => {
      root!.unmount()
    })
  }
  container?.remove()
  root = null
  container = null
  await flush(SHEET_LEAVES_MS)
  Reflect.deleteProperty(navigator, 'onLine')
  vi.useRealTimers()
  expect(sheetStack.get()).toHaveLength(0)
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

    // A check that ends within a second says nothing.
    await flush(CHECK_NOTICE_DELAY_MS - 100)
    expect(
      container!.querySelector('[role="status"]')?.textContent ?? ''
    ).not.toContain(CHECK_COVER_TITLE)

    // Wait > 1 s: role="status" notice appears with exact stored wording and no extra button.
    await flush(160)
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
      reason: 'failed' as const,
      error: new Error('no room'),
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
    await flush(2_500)
    // The account takes this writer's saves, so none below means none sent.
    expect(hoisted.account!.rows.size).toBe(1)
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
    await flush(5_000)
    expect(hoisted.account!.calls.length).toBe(callsBeforeCover)
    expect(hoisted.uploadSpy).not.toHaveBeenCalled()
    // Nor is the writer told to sign in: a check is no sign-out.
    expect(hoisted.refuseSpy).not.toHaveBeenCalled()

    // Finishing IME words are persisted on this device under user-b, even if
    // the page reloads immediately without waiting for confirmation.
    const stored = await hoisted.store!.get(localId)
    const inSlot = emergencyCopies(hoisted.storage!).find(
      (r) => r.localId === localId
    )
    expect(JSON.stringify((stored ?? inSlot)?.doc)).toContain(
      'Typed right before cover + IME'
    )
    // Only read: with an account it would send the words as it closes.
    const reopened = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: null,
        storage: hoisted.storage!,
        sources: SOURCES,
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
    await flush(100)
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
      serverId: articleId(1),
      baseUpdatedAt: 1000,
      syncedRev: 1,
    })
    const session = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: SOURCES,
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
    })
    await flush()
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
    const localId2 = newLocalId()
    await seedOwnedDraft(localId2, 'user-b', 'Second Draft', 'Words two', {
      serverId: articleId(2),
      baseUpdatedAt: 2000,
      syncedRev: 1,
    })
    const session2 = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: SOURCES,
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
    await flush(PUBLISH_WAIT_MS + 100)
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
      serverId: articleId(3),
      baseUpdatedAt: 3000,
      syncedRev: 1,
    })
    const session3 = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: SOURCES,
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
    await flush(1_500)
    hoisted.auth = {
      loading: false,
      userId: 'user-b',
      user: { _id: 'user-b', name: 'Writer B', username: 'writerb' },
    }
    session3.setAccount('user-b', hoisted.account!)
    await renderPublish3()
    // The answer, and the draft's own copy leaving the store.
    await flush(100)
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

    // 2. The unowned draft of someone who is signed out: never covered.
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

    // Drawn again while they stay signed out: nobody is being confirmed.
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

    expect(container!.querySelector('[data-write-cover]')).toBeNull()
    expect(
      container!
        .querySelector('.qt-write__covered-body')
        ?.hasAttribute('data-covered')
    ).toBe(false)
  })

  const WRITER = { _id: 'user-b', name: 'Writer B', username: 'writerb' }
  const OTHER = { _id: 'user-other', name: 'Other', username: 'other' }
  const CHECKING = { loading: true, userId: null, user: null }
  const as = (user: typeof WRITER | null) => ({
    loading: false,
    userId: user ? user._id : null,
    user,
  })
  /** Looks at the page in the very draw, before anything the draw starts. */
  let atDraw: (() => void) | null = null
  const AtDraw = () => {
    useLayoutEffect(() => {
      atDraw?.()
    })
    return null
  }
  /** The editor's page and its sheets, drawn as the shell draws them: a
   * sheet that closes keeps its body until it has left the stack. */
  async function open(localId: string) {
    window.history.replaceState(null, '', `/write/${localId}`)
    const { default: EditorApp } =
      await import('@/components/write/editor/EditorApp')
    const { default: PublishSheet } =
      await import('@/components/write/sheets/PublishSheet')
    const Sheets = () =>
      createElement(
        'div',
        { id: 'sheets' },
        useSyncExternalStore(sheetStack.subscribe, sheetStack.get).map((e) =>
          createElement(PublishSheet, {
            key: e.key,
            open: e.open,
            close: () => sheetStack.close('write-publish'),
            props: e.props as never,
          })
        )
      )
    const render = () =>
      act(async () => {
        root!.render(
          createElement(
            ConvexProvider,
            { client: fakeConvex },
            createElement(EditorApp, { address: { kind: 'local', localId } }),
            createElement(Sheets),
            createElement(AtDraw)
          )
        )
      })
    await render()
    await flush()
    return render
  }
  const main = () => container!.querySelector<HTMLElement>('.qt-write')!
  const sheets = () => container!.querySelector<HTMLElement>('#sheets')!
  const covered = (part: HTMLElement) =>
    part
      .querySelector('.qt-write__covered-body')
      ?.hasAttribute('data-covered') ?? null
  const pressPublish = async () => {
    const button = Array.from(main().querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Publish'
    )!
    await act(async () => button.click())
    for (let i = 0; i < 40 && !/Publish/.test(sheets().textContent!); i++)
      await flush(25)
  }
  /** Everything the page holds, drawn or not, fields too. */
  const held = () =>
    container!.innerHTML +
    Array.from(container!.querySelectorAll('input, textarea'))
      .map((field) => (field as HTMLInputElement).value)
      .join('\n')

  it.each([
    ['another account', OTHER, 'This draft is not here.'],
    ['no one', null, 'You are signed out'],
  ])(
    'a draft of someone else, open while %s is signed in: a check brings none of it into the page',
    async (_name, viewer, sentence) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Keep hidden')
      hoisted.auth = as(viewer)
      const render = await open(localId)
      expect(container!.textContent).toContain(sentence)

      hoisted.auth = CHECKING
      await render()
      await flush(CHECK_NOTICE_DELAY_MS + 60)
      expect(held()).not.toContain('Private Title')
      expect(held()).not.toContain('Keep hidden')
      expect(container!.textContent).toContain(sentence)
      expect(container!.textContent).not.toContain(CHECK_COVER_STORED)

      hoisted.auth = as(viewer)
      await render()
      await flush()
      expect(held()).not.toContain('Private Title')
      expect(container!.textContent).toContain(sentence)

      // The writer comes back: their draft opens, uncovered.
      hoisted.auth = as(WRITER)
      await render()
      await flush()
      expect(held()).toContain('Private Title')
      expect(covered(main())).toBe(false)
    }
  )

  it.each([
    ['another account', OTHER, false],
    ['no one', null, false],
    [
      'another account, the sheet closed by the writer just before',
      OTHER,
      true,
    ],
  ])(
    'the Publish sheet when the check ends on %s: covered until it has left the page',
    async (_name, viewer, closing) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Keep hidden.')
      hoisted.account = new FakeAccount('user-b')
      const render = await open(localId)
      await pressPublish()
      expect(sheets().textContent).toContain('Private Title')
      expect(covered(sheets())).toBe(false)

      hoisted.auth = CHECKING
      await render()
      expect(covered(sheets())).toBe(true)
      if (closing)
        await act(async () => {
          sheetStack.close('write-publish')
        })
      hoisted.auth = as(viewer)
      await render()
      let looks = 0
      while (sheets().firstChild && looks < 100) {
        expect(covered(sheets())).toBe(true)
        looks += 1
        await flush(10)
      }
      // It takes its usual time to leave, and leaves.
      expect(looks).toBeGreaterThan(5)
      expect(looks).toBeLessThan(100)
      expect(held()).not.toContain('Private Title')
    }
  )

  it('leaves the focus where the writer moved it during a check', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Words')
    const render = await open(localId)
    const surface = main().querySelector<HTMLElement>(
      '[data-testid="writing-surface"]'
    )!
    surface.focus()
    hoisted.auth = CHECKING
    await render()
    const close = main().querySelector<HTMLElement>(
      '[aria-label="Close the editor"]'
    )!
    close.focus()
    hoisted.auth = as(WRITER)
    await render()
    expect(covered(main())).toBe(false)
    expect(document.activeElement).toBe(close)
  })

  it.each([
    ['still where it was', false],
    ['somewhere else', true],
  ])(
    'gives the focus back and leaves the page where it was, the caret %s',
    async (_name, moved) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Words')
      const render = await open(localId)
      const surface = main().querySelector<HTMLElement>(
        '[data-testid="writing-surface"]'
      )!
      Object.defineProperty(surface, 'isContentEditable', { value: true })
      const words = surface.appendChild(document.createTextNode('A caret'))
      surface.focus()
      const selection = window.getSelection()!
      selection.setBaseAndExtent(words, 3, words, 3)
      // The writer reads on, away from the caret.
      window.scrollTo(0, 220)

      hoisted.auth = CHECKING
      await render()
      surface.blur()
      if (moved) selection.removeAllRanges()
      const written = vi.spyOn(selection, 'setBaseAndExtent')
      written.mockClear()
      // What WebKit does at focus, with `preventScroll` too.
      const focus = surface.focus.bind(surface)
      surface.focus = (options) => {
        focus(options)
        window.scrollTo(0, 1_270)
      }
      hoisted.auth = as(WRITER)
      await render()
      expect(covered(main())).toBe(false)
      expect(document.activeElement).toBe(surface)
      expect(window.scrollY).toBe(220)
      expect(written).toHaveBeenCalledTimes(moved ? 1 : 0)
      expect([selection.anchorNode, selection.anchorOffset]).toEqual([words, 3])
    }
  )

  it.each([
    ['a sign-in made in this browser waits for its answer', true],
    ['the account behind the sign-in is not known yet', false],
  ])(
    'a draft without an owner is covered while %s, and a late letter stays on this device',
    async (_name, confirming) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words')
      hoisted.auth = as(null)
      const render = await open(localId)
      expect(covered(main())).toBe(false)
      const calls = hoisted.account!.calls.length

      hoisted.auth = confirming ? { ...as(null), confirming: true } : CHECKING
      await render()
      expect(covered(main())).toBe(true)
      await act(async () => {
        hoisted.onBodyChange!(doc('Guest words and a late letter'))
      })
      // Stored in the same moment: the page may end here.
      const slot = emergencyCopies(hoisted.storage!).find(
        (r) => r.localId === localId
      )
      expect(JSON.stringify(slot?.doc)).toContain('a late letter')
      expect(slot?.ownerId).toBeNull()
      await flush(CHECK_NOTICE_DELAY_MS + 60)
      expect(main().textContent).toContain(CHECK_COVER_STORED)
      expect(hoisted.account!.calls).toHaveLength(calls)

      // The editor hears the confirmed account while still covered.
      const heard: (boolean | null)[] = []
      const setAccount = vi
        .spyOn(DraftSession.prototype, 'setAccount')
        .mockImplementationOnce(function (this: DraftSession, id, account) {
          heard.push(covered(main()))
          return this.setAccount(id, account)
        })
      hoisted.auth = as(WRITER)
      await render()
      setAccount.mockRestore()
      expect(heard).toEqual([true])
      expect(covered(main())).toBe(false)
      const stored = await hoisted.store!.get(localId)
      expect(stored?.ownerId).toBeNull()
      expect(JSON.stringify(stored?.doc)).toContain('a late letter')
      expect(hoisted.account!.calls).toHaveLength(calls)
    }
  )

  /** What this device holds of the drafts open here, by whose they are. */
  const kept = async () =>
    (await hoisted.store!.list()).map((r) => ({
      private: isPrivateId(r.localId),
      ownerId: r.ownerId,
      words: JSON.stringify(r.doc).match(/"text":"([^"]*)"/)?.[1],
    }))

  it('the first letter after a sign-in in another tab is the confirmed writer’s, and the guest’s draft keeps its last words', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words')
    hoisted.auth = as(null)
    const render = await open(localId)
    const calls = hoisted.account!.calls.length
    hoisted.auth = { ...as(null), confirming: true }
    await render()
    await act(async () => hoisted.onBodyChange!(doc('Guest words, late')))
    hoisted.auth = CHECKING
    await render()
    await act(async () => hoisted.onBodyChange!(doc('Guest words, later')))
    await flush(60)
    expect(await kept()).toEqual([
      { private: false, ownerId: null, words: 'Guest words, later' },
    ])

    hoisted.auth = as(WRITER)
    await render()
    await flush()
    expect(covered(main())).toBe(false)
    const mounts = hoisted.surfaceMounts
    await act(async () => hoisted.onBodyChange!(doc('The writer’s words')))
    await flush(600)
    const now = await kept()
    expect(now).toHaveLength(2)
    expect(now).toContainEqual({
      private: false,
      ownerId: null,
      words: 'Guest words, later',
    })
    expect(now).toContainEqual({
      private: true,
      ownerId: 'user-b',
      words: 'The writer’s words',
    })
    // The writer goes on in the same text, and no account was told.
    expect(hoisted.surfaceMounts).toBe(mounts)
    expect(hoisted.account!.calls).toHaveLength(calls)
  })

  it.each([
    ['the same writer', WRITER, true],
    ['another account', OTHER, false],
    ['no one', null, false],
  ])(
    'a letter typed into a guest’s draft as a check begins is the writer’s who typed it, when the check ends on %s',
    async (_name, viewer, shown) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words')
      hoisted.auth = as(WRITER)
      const render = await open(localId)
      const calls = hoisted.account!.calls.length
      hoisted.auth = CHECKING
      await render()
      expect(covered(main())).toBe(true)
      await act(async () => hoisted.onBodyChange!(doc('A letter of B')))
      expect(covered(main())).toBe(true)
      hoisted.auth = as(viewer)
      await render()
      await flush(600)
      const now = await kept()
      expect(now).toHaveLength(2)
      expect(now).toContainEqual({
        private: false,
        ownerId: null,
        words: 'Guest words',
      })
      expect(now).toContainEqual({
        private: true,
        ownerId: 'user-b',
        words: 'A letter of B',
      })
      expect(covered(main())).toBe(shown ? false : null)
      expect(hoisted.account!.calls).toHaveLength(calls)
    }
  )

  it('uncovers a draft without an owner when the sign-in is not taken', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words')
    hoisted.auth = as(null)
    const render = await open(localId)
    hoisted.auth = { ...as(null), confirming: true }
    await render()
    expect(covered(main())).toBe(true)
    hoisted.auth = as(null)
    await render()
    expect(covered(main())).toBe(false)
  })

  it('a Publish that comes back from signing in waits for the cover, then opens its sheet', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words.')
    hoisted.account = new FakeAccount('user-b')
    hoisted.auth = as(null)
    const render = await open(localId)
    hoisted.auth = { ...as(null), confirming: true }
    await render()
    expect(covered(main())).toBe(true)
    // The account and the kept press arrive in one pass.
    hoisted.resumed = {
      intent: { kind: 'publish', draftId: localId },
      created: false,
      account: 'user-b',
    }
    hoisted.auth = as(WRITER)
    await render()
    await flush(100)
    expect(covered(main())).toBe(false)
    expect(sheetStack.isOpen('write-publish')).toBe(true)
    expect(hoisted.account!.creates).toBe(1)
  })

  /** The writer presses Publish on a guest's draft, and the account takes its
   * time to add it. `typed`: they wrote in it first, so it is a draft of their
   * own. `kept`: the press comes back from signing up, with the name and link
   * typed before. `openings`: the sheets that opened since. */
  async function publishWaits({
    typed,
    kept,
  }: { typed?: string; kept?: { name: string; handle: string } } = {}) {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words.')
    hoisted.auth = { ...as(WRITER), holds: WRITER._id }
    // A new account has no name and no link yet.
    if (kept) hoisted.auth.user = { _id: WRITER._id }
    const render = await open(localId)
    if (typed) {
      await type(typed)
      await flush(200)
    }
    const account = hoisted.account!
    account.mode = 'hang'
    const openings = new Set<number>()
    onTestFinished(
      sheetStack.subscribe(() => {
        for (const entry of sheetStack.get())
          if (entry.id === 'write-publish' && entry.open)
            openings.add(entry.key)
      })
    )
    const press = async () => {
      const button = Array.from(main().querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Publish'
      )!
      await act(async () => button.click())
      await flush(200)
    }
    if (kept) {
      hoisted.resumed = {
        intent: { kind: 'publish', draftId: localId, ...kept },
        created: true,
        account: WRITER._id,
      }
      await render()
      await flush(200)
    } else await press()
    expect(account.calls).toHaveLength(1)
    expect(openings.size).toBe(0)
    /** The account answers what it holds, and nothing that comes after. */
    const answerOnce = async () => {
      await act(async () => account.release())
      await flush(500)
    }
    const answer = async () => {
      account.mode = 'ok'
      await act(async () => account.release())
      await flush(500)
    }
    /** No answer at all: the save is given up in its own time. */
    const silence = () => flush(35_000)
    return { render, press, openings, answer, answerOnce, silence }
  }

  it('a Publish that waits for the account opens its sheet once it has answered', async () => {
    const { openings, answer } = await publishWaits()
    await answer()
    expect(openings.size).toBe(1)
    expect(sheetStack.isOpen('write-publish')).toBe(true)
    expect(covered(sheets())).toBe(false)
  })

  it.each([
    ['signs out', 'answer', null],
    ['signs out', 'silence', null],
    ['gives way to another account', 'answer', OTHER],
    ['gives way to another account', 'silence', OTHER],
  ] as const)(
    'a Publish that waits opens nothing once its account %s, then %s',
    async (_name, then, viewer) => {
      const waiting = await publishWaits()
      if (viewer) hoisted.account = new FakeAccount(viewer._id, 100)
      hoisted.auth = { ...as(viewer), holds: viewer?._id ?? null }
      await waiting.render()
      await waiting[then]()
      expect(waiting.openings.size).toBe(0)
      expect(sheets().firstChild).toBeNull()
      expect(held()).not.toContain('Guest')
      // The press made the draft the writer's: its words wait here for them.
      expect(await kept()).toEqual([
        { private: false, ownerId: 'user-b', words: 'Guest words.' },
      ])
    }
  )

  it.each([
    ['the same writer', WRITER, true],
    ['another account', OTHER, false],
    ['no one', null, false],
  ])(
    'a Publish that waits while the sign-in is checked opens under the cover, and the check ends on %s',
    async (_name, viewer, shown) => {
      const { render, openings, silence } = await publishWaits()
      hoisted.auth = { ...CHECKING, ended: true, holds: 'user-b' }
      await render()
      await silence()
      expect(openings.size).toBe(1)
      expect(covered(sheets())).toBe(true)
      hoisted.auth = { ...as(viewer), holds: viewer?._id ?? null }
      await render()
      expect(covered(sheets())).toBe(!shown)
      await flush(SHEET_LEAVES_MS)
      expect(sheetStack.isOpen('write-publish')).toBe(shown)
      expect(sheets().firstChild === null).toBe(!shown)
    }
  )

  it('two presses in the wait open one sheet, and it stays closed once the writer closed it', async () => {
    const { press, openings, answer } = await publishWaits()
    await press()
    expect(openings.size).toBe(1)
    await act(async () => sheetStack.close('write-publish'))
    await flush(SHEET_LEAVES_MS)
    await answer()
    expect(openings.size).toBe(1)
    expect(sheetStack.isOpen('write-publish')).toBe(false)
  })

  it('a draft of the writer’s own, added while their later words still wait: a sheet they closed stays closed', async () => {
    const waiting = await publishWaits({ typed: 'The writer’s words' })
    await type('The writer’s words, and more')
    await flush(200)
    await waiting.answerOnce()
    expect(waiting.openings.size).toBe(0)
    await waiting.press()
    expect(waiting.openings.size).toBe(1)
    await act(async () => sheetStack.close('write-publish'))
    await flush(SHEET_LEAVES_MS)
    await waiting.answer()
    expect(waiting.openings.size).toBe(1)
    expect(sheetStack.isOpen('write-publish')).toBe(false)
  })

  it('a second press while the one kept through signing up waits: one sheet, with the name and link typed before', async () => {
    const { press, openings, answer } = await publishWaits({
      kept: { name: 'Kim Typed', handle: 'kim-typed' },
    })
    await press()
    expect(openings.size).toBe(0)
    await answer()
    expect(openings.size).toBe(1)
    const fields = Array.from(sheets().querySelectorAll('input'))
    expect(fields.map((field) => field.value)).toEqual([
      'Kim Typed',
      'kim-typed',
    ])
  })

  it('gives the words their full time after a slow name and link', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Slow Line', 'Words.', {
      serverId: articleId(9),
      baseUpdatedAt: 1000,
      syncedRev: 1,
    })
    const session = await DraftSession.open(
      {
        store: hoisted.store!,
        userId: 'user-b',
        account: hoisted.account!,
        storage: hoisted.storage!,
        sources: SOURCES,
        onChange: () => {},
      },
      { kind: 'local', localId }
    )
    sheetStack.open('write-publish', { session, shareLineLost: false })
    const { usePublish } = await import('@/hooks/write/usePublish')
    let sheet!: ReturnType<typeof usePublish>
    const Probe = () => {
      sheet = usePublish({ session, shareLineLost: false })
      return null
    }
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: fakeConvex },
          createElement(Probe)
        )
      )
    })
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
    hoisted.updateProfileMutation.mockResolvedValue(null)
    hoisted.publishMutation.mockResolvedValue({ slug: 'slow-line' })
    vi.spyOn(session, 'saveNow').mockImplementation(() => wait(6_000))
    let done = false
    await act(async () => {
      void sheet
        .publish({
          name: 'Writer B',
          saveHandle: async () => {
            await wait(PUBLISH_WAIT_MS - 1_000)
            return { username: 'writerb' }
          },
        })
        .then(() => (done = true))
      await vi.advanceTimersByTimeAsync(PUBLISH_WAIT_MS + 6_000)
      // Published: the copy on this device goes, in the store's own turns.
      for (let i = 0; i < 200 && !done; i++)
        await new Promise((r) => setImmediate(r))
    })
    expect(done).toBe(true)
    expect(sheet.failure).toBeNull()
    expect(hoisted.publishMutation).toHaveBeenCalledTimes(1)
    await session.close()
  })

  /** The words are in the page, open to keys. */
  const openToKeys = () => {
    const surface = main().querySelector('[data-testid="writing-surface"]')
    return !!surface && !surface.closest('[data-covered], [inert]')
  }
  const type = (...words: string[]) =>
    act(async () => hoisted.onBodyChange!(doc(...words)))
  /** The device goes offline or comes back, as a browser says it. */
  const network = (online: boolean) =>
    act(async () => {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: online,
      })
      window.dispatchEvent(new Event(online ? 'online' : 'offline'))
    })
  const surfaceEvent = (event: Event) =>
    act(async () => {
      main()
        .querySelector('[data-testid="writing-surface"]')!
        .dispatchEvent(event)
    })
  /** The session is over for this page (lib/auth/accountMove.ts): the editor
   * is asked to let the page load again, then the page is signed out. Whether
   * the draft was open to keys at any moment since, and the loads. */
  async function sessionIsOver(render: () => Promise<void>) {
    const load = vi.fn()
    const seen: boolean[] = []
    const held = await act(async () =>
      deferReload(load, { anotherAccount: false })
    )
    seen.push(openToKeys())
    hoisted.auth = { ...as(null), holds: null }
    await render()
    seen.push(openToKeys())
    for (const ms of [100, 400, 1_000, 3_000, 10_000]) {
      await flush(ms)
      seen.push(openToKeys())
    }
    return { held, open: seen.includes(true), loads: load.mock.calls.length }
  }

  it.each([
    [100, true],
    [900, true],
    [5_000, false],
  ])(
    'the session is over %i ms after the last letter: covered at once and for good, with every letter it took',
    async (quiet, held) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
      const render = await open(localId)
      await type('The last lette')
      expect(openToKeys()).toBe(true)
      hoisted.auth = { ...CHECKING, ended: true, holds: 'user-b' }
      await render()
      expect(covered(main())).toBe(true)
      await flush(quiet)
      const over = await sessionIsOver(render)
      expect(over).toEqual({ held, open: false, loads: held ? 1 : 0 })
      expect(await kept()).toEqual([
        { private: false, ownerId: 'user-b', words: 'The last lette' },
      ])
    }
  )

  it('signed out in another tab in the middle of a word: covered at once', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    await type('The last lette')
    expect(await sessionIsOver(render)).toEqual({
      held: true,
      open: false,
      loads: 1,
    })
    expect(await kept()).toEqual([
      { private: false, ownerId: 'user-b', words: 'The last lette' },
    ])
  })

  it('a letter still being composed: kept, and its end that never comes opens nothing and holds no load', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    await surfaceEvent(new CompositionEvent('compositionstart', BUBBLES))
    await type('Caf')
    hoisted.auth = { ...CHECKING, ended: true, holds: 'user-b' }
    await render()
    expect(covered(main())).toBe(true)
    // The browser ends what was being composed as the field is covered.
    await type('Caf\u00e9')
    const slot = emergencyCopies(hoisted.storage!).find(
      (r) => r.localId === localId
    )
    expect(JSON.stringify(slot?.doc)).toContain('Caf\u00e9')
    await flush(5_000)
    expect(await sessionIsOver(render)).toEqual({
      held: true,
      open: false,
      loads: 1,
    })
    expect(await kept()).toEqual([
      { private: false, ownerId: 'user-b', words: 'Caf\u00e9' },
    ])
  })

  it('words that no store takes: covered, never opened again, and the page stays with its warning', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    vi.spyOn(hoisted.store!, 'write').mockImplementation(
      () => new Promise(() => {})
    )
    hoisted.storage!.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
    await type('Stored nowhere')
    hoisted.auth = { ...CHECKING, ended: true, holds: 'user-b' }
    await render()
    await flush(CHECK_NOTICE_DELAY_MS + 60)
    expect(main().textContent).toContain(CHECK_COVER_UNSTORED)
    expect(await sessionIsOver(render)).toEqual({
      held: true,
      open: false,
      loads: 0,
    })
    expect(main().textContent).toContain('You are signed out')
    expect(main().textContent).toMatch(/not saved|not stored/i)
  })

  it('the Publish sheet is covered while the last words wait to be stored', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Words.')
    const render = await open(localId)
    await pressPublish()
    await type('Words and more.')
    expect(covered(sheets())).toBe(false)
    await act(async () => deferReload(vi.fn(), { anotherAccount: false }))
    hoisted.auth = { ...as(null), holds: null }
    await render()
    for (let left = 0; left < 200 && sheets().firstChild; left++) {
      expect(covered(sheets())).toBe(true)
      await flush(20)
    }
    expect(sheets().firstChild).toBeNull()
  })

  it('the same writer is confirmed: the same text, letter for letter, and they go on in it', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    await type('The last lette')
    const mounts = hoisted.surfaceMounts
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    expect(covered(main())).toBe(true)
    await flush(300)
    hoisted.auth = { ...as(WRITER), holds: 'user-b' }
    await render()
    expect(openToKeys()).toBe(true)
    expect(hoisted.surfaceMounts).toBe(mounts)
    expect((await kept())[0]!.words).toBe('The last lette')
    await type('The last letter kept.')
    await flush(3_000)
    expect((await kept())[0]!.words).toBe('The last letter kept.')
  })

  const key = (init: KeyboardEventInit) =>
    act(async () => {
      ;(document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { ...BUBBLES, ...init })
      )
    })
  const says = () => main().textContent!.includes(CHECK_COVER_TITLE)

  it('a key or a tap meant for the covered draft shows the notice at once, and is kept nowhere', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    const close = main().querySelector<HTMLElement>(
      '[aria-label="Close the editor"]'
    )!
    const tap = (at: Element) =>
      act(async () => {
        at.dispatchEvent(new Event('pointerdown', BUBBLES))
      })
    const wrap = () => main().querySelector('.qt-write__cover-wrap')!
    for (const [meant, press] of [
      [true, () => key({ key: 'r' })],
      [true, () => key({ key: 'Backspace' })],
      [true, () => key({ key: 'Unidentified' })],
      [true, () => tap(wrap())],
      [true, () => tap(document.body)],
      [false, () => key({ key: 'Shift' })],
      [false, () => key({ key: 'Tab' })],
      [false, () => key({ key: 'c', metaKey: true })],
      [false, () => tap(close)],
      [
        false,
        async () => {
          close.focus()
          await key({ key: 'Enter' })
          close.blur()
        },
      ],
    ] as const) {
      hoisted.auth = { ...CHECKING, holds: 'user-b' }
      await render()
      expect(says()).toBe(false)
      await press()
      expect(says()).toBe(meant)
      hoisted.auth = { ...as(WRITER), holds: 'user-b' }
      await render()
      expect(says()).toBe(false)
      // With the draft open again, a key is the draft's.
      await key({ key: 'r' })
      expect(says()).toBe(false)
    }
    expect((await kept())[0]!.words).toBe('Start')
  })

  it('a check that starts offline covers nothing: the writer goes on, on this device only, until there is an answer', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    await flush(2_500)
    // The account takes this writer's saves.
    expect(hoisted.account!.rows.size).toBe(1)
    const calls = hoisted.account!.calls.length
    expect(main().textContent).toContain('Saved')
    await network(false)
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    expect(openToKeys()).toBe(true)
    await flush(60_000)
    expect(openToKeys()).toBe(true)
    await type('Written on the train')
    await flush(3_000)
    expect(hoisted.account!.calls).toHaveLength(calls)
    expect(main().textContent).toContain('On this device')
    expect(main().textContent).not.toContain('Not in your account yet')
    expect((await kept())[0]).toEqual({
      private: false,
      ownerId: 'user-b',
      words: 'Written on the train',
    })

    // Back online, the check can be answered.
    await network(true)
    expect(covered(main())).toBe(true)
    await network(false)
    expect(openToKeys()).toBe(true)
    await network(true)
    hoisted.auth = { ...as(WRITER), holds: 'user-b' }
    await render()
    expect(openToKeys()).toBe(true)
    await flush(3_000)
    const sent = hoisted.account!.calls.slice(calls)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('Written on the train')
  })

  it('a check with no answer in ten seconds counts as offline, from its start and from each return of the network', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    await flush(CHECK_ANSWER_MS - 1)
    expect(covered(main())).toBe(true)
    await flush(1)
    expect(openToKeys()).toBe(true)
    // The answer that nobody may lift comes after all.
    await network(true)
    await flush(CHECK_ANSWER_MS - 1)
    expect(covered(main())).toBe(true)
    await flush(1)
    expect(openToKeys()).toBe(true)
    await type('A few words more')
    hoisted.auth = { ...CHECKING, ended: true, holds: 'user-b' }
    await render()
    expect(covered(main())).toBe(true)
    await flush(CHECK_ANSWER_MS * 3)
    expect(covered(main())).toBe(true)
    expect((await kept())[0]!.words).toBe('A few words more')
    // The writer signs in again in another tab: a new check, with its time.
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    await flush(CHECK_ANSWER_MS - 1)
    expect(covered(main())).toBe(true)
  })

  it.each([
    ['the server ended the session', { ended: true, holds: 'user-b' }],
    ['this browser holds another account’s sign-in', { holds: 'user-other' }],
    ['this browser holds no sign-in any more', { holds: null }],
  ])(
    'covered, offline too and for as long as it lasts, when %s',
    async (_name, state) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
      const render = await open(localId)
      await network(false)
      hoisted.auth = { ...CHECKING, holds: 'user-b' }
      await render()
      await type('Written offline')
      expect(openToKeys()).toBe(true)
      hoisted.auth = { ...CHECKING, ...state }
      await render()
      expect(covered(main())).toBe(true)
      await flush(CHECK_ANSWER_MS * 3)
      expect(covered(main())).toBe(true)
      await network(true)
      await network(false)
      expect(covered(main())).toBe(true)
      expect((await kept())[0]!.words).toBe('Written offline')
    }
  )

  it('a guest’s draft with a signed-in writer in it: open offline, covered once another sign-in is here', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words')
    hoisted.auth = { ...as(WRITER), holds: 'user-b' }
    const render = await open(localId)
    await network(false)
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    expect(openToKeys()).toBe(true)
    hoisted.auth = { ...CHECKING, holds: 'user-other' }
    await render()
    expect(covered(main())).toBe(true)
    await flush(CHECK_ANSWER_MS * 2)
    expect(covered(main())).toBe(true)
    expect(await kept()).toEqual([
      { private: false, ownerId: null, words: 'Guest words' },
    ])
  })

  it('a guest’s draft that becomes the writer’s own at the first letter, while no answer comes: stays open', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words')
    hoisted.auth = { ...as(WRITER), holds: 'user-b' }
    const render = await open(localId)
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    expect(covered(main())).toBe(true)
    await flush(CHECK_ANSWER_MS)
    expect(openToKeys()).toBe(true)
    await type('Guest words, and a letter')
    expect(openToKeys()).toBe(true)
    await flush(100)
    expect(openToKeys()).toBe(true)
    await type('Guest words, and a letter more')
    await flush(CHECK_ANSWER_MS)
    expect(await kept()).toEqual(
      expect.arrayContaining([
        { private: false, ownerId: null, words: 'Guest words' },
        {
          private: true,
          ownerId: 'user-b',
          words: 'Guest words, and a letter more',
        },
      ])
    )
    // The session ends: the draft is the writer's own now, and is covered.
    hoisted.auth = { ...CHECKING, ended: true, holds: 'user-b' }
    await render()
    expect(covered(main())).toBe(true)
  })

  it('a guest’s draft while a sign-in made in this browser gets no answer: open again after ten seconds, and its words stay here', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words')
    hoisted.auth = { ...as(null), holds: null }
    const render = await open(localId)
    const calls = hoisted.account!.calls.length
    hoisted.auth = { ...as(null), confirming: true, holds: 'user-b' }
    await render()
    await flush(CHECK_ANSWER_MS - 1)
    expect(covered(main())).toBe(true)
    await flush(1)
    expect(openToKeys()).toBe(true)
    await type('Guest words, and more')
    await flush(600)
    expect(await kept()).toEqual([
      { private: false, ownerId: null, words: 'Guest words, and more' },
    ])
    expect(hoisted.account!.calls).toHaveLength(calls)
  })

  it('a guest’s own Publish sheet stays open to them while their sign-in waits for its answer', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, null, 'Guest Draft', 'Guest words.')
    hoisted.auth = { ...as(null), holds: null }
    const render = await open(localId)
    await pressPublish()
    expect(covered(sheets())).toBe(false)
    hoisted.auth = { ...as(null), confirming: true, holds: 'user-b' }
    await render()
    expect(covered(main())).toBe(true)
    expect(covered(sheets())).toBe(false)
  })

  it('the answer is the same writer while they type on in the open draft: nothing is lost', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    await flush(CHECK_ANSWER_MS)
    await type('One')
    hoisted.auth = { ...as(WRITER), holds: 'user-b' }
    await render()
    expect(openToKeys()).toBe(true)
    await type('One two')
    await flush(5_000)
    expect(openToKeys()).toBe(true)
    expect((await kept())[0]!.words).toBe('One two')
  })

  it('the answer is another account while somebody types on in the open draft: covered, the words stay the first writer’s, nothing sent', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Start')
    const render = await open(localId)
    await flush(2_500)
    const calls = hoisted.account!.calls.length
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    await flush(CHECK_ANSWER_MS)
    await type('Typed with no answer')
    hoisted.auth = { ...as(OTHER), holds: 'user-other' }
    await render()
    expect(openToKeys()).toBe(false)
    await flush(5_000)
    expect(openToKeys()).toBe(false)
    expect(hoisted.account!.calls).toHaveLength(calls)
    expect((await kept())[0]).toEqual({
      private: false,
      ownerId: 'user-b',
      words: 'Typed with no answer',
    })
  })

  it('Publish and a picture during a check with the draft open: refused with the reason, nothing sent, no sign-up sheet', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Words.')
    const render = await open(localId)
    const calls = hoisted.account!.calls.length
    await network(false)
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    const publish = () =>
      act(async () => {
        Array.from(main().querySelectorAll('button'))
          .find((b) => b.textContent?.trim() === 'Publish')!
          .click()
      })
    const picture = () =>
      act(async () => {
        hoisted.onImageFile!(new File(['x'], 'x.png', { type: 'image/png' }))
      })
    const last = () => toastStore.get().at(-1)
    await publish()
    expect(last()?.title).toBe('Not published yet')
    expect(last()?.description).toBe(OFFLINE_WORDS)
    await picture()
    expect(hoisted.refuseSpy).toHaveBeenLastCalledWith(OFFLINE_FOR_PICTURES)
    // The network is there and gives no answer.
    await network(true)
    await flush(CHECK_ANSWER_MS)
    expect(openToKeys()).toBe(true)
    await publish()
    expect(last()?.description).toBe(CHECKING_FOR_PUBLISH)
    await picture()
    expect(hoisted.refuseSpy).toHaveBeenLastCalledWith(CHECKING_FOR_PICTURES)
    expect(sheetStack.get()).toHaveLength(0)
    expect(hoisted.uploadSpy).not.toHaveBeenCalled()
    expect(hoisted.account!.calls).toHaveLength(calls)
  })

  it.each([
    ['another account', OTHER, 0],
    ['no one', null, 0],
    ['another account, after ten seconds with no answer', OTHER, 1],
    ['no one, after ten seconds with no answer', null, 1],
  ])(
    'the check ends on %s: draft and Publish sheet are covered in the very draw that says so',
    async (_name, viewer, waits) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Keep hidden.')
      const render = await open(localId)
      await pressPublish()
      hoisted.auth = CHECKING
      await render()
      if (waits) await flush(CHECK_ANSWER_MS)
      expect([openToKeys(), covered(sheets())]).toEqual([!!waits, !waits])

      const looks: unknown[] = []
      atDraw = () => looks.push([openToKeys(), covered(sheets())])
      hoisted.auth = as(viewer)
      await render()
      atDraw = null
      expect(looks).toEqual([[false, true]])
    }
  )

  it('a Publish pressed in the sheet while no answer comes waits for it, and goes out once', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Words.', {
      serverId: articleId(5),
      baseUpdatedAt: 1000,
      syncedRev: 1,
    })
    hoisted.publishMutation.mockResolvedValue({ slug: 'private-title' })
    const render = await open(localId)
    await pressPublish()
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    await flush(CHECK_ANSWER_MS)
    expect(covered(sheets())).toBe(false)
    const press = Array.from(sheets().querySelectorAll('button')).find((b) =>
      /^Publish/.test(b.textContent!.trim())
    )!
    await act(async () => press.click())
    await flush(1_000)
    expect(hoisted.publishMutation).not.toHaveBeenCalled()

    hoisted.auth = { ...as(WRITER), holds: 'user-b' }
    await render()
    await flush(1_000)
    expect(hoisted.publishMutation).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['gone', false, 0],
    ['there', true, 1],
  ])(
    'a check that starts while Publish waits for the words: with the connection %s when the same writer is confirmed, it says so or goes out once',
    async (_name, connected, times) => {
      const localId = newLocalId()
      await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Words.', {
        serverId: articleId(6),
        baseUpdatedAt: 1000,
        syncedRev: 1,
      })
      hoisted.publishMutation.mockResolvedValue({ slug: 'private-title' })
      const render = await open(localId)
      await pressPublish()
      const { session } = sheetStack.get()[0]!.props as unknown as {
        session: DraftSession
      }
      let saved!: () => void
      vi.spyOn(session, 'saveNow').mockImplementationOnce(
        () => new Promise((done) => (saved = done))
      )
      const press = Array.from(sheets().querySelectorAll('button')).find((b) =>
        /^Publish/.test(b.textContent!.trim())
      )!
      await act(async () => press.click())
      hoisted.auth = { ...CHECKING, holds: 'user-b' }
      await render()
      await act(async () => saved())
      await flush(1_000)
      expect(hoisted.publishMutation).not.toHaveBeenCalled()

      hoisted.connected = connected
      hoisted.auth = { ...as(WRITER), holds: 'user-b' }
      await render()
      await flush(1_000)
      expect(hoisted.publishMutation).toHaveBeenCalledTimes(times)
      expect(sheets().textContent!.includes(OFFLINE_WORDS)).toBe(!connected)
    }
  )

  it('the Publish sheet stays open to its writer offline, and its Publish sends nothing before the answer', async () => {
    const localId = newLocalId()
    await seedOwnedDraft(localId, 'user-b', 'Private Title', 'Words.', {
      serverId: articleId(4),
      baseUpdatedAt: 1000,
      syncedRev: 1,
    })
    const render = await open(localId)
    await pressPublish()
    await network(false)
    hoisted.auth = { ...CHECKING, holds: 'user-b' }
    await render()
    expect(covered(sheets())).toBe(false)
    const press = Array.from(sheets().querySelectorAll('button')).find((b) =>
      /^Publish/.test(b.textContent!.trim())
    )!
    await act(async () => press.click())
    await flush(PUBLISH_WAIT_MS + 1_000)
    expect(hoisted.publishMutation).not.toHaveBeenCalled()
    await network(true)
    expect(covered(sheets())).toBe(true)
    hoisted.auth = { ...CHECKING, holds: 'user-other' }
    await render()
    await network(false)
    expect(covered(sheets())).toBe(true)
  })
})
