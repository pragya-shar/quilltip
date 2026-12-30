// @vitest-environment happy-dom
/**
 * The Publish sheet's passkey hook for a signed-out writer, with the switch
 * query and the passkey ceremony stood in:
 *
 * - nothing loads and no challenge is asked for until the registration
 *   switch answers open;
 * - a press keeps the kept press first, then runs, and drops what it kept
 *   whenever no account was made; only a passkey that made the account
 *   lets the kept press follow;
 * - a lost answer is sent once more at most: after that, or after a reload,
 *   the sheet says no tap here can publish with that passkey.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PasskeyResult } from '@/lib/passkey/ceremony'
import { PASSKEY_PUBLISH_WORDS } from '@/lib/drafts/passkeyPublish'
import { CHALLENGE_LIFE_MS, sessionLostStore } from '@/lib/passkey/lostPasskey'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type SwitchAnswer =
  | { status: 'pending' }
  | { status: 'success'; data: boolean | null }
  | { status: 'error'; error: Error }

const h = vi.hoisted(() => ({
  switchAnswer: { status: 'pending' } as SwitchAnswer,
  /** The args the switch query was asked with, per render. */
  asked: [] as unknown[],
  /** `usePasskeyAuth`'s `enabled`, per render. */
  enabled: [] as boolean[],
  state: 'ready' as string,
  run: (() => null) as () => Promise<PasskeyResult> | null,
}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: (_ref: unknown, args: unknown) => {
    h.asked.push(args)
    return args === 'skip' ? { status: 'pending' } : h.switchAnswer
  },
}))
vi.mock('@/hooks/auth/usePasskeyAuth', () => ({
  usePasskeyAuth: (_kind: string, options: { enabled: boolean }) => {
    h.enabled.push(options.enabled)
    return { run: () => h.run(), pending: false, state: h.state }
  },
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))
vi.mock('@/lib/auth/passkeyRegistration', () => ({
  rememberPasskeyRegistration: () => {},
}))
const session = vi.hoisted(() => ({ stored: true }))
vi.mock('@/lib/passkey/signedInHere', () => ({
  signedInHere: () => session.stored,
}))

const { usePasskeyPublish } = await import('@/hooks/write/usePasskeyPublish')
type Hook = ReturnType<typeof usePasskeyPublish>

let root: Root | null = null
let last: Hook | null = null
const calls: string[] = []
const hooks = {
  keep: () => calls.push('keep'),
  made: () => calls.push('made'),
  drop: () => calls.push('drop'),
}

async function mount(signedOut = true) {
  function Page() {
    last = usePasskeyPublish(signedOut, hooks)
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(Page)))
}

async function press() {
  await act(async () => {
    last!.press({ name: 'Kim', handle: 'kim' })
  })
}

beforeEach(() => {
  h.switchAnswer = { status: 'pending' }
  h.asked = []
  h.enabled = []
  h.state = 'ready'
  h.run = () => null
  calls.length = 0
  last = null
  sessionLostStore().clear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
})

describe('the registration switch gates every passkey load', () => {
  const closed: [string, SwitchAnswer][] = [
    ['pending', { status: 'pending' }],
    ['closed', { status: 'success', data: false }],
    ['missing', { status: 'success', data: null }],
    ['an error', { status: 'error', error: new Error('no function') }],
  ]
  for (const [label, answer] of closed) {
    it(`asks for no challenge while the switch is ${label}`, async () => {
      h.switchAnswer = answer
      await mount()
      expect(h.enabled.length).toBeGreaterThan(0)
      expect(h.enabled.every((e) => e === false)).toBe(true)
      expect(last!.offer).not.toBe(true)
    })
  }

  it('loads the passkey only once the switch answers open', async () => {
    h.switchAnswer = { status: 'success', data: true }
    await mount()
    expect(h.enabled.at(-1)).toBe(true)
    expect(last!.offer).toBe(true)
  })

  it('signed in, asks for neither the switch nor a challenge', async () => {
    h.switchAnswer = { status: 'success', data: true }
    await mount(false)
    expect(h.asked.every((a) => a === 'skip')).toBe(true)
    expect(h.enabled.every((e) => e === false)).toBe(true)
    expect(last!.offer).toBe(false)
  })
})

describe('a press keeps, runs, then drops unless an account was made', () => {
  beforeEach(() => {
    h.switchAnswer = { status: 'success', data: true }
  })

  it('drops the kept press when the passkey is not ready', async () => {
    h.run = () => null
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBeNull()
  })

  it('lets the kept press follow only after the account was made', async () => {
    let finish: (r: PasskeyResult) => void = () => {}
    h.run = () => new Promise<PasskeyResult>((r) => (finish = r))
    await mount()
    await press()
    // Running: kept, and neither made nor dropped yet.
    expect(calls).toEqual(['keep'])
    await act(async () => finish({ ok: true }))
    expect(calls).toEqual(['keep', 'made'])
    expect(last!.busy).toBe(true)
  })

  it('drops the kept press and says so when no account was made', async () => {
    h.run = () => Promise.resolve({ ok: false, failure: { kind: 'cancelled' } })
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.cancelled)
    expect(last!.lost).toBe(false)
  })

  it('refused as signed in: drops the press, says so, and nothing is lost', async () => {
    h.run = () =>
      Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: 'ALREADY_SIGNED_IN' },
      })
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBe('You are already signed in. Nothing was published.')
    expect(last!.lost).toBe(false)
    // No second passkey is offered on this page.
    expect(last!.signedIn).toBe(true)
  })

  it('signed out in another tab after that refusal: the passkey is offered again', async () => {
    h.run = () =>
      Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: 'ALREADY_SIGNED_IN' },
      })
    session.stored = true
    await mount()
    await press()
    expect(last!.signedIn).toBe(true)
    // Another key changes: the session is still stored.
    await act(async () => window.dispatchEvent(new Event('storage')))
    expect(last!.signedIn).toBe(true)
    session.stored = false
    await act(async () => window.dispatchEvent(new Event('storage')))
    expect(last!.signedIn).toBe(false)
    expect(last!.note).toBeNull()
  })

  it('other refusals leave the passkey offered', async () => {
    h.run = () =>
      Promise.resolve({ ok: false, failure: { kind: 'refused', code: 'X' } })
    await mount()
    await press()
    expect(last!.signedIn).toBe(false)
  })

  it('after a lost answer, drops the press and marks it lost', async () => {
    h.run = () => Promise.resolve({ ok: false, failure: { kind: 'unknown' } })
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.lost)
    expect(last!.lost).toBe(true)
  })

  it('answered on a page that loads afresh as the new account: drops the press, says nothing, and nothing is lost', async () => {
    h.run = () =>
      Promise.reject(
        Object.assign(new Error('moved'), { name: 'AccountMoved' })
      )
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBeNull()
    expect(last!.lost).toBe(false)
  })
})

describe('a page another account signed out (retired)', () => {
  beforeEach(() => {
    h.switchAnswer = { status: 'success', data: true }
  })

  it('says so before any press, and keeps the passkey sheet', async () => {
    h.state = 'retired'
    await mount()
    expect(last!.offer).toBe(true)
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.retired)
    expect(PASSKEY_PUBLISH_WORDS.retired).toBe(
      'This page is signed out. Load it again to go on.'
    )
  })

  it('a press the ceremony refuses drops the kept press and says so', async () => {
    h.run = () =>
      Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: 'PAGE_RETIRED' },
      })
    await mount()
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.retired)
    expect(last!.lost).toBe(false)
  })

  it('a page that is not retired says nothing before a press', async () => {
    await mount()
    expect(last!.note).toBeNull()
  })
})

describe('a passkey load or first challenge that failed', () => {
  beforeEach(() => {
    h.switchAnswer = { status: 'success', data: true }
  })

  it('says so before any press while keeping the passkey sheet offered and ready to retry', async () => {
    h.state = 'failed'
    await mount()
    expect(last!.offer).toBe(true)
    expect(last!.busy).toBe(false)
    expect(last!.note).toBe(
      'Passkeys did not load. Tap to try again, or use email instead.'
    )
  })

  it('retrying after a failed renewal clears any stale earlier ceremony note', async () => {
    h.run = () => Promise.resolve({ ok: false, failure: { kind: 'cancelled' } })
    await mount()
    await press()
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.cancelled)

    // Background renewal fails, then a tap reloads (run returns null).
    h.state = 'failed'
    h.run = () => null
    await act(async () => {
      root!.render(
        createElement(function Page() {
          last = usePasskeyPublish(true, hooks)
          return null
        })
      )
    })
    expect(last!.note).toBe(
      'Passkeys did not load. Tap to try again, or use email instead.'
    )
    await press()
    expect(calls.slice(-2)).toEqual(['keep', 'drop'])

    // Once the reload succeeds, the old cancelled note must not resurface.
    h.state = 'ready'
    await act(async () => {
      root!.render(
        createElement(function Page() {
          last = usePasskeyPublish(true, hooks)
          return null
        })
      )
    })
    expect(last!.note).toBeNull()
  })

  it('does not replace the spent or signed-in note when the button is hidden', async () => {
    sessionLostStore().write({
      credentialId: 'a'.repeat(22),
      answerExpiresAt: Date.now() + CHALLENGE_LIFE_MS,
      challengeId: null,
    })
    h.state = 'failed'
    await mount()
    expect(last!.spent).toBe(true)
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.lost)
  })

  it('keeps the superseded sign-up note and marks spent when the loader enters failed after the press', async () => {
    function Page() {
      last = usePasskeyPublish(true, hooks)
      return null
    }
    h.run = () =>
      Promise.resolve({
        ok: false,
        failure: {
          kind: 'superseded',
          reason: 'another-account',
          created: true,
        },
      })
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Page)))
    await press()
    expect(calls).toEqual(['keep', 'drop'])
    expect(last!.spent).toBe(true)
    expect(last!.note).toBe(
      'Your account was created, but this browser is signed in to another account now. Nothing was published, and your words stay on this device.'
    )

    // After a created passkey sign-up is dropped, `loader.start()` re-runs
    // `prepare()`, which rejects `ALREADY_SIGNED_IN` and flips `state` to
    // `'failed'`. The superseded note must stay instead of `loadFailed`.
    h.state = 'failed'
    await act(async () => {
      root!.render(createElement(Page))
    })
    expect(last!.spent).toBe(true)
    expect(last!.note).toBe(
      'Your account was created, but this browser is signed in to another account now. Nothing was published, and your words stay on this device.'
    )
    expect(last!.note).not.toBe(PASSKEY_PUBLISH_WORDS.loadFailed)
  })
})

describe('a lost answer: one resend, then sign in with that passkey', () => {
  const lostAnswer = (): Promise<PasskeyResult> =>
    Promise.resolve({ ok: false, failure: { kind: 'unknown' } })
  beforeEach(() => {
    h.switchAnswer = { status: 'success', data: true }
  })

  it('the first lost answer offers the one resend', async () => {
    h.run = lostAnswer
    await mount()
    await press()
    expect(last!.resend).toBe(true)
    expect(last!.spent).toBe(false)
  })

  it('after the resend, no tap here publishes: the sheet says so', async () => {
    h.run = lostAnswer
    await mount()
    await press()
    await press()
    expect(last!.resend).toBe(false)
    expect(last!.spent).toBe(true)
    expect(last!.lost).toBe(true)
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.lost)
  })

  it('a resend that ends otherwise leaves nothing lost', async () => {
    let answer: PasskeyResult = { ok: false, failure: { kind: 'unknown' } }
    h.run = () => Promise.resolve(answer)
    await mount()
    await press()
    answer = { ok: false, failure: { kind: 'cancelled' } }
    await press()
    expect(last!.lost).toBe(false)
    expect(last!.resend).toBe(false)
    expect(last!.spent).toBe(false)
  })

  it('after a reload with a lost passkey kept in this tab: spent from the start', async () => {
    sessionLostStore().write({
      credentialId: 'a'.repeat(22),
      answerExpiresAt: Date.now() + CHALLENGE_LIFE_MS,
      challengeId: null,
    })
    await mount()
    expect(last!.spent).toBe(true)
    expect(last!.resend).toBe(false)
    expect(last!.note).toBe(PASSKEY_PUBLISH_WORDS.lost)
  })

  it('signed in, a kept lost passkey changes nothing', async () => {
    sessionLostStore().write({
      credentialId: 'a'.repeat(22),
      answerExpiresAt: Date.now() + CHALLENGE_LIFE_MS,
      challengeId: null,
    })
    await mount(false)
    expect(last!.spent).toBe(false)
    expect(last!.note).toBeNull()
  })
})
