// @vitest-environment happy-dom
// Release 76 Commit 3: single-source approved superseded copy, open /signin
// reaction when another account arrives, EMAIL_IN_USE fallback copy, guest
// draft preservation on sign-out, and FirstTip superseded view.
vi.mock('@/components/signin/signin.css', () => ({}))
vi.mock('@/components/newcomer/newcomer.css', () => ({}))

import { IDBFactory } from 'fake-indexeddb'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { SupersededSignIn, type SupersededReason } from '@/lib/auth/moved'
import { openDeviceStore } from '@/lib/drafts/deviceStore'
import { clearSyncedRecords } from '@/lib/drafts/maintenance'
import { newLocalId, type DraftRecord } from '@/lib/drafts/record'

const BROWSER_SIGNED_IN_NOW = 'This browser is signed in now.'
const SIGNIN_KEEP_EMAIL_KEY = 'quilltip:signin-keep-email'

type SupersededSurface = 'plain' | 'tip' | 'publish' | 'follow' | 'keep'

const ADDRESS = 'https://fixture.test'
const JWT_KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

const h = vi.hoisted(() => ({
  gate: { url: 'https://fixture.test', bound: null, retired: false },
  send: vi.fn(
    async (
      _provider: string,
      _params: Record<string, unknown>
    ): Promise<{ signingIn: boolean; signedInAccount?: string }> => ({
      signingIn: true,
    })
  ),
  signOut: vi.fn(async () => {
    h.emailSeenDuringLeave = sessionStorage.getItem(SIGNIN_KEEP_EMAIL_KEY)
    localStorage.clear()
  }),
  back: vi.fn(),
  mark: vi.fn(),
  phase: 'signed-out' as 'loading' | 'signed-in' | 'signed-out',
  balanceAuth: 'signed-out' as 'loading' | 'signed-in' | 'signed-out',
  leaveOutcome: 'confirmed' as 'confirmed' | 'this-device' | 'unverified',
  signOutSentences: [] as string[],
  emailSeenDuringLeave: null as string | null,
}))

vi.mock('convex/react', () => ({ useConvex: () => h.gate }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: h.send, signOut: h.signOut }),
}))
vi.mock('@/components/signin/useGoBack', () => ({ useGoBack: () => h.back }))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => h.phase,
}))
vi.mock('@/components/signin/PasskeyChoice', () => ({
  PasskeyChoice: () => null,
}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: false }),
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => false,
}))
vi.mock('@/lib/auth/intentStore', async (original) => ({
  ...(await original<typeof import('@/lib/auth/intentStore')>()),
  markIntentSignedIn: h.mark,
}))
vi.mock('@/lib/auth/afterSignIn', () => ({ runAfterSignIn: async () => [] }))
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({ auth: h.balanceAuth, available: null }),
}))
vi.mock(
  '@/shell/signOut/session',
  async () => await import('@/lib/auth/accountMove')
)
vi.mock('@/shell/signOut/loadSignOutFlow', () => ({
  warmSignOutFlowWhenIdle: () => () => {},
  loadForSignOut: async () => ({
    checkSignOut: async () => ({
      userId: 'userA',
      sentences: h.signOutSentences,
    }),
    leaveHere: async (signOut: () => Promise<void>) => {
      await signOut()
      return h.leaveOutcome
    },
    SignOutDialog: ({
      onStay,
      onLeave,
    }: {
      onStay: () => void
      onLeave: () => void
    }) =>
      createElement(
        'div',
        { 'data-signout-dialog': '' },
        createElement('button', { type: 'button', onClick: onStay }, 'Stay'),
        createElement(
          'button',
          { type: 'button', onClick: onLeave },
          'Sign out anyway'
        )
      ),
  }),
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const { SignInPage } = await import('@/components/signin/SignInPage')
const { SignInForm } = await import('@/components/signin/SignInForm')
const { createFlow } = await import('@/components/newcomer/flow')
const { NewcomerError } = await import('@/components/newcomer/services')
const { FirstTip } = await import('@/components/newcomer/sheets/FirstTip')

let fetchBearers: string[] = []

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  fetchBearers = []
  h.send.mockReset()
  h.signOut.mockClear()
  h.back.mockClear()
  h.mark.mockClear()
  h.phase = 'signed-out'
  h.balanceAuth = 'signed-out'
  h.leaveOutcome = 'confirmed'
  h.signOutSentences = []
  h.emailSeenDuringLeave = null
  window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    const url = String(input)
    if (url === `${ADDRESS}/api/action`) {
      const auth = new Headers(init?.headers).get('Authorization') ?? ''
      fetchBearers.push(auth.replace(/^Bearer\s+/i, ''))
      return new Response(JSON.stringify({ status: 'success', value: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }) as typeof fetch)
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

describe('approved superseded copy matrix (single source of truth)', () => {
  const cases: Array<[SupersededSurface, SupersededReason, boolean, string]> = [
    [
      'plain',
      'another-account',
      false,
      'This browser is signed in to another account now.',
    ],
    [
      'plain',
      'signed-out',
      false,
      'This browser was signed out before your sign-in finished. Try again.',
    ],
    [
      'plain',
      'another-account',
      true,
      'Your account was created, but this browser is signed in to another account now.',
    ],
    [
      'plain',
      'signed-out',
      true,
      'Your account was created, but this browser was signed out. Sign in to use it.',
    ],
    [
      'tip',
      'another-account',
      false,
      'This browser is signed in to another account now. Nothing was sent.',
    ],
    [
      'tip',
      'signed-out',
      false,
      'This browser was signed out before your sign-in finished. Nothing was sent.',
    ],
    [
      'tip',
      'another-account',
      true,
      'Your account was created, but this browser is signed in to another account now. Nothing was sent.',
    ],
    [
      'tip',
      'signed-out',
      true,
      'Your account was created, but this browser was signed out. Nothing was sent.',
    ],
    [
      'publish',
      'another-account',
      false,
      'This browser is signed in to another account now. Nothing was published, and your words stay on this device.',
    ],
    [
      'publish',
      'signed-out',
      false,
      'This browser was signed out before your sign-in finished. Nothing was published, and your words stay on this device.',
    ],
    [
      'publish',
      'another-account',
      true,
      'Your account was created, but this browser is signed in to another account now. Nothing was published, and your words stay on this device.',
    ],
    [
      'publish',
      'signed-out',
      true,
      'Your account was created, but this browser was signed out. Nothing was published, and your words stay on this device.',
    ],
    [
      'follow',
      'another-account',
      false,
      'This browser is signed in to another account now. The follow was not added.',
    ],
    [
      'follow',
      'signed-out',
      false,
      'This browser was signed out before your sign-in finished. The follow was not added.',
    ],
    [
      'follow',
      'another-account',
      true,
      'Your account was created, but this browser is signed in to another account now. The follow was not added.',
    ],
    [
      'follow',
      'signed-out',
      true,
      'Your account was created, but this browser was signed out. The follow was not added.',
    ],
    [
      'keep',
      'another-account',
      false,
      'This browser is signed in to another account now. The line was not kept.',
    ],
    [
      'keep',
      'signed-out',
      false,
      'This browser was signed out before your sign-in finished. The line was not kept.',
    ],
    [
      'keep',
      'another-account',
      true,
      'Your account was created, but this browser is signed in to another account now. The line was not kept.',
    ],
    [
      'keep',
      'signed-out',
      true,
      'Your account was created, but this browser was signed out. The line was not kept.',
    ],
  ]

  it.each(cases)(
    '%s / %s / created=%s matches the exact approved sentence',
    async (surface, reason, created, expected) => {
      const mod = await import('@/lib/auth/supersededCopy')
      const actual = mod.supersededMessage(surface, reason, created)
      expect(actual).toBe(expected)
      expect(actual).not.toContain('Your press was not carried out')
      if (created && reason === 'signed-out') {
        expect(actual).not.toContain('before it finished')
      }
    }
  )
})

describe('Publish copy truth: unowned guest draft survives another tab sign-out', () => {
  it('clearSyncedRecords removes synced account drafts but keeps an unowned guest draft intact on this device', async () => {
    const store = await openDeviceStore({
      indexedDB: new IDBFactory(),
      storage: localStorage,
    })
    const guestId = newLocalId()
    const ownedId = newLocalId()
    const now = Date.now()
    const guestDraft: DraftRecord = {
      localId: guestId,
      serverId: null,
      ownerId: null,
      title: 'Unsaved guest piece',
      doc: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Words that must stay' }],
          },
        ],
      },
      rev: 2,
      syncedRev: null,
      baseFingerprint: null,
      baseUpdatedAt: null,
      shareLine: null,
      savedAt: now,
    }
    const ownedSynced: DraftRecord = {
      localId: ownedId,
      serverId: 'k'.repeat(32),
      ownerId: 'user-a',
      title: 'Synced piece',
      doc: { type: 'doc', content: [] },
      rev: 3,
      syncedRev: 3,
      baseFingerprint: 'fp',
      baseUpdatedAt: now,
      shareLine: null,
      savedAt: now,
    }
    await store.write(guestDraft, null)
    await store.write(ownedSynced, null)

    const removed = await clearSyncedRecords(store, localStorage)
    expect(removed).toBe(1)
    expect(await store.get(ownedId)).toBeNull()
    const kept = await store.get(guestId)
    expect(kept?.ownerId).toBeNull()
    expect(kept?.title).toBe('Unsaved guest piece')
    expect(JSON.stringify(kept?.doc)).toContain('Words that must stay')
  })
})

describe('SignInForm surface copy and EMAIL_IN_USE fallback', () => {
  it.each([
    [
      'follow',
      'another-account',
      false,
      'This browser is signed in to another account now. The follow was not added.',
    ],
    [
      'keep',
      'signed-out',
      true,
      'Your account was created, but this browser was signed out. The line was not kept.',
    ],
    [
      'publish',
      'signed-out',
      true,
      'Your account was created, but this browser was signed out. Nothing was published, and your words stay on this device.',
    ],
  ] as const)(
    'renders exact %s surface sentence on SupersededSignIn',
    async (surface, reason, created, expected) => {
      h.send.mockRejectedValueOnce(new SupersededSignIn(reason, created))
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      try {
        await act(async () =>
          root.render(
            createElement(SignInForm, {
              initialMode: created ? 'create' : 'sign-in',
              supersededSurface: surface,
              onSignedIn: h.back,
            })
          )
        )
        host.querySelector<HTMLInputElement>('input[name=email]')!.value =
          'writer@example.test'
        const pw = host.querySelector<HTMLInputElement>('input[name=password]')!
        pw.value = 'Synthetic-example-2'
        await act(async () => {
          host
            .querySelector('form')!
            .dispatchEvent(
              new Event('submit', { bubbles: true, cancelable: true })
            )
          await vi.dynamicImportSettled()
        })
        expect(host.textContent).toContain(expected)
        expect(pw.value).toBe('')
        expect(h.back).not.toHaveBeenCalled()
      } finally {
        act(() => root.unmount())
        host.remove()
      }
    }
  )

  it('EMAIL_IN_USE fallback never says "Your account was created" when superseded', async () => {
    h.send
      .mockRejectedValueOnce({ data: 'EMAIL_IN_USE' })
      .mockRejectedValueOnce(new SupersededSignIn('signed-out', false))

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          createElement(SignInForm, {
            initialMode: 'create',
            supersededSurface: 'follow',
            onSignedIn: h.back,
          })
        )
      )
      host.querySelector<HTMLInputElement>('input[name=email]')!.value =
        'existing@example.test'
      const pw = host.querySelector<HTMLInputElement>('input[name=password]')!
      pw.value = 'Synthetic-example-2'
      await act(async () => {
        host
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          )
        await vi.dynamicImportSettled()
      })
      expect(host.textContent).toContain(
        'This browser was signed out before your sign-in finished. The follow was not added.'
      )
      expect(host.textContent).not.toContain('Your account was created')
      expect(pw.value).toBe('')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})

describe('open /signin tab when another account arrives', () => {
  it('reacts on storage event without naming the other account, and Continue goes to returnTo with zero signIn calls', async () => {
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          createElement(SignInPage, {
            initialMode: 'sign-in',
            returnTo: '/write',
            plan: { kind: 'in-app', target: '/write' },
            passkeyRegistration: false,
            children: null,
          })
        )
      )
      expect(host.querySelector('form')).not.toBeNull()

      // Another tab signs in as account A.
      localStorage.setItem(JWT_KEY, jwt('userA|sA1'))
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: JWT_KEY,
            oldValue: null,
            newValue: jwt('userA|sA1'),
            storageArea: localStorage,
          })
        )
        await vi.dynamicImportSettled()
      })

      expect(host.querySelector('form')).toBeNull()
      await vi.waitFor(async () => {
        await act(async () => {
          await vi.dynamicImportSettled()
        })
        expect(host.textContent).toContain(BROWSER_SIGNED_IN_NOW)
      })
      expect(host.textContent).not.toContain('userA')
      expect(h.send).not.toHaveBeenCalled()

      const continueBtn = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Continue with the signed-in account'
      )
      expect(continueBtn).toBeTruthy()
      await act(async () => {
        continueBtn!.click()
      })
      expect(assign).toHaveBeenCalledWith('/write')
      expect(h.send).not.toHaveBeenCalled()
    } finally {
      act(() => root.unmount())
      host.remove()
      assign.mockRestore()
    }
  })

  it('pre-submit race (before storage event): blocks submit with zero signIn calls, clears password, and Sign out first keeps email only', async () => {
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          createElement(SignInPage, {
            initialMode: 'sign-in',
            returnTo: '/write',
            plan: { kind: 'in-app', target: '/write' },
            passkeyRegistration: false,
            children: null,
          })
        )
      )
      const emailInput =
        host.querySelector<HTMLInputElement>('input[name=email]')!
      const pwInput = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      emailInput.value = 'reader-b@example.test'
      pwInput.value = 'Secret-Password-9'

      // Another tab writes userA WITHOUT delivering a storage event yet.
      const tokA = jwt('userA|sA1')
      localStorage.setItem(JWT_KEY, tokA)

      await act(async () => {
        host
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          )
        await vi.dynamicImportSettled()
      })

      // Zero second session created; password cleared; choice panel shown.
      expect(h.send).not.toHaveBeenCalled()
      expect(pwInput.value).toBe('')
      await vi.waitFor(() =>
        expect(host.textContent).toContain(BROWSER_SIGNED_IN_NOW)
      )

      // Press "Sign out first": ends A's session on server, keeps email in
      // 1-shot sessionStorage, navigates back to /signin?returnTo=%2Fwrite.
      const signOutBtn = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Sign out first'
      )
      expect(signOutBtn).toBeTruthy()
      await act(async () => {
        signOutBtn!.click()
        await vi.dynamicImportSettled()
      })
      expect(fetchBearers).toEqual([tokA])
      expect(h.signOut).toHaveBeenCalledTimes(1)
      expect(sessionStorage.getItem(SIGNIN_KEEP_EMAIL_KEY)).toBe(
        'reader-b@example.test'
      )
      expect(assign).toHaveBeenCalledWith('/signin?returnTo=%2Fwrite')

      // Reloaded /signin restores typed email only, clears password, never auto-submits.
      act(() => root.unmount())
      const root2 = createRoot(host)
      try {
        await act(async () =>
          root2.render(
            createElement(SignInPage, {
              initialMode: 'sign-in',
              returnTo: '/write',
              plan: { kind: 'in-app', target: '/write' },
              passkeyRegistration: false,
              children: null,
            })
          )
        )
        const restoredEmail =
          host.querySelector<HTMLInputElement>('input[name=email]')!
        const restoredPw = host.querySelector<HTMLInputElement>(
          'input[name=password]'
        )!
        expect(restoredEmail.value).toBe('reader-b@example.test')
        expect(restoredPw.value).toBe('')
        expect(sessionStorage.getItem(SIGNIN_KEEP_EMAIL_KEY)).toBeNull()
        expect(h.send).not.toHaveBeenCalled()
      } finally {
        act(() => root2.unmount())
      }
    } finally {
      host.remove()
      assign.mockRestore()
    }
  })

  it('email filled without firing onChange (pre-hydration or autofill) is captured when AnotherAccountPanel replaces the form and kept BEFORE leaveHere runs', async () => {
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          createElement(SignInPage, {
            initialMode: 'sign-in',
            returnTo: '/write',
            plan: { kind: 'in-app', target: '/write' },
            passkeyRegistration: false,
            children: null,
          })
        )
      )
      // Mutate DOM value directly with no onChange event (pre-hydration / autofill).
      const emailInput =
        host.querySelector<HTMLInputElement>('input[name=email]')!
      const pwInput = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      emailInput.value = 'autofill-b@example.test'
      pwInput.value = 'Secret-Password-9'

      localStorage.setItem(JWT_KEY, jwt('userA|sA1'))
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: JWT_KEY,
            oldValue: null,
            newValue: jwt('userA|sA1'),
            storageArea: localStorage,
          })
        )
        await vi.dynamicImportSettled()
      })
      await vi.waitFor(() =>
        expect(host.textContent).toContain(BROWSER_SIGNED_IN_NOW)
      )

      const signOutBtn = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Sign out first'
      )
      expect(signOutBtn).toBeTruthy()
      await act(async () => {
        signOutBtn!.click()
        await vi.dynamicImportSettled()
      })

      // Kept email MUST already be written before leaveHere runs (so a reload
      // triggered during signOutEverywhere still restores it), and password is never kept.
      expect(h.emailSeenDuringLeave).toBe('autofill-b@example.test')
      expect(sessionStorage.getItem(SIGNIN_KEEP_EMAIL_KEY)).toBe(
        'autofill-b@example.test'
      )
      expect(JSON.stringify(sessionStorage)).not.toContain('Secret-Password-9')
    } finally {
      act(() => root.unmount())
      host.remove()
      assign.mockRestore()
    }
  })

  it('Sign out first keeps nothing on Stay and clears kept email on unverified sign-out', async () => {
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          createElement(SignInPage, {
            initialMode: 'sign-in',
            returnTo: '/write',
            plan: { kind: 'in-app', target: '/write' },
            passkeyRegistration: false,
            children: null,
          })
        )
      )
      const emailInput =
        host.querySelector<HTMLInputElement>('input[name=email]')!
      emailInput.value = 'stay-b@example.test'
      localStorage.setItem(JWT_KEY, jwt('userA|sA1'))
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: JWT_KEY,
            oldValue: null,
            newValue: jwt('userA|sA1'),
            storageArea: localStorage,
          })
        )
        await vi.dynamicImportSettled()
      })
      await vi.waitFor(() =>
        expect(host.textContent).toContain(BROWSER_SIGNED_IN_NOW)
      )

      // 1. Warning dialog -> Stay: leave() never runs, so email is never kept.
      h.signOutSentences = ['An unsaved draft stays on this device.']
      const signOutBtn = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Sign out first'
      )!
      await act(async () => {
        signOutBtn.click()
        await vi.dynamicImportSettled()
      })
      const stayBtn = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Stay'
      )!
      expect(stayBtn).toBeTruthy()
      await act(async () => {
        stayBtn.click()
      })
      expect(sessionStorage.getItem(SIGNIN_KEEP_EMAIL_KEY)).toBeNull()

      // 2. Confirmed in dialog, then leaveHere returns 'unverified': kept email is removed.
      h.leaveOutcome = 'unverified'
      await act(async () => {
        signOutBtn.click()
        await vi.dynamicImportSettled()
      })
      const anywayBtn = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Sign out anyway'
      )!
      await act(async () => {
        anywayBtn.click()
        await vi.dynamicImportSettled()
      })
      expect(h.emailSeenDuringLeave).toBe('stay-b@example.test')
      expect(sessionStorage.getItem(SIGNIN_KEEP_EMAIL_KEY)).toBeNull()
      expect(assign).not.toHaveBeenCalled()
    } finally {
      act(() => root.unmount())
      host.remove()
      assign.mockRestore()
    }
  })
})

describe('FirstTip superseded view', () => {
  it('shows exact tip superseded sentence with zero grants, zero saved tips, and stays open even when another tab signed in', async () => {
    const grantGift = vi.fn()
    const saveFirstTip = vi.fn()
    const close = vi.fn()
    const intent = tipIntent({
      path: '/writer-a/article-1',
      articleId: 'art-1',
      passage: null,
      writer: 'Writer A',
      amount: { cents: 100, display: '$1.00', short: '$1' },
    })!
    const services = {
      support: () => 'yes' as const,
      prepare: async () => ({
        create: {},
        mode: 'grant' as const,
        gift: { cents: 500, display: '$5.00', short: '$5' },
        perTip: { cents: 100, display: '$1.00', short: '$1' },
      }),
      createPasskey: async () => {
        throw new NewcomerError('superseded', undefined, {
          superseded: { reason: 'another-account', created: true },
        })
      },
      notePress: async () => 0.12,
      openAccount: vi.fn(),
      deviceKey: vi.fn(),
      grantGift,
      saveFirstTip,
      registerGiftKey: vi.fn(),
      giftKey: async () => ({ held: false as const }),
      account: () => null,
      forgetGiftKey: async () => {},
    }
    const flow = createFlow({
      services,
      ui: { open: vi.fn(), close },
      lock: { take: () => true, release: () => {} },
      canSaveStorage: () => true,
    })

    flow.open(intent)
    await vi.waitFor(() => expect(flow.get().name).toBe('start'))
    flow.create()
    await vi.waitFor(() =>
      expect(flow.get()).toEqual({
        name: 'superseded',
        reason: 'another-account',
        created: true,
      })
    )
    expect(grantGift).not.toHaveBeenCalled()
    expect(saveFirstTip).not.toHaveBeenCalled()

    // Even when Tab 2 signed in (auth === 'signed-in'), FirstTip MUST NOT
    // auto-close over the superseded view!
    h.balanceAuth = 'signed-in'
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          createElement(FirstTip, {
            props: { intent },
            close,
            open: true,
            openingKey: 1,
            live: services,
            flow: {
              ...flow,
              watch: () => () => {},
            } as unknown as Parameters<typeof FirstTip>[0]['flow'],
            view: flow.get(),
          })
        )
      )
      expect(close).not.toHaveBeenCalled()
      expect(host.textContent).toContain(
        'Your account was created, but this browser is signed in to another account now. Nothing was sent.'
      )
      expect(host.textContent).toContain('Keep reading')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})
