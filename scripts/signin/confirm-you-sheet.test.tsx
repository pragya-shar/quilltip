// @vitest-environment happy-dom
// The confirm sheet's body (components/signin/sheets/ConfirmYou.tsx), with
// the backend's answers stood in: what it sends, when it counts as
// confirmed, and what it says.
import { act, Component, createElement, Fragment, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'

const backend = vi.hoisted(() => ({
  user: undefined as unknown,
  /** The account read fails while this is set. */
  userFails: false,
  confirm: vi.fn(async (_args: { password: string }) => ({ fresh: true })),
}))
const calls = vi.hoisted(() => ({
  begin: vi.fn(),
  end: vi.fn((_call: number, _confirmed: boolean) => true),
}))

// The sheet's stylesheet: nothing to test here, and no CSS pipeline in unit tests.
vi.mock('@/components/signin/signin.css', () => ({}))
vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useQuery: (fn: unknown) => {
      if (getFunctionName(fn as never) !== 'users:getCurrentUser')
        return undefined
      if (backend.userFails) throw new Error('Function execution timed out')
      return backend.user
    },
    useAction: () => backend.confirm,
  })
)
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signOut: vi.fn(), signIn: vi.fn() }),
  useAuthToken: () => null,
}))
vi.mock('@/shell/signOut/SignOutControl', () => ({
  SignOutControl: (p: { variant?: string }) =>
    createElement('button', { 'data-fixture-variant': p.variant }, 'Sign out'),
}))
vi.mock('@/shell/confirmYou', () => ({
  beginConfirm: calls.begin,
  endConfirm: calls.end,
}))

const { default: ConfirmYouBody } =
  await import('@/components/signin/sheets/ConfirmYou')
const { useQuery } = await import('convex/react')
const { api } = await import('@/convex/_generated/api')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const close = vi.fn()
beforeEach(() => {
  backend.user = { _id: 'user-kim', email: ' kim@example.test ' }
  backend.confirm.mockReset()
  backend.confirm.mockImplementation(async () => ({ fresh: true }))
  calls.begin.mockReset()
  calls.end.mockReset()
  calls.end.mockImplementation(() => true)
  close.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

function draw() {
  act(() =>
    root.render(createElement(ConfirmYouBody, { props: { call: 7 }, close }))
  )
}

/** A plain reader of the same account read, as the navigation and the
 * account menu are (hooks/convex/useUsers.ts): on the real client they
 * share one subscription, so a failure reaches every reader at once. */
let navigationDown = false
function Navigation() {
  useQuery(api.users.getCurrentUser, {})
  return null
}
class NavigationBoundary extends Component<
  { children: ReactNode },
  { down: boolean }
> {
  override state = { down: false }
  static getDerivedStateFromError() {
    navigationDown = true
    return { down: true }
  }
  override render() {
    return this.state.down ? null : this.props.children
  }
}
/** The sheet over a page whose navigation reads the account too. */
function drawOnPage() {
  act(() =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(NavigationBoundary, null, createElement(Navigation)),
        createElement(ConfirmYouBody, { props: { call: 7 }, close })
      )
    )
  )
}
const field = () =>
  host.querySelector<HTMLInputElement>('input[name="password"]')!
const form = () => host.querySelector('form')!
async function submit(password: string) {
  field().value = password
  await act(async () => {
    form().dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    )
  })
}
const text = () => host.textContent ?? ''

describe('the confirm sheet', () => {
  it('shows the signed-in email as fixed text, with the fields a password manager needs', () => {
    draw()
    expect(text()).toContain('Signed in as kim@example.test')
    expect(field().getAttribute('autocomplete')).toBe('current-password')
    const name = host.querySelector<HTMLInputElement>('input[name="email"]')!
    expect(name.getAttribute('autocomplete')).toBe('username')
    expect(name.readOnly).toBe(true)
    expect(name.hidden).toBe(true)
    // Not you? Sign out, quietly: Confirm leads.
    expect(
      host
        .querySelector('[data-fixture-variant]')
        ?.getAttribute('data-fixture-variant')
    ).toBe('quiet')
  })

  it('sends the password only (the server finds the account), and is confirmed only when the server answers that the session is fresh', async () => {
    draw()
    await submit('the right passphrase')
    expect(backend.confirm).toHaveBeenCalledTimes(1)
    expect(backend.confirm.mock.calls[0]![0]).toEqual({
      password: 'the right passphrase',
    })
    expect(calls.begin).toHaveBeenCalledWith(7)
    expect(calls.end).toHaveBeenCalledWith(7, true)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('a password accepted but a session not fresh is no confirm', async () => {
    backend.confirm.mockImplementation(async () => ({ fresh: false }))
    draw()
    await submit('the right passphrase')
    expect(calls.end).toHaveBeenCalledWith(7, false)
    expect(close).not.toHaveBeenCalled()
    expect(text()).toContain('That did not work. Try again in a moment.')
  })

  it('a reply without the freshness answer is no confirm', async () => {
    backend.confirm.mockImplementation(async () => ({}) as never)
    draw()
    await submit('the right passphrase')
    expect(calls.end).toHaveBeenCalledWith(7, false)
    expect(close).not.toHaveBeenCalled()
  })

  it('a late answer that is not this call’s does not close the sheet', async () => {
    calls.end.mockImplementation(() => false)
    draw()
    await submit('the right passphrase')
    expect(close).not.toHaveBeenCalled()
  })

  it('a wrong password says so at the field, ends the call unconfirmed, and can be tried again', async () => {
    backend.confirm.mockImplementation(async () => {
      throw Object.assign(new Error('Server Error'), {
        data: 'INVALID_CREDENTIALS',
      })
    })
    draw()
    await submit('wrong')
    expect(text()).toContain('That password does not match.')
    expect(calls.end).toHaveBeenCalledWith(7, false)
    expect(close).not.toHaveBeenCalled()
    expect(form().getAttribute('aria-busy')).toBeNull()
    await submit('wrong again')
    expect(backend.confirm).toHaveBeenCalledTimes(2)
  })

  it('a second submit while the first runs sends nothing more', async () => {
    let release!: () => void
    backend.confirm.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ fresh: true })
        })
    )
    draw()
    field().value = 'the right passphrase'
    await act(async () => {
      form().dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      )
      form().dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      )
    })
    expect(backend.confirm).toHaveBeenCalledTimes(1)
    expect(form().getAttribute('aria-busy')).toBe('true')
    await act(async () => release())
    expect(form().getAttribute('aria-busy')).toBeNull()
  })

  it('an account read that failed once, for every reader of it: the navigation goes to its own boundary, as before, and the sheet keeps the email and the password typed in it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    navigationDown = false
    drawOnPage()
    field().value = 'half of a passphra'
    backend.userFails = true
    drawOnPage()
    expect(navigationDown).toBe(true)
    backend.userFails = false
    expect(field().value).toBe('half of a passphra')
    expect(text()).toContain('Signed in as kim@example.test')
    await submit('the right passphrase')
    expect(backend.confirm).toHaveBeenCalledTimes(1)
  })

  it('an empty password sends nothing', async () => {
    draw()
    await submit('')
    expect(backend.confirm).not.toHaveBeenCalled()
    expect(text()).toContain('Enter your password.')
  })

  it('signed out while open, or an account with no password: says so, with nothing to send', () => {
    backend.user = null
    draw()
    expect(text()).toContain('You are signed out. Nothing changed.')
    expect(host.querySelector('form')).toBeNull()
    backend.user = { _id: 'user-p' }
    draw()
    expect(text()).toContain(
      'This account has no password to confirm with. Nothing changed.'
    )
    expect(host.querySelector('form')).toBeNull()
  })
})
