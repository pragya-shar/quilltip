// @vitest-environment happy-dom
/**
 * The Publish sheet's account reads and the session: the account's own
 * queries (its user, its wallet link, its passkey) go out only with a
 * session (hooks/write/useSessionQuery.ts).
 * - Signed out: none of them is read, and the sheet is signed out.
 * - A cold load, while the session is loading: the sheet is loading, never
 *   signed out (a signed-in writer never sees the sign-up form).
 * - Signing up from the signed-out sheet: signed out stays while the new
 *   account has not answered, so the form stays drawn; then its answers.
 * - The session moving to another account through a state the hook sees
 *   (loading, or a new account's first answer pending): nothing of the
 *   earlier account is shown; the sheet is loading until the new account
 *   answers.
 * - A token that names another account while the client stays signed in
 *   and still answers for the earlier one: the hook cannot see it, and
 *   shows what the client serves. The client's account check then drops
 *   the connection's session (lib/auth/gatedClient.ts), so the sheet goes
 *   signed out, never showing the new account's answers.
 * - A routine token refresh for the same account: the sheet never shows
 *   loading or signed out. With Convex Auth and the Convex client, a
 *   refresh does not pass through loading (measured on a local backend).
 *   Recovery after a rejected token (isRefreshing) keeps the answers too.
 */
import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const OWN = [
  'users:getCurrentUser',
  'walletLink:getMyWalletLink',
  'passkeys:myPasskey',
] as const

const h = vi.hoisted(() => ({
  auth: { isLoading: false, isAuthenticated: false } as {
    isLoading: boolean
    isAuthenticated: boolean
    isRefreshing?: boolean
  },
  /** The account's answers by query name; undefined: not answered yet. */
  answers: {} as Record<string, unknown>,
  /** Every query read in the last render (a skipped one is not read). */
  reads: [] as string[],
  /** The session token Convex Auth holds. */
  token: null as string | null,
  /** The app's Convex client, as the account check sees it. */
  client: {
    handed: null as string | null,
    moved: false,
    rechecks: 0,
    recheck() {
      h.client.rechecks++
    },
    forget() {},
    query: async () => null,
  },
  /** Whether the app's auth provider wraps the sheet. */
  provider: false,
}))

vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  return {
    useConvex: () => h.client,
    useConvexAuth: () => h.auth,
    useQuery_experimental: () => ({ status: 'pending' }),
    // As the real hook: a skipped query is not read and has no value.
    useQuery: (ref: never, args?: unknown) => {
      if (args === 'skip') return undefined
      const name = getFunctionName(ref)
      h.reads.push(name)
      return h.answers[name]
    },
    useMutation: () => async () => null,
  }
})
vi.mock('@convex-dev/auth/react', async (original) => ({
  ...(await original<typeof import('@convex-dev/auth/react')>()),
  useAuthToken: () => h.token,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  usePathname: () => '/write/a1',
}))
vi.mock('@/shell/sheetStack', () => ({
  sheetStack: {
    get: () => [{ id: 'write-publish', open: true }],
    subscribe: () => () => {},
    open: () => true,
  },
}))

import { api } from '@/convex/_generated/api'
import { AuthSessionProvider } from '@/components/providers/AuthSessionProvider'
import { useMyPasskeyAccount } from '@/hooks/write/passkeyTips'
import { usePublish } from '@/hooks/write/usePublish'
import { useSessionQuery } from '@/hooks/write/useSessionQuery'
import type { DraftSession } from '@/lib/drafts/session'

const session = {
  subscribe: () => () => {},
  version: 1,
  editorDoc: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Oak. Pine.' }] },
    ],
  },
  record: { title: 'The shelf', shareLine: null },
  status: { kind: 'saved' },
  held: false,
  serverId: 'a1',
  saveNow: async () => {},
  settled: async () => {},
  forget: async () => {},
} as unknown as DraftSession

let sheet: ReturnType<typeof usePublish> | null = null
let link: unknown
let passkey: string | undefined
function App() {
  sheet = usePublish({ session, shareLineLost: false })
  link = useSessionQuery(api.walletLink.getMyWalletLink)
  passkey = useMyPasskeyAccount().stage
  return null
}
let root: Root

/** Draws the sheet with this session and these answers; returns the
 * account's own queries read in that render. */
async function draw(
  auth: {
    isLoading: boolean
    isAuthenticated: boolean
    isRefreshing?: boolean
  },
  answers: Record<string, unknown>
) {
  h.auth = auth
  h.answers = {
    'publishing:registrationState': { state: 'unavailable', published: false },
    'articles:getArticleById': {},
    ...answers,
  }
  h.reads = []
  const app = createElement(App)
  await act(async () =>
    root.render(
      h.provider ? createElement(AuthSessionProvider, null, app) : app
    )
  )
  return OWN.filter((name) => h.reads.includes(name))
}

const LOADING = { isLoading: true, isAuthenticated: false }
const SIGNED_OUT = { isLoading: false, isAuthenticated: false }
const SIGNED_IN = { isLoading: false, isAuthenticated: true }
const kim = { _id: 'u1', name: 'Kim', username: 'kim' }
const noor = { _id: 'u5', name: 'Noor', username: 'noor' }
const account = (user: unknown) => ({
  'users:getCurrentUser': user,
  'walletLink:getMyWalletLink': { state: 'none', address: null },
  'passkeys:myPasskey': null,
})

/** A session token whose subject is `<user>|<session>`. */
const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

beforeEach(() => {
  root = createRoot(document.createElement('div'))
  h.token = null
  Object.assign(h.client, { handed: null, moved: false, rechecks: 0 })
  h.provider = false
})
afterEach(async () => {
  await act(async () => root.unmount())
})

describe('the Publish sheet and the session', () => {
  it('signed out: none of the account’s own queries is read, and the sheet is signed out', async () => {
    expect(await draw(SIGNED_OUT, account(kim))).toEqual([])
    expect(sheet!.signedOut).toBe(true)
    expect(sheet!.loading).toBe(false)
    expect(sheet!.user).toBeNull()
    expect(link).toBeNull()
    expect(passkey).toBe('none')
  })

  it('a cold load: loading while the session loads, never signed out, then the account', async () => {
    expect(await draw(LOADING, account(kim))).toEqual([])
    expect(sheet!.loading).toBe(true)
    expect(sheet!.signedOut).toBe(false)
    expect(sheet!.user).toBeUndefined()
    // The session is here; the account has not answered.
    expect(await draw(SIGNED_IN, {})).toEqual([...OWN])
    expect(sheet!.loading).toBe(true)
    expect(sheet!.signedOut).toBe(false)
    await draw(SIGNED_IN, account(kim))
    expect(sheet!.user).toEqual(kim)
    expect(sheet!.signedOut).toBe(false)
    expect(sheet!.loading).toBe(false)
  })

  it('signing up from the signed-out sheet: the form stays until the new account answers, then its answers', async () => {
    await draw(SIGNED_OUT, {})
    expect(sheet!.signedOut).toBe(true)
    // Signed up: the session changes; the account has not answered.
    expect(await draw(LOADING, {})).toEqual([])
    expect(await draw(SIGNED_IN, {})).toEqual([...OWN])
    expect(sheet!.user).toBeNull()
    expect(sheet!.signedOut).toBe(true)
    expect(sheet!.loading).toBe(false)
    expect(link).toBeNull()
    expect(passkey).toBe('none')
    await draw(SIGNED_IN, {
      ...account(noor),
      'walletLink:getMyWalletLink': { state: 'verified', address: 'G' },
      'passkeys:myPasskey': { backedUp: true, account: null },
    })
    expect(sheet!.user).toEqual(noor)
    expect(sheet!.signedOut).toBe(false)
    expect(link).toEqual({ state: 'verified', address: 'G' })
    expect(passkey).toBe('wallet')
  })

  it('the session moving to another account: nothing of the earlier account, loading until the new one answers', async () => {
    const kimsLink = { state: 'verified', address: 'GKIM' }
    await draw(SIGNED_IN, {
      ...account(kim),
      'walletLink:getMyWalletLink': kimsLink,
      'passkeys:myPasskey': { backedUp: true, account: null },
    })
    expect(sheet!.user).toEqual(kim)
    expect(link).toEqual(kimsLink)
    expect(passkey).toBe('wallet')
    // A new token: the session loads again, then is there before the new
    // account has answered.
    for (const auth of [LOADING, SIGNED_IN]) {
      await draw(auth, {})
      expect(sheet!.user).toBeUndefined()
      expect(link).toBeUndefined()
      expect(passkey).toBeUndefined()
      expect(sheet!.loading).toBe(true)
      expect(sheet!.signedOut).toBe(false)
    }
    await draw(SIGNED_IN, account(noor))
    expect(sheet!.user).toEqual(noor)
    expect(link).toEqual({ state: 'none', address: null })
    expect(passkey).toBe('none')
  })

  it('a routine token refresh for the same account: the sheet is never loading or signed out', async () => {
    for (let n = 0; n < 3; n++) {
      await draw(SIGNED_IN, account(kim))
      expect(sheet!.user).toEqual(kim)
      expect(sheet!.loading).toBe(false)
      expect(sheet!.signedOut).toBe(false)
      expect(link).toEqual({ state: 'none', address: null })
      expect(passkey).toBe('none')
    }
  })

  it('recovering after a rejected token, with the answers kept: the sheet is never loading or signed out', async () => {
    const RECOVERING = { ...SIGNED_IN, isRefreshing: true }
    for (const auth of [SIGNED_IN, RECOVERING, SIGNED_IN]) {
      await draw(auth, account(kim))
      expect(sheet!.user).toEqual(kim)
      expect(sheet!.loading).toBe(false)
      expect(sheet!.signedOut).toBe(false)
      expect(link).toEqual({ state: 'none', address: null })
      expect(passkey).toBe('none')
    }
  })

  it('signed-out memory ends once the account answers on this mount', async () => {
    await draw(SIGNED_OUT, {})
    await draw(SIGNED_IN, account(kim))
    await draw(SIGNED_IN, {})
    expect(sheet!.user).toBeUndefined()
    expect(sheet!.loading).toBe(true)
    expect(sheet!.signedOut).toBe(false)
    expect(link).toBeUndefined()
    expect(passkey).toBeUndefined()
  })

  it('a signed-in session whose account answers null is shown as that answer, not as loading', async () => {
    await draw(SIGNED_IN, account(kim))
    await draw(SIGNED_IN, {
      'users:getCurrentUser': null,
      'walletLink:getMyWalletLink': null,
      'passkeys:myPasskey': null,
    })
    expect(sheet!.user).toBeNull()
    expect(sheet!.loading).toBe(false)
    expect(sheet!.signedOut).toBe(true)
    expect(link).toBeNull()
    expect(passkey).toBe('none')
  })

  it('a token that names another account while the client still answers for the earlier one: the page shows that account until the connection drops it, never the new one', async () => {
    h.provider = true
    const kimsLink = { state: 'verified', address: 'GKIM' }
    const kims = {
      ...account(kim),
      'walletLink:getMyWalletLink': kimsLink,
      'passkeys:myPasskey': { backedUp: true, account: null },
    }
    h.token = token('u1|s1')
    await draw(SIGNED_IN, kims)
    h.client.handed = h.token
    expect(sheet!.user).toEqual(kim)
    // Another tab stores Noor's token over Kim's. The client still answers
    // as Kim, so the hook shows Kim's answers: the account the server acts
    // for on a press. The provider makes the connection fetch again through
    // the account check, which hands it no token.
    h.token = token('u5|s2')
    await draw(SIGNED_IN, kims)
    await act(() => new Promise((done) => setTimeout(done, 0)))
    expect(h.client.rechecks).toBe(1)
    expect(sheet!.user).toEqual(kim)
    expect(link).toEqual(kimsLink)
    expect(passkey).toBe('wallet')
    // The connection holds no session: the sheet is signed out, with none
    // of either account's answers.
    expect(await draw(SIGNED_OUT, kims)).toEqual([])
    expect(sheet!.signedOut).toBe(true)
    expect(sheet!.user).toBeNull()
    expect(link).toBeNull()
    expect(passkey).toBe('none')
  })
})
