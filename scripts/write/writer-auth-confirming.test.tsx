// @vitest-environment happy-dom
/**
 * What Write knows of a sign-in made in this browser (here or in another
 * tab) before the backend has answered it: the page still reads as signed
 * out, and `confirming` says that this may change. The real provider and the
 * real hook; only the token, the backend's answer and the account are given.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TOKEN_CONFIRMATION_TIMEOUT_MS } from '@/lib/auth/sessionConfirmation'

const h = vi.hoisted(() => ({
  token: null as string | null,
  auth: { isLoading: false, isAuthenticated: false },
  user: undefined as { _id: string } | null | undefined,
}))
vi.mock('convex/react', async (original) => {
  const { answeredBy, followable } = await import('./query-answers')
  return {
    ...(await original<typeof import('convex/react')>()),
    useConvex: () => followable({}),
    useConvexAuth: () => h.auth,
    useQuery_experimental: answeredBy(() => h.user),
  }
})
vi.mock('@convex-dev/auth/react', () => ({ useAuthToken: () => h.token }))
vi.mock('next/navigation', () => ({ usePathname: () => '/write' }))

const { AuthSessionProvider } =
  await import('@/components/providers/AuthSessionProvider')
const { useWriterAuth } = await import('@/hooks/write/useWriterAuth')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let seen: Omit<ReturnType<typeof useWriterAuth>, 'user'>
function Probe() {
  const { loading, userId, confirming, ended, holds } = useWriterAuth()
  seen = { loading, userId, confirming, ended, holds }
  return null
}
const draw = () =>
  act(async () =>
    root.render(createElement(AuthSessionProvider, null, createElement(Probe)))
  )

const GUEST = {
  loading: false,
  userId: null,
  confirming: false,
  ended: false,
  holds: null,
}
/** A token as this browser stores it: whose it is can be read. */
const tokenOf = (user: string, session: string) =>
  `h.${btoa(JSON.stringify({ sub: `${user}|${session}` }))}.s`

beforeEach(() => {
  h.token = null
  h.auth = { isLoading: false, isAuthenticated: false }
  h.user = undefined
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

it('confirming from the sign-in to the backend’s answer, then the account', async () => {
  await draw()
  expect(seen).toEqual(GUEST)
  h.token = 'a session token'
  await draw()
  expect(seen).toEqual({ ...GUEST, confirming: true })
  // Confirmed: the account itself has not answered yet.
  h.auth = { isLoading: false, isAuthenticated: true }
  await draw()
  expect(seen).toEqual({ ...GUEST, loading: true })
  h.user = { _id: 'u1' }
  await draw()
  expect(seen).toEqual({ ...GUEST, userId: 'u1' })
})

it('ends when no answer comes in time', async () => {
  vi.useFakeTimers()
  h.token = 'a session token'
  await draw()
  expect(seen).toEqual({ ...GUEST, confirming: true })
  await act(async () => {
    vi.advanceTimersByTime(TOKEN_CONFIRMATION_TIMEOUT_MS - 1)
  })
  expect(seen.confirming).toBe(true)
  await act(async () => {
    vi.advanceTimersByTime(1)
  })
  expect(seen).toEqual(GUEST)
})

it('is not said of a stored token that the backend refused', async () => {
  h.token = 'an old token'
  h.auth = { isLoading: true, isAuthenticated: false }
  await draw()
  expect(seen).toEqual({ ...GUEST, loading: true })
  h.auth = { isLoading: false, isAuthenticated: false }
  await draw()
  expect(seen).toEqual(GUEST)
})

it('says whose sign-in this browser holds, confirmed or not, and that the server ended it', async () => {
  h.token = tokenOf('u1', 's1')
  h.auth = { isLoading: true, isAuthenticated: false }
  await draw()
  expect(seen).toEqual({ ...GUEST, loading: true, holds: 'u1' })
  h.auth = { isLoading: false, isAuthenticated: true }
  h.user = { _id: 'u1' }
  await draw()
  expect(seen).toEqual({ ...GUEST, userId: 'u1', holds: 'u1' })

  const { sessionEnds } = await import('@/lib/auth/sessionEnd')
  vi.spyOn(sessionEnds, 'retry').mockImplementation(() => {})
  await act(async () => sessionEnds.report('u1|s1'))
  expect(seen).toMatchObject({ loading: true, ended: true, holds: 'u1' })

  h.token = tokenOf('u2', 's2')
  h.auth = { isLoading: true, isAuthenticated: false }
  await draw()
  expect(seen).toMatchObject({ loading: true, ended: false, holds: 'u2' })
  h.token = null
  await draw()
  expect(seen).toMatchObject({ holds: null })
})
