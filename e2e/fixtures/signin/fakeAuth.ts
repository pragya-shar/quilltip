import { useSyncExternalStore } from 'react'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { passwordMeetsRule } from '../../../lib/validations/password-rules'

// Stands in for Convex Auth in the sign-in fixture, behind the same two
// imports the app uses ('@convex-dev/auth/react' and 'convex/react'). The
// session lives in sessionStorage, so it survives the full page load after
// /signin. One account exists: reader@example.com / Correct1horse.
//   ?offline     every sign-in fails as a network error
//   ?slow-confirm  the backend answers the new token after 1.2 s
//   ?as-reader   the page opens signed in as reader@example.com
//   ?auth-gate   each sign-in call waits until the test calls
//                window.releaseAuth() (once per call)
//   ?sign-out=unanswered  the server never answers a sign-out; the next
//                page is signed out, as with the sign-in erased here
// A successful sign-in resolves first and the session is confirmed a
// moment later, as with a new token the backend has not answered yet.

const KEY = 'signin-fixture:auth'
// Matches `NEXT_PUBLIC_CONVEX_URL: "/fixture"` in e2e/fixtures/signin/server.mjs
// so SignInForm's cross-tab session watch sees the fixture's own sign-in token.
const TOKEN_KEY = '__convexAuthJWT_fixture'
const params = new URLSearchParams(location.search)

function setFixtureToken(email: string | null) {
  try {
    if (email) {
      const payload = btoa(JSON.stringify({ sub: `${email}|fixture` }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
      localStorage.setItem(TOKEN_KEY, `x.${payload}.y`)
    } else {
      localStorage.removeItem(TOKEN_KEY)
    }
  } catch {
    // Storage blocked in a test that checks blocked storage.
  }
}

type State = {
  authenticated: boolean
  accounts: Record<string, string>
  signIns: number
  /** The signed-in account's email, as users.getCurrentUser answers it. */
  email?: string
  /** The held session was confirmed (convex/confirm.ts): it is fresh. */
  confirmed?: boolean
}

function read(): State {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (raw) return JSON.parse(raw) as State
  } catch {
    // Fall through to a fresh state.
  }
  return {
    authenticated: params.has('as-reader'),
    accounts: { 'reader@example.com': 'Correct1horse' },
    signIns: 0,
    ...(params.has('as-reader') ? { email: 'reader@example.com' } : {}),
  }
}
let state = read()
if (!state.authenticated) setFixtureToken(null)
// ?auth-loading: the session check is still going (a page opened as a
// sign-out ends) until the test calls window.signinFixtureAuth.settle().
let snapshot = {
  isLoading: params.has('auth-loading'),
  isAuthenticated: state.authenticated,
}
const listeners = new Set<() => void>()
;(
  window as unknown as { signinFixtureAuth: { settle: () => void } }
).signinFixtureAuth = {
  settle() {
    snapshot = { isLoading: false, isAuthenticated: state.authenticated }
    listeners.forEach((listener) => listener())
  },
}
function write(next: State) {
  state = next
  sessionStorage.setItem(KEY, JSON.stringify(next))
  if (snapshot.isAuthenticated !== next.authenticated)
    snapshot = { isLoading: false, isAuthenticated: next.authenticated }
  listeners.forEach((listener) => listener())
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The one reset code the fixture accepts. */
export const RESET_CODE = '12345678'

async function signIn(
  _provider: string,
  params_: {
    email: string
    password?: string
    flow: 'signIn' | 'signUp' | 'reset' | 'reset-verification'
    code?: string
    newPassword?: string
  }
) {
  await wait(250)
  if (params.has('auth-gate'))
    await new Promise<void>((resolve) => {
      ;(window as unknown as { releaseAuth?: () => void }).releaseAuth = resolve
    })
  if (params.has('offline')) throw new TypeError('Failed to fetch')
  const email = params_.email.toLowerCase()
  // Asking for a code answers the same for any email.
  if (params_.flow === 'reset') return { signingIn: false }
  if (params_.flow === 'reset-verification') {
    if (!state.accounts[email] || params_.code !== RESET_CODE)
      throw Object.assign(new Error('[CONVEX] Server Error'), {
        data: 'PASSWORD_RESET_INVALID_CODE',
      })
    if (!passwordMeetsRule(params_.newPassword ?? ''))
      throw Object.assign(new Error('[CONVEX] Server Error'), {
        data: 'INVALID_PASSWORD',
      })
    // The reset signs out again at once, so its session never reaches this
    // page's connection: the client below stays bound to no account.
    write({
      ...state,
      accounts: { ...state.accounts, [email]: params_.newPassword! },
      authenticated: true,
      email: undefined,
    })
    setFixtureToken(email)
    return { signingIn: true, signedInAccount: email }
  }
  const password = params_.password ?? ''
  if (params_.flow === 'signUp') {
    // As the server: the rule first, then whether the email is in use.
    if (!passwordMeetsRule(password))
      throw Object.assign(new Error('[CONVEX] Server Error'), {
        data: 'INVALID_PASSWORD',
      })
    if (state.accounts[email])
      throw Object.assign(new Error('Server Error'), { data: 'EMAIL_IN_USE' })
    write({
      ...state,
      accounts: { ...state.accounts, [email]: password },
    })
  } else if (state.accounts[email] !== password) {
    throw Object.assign(new Error('Server Error'), {
      data: 'INVALID_CREDENTIALS',
    })
  }
  // The token is held; the backend answers it a moment later.
  setFixtureToken(email)
  setTimeout(
    () =>
      write({
        ...state,
        authenticated: true,
        signIns: state.signIns + 1,
        email,
      }),
    params.has('slow-confirm') ? 1200 : 300
  )
  return { signingIn: true, signedInAccount: email }
}

async function signOut() {
  if (params.get('sign-out') === 'unanswered') {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ ...state, authenticated: false })
    )
    setFixtureToken(null)
    return new Promise<void>(() => {})
  }
  await wait(50)
  setFixtureToken(null)
  write({ ...state, authenticated: false })
}

/** The stand-in sign-in, for the passkey stand-in (passkeyFlow.ts). */
export const fixtureSignIn = signIn

export function useAuthActions() {
  return { signIn, signOut }
}

/** The stand-in session has no token: calls that would send one go
 * through the stand-in client instead. */
export function useAuthToken(): string | null {
  return null
}

export function useConvexAuth() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => snapshot
  )
}

export const fixtureAuth = {
  isAuthenticated: () => state.authenticated,
  signIns: () => state.signIns,
  /** As the server's freshness check: the held session was confirmed. */
  isFresh: () => state.authenticated && state.confirmed === true,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}
;(window as unknown as { signinFixtureState: () => State }).signinFixtureState =
  () => state

// The shell's balance asks for these since the balance page merged. This
// fixture has no backend: no client, no answers, nothing sent.
// As convex/confirm.ts: the caller's own password marks the held session
// fresh; the session is not replaced (no sign-in is counted).
async function confirmPassword({ password }: { password: string }) {
  await wait(250)
  if (params.has('offline')) throw new TypeError('Failed to fetch')
  if (!state.authenticated || !state.email)
    throw Object.assign(new Error('Server Error'), { data: 'NOT_SIGNED_IN' })
  if (state.accounts[state.email] !== password)
    throw Object.assign(new Error('Server Error'), {
      data: 'INVALID_CREDENTIALS',
    })
  write({ ...state, confirmed: true })
  return { fresh: fixtureAuth.isFresh() }
}
const nameOf = (fn: unknown) => {
  try {
    return getFunctionName(fn as FunctionReference<'query'>)
  } catch {
    return ''
  }
}

// The page's client as the sign-in entry reads it (hooks/auth/useSignIn.ts):
// it never holds a real token and is never retired, and no session is stored
// under its key, so every sign-in goes through to the fake above. `bound`
// exposes the fixture's signed-in account id to `useBoundAccount()`.
const client = {
  url: 'https://fixture.invalid',
  get bound() {
    return state.authenticated && state.email ? state.email : null
  },
}
export function useConvex() {
  return client
}

// The signed-in person's own row (users.getCurrentUser), for the confirm
// sheet; every other query has no answer.
const currentUser = () =>
  state.authenticated && state.email
    ? { _id: 'user-reader', email: state.email }
    : null
export function useQuery(fn?: FunctionReference<'query'>) {
  // The throwing read fails the way convex's useQuery does for an error, so
  // the failing-read test catches a form that goes back to it.
  if (
    params.get('passkey-registration') === 'error' &&
    fn &&
    getFunctionName(fn) === 'passkeys:registrationIsOpen'
  )
    throw new Error('Could not find public function')
  const wanted = (() => {
    try {
      return fn ? getFunctionName(fn) === 'users:getCurrentUser' : false
    } catch {
      return false
    }
  })()
  const user = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => (wanted ? JSON.stringify(currentUser()) : 'undefined')
  )
  return user === 'undefined' ? undefined : JSON.parse(user)
}

// The passkey registration switch (passkeys.registrationIsOpen), through
// the non-throwing read. `?passkey-registration=`: unset or `closed`
// answers false; `open` answers true; `pending` never answers; `error`
// fails as a backend without the function does; `late-open` answers true
// after 1.5 s (window.registrationAnswered turns true then).
const registration = params.get('passkey-registration')
let registrationAnswered = registration !== 'late-open'
;(window as unknown as { registrationAnswered: boolean }).registrationAnswered =
  registrationAnswered
if (!registrationAnswered)
  window.setTimeout(() => {
    registrationAnswered = true
    ;(
      window as unknown as { registrationAnswered: boolean }
    ).registrationAnswered = true
    for (const listener of listeners) listener()
  }, 1500)
type QueryState =
  | { status: 'pending' }
  | { status: 'success'; data: unknown }
  | { status: 'error'; error: Error }
function registrationState(): QueryState {
  if (registration === 'pending' || !registrationAnswered)
    return { status: 'pending' }
  if (registration === 'error')
    return {
      status: 'error',
      error: new Error('Could not find public function'),
    }
  return {
    status: 'success',
    data: registration === 'open' || registration === 'late-open',
  }
}
const PENDING: QueryState = { status: 'pending' }
let lastState: QueryState = PENDING
// The signed-in person's own row, as the confirm sheet reads it through the
// steady read (lib/convex/useSteadyQuery.ts): one object while it is the same.
let lastUser: QueryState = { status: 'success', data: null }
function userState(): QueryState {
  const next: QueryState = { status: 'success', data: currentUser() }
  if (JSON.stringify(next) !== JSON.stringify(lastUser)) lastUser = next
  return lastUser
}
export function useQuery_experimental({
  query,
  args,
}: {
  query: FunctionReference<'query'>
  args: unknown
}): QueryState {
  const name = (() => {
    try {
      return getFunctionName(query)
    } catch {
      return null
    }
  })()
  const wanted = name === 'passkeys:registrationIsOpen'
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => {
      if (args === 'skip') return PENDING
      if (name === 'users:getCurrentUser') return userState()
      if (!wanted) return PENDING
      const next = registrationState()
      if (JSON.stringify(next) !== JSON.stringify(lastState)) lastState = next
      return lastState
    }
  )
}

export function usePaginatedQuery() {
  return { results: [], status: 'Exhausted', isLoading: false, loadMore() {} }
}

/** The balance's thanks for tips read this way: none is answered here. */
const NO_ANSWERS: Record<string, undefined> = {}
export const useQueries = () => NO_ANSWERS

export function useMutation() {
  return async () => undefined
}

export function useAction(fn?: unknown) {
  if (nameOf(fn) === 'confirm:confirmPassword') return confirmPassword
  return async () => undefined
}
