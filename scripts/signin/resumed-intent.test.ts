// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  INTENT_TTL_MS,
  clearIntent,
  markIntentSignedIn,
  saveIntent,
  tipIntent,
  type SignInIntent,
} from '@/lib/auth/intent'

// useResumedIntent on a page, with auth and the address stood in: it gives
// back the intent the person signed in with, once, on its own page.

const auth = vi.hoisted(() => ({ isLoading: false, isAuthenticated: false }))
// What the router says the path is; the address itself is the window's.
const at = vi.hoisted(() => ({ pathname: '/theo/leave-it-overnight' }))
/** The person is on `path`, and the router says so too. */
const go = (path: string) => {
  at.pathname = path
  window.history.replaceState(null, '', path)
}
vi.mock('convex/react', () => ({
  useConvexAuth: () => auth,
  useConvex: () => ({ bound: auth.isAuthenticated ? 'u1' : null }),
}))
vi.mock('next/navigation', () => ({ usePathname: () => at.pathname }))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const LINE = { text: 'Leave it overnight.', startOffset: 120, endOffset: 139 }
const intent = tipIntent({
  path: '/theo/leave-it-overnight',
  articleId: 'j57a8b9c0d1e2f3',
  passage: LINE,
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Theo Marsh',
})!

async function mount() {
  // A fresh module, as after a full page load.
  vi.resetModules()
  const { useResumedIntent } = await import('@/hooks/auth/useResumedIntent')
  const seen: (SignInIntent | null)[] = []
  function Page() {
    seen.push(useResumedIntent('tip'))
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(h(Page)))
  return { seen, root }
}

beforeEach(() => {
  clearIntent()
  auth.isAuthenticated = false
  go('/theo/leave-it-overnight')
})
afterEach(() => vi.useRealTimers())

describe('a resumed intent', () => {
  it('comes back once after sign-in, across a full page load', async () => {
    expect(saveIntent(intent)).toBe(true)
    // The page is loaded again, signed out: nothing yet.
    const before = await mount()
    expect(before.seen.at(-1)).toBeNull()
    await act(async () => before.root.unmount())
    // Signed in, on the same page: the intent, once.
    markIntentSignedIn('u1')
    auth.isAuthenticated = true
    const after = await mount()
    expect(after.seen.at(-1)).toEqual(intent)
    await act(async () => after.root.unmount())
    const again = await mount()
    expect(again.seen.at(-1)).toBeNull()
    await act(async () => again.root.unmount())
  })

  it('does nothing on another page, and leaves the intent there', async () => {
    saveIntent(intent)
    markIntentSignedIn('u1')
    auth.isAuthenticated = true
    go('/shelf')
    const other = await mount()
    expect(other.seen.at(-1)).toBeNull()
    await act(async () => other.root.unmount())
    go('/theo/leave-it-overnight')
    const own = await mount()
    expect(own.seen.at(-1)).toEqual(intent)
    await act(async () => own.root.unmount())
  })

  it('does nothing for an intent no sign-in in this tab followed', async () => {
    saveIntent(intent)
    auth.isAuthenticated = true
    const page = await mount()
    expect(page.seen.at(-1)).toBeNull()
    await act(async () => page.root.unmount())
  })

  it('does nothing once expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    saveIntent(intent)
    vi.setSystemTime(INTENT_TTL_MS + 1)
    auth.isAuthenticated = true
    const late = await mount()
    expect(late.seen.at(-1)).toBeNull()
    await act(async () => late.root.unmount())
  })
})

describe('a page that renames its own address in place', () => {
  // Write opens at /write/new and gives the draft its address without the
  // router (shell/renameAddress.ts): the router's path stays /write/new.
  const draft = '/write/l-0b8a2c4e-5f61-4a7b-9c3d-2e1f0a9b8c7d'

  it('the intent saved at the address is taken there, whatever the router says', async () => {
    vi.resetModules()
    const store = await import('@/lib/auth/intent')
    const { publishIntent } = await import('@/lib/drafts/signInIntent')
    const { useResumedIntentWithOrigin } =
      await import('@/hooks/auth/useResumedIntent')
    at.pathname = '/write/new'
    window.history.replaceState(null, '', draft)
    const kept = publishIntent({
      path: draft,
      draftId: draft.slice('/write/'.length),
      name: 'Noor Haddad',
      handle: 'noor_haddad',
    })!
    expect(store.saveIntent(kept)).toBe(true)
    // The create form's own success, in this page.
    store.markIntentSignedIn('u1', undefined, { created: true })
    auth.isAuthenticated = true
    const seen: unknown[] = []
    function Page() {
      seen.push(useResumedIntentWithOrigin('publish'))
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(h(Page)))
    expect(seen.at(-1)).toEqual({ intent: kept, created: true, account: 'u1' })
    await act(async () => root.unmount())
  })
  it('the plain hook takes the intent saved at the address, whatever the router says', async () => {
    const page = '/theo/leave-it-overnight'
    // The router still says where the page was before it renamed itself.
    at.pathname = '/theo/an-earlier-address'
    window.history.replaceState(null, '', page)
    expect(saveIntent(intent)).toBe(true)
    markIntentSignedIn('u1')
    auth.isAuthenticated = true
    const { seen, root } = await mount()
    expect(seen.at(-1)).toEqual(intent)
    await act(async () => root.unmount())
  })
})
