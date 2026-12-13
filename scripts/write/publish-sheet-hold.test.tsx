// @vitest-environment happy-dom
/**
 * The first-article form of the Publish sheet: Publish is held, with its
 * reason said once and carried by the button, until the name is given and
 * the link is checked free; a check with no answer says so; a name and link
 * kept through sign-up publish with no second press, and a taken one stops
 * with a free one filled in, never over what the writer typed meanwhile.
 */
import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  /** `handles.checkHandle` per link: undefined is no answer yet. */
  check: {} as Record<string, 'available' | 'taken' | undefined>,
  /** What `convex.query` answers for the nearest free link, held until
   * `release` is called. */
  release: null as null | (() => void),
  calls: [] as string[],
  /** What `handles.keepFirstProfile` answers ('fail': not reached). */
  keep: null as
    | null
    | 'fail'
    | { kept: true }
    | { kept: false; reason: string },
  /** Signed out: `users:getCurrentUser` answers null. */
  signedOut: false,
}))
vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  return {
    useConvex: () => ({
      query: (_ref: never, args: { handle: string }) =>
        new Promise((resolve) => {
          h.release = () =>
            resolve({
              status: args.handle.endsWith('_2') ? 'available' : 'taken',
            })
        }),
    }),
    useQuery: (ref: never, args: unknown) => {
      const name = getFunctionName(ref)
      if (name === 'users:getCurrentUser')
        return h.signedOut ? null : { _id: 'u5' }
      if (name === 'walletLink:getMyWalletLink') return { state: 'none' }
      if (name === 'passkeys:myPasskey') return null
      if (name === 'publishing:registrationState')
        return { state: 'unavailable', published: false }
      if (name === 'articles:getArticleById') return {}
      if (name === 'handles:checkHandle') {
        if (args === 'skip') return undefined
        const status = h.check[(args as { handle: string }).handle]
        return status ? { status } : undefined
      }
      return undefined
    },
    // The passkey offer's switch. This DOM has no WebAuthn, so the hook
    // never asks; were it asked, a pending answer still draws the email
    // sheet, which leads with the passkey only once the switch answers open.
    useQuery_experimental: ({ query }: { query: never }) =>
      getFunctionName(query) === 'permanentStorage:isEnabled'
        ? { status: 'success', data: false }
        : { status: 'pending' },
    // The session follows the account above (usePublish reads it only
    // with a session).
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: !h.signedOut }),
    useMutation: (ref: never) => {
      const name = getFunctionName(ref)
      return async (args: { handle?: string }) => {
        h.calls.push(name)
        if (name === 'handles:keepFirstProfile') {
          if (h.keep === 'fail') throw new Error('Connection lost')
          return h.keep?.kept ? { kept: true, username: args.handle } : h.keep
        }
        return null
      }
    },
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: async () => {}, signOut: async () => {} }),
  useAuthToken: () => null,
}))
vi.mock('@/shell/sheetStack', () => ({
  sheetStack: {
    get: () => [{ id: 'write-publish', open: true }],
    subscribe: () => () => {},
    open: () => true,
  },
}))

import PublishSheet from '@/components/write/sheets/PublishSheet'
import type { DraftSession } from '@/lib/drafts/session'

const session = {
  subscribe: () => () => {},
  version: 1,
  editorDoc: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Oak shelves.' }] },
    ],
  },
  record: {
    title: 'The shelf',
    shareLine: null,
    baseUpdatedAt: 1,
    baseFingerprint: 'f1',
  },
  status: { kind: 'saved' },
  held: false,
  serverId: 'a1',
  saveNow: async () => {},
  settled: async () => {},
  forget: async () => {},
} as unknown as DraftSession

let host: HTMLDivElement
let root: Root
const draw = (kept?: { name: string; handle: string }) =>
  act(async () =>
    root.render(
      createElement(PublishSheet, {
        props: {
          session,
          shareLineLost: false,
          ...(kept ? { kept } : {}),
          ...(h.signedOut ? { signIn: () => {} } : {}),
        },
        close: () => {},
      })
    )
  )
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const publishButton = () =>
  [...host.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Publish'
  )!
const field = (label: string) =>
  [...host.querySelectorAll('label')]
    .find((node) => node.textContent?.includes(label))
    ?.closest('.qt-field, div')
    ?.querySelector('input') as HTMLInputElement
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!.set!
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const reasonLine = () =>
  host.querySelector('.qt-write-publish__reason')?.textContent ?? ''
const buttonReason = () => {
  const ids = publishButton().getAttribute('aria-describedby') ?? ''
  return ids
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
}

beforeEach(() => {
  ;(session as unknown as { status: unknown }).status = { kind: 'saved' }
  vi.useFakeTimers()
  h.check = {}
  h.release = null
  h.calls = []
  h.keep = { kept: true }
  h.signedOut = false
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('Publish held until it can work', () => {
  it('no name: held, with the reason once under it and on the button', async () => {
    await draw()
    expect(publishButton().getAttribute('aria-disabled')).toBe('true')
    expect(reasonLine()).not.toBe('')
    expect(buttonReason()).toBe(reasonLine())
  })

  it('checking, then free: held while checking, pressable once free', async () => {
    await draw()
    await type(field('Name'), 'Noor Haddad')
    await wait(400)
    expect(publishButton().getAttribute('aria-disabled')).toBe('true')
    expect(reasonLine()).toBe('Checking that the link is free…')
    h.check.noor_haddad = 'available'
    await draw()
    expect(publishButton().getAttribute('aria-disabled')).toBeNull()
    expect(reasonLine()).toBe('')
  })

  it('a check with no answer says the link cannot be checked now, and stays held', async () => {
    await draw()
    await type(field('Name'), 'Noor Haddad')
    await wait(8_000)
    expect(publishButton().getAttribute('aria-disabled')).toBe('true')
    expect(reasonLine()).toMatch(/cannot be checked right now/)
  })

  it('taken: held, and the reason is said once (the field says it)', async () => {
    h.check.noor_haddad = 'taken'
    await draw()
    await type(field('Name'), 'Noor Haddad')
    await wait(400)
    expect(publishButton().getAttribute('aria-disabled')).toBe('true')
    expect(host.textContent).toContain('That link is taken. Try another.')
    expect(reasonLine()).toBe('')
  })
})

describe('kept through sign-up', () => {
  it('free: the account takes the name and the link, and Publish follows with no press', async () => {
    h.check.noor = 'available'
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(400)
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(100)
    expect(h.calls[0]).toBe('handles:keepFirstProfile')
    expect(h.calls).toContain('write:publish')
    // Saved once, by the account's own rule: not again by the press path.
    expect(h.calls).not.toContain('users:updateProfile')
    expect(h.calls).not.toContain('handles:changeHandle')
  })

  it('refused by the account (not new, or a chosen link): nothing saved or published, the fields filled in', async () => {
    for (const reason of ['not-new', 'has-link']) {
      h.calls = []
      h.keep = { kept: false, reason }
      h.check.noor = 'available'
      await act(async () => root.unmount())
      root = createRoot(host)
      await draw({ name: 'Noor', handle: 'noor' })
      await wait(400)
      await draw({ name: 'Noor', handle: 'noor' })
      await wait(100)
      expect(h.calls, reason).toEqual(['handles:keepFirstProfile'])
      expect(field('Name').value).toBe('Noor')
      expect(field('Your link').value).toBe('noor')
      expect(publishButton().getAttribute('aria-disabled')).toBeNull()
    }
  })

  it('free, with the draft still saving: the same press goes on (the publish waits for the save)', async () => {
    ;(session as unknown as { status: unknown }).status = { kind: 'saving' }
    h.check.noor = 'available'
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(400)
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(100)
    // Not stopped: the account takes the fields, and the publish waits for
    // the save.
    expect(h.calls).toContain('handles:keepFirstProfile')
  })

  it('the account not reached: nothing published, and it is said', async () => {
    h.keep = 'fail'
    h.check.noor = 'available'
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(400)
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(100)
    expect(h.calls).toEqual(['handles:keepFirstProfile'])
    expect(host.textContent).toContain(
      'Your name and link were not saved, and nothing was published. Press Publish to try again.'
    )
    expect(field('Your link').value).toBe('noor')
  })

  it('taken: a free one is filled in, not saved, and the words do not say it is yours', async () => {
    h.check.noor = 'taken'
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(400)
    await draw({ name: 'Noor', handle: 'noor' })
    await act(async () => h.release?.())
    await wait(10)
    expect(field('Your link').value).toBe('noor_2')
    expect(host.textContent).not.toMatch(/your link is now/)
    expect(h.calls).not.toContain('handles:changeHandle')
  })

  it('taken: a link typed while the free one is looked up is kept', async () => {
    h.check.noor = 'taken'
    await draw({ name: 'Noor', handle: 'noor' })
    await wait(400)
    await draw({ name: 'Noor', handle: 'noor' })
    await type(field('Your link'), 'my_own_link')
    await act(async () => h.release?.())
    await wait(10)
    expect(field('Your link').value).toBe('my_own_link')
  })
})

describe('signed out, the site checks the link', () => {
  const answers = (by: (handle: string) => Promise<unknown> | unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const { handle } = JSON.parse(String(init.body)) as { handle: string }
        const body = await by(handle)
        return new Response(JSON.stringify(body))
      })
    )
  beforeEach(() => {
    h.signedOut = true
  })
  afterEach(() => vi.unstubAllGlobals())

  it('free: said, and Publish can be pressed', async () => {
    answers(() => ({ status: 'available' }))
    await draw()
    await type(field('Name'), 'Noor Haddad')
    await wait(400)
    expect(host.textContent).toContain('That link is free.')
    expect(publishButton().getAttribute('aria-disabled')).toBeNull()
  })

  it('taken: said, and Publish is held', async () => {
    answers(() => ({ status: 'taken' }))
    await draw()
    await type(field('Name'), 'Noor Haddad')
    await wait(400)
    expect(host.textContent).toContain('That link is taken. Try another.')
    expect(publishButton().getAttribute('aria-disabled')).toBe('true')
  })

  it('no answer (unavailable, or too slow): checked when you publish, and Publish can be pressed', async () => {
    answers(() => ({ code: 'CHECK_UNAVAILABLE' }))
    await draw()
    await type(field('Name'), 'Noor Haddad')
    await wait(400)
    expect(host.textContent).toContain('Checked when you publish.')
    expect(publishButton().getAttribute('aria-disabled')).toBeNull()

    await act(async () => root.unmount())
    root = createRoot(host)
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError'))
            )
          )
      )
    )
    await draw()
    await type(field('Name'), 'Noor Haddad')
    await wait(400)
    expect(publishButton().getAttribute('aria-disabled')).toBe('true')
    await wait(5_100)
    expect(host.textContent).toContain('Checked when you publish.')
    expect(publishButton().getAttribute('aria-disabled')).toBeNull()
  })
})
