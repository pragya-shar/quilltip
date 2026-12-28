// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignOutWarning } from '@/shell/signOut'
import { SignOutControl } from '@/shell/signOut/SignOutControl'
import type { SignOutOutcome } from '@/shell/signOut/session'
import * as device from '@/shell/signOut/thisDevice'
import { SAVED_TIP_NOTE } from '@/shell/signOut/savedTipNote'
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

  it('with its code not loaded, says when a saved tip of this reader is dropped, and only then', async () => {
    const DROPPED =
      'Your saved tip is dropped when you next open Quilltip here with a connection.'
    const noted = (note: object) =>
      localStorage.setItem(
        SAVED_TIP_NOTE + '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
        JSON.stringify({ ends: Date.now() + 60_000, ...note })
      )
    setSignOutFlowLoader(() => Promise.reject(new Error('chunk failed')))
    try {
      act(() => root.render(control(async () => {})))
      await pressSignOut()
      expect(host.textContent).toContain('Sign-out did not load.')
      expect(host.textContent).not.toContain('saved tip')
      // An earlier reader's, which their own sign-out is still to drop.
      noted({ out: true })
      await pressSignOut()
      expect(host.textContent).not.toContain('saved tip')
      noted({})
      await pressSignOut()
      expect(host.textContent).toContain(DROPPED)
    } finally {
      setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
      localStorage.clear()
    }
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

  it('restores the warning and focuses Sign out on an unverified mount', () => {
    const signOut = vi.fn(async () => {})
    act(() =>
      root.render(
        createElement(SignOutControl, { signOut, initiallyUnverified: true })
      )
    )
    expect(host.textContent).toContain(
      'Sign-out could not be confirmed. You may still be signed in on this device. Try again.'
    )
    expect(document.activeElement).toBe(signOutButton())
    expect(signOut).not.toHaveBeenCalled()
  })

  it('reports a rejected fallback and allows retry', async () => {
    const onUnverified = vi.fn()
    const fallback = vi
      .spyOn(device, 'endOnThisDevice')
      .mockRejectedValueOnce(new Error('Could not clear storage'))
      .mockResolvedValueOnce(false)
    setSignOutFlowLoader(() => Promise.reject(new Error('chunk failed')))
    try {
      act(() =>
        root.render(
          createElement(SignOutControl, {
            signOut: async () => {},
            onUnverified,
          })
        )
      )
      expect(document.activeElement).not.toBe(signOutButton())
      await pressSignOut()
      const retry = () =>
        [...host.querySelectorAll('button')].find(
          (b) => b.textContent === 'Sign out on this device'
        )!
      await act(async () => retry().click())
      expect(onUnverified).toHaveBeenCalledTimes(1)
      expect(host.textContent).toContain(device.UNVERIFIED_SIGN_OUT)
      await act(async () => retry().click())
      expect(fallback).toHaveBeenCalledTimes(2)
      expect(onUnverified).toHaveBeenCalledTimes(2)
    } finally {
      fallback.mockRestore()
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
        const onUnverified = vi.fn()
        act(() =>
          root.render(
            createElement(SignOutControl, {
              signOut: async () => {},
              warnings: [drafts],
              onUnverified,
            })
          )
        )
        await pressSignOut()
        expect(onUnverified).toHaveBeenCalledTimes(1)
        expect(host.textContent).toContain('Sign-out could not be confirmed')
        expect(signOutButton().getAttribute('aria-disabled')).not.toBe('true')
        await pressSignOut()
        expect(leaveHere).toHaveBeenCalledTimes(2)
      } finally {
        setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
      }
    }
  )

  describe('an ending on this device only', () => {
    const BACK_TO_YOU = '/signin?returnTo=%2Fyou'
    let assign: ReturnType<typeof vi.spyOn>
    let replace: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
      replace = vi
        .spyOn(window.location, 'replace')
        .mockImplementation(() => {})
    })
    afterEach(() => {
      vi.restoreAllMocks()
      setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
    })
    /** Each way a sign-out ends here only: where it then goes. */
    const endings = {
      'the server did not confirm it': async () => {
        const flow = await import('@/shell/signOut/signOutFlow')
        setSignOutFlowLoader(async () => ({
          ...flow,
          leaveHere: async () => 'this-device' as const,
        }))
        return ['Sign out']
      },
      'its code did not load': async () => {
        setSignOutFlowLoader(() => Promise.reject(new Error('chunk failed')))
        return ['Sign out', 'Sign out on this device']
      },
    }
    const goesTo = async (
      ending: keyof typeof endings,
      signedOutTo?: string
    ) => {
      const presses = await endings[ending]()
      act(() =>
        root.render(
          createElement(SignOutControl, {
            signOut: async () => {},
            ...(signedOutTo === undefined ? {} : { signedOutTo }),
          })
        )
      )
      for (const name of presses)
        await act(async () => {
          ;[...document.querySelectorAll('button')]
            .find((b) => b.textContent === name)!
            .click()
          await vi.dynamicImportSettled()
        })
      await act(() => vi.waitFor(() => expect(replace).toHaveBeenCalled()))
      expect(replace).toHaveBeenCalledTimes(1)
      expect(assign).not.toHaveBeenCalled()
      return replace.mock.calls[0]![0]
    }

    for (const ending of Object.keys(endings) as (keyof typeof endings)[]) {
      it(`${ending}: the sign-in page keeps the way back it was given`, async () => {
        expect(await goesTo(ending, BACK_TO_YOU)).toBe(BACK_TO_YOU)
      })
      it(`${ending}: the sign-in page alone, where none was given`, async () => {
        expect(await goesTo(ending)).toBe('/signin')
      })
      it(`${ending}: the sign-in page, whatever other page was given`, async () => {
        expect(await goesTo(ending, '/library')).toBe('/signin')
      })
    }
  })

  describe('tells whether a sign-out is under way', () => {
    const press = (name: string) =>
      act(async () => {
        ;[...document.querySelectorAll('button')]
          .find((b) => b.textContent === name)!
          .click()
        await vi.dynamicImportSettled()
        await new Promise((done) => setTimeout(done, 20))
      })
    let told: boolean[]
    let outcome: SignOutOutcome | 'reject'
    let asks: boolean
    let assign: ReturnType<typeof vi.spyOn>
    let replace: ReturnType<typeof vi.spyOn>
    beforeEach(async () => {
      told = []
      outcome = 'confirmed'
      asks = false
      assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
      replace = vi
        .spyOn(window.location, 'replace')
        .mockImplementation(() => {})
      const flow = await import('@/shell/signOut/signOutFlow')
      setSignOutFlowLoader(async () => ({
        ...flow,
        checkSignOut: async () => ({
          userId: 'writer-1',
          sentences: asks ? ['2 drafts are only on this device.'] : [],
        }),
        leaveHere: async () => {
          if (outcome === 'reject') throw new Error('erase failed')
          return outcome
        },
      }))
    })
    afterEach(() => {
      vi.restoreAllMocks()
      setSignOutFlowLoader(() => import('@/shell/signOut/signOutFlow'))
    })
    const draw = (more: Partial<Parameters<typeof SignOutControl>[0]> = {}) =>
      act(() =>
        root.render(
          createElement(SignOutControl, {
            signOut: async () => {},
            onUnderWay: (underWay) => void told.push(underWay),
            ...more,
          })
        )
      )

    it('from the press, through the question, until the person stays', async () => {
      asks = true
      draw()
      expect(told).toEqual([false])
      await press('Sign out')
      expect(told).toEqual([false, true])
      await press('Stay')
      expect(told).toEqual([false, true, false])
    })

    it.each(['unverified', 'reject'] as const)(
      'until it could not be confirmed (%s), and again for the next try',
      async (end) => {
        outcome = end
        draw()
        await press('Sign out')
        expect(told).toEqual([false, true, false])
        outcome = 'confirmed'
        await press('Sign out')
        expect(told).toEqual([false, true, false, true])
      }
    )

    it('until its code did not load, and for good once this device is signed out', async () => {
      setSignOutFlowLoader(() => Promise.reject(new Error('chunk failed')))
      const fallback = vi
        .spyOn(device, 'endOnThisDevice')
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true)
      draw()
      await press('Sign out')
      expect(told).toEqual([false, true, false])
      await press('Sign out on this device')
      expect(told).toEqual([false, true, false, true, false])
      await press('Sign out on this device')
      expect(fallback).toHaveBeenCalledTimes(2)
      expect(told).toEqual([false, true, false, true, false, true])
    })

    it('until the page turns out not to go', async () => {
      assign.mockImplementation(() => {
        throw new Error('refused')
      })
      draw()
      await press('Sign out')
      expect(assign).toHaveBeenCalledTimes(1)
      expect(told).toEqual([false, true, false])
    })

    it('for good once signed out, for the page goes', async () => {
      draw()
      await press('Sign out')
      expect(assign).toHaveBeenCalledTimes(1)
      expect(told).toEqual([false, true])
      act(() => root.unmount())
      root = createRoot(host)
      told = []
      outcome = 'this-device'
      draw()
      await press('Sign out')
      expect(replace).toHaveBeenCalledWith('/signin')
      expect(told).toEqual([false, true])
    })

    it('with nobody to tell, the control does and shows the same', async () => {
      const run = async (onUnderWay?: (underWay: boolean) => void) => {
        const seen: string[] = []
        const look = () =>
          seen.push(document.body.innerHTML.replace(/_r_\w+_/g, 'id'))
        const onUnverified = vi.fn()
        draw({ onUnderWay, onUnverified })
        look()
        asks = true
        await press('Sign out')
        look()
        await press('Stay')
        await act(() => new Promise((done) => setTimeout(done, 250)))
        look()
        asks = false
        outcome = 'unverified'
        await press('Sign out')
        look()
        outcome = 'confirmed'
        await press('Sign out')
        look()
        act(() => root.unmount())
        root = createRoot(host)
        const calls = [onUnverified, assign].map((f) => f.mock.calls.length)
        assign.mockClear()
        return { seen, calls }
      }
      const alone = await run()
      expect(alone.calls).toEqual([1, 1])
      expect(new Set(alone.seen).size).toBeGreaterThan(2)
      expect(await run(() => {})).toEqual(alone)
    })
  })
})
