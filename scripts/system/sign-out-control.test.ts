// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignOutWarning } from '@/shell/signOut'
import { SignOutControl } from '@/shell/signOut/SignOutControl'
import { SignOutViewerContext } from '@/shell/signOut/viewer'
import {
  SIGN_OUT_LOAD_MS,
  setSignOutFlowLoader,
} from '@/shell/signOut/loadSignOutFlow'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  act(() => root.unmount())
  // A sheet's exit ends 200 ms after it closes (system/components/useModal):
  // let it end here, before this file's environment is torn down.
  await act(() => new Promise((done) => setTimeout(done, 250)))
  host.remove()
})

// Write's warning, as it would be: drafts on this device for this writer.
const drafts: SignOutWarning = {
  name: 'device drafts',
  check: async ({ userId }) =>
    userId === 'writer-1' ? '2 drafts are only on this device.' : null,
}

function control(
  signOut: () => Promise<void>,
  viewer?: () => Promise<string | null>
) {
  const node: ReactNode = createElement(SignOutControl, {
    signOut,
    warnings: [drafts],
    limitMs: 100,
  })
  return viewer
    ? createElement(SignOutViewerContext.Provider, { value: viewer }, node)
    : node
}
const signOutButton = () =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent === 'Sign out'
  )!
async function pressSignOut() {
  await act(async () => {
    signOutButton().click()
    await vi.dynamicImportSettled()
  })
}

describe('SignOutControl', () => {
  it("gives the warnings the signed-in user's id from the shell", async () => {
    const signOut = vi.fn(async () => {})
    act(() => root.render(control(signOut, async () => 'writer-1')))
    await pressSignOut()
    expect(document.body.textContent).toContain(
      '2 drafts are only on this device.'
    )
    expect(signOut).not.toHaveBeenCalled()
  })

  it('asks with no id when none is known, and signs out', async () => {
    const signOut = vi.fn(async () => {})
    act(() => root.render(control(signOut)))
    await pressSignOut()
    expect(document.body.textContent).not.toContain('only on this device')
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('a sign-out the server confirmed ends with a full load', async () => {
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    try {
      const signOut = vi.fn(async () => {})
      act(() => root.render(control(signOut)))
      await pressSignOut()
      await act(async () => {
        await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/'))
      })
    } finally {
      assign.mockRestore()
    }
  })

  it('never waits for an id that does not come', async () => {
    const signOut = vi.fn(async () => {})
    act(() => root.render(control(signOut, () => new Promise(() => {}))))
    await pressSignOut()
    await act(async () => {
      await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    })
  })

  it('says so when its code does not load, and Try again loads afresh', async () => {
    let tries = 0
    setSignOutFlowLoader(() => {
      tries += 1
      return Promise.reject(new Error('chunk failed'))
    })
    try {
      const signOut = vi.fn(async () => {})
      act(() => root.render(control(signOut)))
      await pressSignOut()
      expect(document.body.textContent).toContain('Sign-out did not load.')
      const buttons = () =>
        [...document.querySelectorAll('button')].map((b) => b.textContent)
      expect(buttons()).toContain('Try again')
      expect(buttons()).toContain('Sign out on this device')
      const before = tries
      await act(async () => {
        ;[...document.querySelectorAll('button')]
          .find((b) => b.textContent === 'Try again')!
          .click()
        await new Promise((done) => setTimeout(done, 50))
      })
      expect(tries).toBe(before + 1)
      expect(signOut).not.toHaveBeenCalled()
    } finally {
      setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
    }
  })

  it('lets a writer stay and immediately ask again', async () => {
    const signOut = vi.fn(async () => {})
    act(() => root.render(control(signOut, async () => 'writer-1')))
    await pressSignOut()
    const stay = () =>
      [...document.querySelectorAll('button')].find(
        (b) => b.textContent === 'Stay'
      )!
    await act(async () => stay().click())
    expect(signOutButton().getAttribute('aria-disabled')).not.toBe('true')
    await pressSignOut()
    expect(stay()).toBeTruthy()
    expect(signOut).not.toHaveBeenCalled()
  })

  it('times out a pending import and retries without waiting for it', async () => {
    const flow = await import('@/shell/signOut/signOutFlow')
    const loader = vi.fn(() => Promise.resolve(flow))
    loader.mockImplementationOnce(() => new Promise(() => {}))
    setSignOutFlowLoader(loader)
    vi.useFakeTimers()
    try {
      const signOut = vi.fn(async () => {})
      act(() => root.render(control(signOut, async () => 'writer-1')))
      await act(async () => signOutButton().click())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SIGN_OUT_LOAD_MS)
      })
      expect(host.textContent).toContain('Sign-out did not load.')
      expect(signOutButton().getAttribute('aria-disabled')).not.toBe('true')
      await act(async () => signOutButton().click())
      expect(loader).toHaveBeenCalledTimes(2)
      expect(document.body.textContent).toContain(
        '2 drafts are only on this device.'
      )
      expect(signOut).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
    }
  })

  it('ignores a late import after explicit device sign-out', async () => {
    const flow = await import('@/shell/signOut/signOutFlow')
    let release!: (value: typeof flow) => void
    setSignOutFlowLoader(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const signOut = vi.fn(async () => {})
    const replace = vi
      .spyOn(window.location, 'replace')
      .mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      act(() => root.render(control(signOut)))
      await act(async () => signOutButton().click())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SIGN_OUT_LOAD_MS)
      })
      expect(signOut).not.toHaveBeenCalled()
      vi.useRealTimers()
      await act(async () => {
        ;[...host.querySelectorAll('button')]
          .find((b) => b.textContent === 'Sign out on this device')!
          .click()
        await vi.dynamicImportSettled()
      })
      expect(replace).toHaveBeenCalledWith('/signin')
      const checkSignOut = vi.fn(flow.checkSignOut)
      await act(async () => release({ ...flow, checkSignOut }))
      expect(checkSignOut).not.toHaveBeenCalled()
      expect(signOut).toHaveBeenCalledTimes(1)
    } finally {
      replace.mockRestore()
      vi.useRealTimers()
      setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
    }
  })

  it.each(['reject', 'unverified'])(
    'shows a warning and allows an immediate retry after %s',
    async (failure) => {
      const flow = await import('@/shell/signOut/signOutFlow')
      const leaveHere = vi
        .fn<typeof flow.leaveHere>()
        .mockResolvedValue('unverified')
      if (failure === 'reject')
        leaveHere.mockRejectedValueOnce(new Error('erase failed'))
      setSignOutFlowLoader(async () => ({ ...flow, leaveHere }))
      try {
        act(() => root.render(control(async () => {})))
        await pressSignOut()
        expect(host.textContent).toContain('Sign-out could not be confirmed')
        expect(signOutButton().getAttribute('aria-disabled')).not.toBe('true')
        await pressSignOut()
        expect(leaveHere).toHaveBeenCalledTimes(2)
      } finally {
        setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
      }
    }
  )
})
