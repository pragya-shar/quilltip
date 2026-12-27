// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import {
  SIGN_IN_STORAGE_UNAVAILABLE,
  STORAGE_PROBE_BYTES,
  STORAGE_PROBE_KEY,
  canSaveSignInStorage,
} from '@/lib/auth/storageProbe'
import { createFlow, type TabLock } from '@/components/newcomer/flow'
import type {
  GiftResult,
  NewcomerServices,
} from '@/components/newcomer/services'
import { words } from '@/components/newcomer/words'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const hoisted = vi.hoisted(() => ({
  passwordSubmit: vi.fn(),
  resetRequest: vi.fn(),
  resetVerify: vi.fn(),
  passkeyRun: vi.fn(),
  passkeyCancel: vi.fn(),
  passkeyState: 'ready' as
    | 'idle'
    | 'loading'
    | 'ready'
    | 'failed'
    | 'busy'
    | 'unavailable'
    | 'retired',
}))

vi.mock('next/navigation', () => ({
  usePathname: () => '/terms',
}))

vi.mock('@/components/signin/signin.css', () => ({}))
vi.mock('@/components/read/saveAccount.css', () => ({}))

vi.mock('@/shell/liveBalance', () => ({
  useLiveBalance: () => ({ auth: 'signed-out', balance: null }),
}))

vi.mock('@/shell/signOut/liveViewer', () => ({
  LiveSignOutViewer: ({ children }: { children: React.ReactNode }) => children,
}))

vi.mock('@/shell/SignOutWatch', () => ({
  SignOutWatch: () => null,
}))

vi.mock('@/components/providers/AuthSessionProvider', () => ({
  GatedConvexClient: class FakeConvexClient {
    address = 'https://blocked-storage.convex.cloud'
    options = {}
    setAuth = vi.fn()
    clearAuth = vi.fn()
    action = vi.fn()
    watchQuery = vi.fn()
    connectionState = vi.fn(() => ({ isWebSocketConnected: false }))
    close = vi.fn()
  },
  AuthSessionProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}))

vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: true }),
}))

vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => 'signed-out',
}))

vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))

vi.mock('@/hooks/auth/usePasskeyAuth', () => ({
  usePasskeyAuth: () => ({
    run: hoisted.passkeyRun,
    cancel: hoisted.passkeyCancel,
    pending: false,
    state: hoisted.passkeyState,
    failureOf: () => null,
  }),
}))

vi.mock('@/hooks/auth/usePasswordAuth', () => ({
  usePasswordAuth: () => ({
    submit: hoisted.passwordSubmit,
    pending: false,
  }),
}))

vi.mock('@/hooks/auth/usePasswordReset', () => ({
  usePasswordReset: () => ({
    requestCode: hoisted.resetRequest,
    setNewPassword: hoisted.resetVerify,
    pending: false,
    saving: false,
  }),
}))

type FailureMode =
  | 'reads-fail'
  | 'write-security'
  | 'write-quota'
  | 'large-write'

const FAILURE_MODES: readonly FailureMode[] = [
  'reads-fail',
  'write-security',
  'write-quota',
  'large-write',
]

function installStorageFailure(mode: FailureMode): () => void {
  const realDesc = Object.getOwnPropertyDescriptor(window, 'localStorage')
  if (mode === 'reads-fail') {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    })
    return () => {
      if (realDesc) Object.defineProperty(window, 'localStorage', realDesc)
      else delete (window as { localStorage?: unknown }).localStorage
    }
  }
  const realStorage = window.localStorage
  const origSet = realStorage.setItem.bind(realStorage)
  const spy = vi
    .spyOn(realStorage, 'setItem')
    .mockImplementation((key: string, value: string): void => {
      if (mode === 'write-security')
        throw new DOMException('The operation is insecure.', 'SecurityError')
      if (mode === 'write-quota')
        throw new DOMException(
          'The quota has been exceeded.',
          'QuotaExceededError'
        )
      if (mode === 'large-write' && String(value).length > 1024)
        throw new DOMException(
          'The quota has been exceeded.',
          'QuotaExceededError'
        )
      origSet(key, value)
    })
  return () => spy.mockRestore()
}

let host: HTMLDivElement | null = null
let root: Root | null = null

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount()
    })
    root = null
  }
  host?.remove()
  host = null
  hoisted.passwordSubmit.mockReset()
  hoisted.resetRequest.mockReset()
  hoisted.resetVerify.mockReset()
  hoisted.passkeyRun.mockReset()
  hoisted.passkeyCancel.mockReset()
  hoisted.passkeyState = 'ready'
  localStorage.clear()
})

describe('blocked browser storage on AppProviders', () => {
  it('renders AppProviders without throwing when window.localStorage getter throws SecurityError', async () => {
    const restore = installStorageFailure('reads-fail')
    try {
      const { AppProviders } = await import('@/shell/AppProviders')
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <AppProviders>
            <main>
              <h1>Terms of Service</h1>
            </main>
          </AppProviders>
        )
      })
      expect(host.textContent).toContain('Terms of Service')
    } finally {
      restore()
    }
  })

  it('renders AppProviders without throwing when localStorage.getItem throws SecurityError', async () => {
    const spy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new DOMException('Access denied.', 'SecurityError')
      })
    try {
      const { AppProviders } = await import('@/shell/AppProviders')
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <AppProviders>
            <main>
              <h1>Terms of Service</h1>
            </main>
          </AppProviders>
        )
      })
      expect(host.textContent).toContain('Terms of Service')
    } finally {
      spy.mockRestore()
    }
  })

  it('returns the exact window.localStorage reference when storage is available so cross-tab sync stays intact', async () => {
    const { authStorage } = await import('@/shell/prePaint')
    expect(authStorage()).toBe(window.localStorage)
  })

  it('fallback storage stays safe while blocked and persists tokens once storage is allowed again', async () => {
    const { authStorage } = await import('@/shell/prePaint')
    const restore = installStorageFailure('reads-fail')
    let fallback: ReturnType<typeof authStorage>
    try {
      fallback = authStorage()
      expect(fallback).toBeDefined()
      expect(fallback!.getItem('k')).toBeNull()
      expect(() => fallback!.setItem('k', 'v')).not.toThrow()
      expect(() => fallback!.removeItem('k')).not.toThrow()
    } finally {
      restore()
    }
    fallback!.setItem('__qt_recover_test', 'token-1')
    expect(window.localStorage.getItem('__qt_recover_test')).toBe('token-1')
    fallback!.removeItem('__qt_recover_test')
    expect(window.localStorage.getItem('__qt_recover_test')).toBeNull()
  })
})

describe('canSaveSignInStorage synchronous probe', () => {
  it('uses a fixed ~4 KB key that never begins with __convexAuth and cleans up in finally', () => {
    expect(STORAGE_PROBE_KEY.startsWith('__convexAuth')).toBe(false)
    expect(STORAGE_PROBE_BYTES).toBe(4096)
    const calls: Array<{ op: string; key: string; len?: number }> = []
    const store = {
      getItem(key: string) {
        calls.push({ op: 'get', key })
        return null
      },
      setItem(key: string, value: string) {
        calls.push({ op: 'set', key, len: value.length })
      },
      removeItem(key: string) {
        calls.push({ op: 'remove', key })
      },
    }
    expect(canSaveSignInStorage(store)).toBe(true)
    expect(calls).toEqual([
      { op: 'get', key: STORAGE_PROBE_KEY },
      { op: 'set', key: STORAGE_PROBE_KEY, len: 4096 },
      { op: 'get', key: STORAGE_PROBE_KEY },
      { op: 'remove', key: STORAGE_PROBE_KEY },
    ])
  })

  it('removes the probe key even when the read-back throws, and never falsely refuses when another tab removed it', () => {
    let removed = false
    let reads = 0
    const throwingReadBack = {
      getItem() {
        reads += 1
        if (reads === 2) throw new DOMException('Denied', 'SecurityError')
        return null
      },
      setItem() {},
      removeItem() {
        removed = true
      },
    }
    expect(canSaveSignInStorage(throwingReadBack)).toBe(false)
    expect(removed).toBe(true)

    // Another tab removed the shared key between write and read-back: getItem
    // returns null without throwing, so the probe still succeeds.
    const racingTab = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    }
    expect(canSaveSignInStorage(racingTab)).toBe(true)

    // Refuses when removeItem itself throws.
    const throwingRemove = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {
        throw new DOMException('blocked', 'SecurityError')
      },
    }
    expect(canSaveSignInStorage(throwingRemove)).toBe(false)
  })

  it.each(FAILURE_MODES)(
    'returns false for %s and retries cleanly once storage works again',
    (mode) => {
      const restore = installStorageFailure(mode)
      try {
        expect(canSaveSignInStorage()).toBe(false)
      } finally {
        restore()
      }
      expect(canSaveSignInStorage()).toBe(true)
      expect(localStorage.getItem(STORAGE_PROBE_KEY)).toBeNull()
    }
  )
})

describe('press-time storage probe across sign-in, sign-up, email code, and first tip', () => {
  const intent = tipIntent({
    path: '/tomas/ledger',
    articleId: 'art-1',
    writer: 'Tomas',
    amount: { cents: 100, display: '$1.00', short: '$1' },
    passage: {
      text: 'A single quiet sentence.',
      startOffset: 0,
      endOffset: 24,
    },
  })!

  function newcomerRig() {
    const createPasskey = vi.fn(async () => ({ passkey: { id: 'pk-1' } }))
    const openAccount = vi.fn(async () => ({
      account: { id: 'acc-1' },
    }))
    const prepare = vi.fn(async () => ({
      create: { challenge: 'ch-1' },
      mode: 'grant' as const,
      gift: { cents: 500, display: '$5.00', short: '$5' },
      perTip: { cents: 500, display: '$5.00', short: '$5' },
    }))
    const services: NewcomerServices = {
      support: () => 'yes',
      prepare,
      notePress: async () => 0.12,
      createPasskey,
      openAccount,
      deviceKey: vi.fn(async () => ({
        publicKey: 'GKEY',
        extractable: false,
      })),
      grantGift: vi.fn(async (): Promise<GiftResult> => ({ ok: true })),
      registerGiftKey: vi.fn(async () => ({ ok: true }) as const),
      giftKey: vi.fn(async () => ({ held: false }) as const),
      account: () => 'acct-1',
      forgetGiftKey: vi.fn(async () => {}),
    }
    const lock: TabLock = {
      take: vi.fn(() => true),
      release: vi.fn(),
    }
    const flow = createFlow({
      services,
      lock,
      ui: { open: vi.fn(), close: vi.fn() },
    })
    return { flow, services, lock, prepare, createPasskey, openAccount }
  }

  it.each(FAILURE_MODES)(
    'first tip refuses on %s with 0 prompts, 0 locks, unused challenge, and works on next press once repaired',
    async (mode) => {
      const { flow, lock, prepare, createPasskey, openAccount } = newcomerRig()
      flow.open(intent)
      await vi.waitFor(() =>
        expect(flow.get()).toEqual({ name: 'start', note: null })
      )
      expect(prepare).toHaveBeenCalledTimes(1)

      const restore = installStorageFailure(mode)
      try {
        flow.create()
        expect(flow.get()).toEqual({ name: 'start', note: 'storage' })
        expect(createPasskey).not.toHaveBeenCalled()
        expect(openAccount).not.toHaveBeenCalled()
        expect(lock.take).not.toHaveBeenCalled()
        expect(flow.prepared()).toBeTruthy()
      } finally {
        restore()
      }

      // Next press after repair uses the same unused prepared challenge.
      flow.create()
      expect(lock.take).toHaveBeenCalledTimes(1)
      expect(createPasskey).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledTimes(1)
    }
  )

  it('first tip skips the write probe for a signed-in start and keeps a second tab sheet unchanged across probe storage events', async () => {
    const signedInRig = newcomerRig()
    signedInRig.flow.open(intent, { signedIn: true })
    await vi.waitFor(() =>
      expect(signedInRig.flow.get()).toEqual({ name: 'start', note: null })
    )
    const restore = installStorageFailure('write-quota')
    try {
      signedInRig.flow.create()
      expect(signedInRig.lock.take).toHaveBeenCalledTimes(1)
      expect(signedInRig.flow.get().name).not.toBe('start')
    } finally {
      restore()
    }

    // Second tab with the first-tip sheet open hears both storage events from
    // another tab's probe (write and removal) and keeps its view unchanged.
    const tab2 = newcomerRig()
    tab2.flow.open(intent)
    await vi.waitFor(() =>
      expect(tab2.flow.get()).toEqual({ name: 'start', note: null })
    )
    tab2.flow.sessionChanged()
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_PROBE_KEY,
        newValue: '0'.repeat(STORAGE_PROBE_BYTES),
        oldValue: null,
        storageArea: window.localStorage,
      })
    )
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_PROBE_KEY,
        newValue: null,
        oldValue: '0'.repeat(STORAGE_PROBE_BYTES),
        storageArea: window.localStorage,
      })
    )
    tab2.flow.sessionChanged()
    expect(tab2.flow.get()).toEqual({ name: 'start', note: null })
    expect(tab2.createPasskey).not.toHaveBeenCalled()
  })

  it('FirstTip words match NoKeyTip verbatim for storage refusal', async () => {
    const { noteOf } = await import('@/components/read/sheets/NoKeyTip')
    expect(words.storage).toBe(noteOf('no-storage', false))
  })

  it.each(FAILURE_MODES)(
    'SignInForm (sign-in & create) refuses on %s with 0 backend calls, 0 passkey prompts, intact typed text, and retries after repair',
    async (mode) => {
      const { SignInForm } = await import('@/components/signin/SignInForm')
      for (const initialMode of ['sign-in', 'create'] as const) {
        hoisted.passwordSubmit.mockReset()
        hoisted.passkeyRun.mockReset()
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
        await act(async () => {
          root!.render(
            <SignInForm
              initialMode={initialMode}
              passkeyRegistration={true}
              onSignedIn={vi.fn()}
            />
          )
        })
        const emailInput =
          host.querySelector<HTMLInputElement>('input[name=email]')!
        const passwordInput = host.querySelector<HTMLInputElement>(
          'input[name=password]'
        )!
        emailInput.value = 'reader@example.test'
        passwordInput.value = 'Synthetic-pass-123'

        const restore = installStorageFailure(mode)
        try {
          // Password submit refused before backend call; typed fields preserved.
          await act(async () => {
            host!
              .querySelector<HTMLButtonElement>('button[type=submit]')!
              .click()
          })
          expect(hoisted.passwordSubmit).not.toHaveBeenCalled()
          expect(host.textContent).toContain(SIGN_IN_STORAGE_UNAVAILABLE)
          expect(emailInput.value).toBe('reader@example.test')
          expect(passwordInput.value).toBe('Synthetic-pass-123')

          // Passkey button on sign-in refused before run() / device prompt.
          if (initialMode === 'sign-in') {
            const passkeyBtn = Array.from(
              host.querySelectorAll<HTMLButtonElement>('button')
            ).find((b) => b.textContent?.includes('Sign in with a passkey'))!
            await act(async () => {
              passkeyBtn.click()
            })
            expect(hoisted.passkeyRun).not.toHaveBeenCalled()
            expect(host.textContent).toContain(SIGN_IN_STORAGE_UNAVAILABLE)
          }
        } finally {
          restore()
        }

        // After storage is repaired, a second press proceeds cleanly.
        hoisted.passwordSubmit.mockResolvedValueOnce({ ok: true })
        await act(async () => {
          host!.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
        })
        expect(hoisted.passwordSubmit).toHaveBeenCalledTimes(1)

        await act(async () => {
          root!.unmount()
        })
        host.remove()
        root = null
        host = null
      }
    }
  )

  it.each(FAILURE_MODES)(
    'ResetPassword (email code request & verify) refuses on %s with 0 backend calls, intact fields, and retries after repair',
    async (mode) => {
      const { ResetPassword } =
        await import('@/components/signin/ResetPassword')
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<ResetPassword />)
      })

      const emailInput =
        host.querySelector<HTMLInputElement>('input[name=email]')!
      emailInput.value = 'reader@example.test'

      let restore = installStorageFailure(mode)
      try {
        await act(async () => {
          host!.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
        })
        expect(hoisted.resetRequest).not.toHaveBeenCalled()
        expect(host.textContent).toContain(SIGN_IN_STORAGE_UNAVAILABLE)
        expect(emailInput.value).toBe('reader@example.test')
      } finally {
        restore()
      }

      // Switch to verify step and verify the email-code + new-password submit.
      const enterIt = Array.from(
        host.querySelectorAll<HTMLButtonElement>('button')
      ).find((b) => b.textContent?.includes('Enter it'))!
      await act(async () => {
        enterIt.click()
      })
      const vEmail = host.querySelector<HTMLInputElement>('input[name=email]')!
      const vCode = host.querySelector<HTMLInputElement>('input[name=code]')!
      const vPass = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      vEmail.value = 'reader@example.test'
      vCode.value = '12345678'
      vPass.value = 'Synthetic-new-pass-9'

      restore = installStorageFailure(mode)
      try {
        await act(async () => {
          host!.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
        })
        expect(hoisted.resetVerify).not.toHaveBeenCalled()
        expect(host.textContent).toContain(SIGN_IN_STORAGE_UNAVAILABLE)
        expect(vEmail.value).toBe('reader@example.test')
        expect(vCode.value).toBe('12345678')
        expect(vPass.value).toBe('Synthetic-new-pass-9')
      } finally {
        restore()
      }

      hoisted.resetVerify.mockResolvedValueOnce('done')
      await act(async () => {
        host!.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
      })
      expect(hoisted.resetVerify).toHaveBeenCalledTimes(1)
    }
  )

  it.each(FAILURE_MODES)(
    'usePasskeyPublish and SaveAccount refuse on %s with 0 prompts, exact wording, and retry after repair',
    async (mode) => {
      const { usePasskeyPublish } =
        await import('@/hooks/write/usePasskeyPublish')
      const { SaveAccount } = await import('@/components/read/SaveAccount')
      const keep = vi.fn()
      const drop = vi.fn()
      let latestPublish: ReturnType<typeof usePasskeyPublish> | null = null
      function Harness() {
        latestPublish = usePasskeyPublish(true, {
          keep,
          made: vi.fn(),
          drop,
        })
        return <SaveAccount onForm={vi.fn()} />
      }

      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Harness />)
      })

      const restore = installStorageFailure(mode)
      try {
        await act(async () => {
          latestPublish!.press({ name: 'Writer', handle: 'writer' })
        })
        expect(keep).not.toHaveBeenCalled()
        expect(hoisted.passkeyRun).not.toHaveBeenCalled()
        expect(latestPublish!.note).toBe(SIGN_IN_STORAGE_UNAVAILABLE)

        const saveBtn = host.querySelector<HTMLButtonElement>(
          'button.qt-receipt__save'
        )!
        await act(async () => {
          saveBtn.click()
        })
        expect(hoisted.passkeyRun).not.toHaveBeenCalled()
        expect(host.textContent).toContain(SIGN_IN_STORAGE_UNAVAILABLE)
      } finally {
        restore()
      }

      // Repair storage: both press paths now proceed to run().
      hoisted.passkeyRun.mockReturnValue(new Promise(() => {}))
      await act(async () => {
        latestPublish!.press({ name: 'Writer', handle: 'writer' })
      })
      expect(keep).toHaveBeenCalledTimes(1)
      expect(hoisted.passkeyRun).toHaveBeenCalledTimes(1)

      const saveBtn = host.querySelector<HTMLButtonElement>(
        'button.qt-receipt__save'
      )!
      await act(async () => {
        saveBtn.click()
      })
      expect(hoisted.passkeyRun).toHaveBeenCalledTimes(2)
    }
  )
})
