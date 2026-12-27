/**
 * "Cancelled" is true only before the passkey's answer is sent
 * (lib/passkey/ceremony.ts `send`). After the send, a rejection with no
 * server refusal, whatever its name (an abort, a "not allowed"), may come
 * after the server acted: creating and adding end `unknown`, a sign-in is
 * told as a lost sign-in answer. Each caller's line follows from the
 * ceremony's answer: the sign-up at publish, the sign-in form, and (through
 * the same classes) the newcomer sheet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const startRegistration = vi.fn()
const startAuthentication = vi.fn()
const { WebAuthnError } = vi.hoisted(() => ({
  WebAuthnError: class WebAuthnError extends Error {
    code: string
    constructor(o: { message: string; code: string; cause: Error }) {
      super(o.message, { cause: o.cause })
      this.name = o.cause.name
      this.code = o.code
    }
  },
}))
vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: (o: unknown) => startRegistration(o),
  startAuthentication: (o: unknown) => startAuthentication(o),
  WebAuthnError,
  browserSupportsWebAuthn: () => true,
}))

const { createCeremony } = await import('../../lib/passkey/ceremony')
const { PASSKEY_PUBLISH_WORDS: W, passkeyPublishFailure } =
  await import('../../lib/drafts/passkeyPublish')
const { passkeySignInFailure } =
  await import('../../components/signin/PasskeyChoice')
const { AUTH_MESSAGES } = await import('../../lib/auth/authErrors')
const { words: NEWCOMER_WORDS } =
  await import('../../components/newcomer/words')

const ID = 'credAAAAAAAAAAAAAAAAAAAA'
const now = 1_000_000
let issued = 0
const begin = vi.fn(async () => ({
  challengeId: `c${++issued}`,
  expiresAt: now + 5 * 60_000,
  options: { challenge: `ch${issued}` } as never,
}))
const signIn = vi.fn(
  async (_provider: string, _params: Record<string, string>) => ({})
)
const finish = vi.fn(async () => ({}))

const named = (name: string) =>
  Object.assign(new Error(name), { name }) as Error
/** The device's own "not allowed", as the helper wraps it. */
const fromDevice = (name: string) =>
  new WebAuthnError({
    message: name,
    code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
    cause: named(name),
  })

beforeEach(() => {
  issued = 0
  begin.mockClear()
  signIn.mockReset()
  finish.mockReset()
  startRegistration.mockReset()
  startAuthentication.mockReset()
  startRegistration.mockResolvedValue({ id: ID, rawId: ID })
  startAuthentication.mockResolvedValue({ id: ID, rawId: ID })
  vi.stubGlobal('window', {
    location: { origin: 'http://localhost:4505' },
    PublicKeyCredential: function PublicKeyCredential() {},
  })
  vi.stubGlobal('navigator', {
    onLine: true,
    credentials: { create: () => {}, get: () => {} },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const NAMES = ['AbortError', 'NotAllowedError'] as const

async function runOnce(
  kind: 'register' | 'signIn' | 'add',
  at: 'before' | 'after',
  name: string
) {
  const c =
    kind === 'add'
      ? createCeremony('add', { begin, finish, now: () => now })
      : createCeremony(kind, { begin, signIn, now: () => now })
  await c.prepare()
  const start = kind === 'signIn' ? startAuthentication : startRegistration
  if (at === 'before') start.mockRejectedValueOnce(fromDevice(name))
  else (kind === 'add' ? finish : signIn).mockRejectedValueOnce(named(name))
  const result = await c.run()
  if (!result) throw new Error('the ceremony gave no result')
  const lost = c.lostCredential()
  const sent = (kind === 'add' ? finish : signIn).mock.calls.length
  c.dispose()
  return { result, lost, sent }
}

describe('the ceremony: cancelled only before the send', () => {
  for (const name of NAMES) {
    it(`creating, ${name} after the send: unknown, and the passkey is kept to sign in with`, async () => {
      const { result, lost, sent } = await runOnce('register', 'after', name)
      expect(sent).toBe(1)
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'unknown' },
        credentialId: ID,
      })
      expect(lost).toBe(ID)
    })

    it(`creating, ${name} before the send: cancelled, nothing sent or kept`, async () => {
      const { result, lost, sent } = await runOnce('register', 'before', name)
      expect(sent).toBe(0)
      expect(result).toEqual({ ok: false, failure: { kind: 'cancelled' } })
      expect(lost).toBeNull()
    })

    it(`signing in, ${name} after the send: told as a lost answer, never cancelled`, async () => {
      const { result, sent } = await runOnce('signIn', 'after', name)
      expect(sent).toBe(1)
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'refused', code: 'PASSKEY_FAILED' },
        credentialId: ID,
      })
    })

    it(`signing in, ${name} after the send while offline: offline`, async () => {
      vi.stubGlobal('navigator', {
        onLine: false,
        credentials: { create: () => {}, get: () => {} },
      })
      const { result } = await runOnce('signIn', 'after', name)
      expect(result).toMatchObject({ ok: false, failure: { kind: 'offline' } })
    })

    it(`signing in, ${name} before the send: cancelled`, async () => {
      const { result, sent } = await runOnce('signIn', 'before', name)
      expect(sent).toBe(0)
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'cancelled' },
        instant: true,
      })
    })

    it(`adding, ${name} from the finish: unknown, never cancelled`, async () => {
      const { result, sent } = await runOnce('add', 'after', name)
      expect(sent).toBe(1)
      expect(result).toEqual({
        ok: false,
        failure: { kind: 'unknown' },
        credentialId: ID,
      })
    })
  }

  it('adding, the device step said not allowed: cancelled (before the send)', async () => {
    const { result, sent } = await runOnce('add', 'before', 'NotAllowedError')
    expect(sent).toBe(0)
    expect(result).toEqual({ ok: false, failure: { kind: 'cancelled' } })
  })

  it('a server refusal after the send keeps its code', async () => {
    const c = createCeremony('register', { begin, signIn, now: () => now })
    await c.prepare()
    signIn.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        data: { code: 'ACCOUNTS_PAUSED', message: 'x' },
      })
    )
    expect(await c.run()).toEqual({
      ok: false,
      failure: { kind: 'refused', code: 'ACCOUNTS_PAUSED' },
      credentialId: ID,
    })
    expect(c.lostCredential()).toBeNull()
    c.dispose()
  })
})

describe("each caller's line", () => {
  for (const name of NAMES) {
    it(`the sign-up at publish, ${name}: the lost-answer line after the send, the cancelled line before`, async () => {
      const after = await runOnce('register', 'after', name)
      const before = await runOnce('register', 'before', name)
      expect(after.result.ok).toBe(false)
      expect(before.result.ok).toBe(false)
      if (after.result.ok || before.result.ok) return
      expect(passkeyPublishFailure(after.result.failure)).toBe(W.lost)
      expect(passkeyPublishFailure(before.result.failure)).toBe(W.cancelled)
      expect(W.cancelled).toBe(
        'No account was made. Nothing was published. Your draft is still here.'
      )
    })

    it(`the sign-in form, ${name}: a failure line after the send, nothing before`, async () => {
      const after = await runOnce('signIn', 'after', name)
      const before = await runOnce('signIn', 'before', name)
      if (after.result.ok || before.result.ok) throw new Error('not a failure')
      expect(passkeySignInFailure(after.result.failure)?.message).toBe(
        AUTH_MESSAGES.generic
      )
      expect(passkeySignInFailure(before.result.failure)).toBeNull()
    })
  }

  it('the newcomer sheet: its cancelled line claims only what a cancel proves', () => {
    // Shown for a cancel before the send, a press with no usable challenge,
    // or a refusal that the challenge had ended: no account in each case.
    expect(NEWCOMER_WORDS.cancelled).toBe(
      'No account was made. Nothing was sent.'
    )
    expect(NEWCOMER_WORDS.cancelled).not.toMatch(/passkey was made/i)
  })
})
