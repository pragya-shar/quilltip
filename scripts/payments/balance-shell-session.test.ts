// @vitest-environment happy-dom
/**
 * The payments shell, mounted for the whole visit by the root layout: it
 * drops the last reader's figures as soon as another tab changes the
 * session token, and its "Try again" loads the engine again after a
 * failure.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  engineCode,
  PaymentsShell,
} from '../../components/payments/PaymentsShell'
import { viewsOf } from '../../lib/payments/runtime'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { BalanceView } from '../../lib/payments/types'
import { A, B, storageEvent, writeToken } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom has no Web Locks; the send queue needs one.
installWebLocks()

vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
}))
vi.mock('next/navigation', () => ({ usePathname: () => '/pocket' }))
vi.mock('../../components/payments/PaymentsEngine', () => ({
  PaymentsEngine: () => null,
}))

const READY = { status: 'ready' } as BalanceView

let root: Root | null = null
afterEach(async () => {
  // A new browser for the next test: no lock left held by a send that
  // never ends.
  freshWebLocks()
  await act(async () => root?.unmount())
  root = null
  window.localStorage.clear()
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  paymentsStore.set({ engine: 'idle' })
})

async function mountShell() {
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(h(PaymentsShell)))
}

/** Resolves when the store's engine state is `state`: driven by the store's
 * own signal, with no wall-clock limit of its own. */
function engineReaches(state: string) {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (paymentsStore.get().engine !== state) return false
      off()
      resolve()
      return true
    }
    const off = paymentsStore.subscribe(check)
    check()
  })
}

/** Each load of the engine's code, answered by the test: the first fails,
 * every later one loads. */
function engineFailsOnce() {
  let loads = 0
  const spy = vi.spyOn(engineCode, 'load').mockImplementation(() => {
    loads += 1
    return loads === 1
      ? Promise.reject(new Error('chunk failed to load'))
      : Promise.resolve({
          PaymentsEngine: () => null,
        } as unknown as Awaited<ReturnType<typeof engineCode.load>>)
  })
  return { loads: () => loads, restore: () => spy.mockRestore() }
}

describe('Try again', () => {
  it('loads the engine again when the shell is mounted', async () => {
    const code = engineFailsOnce()
    try {
      const failed = engineReaches('failed')
      await mountShell()
      await act(async () => failed)
      const ready = engineReaches('ready')
      await act(async () => paymentsStore.retry())
      await act(async () => ready)
      expect(code.loads()).toBe(2)
    } finally {
      code.restore()
    }
  })

  it('loads the engine again when Try again comes before the failure is rendered', async () => {
    // A slow device: the press lands after the load failed and before the
    // shell has rendered that failure.
    const code = engineFailsOnce()
    try {
      const pressed = new Promise<void>((resolve) => {
        const off = paymentsStore.subscribe(() => {
          if (paymentsStore.get().engine !== 'failed') return
          off()
          queueMicrotask(() => {
            paymentsStore.retry()
            resolve()
          })
        })
      })
      const ready = engineReaches('ready')
      await mountShell()
      // Outside act: React works through its own scheduler here, as in a
      // browser (inside act, the shell's next render waits for act to end).
      await pressed
      await ready
      expect(code.loads()).toBe(2)
    } finally {
      code.restore()
    }
  })

  it('loads the engine again when Try again comes in the same moment as the failure', async () => {
    // A listener of the store presses Try again while the failure is still
    // being recorded.
    const code = engineFailsOnce()
    try {
      const off = paymentsStore.subscribe(() => {
        if (paymentsStore.get().engine !== 'failed') return
        off()
        paymentsStore.retry()
      })
      const ready = engineReaches('ready')
      await mountShell()
      await ready
      expect(code.loads()).toBe(2)
    } finally {
      code.restore()
    }
  })
})

describe('the payments shell and the session token', () => {
  /** A's figures, published by an engine claimed for A. */
  async function readerA() {
    writeToken(A)
    await mountShell()
    expect(paymentsStore.get().session).toBe(A)
    await act(async () => {
      paymentsActions.claim(A)
      paymentsStore.set({ balance: READY })
    })
    expect(viewsOf(paymentsStore.get()).balance).toBe(READY)
  }
  const hidden = () => {
    expect(paymentsStore.get().session).toBe(B)
    expect(paymentsStore.get().owner).toBeNull()
    expect(viewsOf(paymentsStore.get()).balance.status).toBe('loading')
  }

  it('drops the last reader’s figures when another tab signs in as someone else', async () => {
    await readerA()
    // Another tab writes B's token; this tab hears a storage event.
    await act(async () => {
      writeToken(B)
      storageEvent()
    })
    hidden()
  })

  it('reads the token again when another tab clears all of storage (a null key)', async () => {
    await readerA()
    await act(async () => {
      window.localStorage.clear()
      storageEvent(null)
    })
    expect(paymentsStore.get().session).toBeNull()
    expect(paymentsStore.get().owner).toBeNull()
    expect(viewsOf(paymentsStore.get()).balance.status).toBe('loading')
  })

  it('ignores a storage event for another deployment’s key', async () => {
    await readerA()
    await act(async () => storageEvent('__convexAuthJWT_aaaolddeployment'))
    expect(viewsOf(paymentsStore.get()).balance).toBe(READY)
  })

  it('reads the token again on focus, with no storage event', async () => {
    await readerA()
    writeToken(B)
    await act(async () => window.dispatchEvent(new Event('focus')))
    hidden()
  })

  it('reads the token again when the page becomes visible', async () => {
    await readerA()
    writeToken(B)
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    hidden()
  })

  it('reads the token again when the page is shown from the back-forward cache', async () => {
    await readerA()
    writeToken(B)
    await act(async () => window.dispatchEvent(new Event('pageshow')))
    hidden()
  })

  it('reads the token again when the engine claims a pair it did not name', async () => {
    await mountShell()
    expect(paymentsStore.get().session).toBeNull()
    // A sign-in in this tab writes the token; the engine claims that pair.
    writeToken(A)
    await act(async () => paymentsActions.claim(A))
    expect(paymentsStore.get().session).toBe(A)
  })

  it('stops reading once unmounted', async () => {
    await readerA()
    await act(async () => root?.unmount())
    root = null
    writeToken(B)
    window.dispatchEvent(new Event('focus'))
    expect(paymentsStore.get().session).toBe(A)
  })
})
