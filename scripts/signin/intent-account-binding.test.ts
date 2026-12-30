// @vitest-environment happy-dom
/**
 * Release 72 fail-closed kept-press account binding:
 *   - Authoritative sign-in account from `auth:signIn` (never `localStorage`)
 *     across password sign-in, create, EMAIL_IN_USE fallback, passkey sign-in,
 *     and passkey create.
 *   - Bound-page `take` (`useBoundAccount`, `takeIntent`, `takeIntentWithOrigin`):
 *     never reads `localStorage`, waits while unbound, drops pre-deploy and
 *     mismatched records.
 *   - Deliberate breaks 1–3:
 *       1. Corrupt `localStorage` with account B while A signs in -> A wins;
 *          missing / overlapped `auth:signIn` answer -> intent dropped.
 *       2. Bypass client take guard and invoke FollowButton / usePassageActions
 *          as B with A's `forAccount` -> server refuses `WRONG_ACCOUNT`,
 *          quiet stop with true UI state and zero toast/side-effects.
 *       3. Refusal in the middle while `PublishSheet` is open (both when draft
 *          is still only on device and when draft already reached account A) ->
 *          exact sentence, focus moved to notice, screen reader told once (no
 *          duplicate `role="alert"`), Publish hidden, sheet stays open.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexError } from 'convex/values'
import type { Id } from '@/convex/_generated/dataModel'
import {
  INTENT_KEY,
  clearIntent,
  followIntent,
  markIntentSignedIn,
  publishIntent,
  readIntent,
  saveIntent,
  takeIntent,
  takeIntentWithOrigin,
  tipIntent,
} from '@/lib/auth/intent'
import { intentTokenKey, onStorageChange } from '@/lib/auth/intentStore'
import { VisiblePair } from '@/lib/auth/privateView'
import { passkeyPublishHooks } from '@/lib/drafts/resumedPublish'
import { paymentsStore } from '@/lib/payments/store'
import { readRowsMemory } from '@/components/today/rowsMemory'

const convexMock = vi.hoisted(() => ({
  client: null as Record<string, unknown> | null,
  auth: { isLoading: false, isAuthenticated: false },
  mutations: [] as Array<{ name: string; args: unknown }>,
  failWith: null as unknown,
  keepFirstAnswer: null as unknown,
  keepFirstError: null as unknown,
  publishError: null as unknown,
  user: null as { _id: string; name?: string; username?: string } | null,
}))
const toasts = vi.hoisted(() => ({ calls: [] as unknown[] }))
const resumedMock = vi.hoisted(() => ({
  follow: null as {
    intent: { kind: 'follow'; writerId: string }
    created: boolean
    account: string
  } | null,
}))

vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  return {
    useConvex: () => convexMock.client,
    useConvexAuth: () => convexMock.auth,
    useMutation: (ref: unknown) => {
      const name = getFunctionName(ref as never)
      return async (args: unknown) => {
        convexMock.mutations.push({ name, args })
        if (name === 'handles:keepFirstProfile') {
          if (convexMock.keepFirstError) throw convexMock.keepFirstError
          return convexMock.keepFirstAnswer ?? { kept: true, username: 'alice' }
        }
        if (name === 'write:publish') {
          const err = convexMock.publishError
          if (err) throw err
          return {
            id: 'a1',
            slug: 'slug',
            contentHash: 'h',
            contentVersion: 1,
            updatedAt: 200,
          }
        }
        if (convexMock.failWith) throw convexMock.failWith
        return name === 'follows:set' ? { following: true } : 'hl1'
      }
    },
    useQuery_experimental: ({
      query,
      args,
    }: {
      query: unknown
      args: unknown
    }) => {
      if (args === 'skip') return { status: 'pending' }
      const name = String((query as { _name?: string })?._name ?? '')
      if (name.includes('follows'))
        return { status: 'success', data: { following: false } }
      return { status: 'success', data: convexMock.user }
    },
    useQuery: () => convexMock.user,
  }
})
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: false }),
}))
vi.mock('@/lib/convex/useSteadyQuery', async () => {
  const { getFunctionName } = await import('convex/server')
  return {
    useSteadyQuery: (ref: unknown, args: unknown) =>
      args !== 'skip' &&
      getFunctionName(ref as never) === 'users:getCurrentUser'
        ? convexMock.user
        : null,
  }
})
vi.mock('@/hooks/write/useSessionQuery', async () => {
  const { getFunctionName } = await import('convex/server')
  return {
    useSessionQuery: (ref: unknown) => {
      const name = getFunctionName(ref as never)
      if (name.includes('walletLink')) return null
      return convexMock.user
    },
  }
})
vi.mock('@/hooks/write/passkeyTips', () => ({
  useMyPasskeyAccount: () => ({ stage: 'none' }),
  usePasskeyTipsClosed: () => false,
  useWriterPasskeyAvailability: () => ({ turnOnTips: false }),
}))
vi.mock('@/hooks/write/usePasskeyPublish', () => ({
  usePasskeyPublish: () => ({
    offer: false,
    busy: false,
    limited: false,
    spent: false,
    signedIn: false,
    resend: false,
    note: null,
    press: () => {},
  }),
}))
vi.mock('@/hooks/profile/useHandleEditor', () => ({
  useHandleEditor: () => ({
    value: 'alice_new',
    handle: 'alice_new',
    status: 'available',
    error: null,
    setValue: () => {},
    save: async () => ({ username: 'alice_new' }),
  }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  usePathname: () => '/writer',
}))
vi.mock('@/shell/signIn', () => ({
  openSignIn: () => false,
  signInHref: () => '/signin',
}))
vi.mock('@/system/toast', () => ({
  showToast: (t: unknown) => toasts.calls.push(t),
}))
vi.mock('@/hooks/auth/useResumedIntent', async (original) => {
  const actual =
    await original<typeof import('@/hooks/auth/useResumedIntent')>()
  return {
    ...actual,
    useResumedIntentWithOrigin: (kind: string) =>
      kind === 'follow' && resumedMock.follow !== null
        ? resumedMock.follow
        : actual.useResumedIntentWithOrigin(kind as never),
  }
})

import { useBoundAccount } from '@/hooks/auth/useBoundAccount'
import { WriterFollow } from '@/components/writer/WriterFollow'
import { usePassageActions } from '@/hooks/passages/usePassageActions'
import PublishSheet from '@/components/write/sheets/PublishSheet'
import {
  WRONG_ACCOUNT_IN_ACCOUNT,
  WRONG_ACCOUNT_ON_DEVICE,
  usePublish,
} from '@/hooks/write/usePublish'
import { sheetStack } from '@/shell/sheetStack'
import type { DraftSession } from '@/lib/drafts/session'

const jwtFor = (user: string, session = 's1') =>
  `h.${btoa(JSON.stringify({ sub: `${user}|${session}` }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')}.s`

const TIP = tipIntent({
  path: '/alice/first-article',
  articleId: 'art1',
  passage: { text: 'One line.', startOffset: 0, endOffset: 9 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Alice',
})!

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://r72-test.convex.cloud')
  clearIntent()
  sessionStorage.clear()
  localStorage.clear()
  convexMock.client = null
  convexMock.auth = { isLoading: false, isAuthenticated: false }
  convexMock.mutations = []
  convexMock.failWith = null
  convexMock.keepFirstAnswer = null
  convexMock.keepFirstError = null
  convexMock.publishError = null
  convexMock.user = null
  toasts.calls = []
  resumedMock.follow = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllEnvs()
})

describe('Deliberate break 1: markIntentSignedIn and takeIntent never trust localStorage', () => {
  it('marks with the authoritative account from auth:signIn even if localStorage already holds account B', () => {
    const key = intentTokenKey()!
    localStorage.setItem(key, jwtFor('user-b'))
    expect(saveIntent(TIP, 1_000)).toBe(true)

    // Authoritative answer says user-a even though localStorage holds user-b.
    markIntentSignedIn('user-a', 1_100, { created: true })
    const raw = JSON.parse(sessionStorage.getItem(INTENT_KEY)!) as Record<
      string,
      unknown
    >
    expect(raw.signedIn).toBe(true)
    expect(raw.account).toBe('user-a')
    expect(JSON.stringify(raw)).not.toContain('user-b')
    expect(JSON.stringify(raw)).not.toContain('eyJ')

    // Page bound to user-b drops it immediately.
    expect(takeIntent('tip', TIP.path, 'user-b', 1_200)).toBeNull()
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
  })

  it('drops the kept intent when authoritative account is null or empty (missing answer or overlap)', () => {
    for (const missing of [null, '']) {
      expect(saveIntent(TIP, 1_000)).toBe(true)
      markIntentSignedIn(missing, 1_100, { created: true })
      expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
      expect(takeIntentWithOrigin('tip', TIP.path, 'user-a', 1_200)).toBeNull()
    }
  })

  it('waits while unbound (bound === null) without dropping or consuming createAttempt, then drops on mismatch or pre-deploy record', () => {
    expect(saveIntent(TIP, 1_000)).toBe(true)
    markIntentSignedIn('user-a', 1_100, { created: true })

    // Page not bound yet: wait, keep both record and createAttempt intact.
    expect(takeIntentWithOrigin('tip', TIP.path, null, 1_200)).toBeNull()
    expect(readIntent(1_200)).toEqual(TIP)

    // Once bound to user-a, succeeds with created: true and account: 'user-a'.
    expect(takeIntentWithOrigin('tip', TIP.path, 'user-a', 1_300)).toEqual({
      intent: TIP,
      created: true,
      account: 'user-a',
    })

    // Pre-deploy record with signedIn: true but no account field is dropped.
    expect(saveIntent(TIP, 2_000)).toBe(true)
    const planted = JSON.parse(sessionStorage.getItem(INTENT_KEY)!) as Record<
      string,
      unknown
    >
    sessionStorage.setItem(
      INTENT_KEY,
      JSON.stringify({ ...planted, signedIn: true })
    )
    expect(takeIntent('tip', TIP.path, 'user-a', 2_100)).toBeNull()
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
  })

  it('secondary storage event drops both unmarked and marked intents on cross-tab account change, preserves same-account refresh', () => {
    const key = intentTokenKey()!
    // Unmarked intent dropped on cross-tab sign-in (null -> user-b).
    expect(saveIntent(TIP, 1_000)).toBe(true)
    onStorageChange({ key, oldValue: null, newValue: jwtFor('user-b') })
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()

    // Marked intent for user-a survives same-account token refresh (user-a -> user-a).
    expect(saveIntent(TIP, 2_000)).toBe(true)
    markIntentSignedIn('user-a', 2_100)
    localStorage.setItem(key, jwtFor('user-a', 's2'))
    onStorageChange({
      key,
      oldValue: jwtFor('user-a', 's1'),
      newValue: jwtFor('user-a', 's2'),
    })
    expect(readIntent(2_200)).toEqual(TIP)

    // Cross-tab account switch (user-a -> user-b) drops it immediately.
    onStorageChange({
      key,
      oldValue: jwtFor('user-a', 's2'),
      newValue: jwtFor('user-b', 's3'),
    })
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
  })

  it('passkeyPublishHooks binds the created publish intent strictly to the authoritative account', () => {
    const page = '/write/l-k1'
    const hooks = passkeyPublishHooks({
      draftId: 'k1',
      path: () => page,
      close: () => {},
    })
    hooks.keep({ name: 'Alice', handle: 'alice_new' })
    // Null account (overlapping sign-in) drops the intent instead of marking.
    hooks.made(null)
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()

    // Valid authoritative account binds strictly to user-a.
    hooks.keep({ name: 'Alice', handle: 'alice_new' })
    hooks.made('user-a')
    expect(takeIntentWithOrigin('publish', page, 'user-b')).toBeNull()
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()

    hooks.keep({ name: 'Alice', handle: 'alice_new' })
    hooks.made('user-a')
    expect(takeIntentWithOrigin('publish', page, 'user-a')).toEqual({
      intent: publishIntent({
        path: page,
        draftId: 'k1',
        name: 'Alice',
        handle: 'alice_new',
      }),
      created: true,
      account: 'user-a',
    })
  })

  it('useBoundAccount fails closed when retired, unbound, or client/VisiblePair disagree', () => {
    const seen: (string | null)[] = []
    function Probe() {
      seen.push(useBoundAccount())
      return null
    }
    const draw = (pair: string | null) =>
      act(() =>
        root.render(
          createElement(
            VisiblePair.Provider,
            { value: pair },
            createElement(Probe)
          )
        )
      )

    // Unbound GatedConvexClient -> null (even if VisiblePair has a value).
    convexMock.client = { keepsToken: true, bound: undefined, retired: false }
    draw('user-a|s1')
    expect(seen.at(-1)).toBeNull()

    // Bound and matching -> 'user-a'.
    convexMock.client = { keepsToken: true, bound: 'user-a', retired: false }
    draw('user-a|s1')
    expect(seen.at(-1)).toBe('user-a')

    // Client bound to A, VisiblePair switched to B -> fails closed (null).
    draw('user-b|s2')
    expect(seen.at(-1)).toBeNull()

    // Retired client -> fails closed (null).
    convexMock.client = { keepsToken: true, bound: 'user-a', retired: true }
    draw('user-a|s1')
    expect(seen.at(-1)).toBeNull()
  })
})

describe('Deliberate break 2: server WRONG_ACCOUNT produces quiet stop with true UI state', () => {
  it('FollowButton: bypassed client check sends forAccount; WRONG_ACCOUNT stops quietly with no toast and no Today memory', async () => {
    const WRITER = 'w1' as Id<'users'>
    paymentsStore.set({ auth: 'signed-in', session: 'user-a|s1' })
    convexMock.failWith = new ConvexError({ code: 'WRONG_ACCOUNT' })
    resumedMock.follow = {
      intent: followIntent({
        path: '/writer',
        writerId: WRITER,
        writer: 'Clara',
      })!,
      created: false,
      account: 'user-a',
    }

    await act(async () => {
      root.render(
        createElement(WriterFollow, { writerId: WRITER, name: 'Clara' })
      )
    })

    // Sent forAccount to server, server refused WRONG_ACCOUNT.
    expect(convexMock.mutations).toEqual([
      {
        name: 'follows:set',
        args: { writerId: WRITER, on: true, forAccount: 'user-a' },
      },
    ])
    // True state: NOT following, zero toast, zero rowsMemory written.
    const btn = host.querySelector('button')!
    expect(btn.getAttribute('aria-label')).toBe('Follow Clara')
    expect(toasts.calls).toHaveLength(0)
    expect(readRowsMemory(localStorage).followed).toBeNull()
  })

  it('FollowButton: deliberate press sends forAccount and DOES show failure toast on WRONG_ACCOUNT', async () => {
    const WRITER = 'w1' as Id<'users'>
    paymentsStore.set({ auth: 'signed-in', session: 'user-a|s1' })
    convexMock.failWith = new ConvexError({ code: 'WRONG_ACCOUNT' })

    await act(async () => {
      root.render(
        createElement(WriterFollow, { writerId: WRITER, name: 'Clara' })
      )
    })
    await act(async () => {
      host.querySelector('button')!.click()
    })

    expect(convexMock.mutations).toEqual([
      {
        name: 'follows:set',
        args: { writerId: WRITER, on: true, forAccount: 'user-a' },
      },
    ])
    expect(host.querySelector('button')!.getAttribute('aria-label')).toBe(
      'Follow Clara'
    )
    expect(toasts.calls).toHaveLength(1)
    expect(readRowsMemory(localStorage).followed).toBeNull()
  })

  it('usePassageActions (keep): resumed keep stops quietly on WRONG_ACCOUNT; deliberate keep shows honest failure toast', async () => {
    convexMock.failWith = new ConvexError({ code: 'WRONG_ACCOUNT' })
    let latest: ReturnType<typeof usePassageActions> | null = null
    function Probe() {
      latest = usePassageActions({ quiet: true })
      return null
    }
    await act(async () => root.render(createElement(Probe)))
    const passage = {
      text: 'One line.',
      startOffset: 0,
      endOffset: 9,
      startContainerPath: '0/0',
      endContainerPath: '0/0',
    }
    // Resumed keep -> quiet stop (zero toast).
    const resumedId = await latest!.keep('art1', passage, {
      forAccount: 'user-a',
      quietOnWrongAccount: true,
    })
    expect(resumedId).toBeNull()
    expect(toasts.calls).toHaveLength(0)

    // Deliberate Keep press -> shows failure toast and does not save.
    const manualId = await latest!.keep('art1', passage, {
      forAccount: 'user-a',
      quietOnWrongAccount: false,
    })
    expect(manualId).toBeNull()
    expect(toasts.calls).toHaveLength(1)
    expect(convexMock.mutations).toHaveLength(2)
    expect(convexMock.mutations[0]!.args).toMatchObject({
      forAccount: 'user-a',
    })
    expect(convexMock.mutations[1]!.args).toMatchObject({
      forAccount: 'user-a',
    })
  })
})

describe('Deliberate break 3: refusal in the middle while PublishSheet is open', () => {
  // The page is signed in to account A: a draft of A's waits for that.
  beforeEach(() => {
    convexMock.auth = { isLoading: false, isAuthenticated: true }
  })

  function fakeSession(serverId: string | null): DraftSession {
    return {
      version: 1,
      serverId,
      localId: 'l-11111111-1111-4111-8111-111111111111',
      held: false,
      locked: false,
      wrongAccount: false,
      syncs: serverId !== null,
      status: { kind: 'saved' },
      editorDoc: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Enough words for a draft.' }],
          },
        ],
      },
      record: {
        title: 'A Good Title',
        baseUpdatedAt: 100,
        baseFingerprint: 'fp',
        ownerId: serverId ? 'user-a' : null,
        shareLine: null,
      },
      subscribe: () => () => {},
      saveNow: async () => {},
      settled: async () => {},
      forget: async () => {},
    } as unknown as DraftSession
  }

  it('draft already in account A (serverId !== null): keepFirstProfile succeeds for A, then write.publish hits WRONG_ACCOUNT -> 2-sentence focused notice, told once, CTA hidden', async () => {
    convexMock.client = { bound: 'user-a' }
    convexMock.user = {
      _id: 'user-a',
      name: '',
      username: 'q1111111111abcdef012',
    }
    convexMock.keepFirstAnswer = { kept: true, username: 'alice_new' }
    convexMock.publishError = new ConvexError({ code: 'WRONG_ACCOUNT' })
    const session = fakeSession('article-in-account-a')
    sheetStack.open('write-publish', { session })

    await act(async () => {
      root.render(
        createElement(PublishSheet, {
          open: true,
          close: () => {},
          props: {
            session,
            shareLineLost: false,
            kept: { name: 'Alice', handle: 'alice_new' },
            forAccount: 'user-a',
          },
        })
      )
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Both mutations carried forAccount: 'user-a'.
    expect(convexMock.mutations.map((m) => m.name)).toEqual([
      'handles:keepFirstProfile',
      'write:publish',
    ])
    expect(convexMock.mutations[0]!.args).toMatchObject({
      forAccount: 'user-a',
    })
    expect(convexMock.mutations[1]!.args).toMatchObject({
      forAccount: 'user-a',
    })

    // Exact 2-sentence notice (3rd sentence omitted because draft is already in A's account).
    expect(host.textContent).toContain(WRONG_ACCOUNT_IN_ACCOUNT)
    expect(host.textContent).not.toContain('still on this device')
    // Focus moved to the notice container; Notice has NO role="alert" so screen
    // readers announce it once via focus rather than twice.
    const focused = document.activeElement as HTMLElement | null
    expect(focused?.textContent).toContain(WRONG_ACCOUNT_IN_ACCOUNT)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    // Publish CTA is hidden while the sheet stays open for the writer to close.
    expect(
      [...host.querySelectorAll('button')].some(
        (b) => b.textContent?.trim() === 'Publish'
      )
    ).toBe(false)
    sheetStack.close('write-publish')
  })

  it('keepFirstProfile hits WRONG_ACCOUNT on open PublishSheet -> stops before write.publish, 2-sentence focused notice, told once', async () => {
    convexMock.client = { bound: 'user-a' }
    convexMock.user = {
      _id: 'user-a',
      name: '',
      username: 'q1111111111abcdef012',
    }
    convexMock.keepFirstError = new ConvexError({ code: 'WRONG_ACCOUNT' })
    const session = fakeSession('article-in-account-a')
    sheetStack.open('write-publish', { session })

    await act(async () => {
      root.render(
        createElement(PublishSheet, {
          open: true,
          close: () => {},
          props: {
            session,
            shareLineLost: false,
            kept: { name: 'Alice', handle: 'alice_new' },
            forAccount: 'user-a',
          },
        })
      )
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(convexMock.mutations.map((m) => m.name)).toEqual([
      'handles:keepFirstProfile',
    ])
    expect(convexMock.mutations[0]!.args).toMatchObject({
      forAccount: 'user-a',
    })
    expect(host.textContent).toContain(WRONG_ACCOUNT_IN_ACCOUNT)
    const focused = document.activeElement as HTMLElement | null
    expect(focused?.textContent).toContain(WRONG_ACCOUNT_IN_ACCOUNT)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    sheetStack.close('write-publish')
  })

  it('draft still only on device (serverId === null): WRONG_ACCOUNT produces the exact 3-sentence wording naming this device', async () => {
    convexMock.client = { bound: 'user-a' }
    convexMock.user = {
      _id: 'user-a',
      name: '',
      username: 'q1111111111abcdef012',
    }
    convexMock.keepFirstError = new ConvexError({ code: 'WRONG_ACCOUNT' })
    const session = fakeSession(null)
    let latest: ReturnType<typeof usePublish> | null = null
    function Probe() {
      latest = usePublish({
        session,
        shareLineLost: false,
        forAccount: 'user-a',
      })
      return null
    }
    await act(async () => root.render(createElement(Probe)))
    await act(async () => {
      await latest!.keepFirstProfile(
        { name: 'Alice', handle: 'alice_new' },
        'user-a'
      )
    })
    expect(latest!.wrongAccount).toBe(true)
    expect(latest!.failure).toBe(WRONG_ACCOUNT_ON_DEVICE)
  })

  it('a waited publish retry (after draft-changed) still carries the account of the first press', async () => {
    convexMock.client = { bound: 'user-a' }
    convexMock.user = { _id: 'user-a', name: 'Alice', username: 'alice' }
    let calls = 0
    const listeners = new Set<() => void>()
    const session = {
      ...fakeSession('article-in-account-a'),
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    } as unknown as DraftSession
    sheetStack.open('write-publish', { session })

    // First write.publish returns draft-changed (updatedAt: 150); second
    // (waited retry) returns WRONG_ACCOUNT after another account took over.
    const origError = convexMock.publishError
    Object.defineProperty(convexMock, 'publishError', {
      configurable: true,
      get() {
        calls++
        if (calls === 1) {
          queueMicrotask(() => {
            session.record.baseUpdatedAt = 150
            listeners.forEach((l) => l())
          })
          return new ConvexError({ code: 'draft-changed', updatedAt: 150 })
        }
        return new ConvexError({ code: 'WRONG_ACCOUNT' })
      },
    })

    let latest: ReturnType<typeof usePublish> | null = null
    function Probe() {
      latest = usePublish({
        session,
        shareLineLost: false,
      })
      return null
    }
    await act(async () => root.render(createElement(Probe)))
    await act(async () => {
      await latest!.publish(null)
    })

    Object.defineProperty(convexMock, 'publishError', {
      configurable: true,
      writable: true,
      value: origError,
    })

    // Both the initial call AND the waited retry carried 'user-a'.
    const pubCalls = convexMock.mutations.filter(
      (m) => m.name === 'write:publish'
    )
    expect(pubCalls).toHaveLength(2)
    expect(pubCalls[0]!.args).toMatchObject({
      baseUpdatedAt: 100,
      forAccount: 'user-a',
    })
    expect(pubCalls[1]!.args).toMatchObject({
      baseUpdatedAt: 150,
      forAccount: 'user-a',
    })
    expect(latest!.wrongAccount).toBe(true)
    expect(latest!.failure).toBe(WRONG_ACCOUNT_IN_ACCOUNT)
    sheetStack.close('write-publish')
  })
})
