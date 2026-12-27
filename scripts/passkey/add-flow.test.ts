/**
 * Adding a first passkey (lib/passkey/addFlow.ts), with no UI: every
 * request carries the checked token of the sign-in that started, each step
 * stops when the page moved on, an unknown outcome stays unknown, at most
 * one resend, the pending note, and the password kept nowhere after an
 * ending. The real HTTP client talks to a fake server; the real account
 * check (lib/auth/accountMove.ts) uses a fake storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const startRegistration = vi.fn()
// The helper's wrapper for errors of the device's create step, as shipped.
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
  startAuthentication: vi.fn(),
  WebAuthnError,
  browserSupportsWebAuthn: () => true,
}))
/** An error the device's create step itself raised, as the helper wraps it. */
const fromCreate = (name: string, code: string) =>
  new WebAuthnError({
    message: name,
    code,
    cause: Object.assign(new Error(name), { name }),
  })
/** An error with this name that the helper lets through unwrapped. */
const raw = (name: string) => Object.assign(new Error(name), { name })

// Every way into a sign-in, spied: an add calls none of them.
const markSignedIn = vi.fn()
vi.mock('@/lib/auth/session', () => ({
  signInSession: { markSignedIn: () => markSignedIn() },
}))
const authSignIn = vi.fn()
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: authSignIn, signOut: vi.fn() }),
  useAuthToken: () => null,
}))
const enter = vi.fn()
vi.mock('@/lib/auth/accountMove', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/auth/accountMove')>()),
  enter: (...args: unknown[]) => enter(...args),
}))

const { createAddFlow, verdictOf, ADD_NOTE_KEY, FINISH_TIMEOUT_MS } =
  await import('../../lib/passkey/addFlow')
type AddFlow = ReturnType<typeof createAddFlow>
const { RESEND_MARGIN_MS } = await import('../../lib/passkey/ceremony')
const { PROMPT_SEEN_MS } = await import('../../lib/passkey/promptWait')
const { ADD_WORDS, addLine, ADD_CODES } =
  await import('../../lib/passkey/addWords')
const { PASSKEY_MESSAGES } = await import('../../convex/lib/passkey/messages')

const URL_ = 'http://127.0.0.1:3316'
const TOKEN_KEY = `__convexAuthJWT_${URL_.replace(/[^a-zA-Z0-9]/g, '')}`
const PW = 'throwaway-pass-1'
const PW2 = 'throwaway-pass-2'
const CRED = 'credAAAAAAAAAAAAAAAAAAAA'

const b64 = (o: unknown) =>
  btoa(JSON.stringify(o))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
let serial = 0
const token = (user: string, id: string) =>
  `${b64({ alg: 'RS256' })}.${b64({ sub: `${user}|${id}`, n: ++serial })}.sig`

function memory() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: vi.fn((k: string) => (map.has(k) ? map.get(k)! : null)),
    setItem: vi.fn((k: string, v: string) => void map.set(k, String(v))),
    removeItem: vi.fn((k: string) => void map.delete(k)),
  }
}

class FakeGate {
  url: string
  bound?: string
  handed?: string
  retired?: boolean
  retiring?: Promise<null>
  config?: unknown
  options?: unknown
  sync = { close: async () => {} }
  swap = vi.fn()
  close = vi.fn(async () => {})
  setAuth = vi.fn()
  constructor(url: string) {
    this.url = url
  }
}

const LOST = Symbol('lost')
type Answer = { value: unknown } | { error: unknown } | typeof LOST
type Handler = (args: Record<string, unknown>) => Answer | Promise<Answer>

type Call = { url: string; path: string; auth: string; body: string }
let calls: Call[]
let issued: number
let now: number
let local: ReturnType<typeof memory>
let tab: ReturnType<typeof memory>
let gate: FakeGate
let tok: string
let field: { value: string }
let server: {
  route: () => unknown | Promise<unknown>
  confirm: Handler
  add: Handler
  read: Handler
}
let flows: AddFlow[]
/** Set: any request fails the test (it is listed in `forbidden`). */
let forbid: boolean
let forbidden: string[]
/** This page's pending markers (one set per test, as one page). */
let page: Set<string>
const consoleSpies: ReturnType<typeof vi.spyOn>[] = []

const fresh = () => ({
  ok: true,
  begun: {
    challengeId: `c${++issued}`,
    expiresAt: now + 5 * 60_000,
    options: { challenge: `ch${issued}` },
  },
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const fetchFake = vi.fn(async (input: unknown, init?: RequestInit) => {
  const url = String(input)
  if (forbid) {
    forbidden.push(url)
    throw new Error('no request may go out here')
  }
  const headers = (init?.headers ?? {}) as Record<string, string>
  const auth = headers.Authorization ?? headers.authorization ?? ''
  const body = typeof init?.body === 'string' ? init.body : ''
  if (url === '/api/passkey/add') {
    calls.push({ url, path: 'route', auth, body })
    return json(await server.route())
  }
  const parsed = JSON.parse(body) as { path: string; args: unknown[] }
  calls.push({ url, path: parsed.path, auth, body })
  const args = parsed.args[0] as Record<string, unknown>
  const handler =
    parsed.path === 'confirm:confirmPassword'
      ? server.confirm
      : parsed.path === 'passkeys:addPasskey'
        ? server.add
        : parsed.path === 'passkeys:myPasskey'
          ? server.read
          : null
  if (!handler) throw new Error(`unexpected ${parsed.path}`)
  const answer = await handler(args)
  if (answer === LOST) throw new TypeError('Failed to fetch')
  if ('error' in answer)
    return json(
      {
        status: 'error',
        errorMessage: 'refused',
        errorData: answer.error,
        logLines: [],
      },
      560
    )
  return json({ status: 'success', value: answer.value, logLines: [] })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0))
}
/** Waits past an instant device refusal's PROMPT_SEEN_MS pressed window. */
const settlePrompt = async () => {
  await new Promise((r) => setTimeout(r, PROMPT_SEEN_MS + 20))
  await settle()
}

const refused = (code: string) => ({ error: { code, message: code } })
const ok = { value: { withAccount: true } }

function makeFlow(over: Partial<Parameters<typeof createAddFlow>[0]> = {}) {
  const flow = createAddFlow({
    gate: gate as never,
    authenticated: () => true,
    storage: () => tab,
    fetch: fetchFake as never,
    now: () => now,
    pending: page,
    ...over,
  })
  flows.push(flow)
  return flow
}

const paths = () => calls.map((c) => c.path)
const count = (path: string) => calls.filter((c) => c.path === path).length

beforeEach(() => {
  calls = []
  issued = 0
  now = 1_000_000
  serial = 0
  flows = []
  forbid = false
  forbidden = []
  page = new Set()
  local = memory()
  tab = memory()
  gate = new FakeGate(URL_)
  tok = token('u1', 's1')
  gate.bound = 'u1'
  gate.handed = tok
  local.map.set(TOKEN_KEY, tok)
  field = { value: PW }
  server = {
    route: fresh,
    confirm: () => ({ value: { fresh: true } }),
    add: () => ok,
    read: () => ({ value: null }),
  }
  startRegistration.mockReset()
  startRegistration.mockResolvedValue({
    id: CRED,
    rawId: CRED,
    response: { attestationObject: 'att' },
  })
  markSignedIn.mockClear()
  authSignIn.mockClear()
  enter.mockClear()
  fetchFake.mockClear()
  vi.stubGlobal('window', {
    location: {
      origin: 'http://localhost:3317',
      pathname: '/write/a',
      href: 'http://localhost:3317/write/a',
      search: '',
      reload: vi.fn(),
      assign: vi.fn(),
    },
    localStorage: local,
    sessionStorage: tab,
    PublicKeyCredential: function PublicKeyCredential() {},
    addEventListener: vi.fn(),
  })
  vi.stubGlobal('navigator', {
    onLine: true,
    credentials: { create: () => {}, get: () => {} },
  })
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
  })
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const)
    consoleSpies.push(vi.spyOn(console, m))
})

afterEach(() => {
  for (const f of flows) f.dispose()
  for (const s of consoleSpies.splice(0)) s.mockRestore()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The page signed in as another account from the start. */
function asAccount(user: string) {
  tok = token(user, 's1')
  gate.bound = user
  gate.handed = tok
  local.map.set(TOKEN_KEY, tok)
}

/** Start, confirm, and stop at "Create passkey" with a challenge held. */
async function toCreate(flow = makeFlow()) {
  flow.start()
  await settle()
  expect(flow.state()).toEqual({ step: 'password', again: false })
  expect(flow.confirm(field)).toBe(true)
  await settle()
  expect(flow.state()).toEqual({ step: 'create', ready: true })
  return flow
}

/** Through the sheet with the finish's answer lost. */
async function toUnresolved(flow = makeFlow()) {
  await toCreate(flow)
  server.add = () => LOST
  expect(flow.create()).toBe(true)
  await settle()
  expect(flow.state()).toEqual({ step: 'unresolved' })
  return flow
}

function expectNoPassword(flow: AddFlow) {
  for (const pw of [PW, PW2]) {
    for (const c of calls) {
      expect(c.url).not.toContain(pw)
      expect(c.auth).not.toContain(pw)
      if (c.body.includes(pw))
        expect(['confirm:confirmPassword', 'passkeys:addPasskey']).toContain(
          c.path
        )
    }
    for (const store of [local, tab])
      for (const [k, v] of store.map) {
        expect(k).not.toContain(pw)
        expect(v).not.toContain(pw)
      }
    for (const spy of consoleSpies)
      for (const args of spy.mock.calls)
        expect(JSON.stringify(args)).not.toContain(pw)
    expect(JSON.stringify(flow.state())).not.toContain(pw)
  }
  expect(field.value).toBe('')
}

const noteOf = (account: string) => tab.map.get(`${ADD_NOTE_KEY}:${account}`)

describe('the bearer', () => {
  it('every request carries the checked token of the sign-in that started, over HTTP', async () => {
    const flow = await toCreate()
    expect(flow.create()).toBe(true)
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
    expect(paths()).toEqual([
      'route',
      'confirm:confirmPassword',
      'passkeys:addPasskey',
    ])
    for (const c of calls) expect(c.auth).toBe(`Bearer ${tok}`)
    expect(calls[0]!.url).toBe('/api/passkey/add')
    for (const c of calls.slice(1)) expect(c.url.startsWith(URL_)).toBe(true)
    expect(JSON.parse(calls[2]!.body).args[0]).toMatchObject({
      challengeId: 'c1',
      password: PW,
    })
    expect(noteOf('u1')).toBeUndefined()
    expectNoPassword(flow)
  })

  it('a stored token of another account never starts: nothing is sent and the page is retired', async () => {
    local.map.set(TOKEN_KEY, token('u2', 's9'))
    const flow = makeFlow()
    flow.start()
    await settle()
    expect(calls).toEqual([])
    expect(gate.retired).toBe(true)
    expect(flow.state()).toEqual({
      step: 'ended',
      notice: { at: 'begin', code: 'PAGE_RETIRED' },
    })
    expect(startRegistration).not.toHaveBeenCalled()
  })

  it('a stored token of another account that comes mid-flow sends nothing more', async () => {
    const flow = makeFlow()
    flow.start()
    await settle()
    local.map.set(TOKEN_KEY, token('u2', 's9'))
    expect(flow.confirm(field)).toBe(false)
    expect(paths()).toEqual(['route'])
    expect(gate.retired).toBe(true)
    expect(flow.state()).toMatchObject({ notice: { code: 'PAGE_RETIRED' } })
    expectNoPassword(flow)
  })

  it('a refresh of the same sign-in passes, and its newer token is the bearer', async () => {
    const flow = makeFlow()
    flow.start()
    await settle()
    const refreshed = token('u1', 's1')
    gate.handed = refreshed
    local.map.set(TOKEN_KEY, refreshed)
    flow.confirm(field)
    await settle()
    expect(flow.create()).toBe(true)
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
    expect(calls.map((c) => c.auth)).toEqual([
      `Bearer ${tok}`,
      `Bearer ${refreshed}`,
      `Bearer ${refreshed}`,
    ])
  })

  it('a token of another sign-in of the same account is never the bearer', async () => {
    const flow = makeFlow()
    flow.start()
    await settle()
    const other = token('u1', 's2')
    gate.handed = other
    local.map.set(TOKEN_KEY, other)
    expect(flow.confirm(field)).toBe(false)
    expect(paths()).toEqual(['route'])
    expect(flow.state()).toEqual({
      step: 'ended',
      notice: { at: 'begin', code: 'SESSION_CHANGED' },
    })
  })

  it('a sign-in change seen in storage before its event sends nothing', async () => {
    const flow = makeFlow()
    flow.start()
    await settle()
    // The gate still holds the old token; storage already names s2.
    local.map.set(TOKEN_KEY, token('u1', 's2'))
    expect(flow.confirm(field)).toBe(false)
    expect(paths()).toEqual(['route'])
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
  })

  it('a sign-in change while a request waits: nothing is sent after its answer', async () => {
    const held = deferred<Answer>()
    server.confirm = () => held.promise
    const flow = makeFlow()
    flow.start()
    await settle()
    flow.confirm(field)
    await settle()
    local.map.set(TOKEN_KEY, token('u1', 's2'))
    held.resolve({ value: { fresh: true } })
    await settle()
    expect(paths()).toEqual(['route', 'confirm:confirmPassword'])
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expect(startRegistration).not.toHaveBeenCalled()
    expectNoPassword(flow)
  })

  it('a sign-in change while the system sheet is open: its answer is not sent', async () => {
    const sheet = deferred<unknown>()
    startRegistration.mockImplementationOnce(() => sheet.promise)
    const flow = await toCreate()
    expect(flow.create()).toBe(true)
    gate.handed = token('u1', 's2')
    local.map.set(TOKEN_KEY, gate.handed)
    sheet.resolve({ id: CRED, rawId: CRED, response: {} })
    await settle()
    expect(count('passkeys:addPasskey')).toBe(0)
    expect(noteOf('u1')).toBeUndefined()
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expectNoPassword(flow)
  })

  it('a page that is not signed in starts nothing', async () => {
    const flow = makeFlow({ authenticated: () => false })
    flow.start()
    await settle()
    expect(calls).toEqual([])
    expect(flow.state()).toMatchObject({ notice: { code: 'NOT_SIGNED_IN' } })
    gate.handed = undefined
    const other = makeFlow()
    other.start()
    expect(calls).toEqual([])
  })
})

describe('each binding failure stops each step', () => {
  const failures = {
    retired: () => {
      gate.retired = true
    },
    'another account': () => {
      local.map.set(TOKEN_KEY, token('u2', 's9'))
    },
    'another sign-in': () => {
      local.map.set(TOKEN_KEY, token('u1', 's2'))
    },
  }
  const codeFor = (name: string) =>
    name === 'another sign-in' ? 'SESSION_CHANGED' : 'PAGE_RETIRED'

  for (const [name, fail] of Object.entries(failures)) {
    it(`${name}: start sends nothing`, async () => {
      fail()
      const flow = makeFlow()
      flow.start()
      await settle()
      expect(calls).toEqual([])
    })

    it(`${name}: the route's answer goes no further`, async () => {
      const held = deferred<unknown>()
      server.route = () => held.promise
      const flow = makeFlow()
      flow.start()
      await settle()
      fail()
      held.resolve(fresh())
      await settle()
      expect(flow.state()).toMatchObject({ notice: { code: codeFor(name) } })
      expect(paths()).toEqual(['route'])
    })

    it(`${name}: the password is not sent`, async () => {
      const flow = makeFlow()
      flow.start()
      await settle()
      fail()
      expect(flow.confirm(field)).toBe(false)
      expect(paths()).toEqual(['route'])
      expect(flow.state()).toMatchObject({ notice: { code: codeFor(name) } })
      expectNoPassword(flow)
    })

    it(`${name}: no system sheet opens`, async () => {
      const flow = await toCreate()
      fail()
      expect(flow.create()).toBe(false)
      expect(startRegistration).not.toHaveBeenCalled()
      expect(flow.state()).toMatchObject({ notice: { code: codeFor(name) } })
      expectNoPassword(flow)
    })

    it(`${name}: the sheet's answer is not sent`, async () => {
      const sheet = deferred<unknown>()
      startRegistration.mockImplementationOnce(() => sheet.promise)
      const flow = await toCreate()
      flow.create()
      fail()
      sheet.resolve({ id: CRED, rawId: CRED, response: {} })
      await settle()
      expect(count('passkeys:addPasskey')).toBe(0)
      expect(flow.state()).toMatchObject({ notice: { code: codeFor(name) } })
      expectNoPassword(flow)
    })

    it(`${name}: the account is not checked`, async () => {
      const flow = await toUnresolved()
      fail()
      expect(flow.checkAgain()).toBe(false)
      expect(count('passkeys:myPasskey')).toBe(0)
      // The attempt may have been added: its note stays.
      expect(noteOf('u1')).toBeDefined()
      expectNoPassword(flow)
    })

    it(`${name}: seen when the page is shown again`, async () => {
      const listeners: (() => void)[] = []
      const doc = {
        visibilityState: 'visible',
        addEventListener: (_: string, l: () => void) => listeners.push(l),
        removeEventListener: vi.fn(),
      }
      const flow = makeFlow({ doc })
      flow.start()
      await settle()
      fail()
      for (const l of listeners) l()
      expect(flow.state()).toMatchObject({ notice: { code: codeFor(name) } })
      expect(flow.confirm(field)).toBe(false)
      expect(paths()).toEqual(['route'])
    })
  }
})

describe('the outcome of a finish', () => {
  // The outcome table: [code, after a lost answer, verdict].
  const rows: [string | null, boolean, string][] = [
    ['OK', false, 'saved'],
    ['OK', true, 'saved'],
    ['PASSKEY_EXISTS', false, 'has-passkey'],
    ['PASSKEY_EXISTS', true, 'has-passkey'],
    ['PASSWORD_NOT_ACCEPTED', false, 'again'],
    ['SIGN_IN_AGAIN', false, 'again'],
    ['NOT_SIGNED_IN', false, 'not-added'],
    ['PASSKEY_UNAVAILABLE', false, 'not-added'],
    ['PASSKEY_PROOF_NEEDED', false, 'not-added'],
    ['PASSKEY_INVALID', false, 'not-added'],
    ['CHALLENGE_NOT_FOUND', false, 'not-added'],
    ['CHALLENGE_EXPIRED', false, 'not-added'],
    ['PASSKEY_NOT_VERIFIED', false, 'not-added'],
    ['CREDENTIAL_IN_USE', false, 'not-added'],
    ['ACCOUNTS_PAUSED', false, 'not-added'],
    ['PASSKEY_NETWORK_FULL', false, 'not-added'],
    ['WALLET_NOT_VERIFIED', false, 'not-added'],
    ['CHALLENGE_USED', false, 'unknown'],
    ['PASSKEY_FAILED', false, 'unknown'],
    [null, false, 'unknown'],
    // After a lost answer: only a refusal past the challenge's use settles.
    ['PASSKEY_NOT_VERIFIED', true, 'not-added'],
    ['CREDENTIAL_IN_USE', true, 'not-added'],
    ['ACCOUNTS_PAUSED', true, 'not-added'],
    ['PASSKEY_NETWORK_FULL', true, 'not-added'],
    ['CHALLENGE_USED', true, 'unknown'],
    ['PASSWORD_NOT_ACCEPTED', true, 'unknown'],
    ['SIGN_IN_AGAIN', true, 'unknown'],
    ['CHALLENGE_EXPIRED', true, 'unknown'],
    ['CHALLENGE_NOT_FOUND', true, 'unknown'],
    ['PASSKEY_UNAVAILABLE', true, 'unknown'],
    ['NOT_SIGNED_IN', true, 'unknown'],
    ['PASSKEY_PROOF_NEEDED', true, 'unknown'],
    ['PASSKEY_INVALID', true, 'unknown'],
    ['WALLET_NOT_VERIFIED', true, 'unknown'],
    ['PASSKEY_FAILED', true, 'unknown'],
    [null, true, 'unknown'],
  ]
  for (const [code, afterLost, verdict] of rows) {
    it(`${code ?? 'no answer'}${afterLost ? ', after a lost answer' : ''}: ${verdict}`, () => {
      expect(verdictOf(code, afterLost)).toBe(verdict)
    })
  }

  it('success: saved, and the note is gone', async () => {
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
    expect(noteOf('u1')).toBeUndefined()
    expectNoPassword(flow)
  })

  it('the account already has a passkey: said so, and the note is gone', async () => {
    server.add = () => refused('PASSKEY_EXISTS')
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({ step: 'has-passkey' })
    expect(noteOf('u1')).toBeUndefined()
  })

  it('a password refusal: the password again, then the same answer once more, with no new passkey', async () => {
    let n = 0
    server.add = () => (++n === 1 ? refused('PASSWORD_NOT_ACCEPTED') : ok)
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({
      step: 'password',
      again: true,
      notice: { at: 'again', code: 'PASSWORD_NOT_ACCEPTED' },
    })
    // Nothing was added and the answer is held in memory only.
    expect(noteOf('u1')).toBeUndefined()
    expect(field.value).toBe('')
    field.value = PW2
    expect(flow.confirm(field)).toBe(true)
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
    const adds = calls.filter((c) => c.path === 'passkeys:addPasskey')
    expect(adds).toHaveLength(2)
    const [a, b] = adds.map((c) => JSON.parse(c.body).args[0])
    expect(b.response).toBe(a.response)
    expect(b.challengeId).toBe(a.challengeId)
    expect(b.password).toBe(PW2)
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(count('route')).toBe(1)
    expectNoPassword(flow)
  })

  it('a freshness refusal, then a second refusal: not added, one resend only', async () => {
    let n = 0
    server.add = () =>
      ++n === 1 ? refused('SIGN_IN_AGAIN') : refused('PASSWORD_NOT_ACCEPTED')
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toMatchObject({ step: 'password', again: true })
    field.value = PW2
    flow.confirm(field)
    await settle()
    expect(flow.state()).toEqual({
      step: 'not-added',
      notice: { at: 'finish', code: 'PASSWORD_NOT_ACCEPTED' },
    })
    expect(count('passkeys:addPasskey')).toBe(2)
    expect(noteOf('u1')).toBeUndefined()
    expectNoPassword(flow)
  })

  it('a password refusal with too little of the challenge left: not added at once', async () => {
    server.add = () => {
      now += 5 * 60_000 - RESEND_MARGIN_MS
      return refused('PASSWORD_NOT_ACCEPTED')
    }
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({
      step: 'not-added',
      notice: { at: 'finish', code: 'PASSWORD_NOT_ACCEPTED' },
    })
    expect(count('passkeys:addPasskey')).toBe(1)
    expectNoPassword(flow)
  })

  it('the challenge runs short while the password is typed again: not added, nothing resent', async () => {
    server.add = () => refused('PASSWORD_NOT_ACCEPTED')
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toMatchObject({ step: 'password', again: true })
    now += 5 * 60_000 - RESEND_MARGIN_MS
    field.value = PW2
    flow.confirm(field)
    await settle()
    expect(flow.state()).toEqual({
      step: 'not-added',
      notice: { at: 'finish', code: 'CHALLENGE_EXPIRED' },
    })
    expect(count('passkeys:addPasskey')).toBe(1)
    expect(noteOf('u1')).toBeUndefined()
    expectNoPassword(flow)
  })

  it('a refusal past the challenge use: not added, and the words say the device may keep one', async () => {
    server.add = () => refused('PASSKEY_NOT_VERIFIED')
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({
      step: 'not-added',
      notice: { at: 'finish', code: 'PASSKEY_NOT_VERIFIED' },
    })
    expect(addLine('finish', 'PASSKEY_NOT_VERIFIED')).toMatch(
      /may keep a passkey for Quilltip/
    )
    expect(noteOf('u1')).toBeUndefined()
    expectNoPassword(flow)
  })

  it('a lost answer: unresolved, the note stays, and no new passkey is offered', async () => {
    const flow = await toUnresolved()
    expect(noteOf('u1')).toBeDefined()
    expect(flow.create()).toBe(false)
    flow.start()
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(count('route')).toBe(1)
  })

  it('check again: no passkey on the account, then the one resend, which adds it', async () => {
    const flow = await toUnresolved()
    server.add = () => ok
    expect(flow.checkAgain()).toBe(true)
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
    expect(paths().slice(-2)).toEqual([
      'passkeys:myPasskey',
      'passkeys:addPasskey',
    ])
    expect(calls.at(-1)!.auth).toBe(`Bearer ${tok}`)
    expect(noteOf('u1')).toBeUndefined()
    expectNoPassword(flow)
  })

  it('check again: a passkey on the account settles it with no resend', async () => {
    const flow = await toUnresolved()
    server.read = () => ({ value: { backedUp: false, account: null } })
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({ step: 'has-passkey' })
    expect(count('passkeys:addPasskey')).toBe(1)
    expect(noteOf('u1')).toBeUndefined()
    expectNoPassword(flow)
  })

  it('the resend hears the challenge was used: still unknown, and never a third send', async () => {
    const flow = await toUnresolved()
    server.add = () => refused('CHALLENGE_USED')
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(count('passkeys:addPasskey')).toBe(2)
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(count('passkeys:addPasskey')).toBe(2)
    expect(count('passkeys:myPasskey')).toBe(2)
    expect(noteOf('u1')).toBeDefined()
    expectNoPassword(flow)
  })

  it('a refused resend before the challenge use leaves it unknown', async () => {
    const flow = await toUnresolved()
    server.add = () => refused('PASSWORD_NOT_ACCEPTED')
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(noteOf('u1')).toBeDefined()
  })

  it('a resend refused past the challenge use: not added', async () => {
    const flow = await toUnresolved()
    server.add = () => refused('CREDENTIAL_IN_USE')
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({
      step: 'not-added',
      notice: { at: 'finish', code: 'CREDENTIAL_IN_USE' },
    })
    expect(noteOf('u1')).toBeUndefined()
  })

  it('a first "challenge used" or a generic failure is unknown', async () => {
    for (const code of ['CHALLENGE_USED', 'PASSKEY_FAILED']) {
      field = { value: PW }
      const flow = await toCreate()
      server.add = () => refused(code)
      flow.create()
      await settle()
      expect(flow.state()).toEqual({ step: 'unresolved' })
      expect(noteOf('u1')).toBeDefined()
      flow.dispose()
      tab.map.clear()
      page.clear()
      server.add = () => ok
    }
  })

  it('with too little of the challenge left, check again only checks the account', async () => {
    const flow = await toUnresolved()
    now += 5 * 60_000 - RESEND_MARGIN_MS
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(count('passkeys:addPasskey')).toBe(1)
    expectNoPassword(flow)
  })

  it('a finish with no answer in time is unknown, not no', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const flow = makeFlow()
    flow.start()
    await vi.advanceTimersByTimeAsync(0)
    flow.confirm(field)
    await vi.advanceTimersByTimeAsync(0)
    server.add = () => new Promise<Answer>(() => {})
    flow.create()
    await vi.advanceTimersByTimeAsync(FINISH_TIMEOUT_MS + 1)
    expect(flow.state()).toEqual({ step: 'unresolved' })
  })

  for (const name of ['AbortError', 'NotAllowedError']) {
    it(`a finish that fails with ${name} after the send is unknown, never cancelled`, async () => {
      const flow = await toCreate()
      server.add = () => {
        throw Object.assign(new Error(name), { name })
      }
      expect(flow.create()).toBe(true)
      await settle()
      expect(flow.state()).toEqual({ step: 'unresolved' })
      expect(count('passkeys:addPasskey')).toBe(1)
    })
  }

  it('no timer turns unknown into no, and nothing is fetched by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const flow = makeFlow()
    flow.start()
    await vi.advanceTimersByTimeAsync(0)
    flow.confirm(field)
    await vi.advanceTimersByTimeAsync(0)
    server.add = () => LOST
    flow.create()
    await vi.advanceTimersByTimeAsync(0)
    expect(flow.state()).toEqual({ step: 'unresolved' })
    const before = calls.length
    now += 6 * 60 * 60_000
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000)
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(calls.length).toBe(before)
    expect(noteOf('u1')).toBeDefined()
  })
})

describe('the pending note', () => {
  it('is written before the finish is sent, as a marker only', async () => {
    let seen: string | undefined
    server.add = () => {
      seen = noteOf('u1')
      return ok
    }
    const flow = await toCreate()
    flow.create()
    await settle()
    // A pending marker only: no answer, credential id, time or token.
    expect(seen).toBe('1')
  })

  it('survives a reload: the new page offers only check again', async () => {
    const first = await toUnresolved()
    first.dispose()
    const flow = makeFlow()
    calls = []
    flow.start()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(calls).toEqual([])
    expect(flow.create()).toBe(false)
    expect(startRegistration).toHaveBeenCalledTimes(1)
    flow.checkAgain()
    await settle()
    // No answer is kept across a reload: the account check only.
    expect(paths()).toEqual(['passkeys:myPasskey'])
    expect(flow.state()).toEqual({ step: 'unresolved' })
    server.read = () => ({ value: { backedUp: true, account: null } })
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({ step: 'has-passkey' })
    expect(noteOf('u1')).toBeUndefined()
  })

  it("another account's note is not looked at and stays", async () => {
    const other = `${ADD_NOTE_KEY}:u9`
    tab.map.set(other, '{"id":"x","until":1}')
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
    expect(tab.map.get(other)).toBe('{"id":"x","until":1}')
    for (const [key] of tab.getItem.mock.calls) expect(key).not.toBe(other)
    for (const [key] of tab.removeItem.mock.calls) expect(key).not.toBe(other)
  })

  it('with storage blocked, the attempt is still kept for this page', async () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    // Its own account: the page-wide marker outlives this test's flows.
    asAccount('u5')
    const flow = await toUnresolved(makeFlow({ storage: () => blocked }))
    expect(flow.create()).toBe(false)
    // "Not now", then a new screen on the same page: check again only.
    flow.notNow()
    const next = makeFlow({ storage: () => blocked })
    next.start()
    await settle()
    expect(next.state()).toEqual({ step: 'unresolved' })
    expect(next.create()).toBe(false)
    expect(startRegistration).toHaveBeenCalledTimes(1)
    expect(count('route')).toBe(1)
    // A passkey found on the account clears the page-wide marker.
    server.read = () => ({ value: { backedUp: false, account: null } })
    next.checkAgain()
    await settle()
    expect(next.state()).toEqual({ step: 'has-passkey' })
    field = { value: PW }
    const after = makeFlow({ storage: () => blocked })
    after.start()
    await settle()
    expect(after.state()).toEqual({ step: 'password', again: false })
  })
})

describe('the page copy of each marker', () => {
  it('a marker kept in storage that later refuses still blocks a second passkey', async () => {
    const flow = await toCreate()
    server.add = () => LOST
    flow.create()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(noteOf('u1')).toBe('1')
    flow.notNow()
    tab.getItem.mockImplementation(() => {
      throw new Error('blocked')
    })
    field = { value: PW }
    const next = makeFlow()
    next.start()
    await settle()
    expect(next.state()).toEqual({ step: 'unresolved' })
    expect(next.create()).toBe(false)
    expect(startRegistration).toHaveBeenCalledTimes(1)
  })

  it('a marker found in storage is kept on the page too', async () => {
    tab.map.set(`${ADD_NOTE_KEY}:u1`, '1')
    const flow = makeFlow()
    flow.start()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
    expect(page.has('u1')).toBe(true)
    flow.notNow()
    tab.getItem.mockImplementation(() => {
      throw new Error('blocked')
    })
    const next = makeFlow()
    next.start()
    await settle()
    expect(next.state()).toEqual({ step: 'unresolved' })
    expect(calls).toEqual([])
  })
})

describe('a listener, or a failure, on the way', () => {
  const endAt = (flow: AddFlow, step: string, act: () => void) =>
    flow.subscribe(() => {
      if (flow.state().step === step) act()
    })

  it('a listener that ends the flow as the check starts: the password is not sent', async () => {
    const flow = makeFlow()
    flow.start()
    await settle()
    endAt(flow, 'confirming', () => flow.notNow())
    expect(flow.confirm(field)).toBe(false)
    await settle()
    expect(count('confirm:confirmPassword')).toBe(0)
    expect(flow.state()).toEqual({ step: 'idle' })
    expectNoPassword(flow)
  })

  it('a sign-in change seen by a listener as the check starts: nothing is sent', async () => {
    const flow = makeFlow()
    flow.start()
    await settle()
    endAt(flow, 'confirming', () => local.map.set(TOKEN_KEY, token('u1', 's2')))
    expect(flow.confirm(field)).toBe(false)
    await settle()
    expect(count('confirm:confirmPassword')).toBe(0)
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expectNoPassword(flow)
  })

  it('a listener that ends the flow as the finish starts: no answer and no marker are sent or kept', async () => {
    const flow = await toCreate()
    endAt(flow, 'adding', () => flow.notNow())
    expect(flow.create()).toBe(true)
    await settle()
    expect(count('passkeys:addPasskey')).toBe(0)
    expect(noteOf('u1')).toBeUndefined()
    expect(flow.state()).toEqual({ step: 'idle' })
    expectNoPassword(flow)
  })

  it('a sign-in change seen by a listener as the finish starts: the answer is not sent', async () => {
    const flow = await toCreate()
    endAt(flow, 'adding', () => local.map.set(TOKEN_KEY, token('u1', 's2')))
    expect(flow.create()).toBe(true)
    await settle()
    expect(count('passkeys:addPasskey')).toBe(0)
    expect(noteOf('u1')).toBeUndefined()
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expectNoPassword(flow)
  })

  it('a sign-in change seen by a listener as the resend starts: it is not sent', async () => {
    const flow = await toUnresolved()
    endAt(flow, 'adding', () => local.map.set(TOKEN_KEY, token('u1', 's2')))
    flow.checkAgain()
    await settle()
    expect(count('passkeys:addPasskey')).toBe(1)
    expect(noteOf('u1')).toBeDefined()
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expectNoPassword(flow)
  })

  it('a listener that ends the flow as the account check starts: nothing is checked', async () => {
    const flow = await toUnresolved()
    endAt(flow, 'checking', () => flow.notNow())
    expect(flow.checkAgain()).toBe(false)
    await settle()
    expect(count('passkeys:myPasskey')).toBe(0)
    expect(noteOf('u1')).toBeDefined()
  })

  it('a listener that ends the flow as the resend starts: it is not sent', async () => {
    const flow = await toUnresolved()
    endAt(flow, 'adding', () => flow.notNow())
    flow.checkAgain()
    await settle()
    expect(count('passkeys:myPasskey')).toBe(1)
    expect(count('passkeys:addPasskey')).toBe(1)
    expect(noteOf('u1')).toBeDefined()
    expectNoPassword(flow)
  })

  it('a sheet error that can come after the device saved a passkey: uncertain words, nothing sent', async () => {
    startRegistration.mockRejectedValueOnce(new TypeError('bad response'))
    const flow = await toCreate()
    expect(flow.create()).toBe(true)
    await settlePrompt()
    expect(flow.state()).toEqual({
      step: 'create',
      ready: true,
      notice: { at: 'begin', code: 'ADD_DEVICE_UNSURE' },
    })
    const line = addLine('begin', 'ADD_DEVICE_UNSURE')
    expect(line).not.toMatch(/No passkey was added/)
    expect(line).toMatch(/may have saved a passkey/)
    expect(count('passkeys:addPasskey')).toBe(0)
  })

  it('a sheet the browser does not support ends the flow', async () => {
    startRegistration.mockRejectedValueOnce(
      fromCreate(
        'NotSupportedError',
        'ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG'
      )
    )
    const flow = await toCreate()
    flow.create()
    await settlePrompt()
    expect(flow.state()).toMatchObject({ notice: { code: 'ADD_UNSUPPORTED' } })
    expectNoPassword(flow)
  })

  it('a sheet error after the sign-in changed ends the flow', async () => {
    const sheet = deferred<unknown>()
    startRegistration.mockImplementationOnce(() =>
      sheet.promise.then(() => {
        throw Object.assign(new Error('closed'), { name: 'NotAllowedError' })
      })
    )
    const flow = await toCreate()
    flow.create()
    const shown: string[] = []
    flow.subscribe(() => shown.push(flow.state().step))
    local.map.set(TOKEN_KEY, token('u1', 's2'))
    sheet.resolve(null)
    await settle()
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    // The create step, with its "try again" words, never shows.
    expect(shown).not.toContain('create')
    expect(count('route')).toBe(1)
    expectNoPassword(flow)
  })

  it('a sheet error on a page retired while the sheet was open ends the flow', async () => {
    const sheet = deferred<unknown>()
    startRegistration.mockImplementationOnce(() =>
      sheet.promise.then(() => {
        throw Object.assign(new Error('closed'), { name: 'NotAllowedError' })
      })
    )
    const flow = await toCreate()
    flow.create()
    const shown: string[] = []
    flow.subscribe(() => shown.push(flow.state().step))
    gate.retired = true
    sheet.resolve(null)
    await settle()
    expect(flow.state()).toMatchObject({ notice: { code: 'PAGE_RETIRED' } })
    expect(shown).not.toContain('create')
    expect(count('route')).toBe(1)
    expectNoPassword(flow)
  })

  it('a sheet error after a sign-in change, while a renewal is on its way, ends the flow', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const flow = makeFlow()
    flow.start()
    await vi.advanceTimersByTimeAsync(0)
    flow.confirm(field)
    await vi.advanceTimersByTimeAsync(0)
    // The held challenge is due for renewal but still good for a tap; the
    // renewal has no answer yet.
    server.route = () => new Promise(() => {})
    now += 4 * 60_000 + 1_000
    await vi.advanceTimersByTimeAsync(4 * 60_000 + 1_000)
    expect(count('route')).toBe(2)
    const sheet = deferred<unknown>()
    startRegistration.mockImplementationOnce(() =>
      sheet.promise.then(() => {
        throw Object.assign(new Error('closed'), { name: 'NotAllowedError' })
      })
    )
    expect(flow.create()).toBe(true)
    const shown: string[] = []
    flow.subscribe(() => shown.push(flow.state().step))
    local.map.set(TOKEN_KEY, token('u1', 's2'))
    sheet.resolve(null)
    await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expect(shown).not.toContain('create')
    expect(count('route')).toBe(2)
    expect(count('passkeys:addPasskey')).toBe(0)
    expectNoPassword(flow)
  })

  it('each kind of device error gets its words', async () => {
    const UNSURE = 'ADD_DEVICE_UNSURE'
    const cases: [string, Error, string][] = [
      [
        'not allowed at the create step',
        fromCreate('NotAllowedError', 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY'),
        'ADD_CANCELLED',
      ],
      ['not allowed, unwrapped', raw('NotAllowedError'), UNSURE],
      [
        'aborted at the create step',
        fromCreate('AbortError', 'ERROR_CEREMONY_ABORTED'),
        UNSURE,
      ],
      ['aborted, unwrapped', raw('AbortError'), UNSURE],
      ['not supported, unwrapped', raw('NotSupportedError'), UNSURE],
      [
        'a constraint',
        fromCreate(
          'ConstraintError',
          'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT'
        ),
        UNSURE,
      ],
      ['a constraint, unwrapped', raw('ConstraintError'), UNSURE],
      [
        'already on the device',
        fromCreate(
          'InvalidStateError',
          'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED'
        ),
        UNSURE,
      ],
      [
        'a security error',
        fromCreate('SecurityError', 'ERROR_INVALID_RP_ID'),
        UNSURE,
      ],
      ['a security error, unwrapped', raw('SecurityError'), UNSURE],
      [
        'a type error',
        fromCreate('TypeError', 'ERROR_INVALID_USER_ID_LENGTH'),
        UNSURE,
      ],
      ['a type error, unwrapped', new TypeError('bad'), UNSURE],
      [
        'an unknown error',
        fromCreate('UnknownError', 'ERROR_AUTHENTICATOR_GENERAL_ERROR'),
        UNSURE,
      ],
      ['an unknown error, unwrapped', raw('UnknownError'), UNSURE],
      ['a bad character', raw('InvalidCharacterError'), UNSURE],
      ['no answer', new Error('Registration was not completed'), UNSURE],
    ]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (const [, error, code] of cases) {
      startRegistration.mockRejectedValueOnce(error)
      field = { value: PW }
      const flow = makeFlow()
      flow.start()
      await vi.advanceTimersByTimeAsync(0)
      flow.confirm(field)
      await vi.advanceTimersByTimeAsync(0)
      expect(flow.create()).toBe(true)
      await vi.advanceTimersByTimeAsync(PROMPT_SEEN_MS)
      expect(flow.state()).toMatchObject({ step: 'create', notice: { code } })
      flow.dispose()
    }
    expect(count('passkeys:addPasskey')).toBe(0)
  })

  it('a listener that starts again while the flow is disposed sends nothing', async () => {
    const flow = await toCreate()
    flow.subscribe(() => {
      if (flow.state().step === 'idle') flow.start()
    })
    forbid = true
    flow.dispose()
    await settle()
    expect(forbidden).toEqual([])
    expect(flow.state()).toEqual({ step: 'idle' })
    expectNoPassword(flow)
  })

  it('a listener that ends the flow as it starts: nothing is fetched', async () => {
    const flow = makeFlow()
    endAt(flow, 'starting', () => flow.notNow())
    forbid = true
    expect(() => flow.start()).not.toThrow()
    await settle()
    expect(forbidden).toEqual([])
    expect(flow.state()).toEqual({ step: 'idle' })
  })

  it('a flow ended while the marker is written: the answer is not sent, and the marker goes', async () => {
    const flow = await toCreate()
    tab.setItem.mockImplementationOnce((k: string, v: string) => {
      tab.map.set(k, String(v))
      flow.notNow()
    })
    expect(flow.create()).toBe(true)
    forbid = true
    await settle()
    expect(forbidden).toEqual([])
    expect(noteOf('u1')).toBeUndefined()
    expect(page.has('u1')).toBe(false)
    expect(flow.state()).toEqual({ step: 'idle' })
    expectNoPassword(flow)
  })

  it('a flow ended just before the marker lands: the answer is not sent, and the marker goes', async () => {
    const flow = await toCreate()
    tab.setItem.mockImplementationOnce((k: string, v: string) => {
      flow.notNow()
      tab.map.set(k, String(v))
    })
    expect(flow.create()).toBe(true)
    forbid = true
    await settle()
    expect(forbidden).toEqual([])
    expect(noteOf('u1')).toBeUndefined()
    expect(page.has('u1')).toBe(false)
    expect(flow.state()).toEqual({ step: 'idle' })
  })

  it('a sign-in change while the marker is written: the answer is not sent', async () => {
    const flow = await toCreate()
    tab.setItem.mockImplementationOnce((k: string, v: string) => {
      tab.map.set(k, String(v))
      local.map.set(TOKEN_KEY, token('u1', 's2'))
    })
    expect(flow.create()).toBe(true)
    forbid = true
    await settle()
    expect(forbidden).toEqual([])
    expect(noteOf('u1')).toBeUndefined()
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expectNoPassword(flow)
  })

  it('a resend ended while the marker is written: not sent, and the marker stays', async () => {
    const flow = await toUnresolved()
    tab.setItem.mockImplementationOnce((k: string, v: string) => {
      tab.map.set(k, String(v))
      flow.notNow()
    })
    server.read = () => ({ value: null })
    flow.checkAgain()
    await settle()
    expect(count('passkeys:addPasskey')).toBe(1)
    expect(noteOf('u1')).toBeDefined()
    expect(page.has('u1')).toBe(true)
  })

  it('a failed account check after the sign-in changed ends the flow', async () => {
    const flow = await toUnresolved()
    server.read = () => {
      local.map.set(TOKEN_KEY, token('u1', 's2'))
      return LOST
    }
    flow.checkAgain()
    await settle()
    expect(flow.state()).toMatchObject({ notice: { code: 'SESSION_CHANGED' } })
    expect(count('passkeys:addPasskey')).toBe(1)
    expectNoPassword(flow)
  })

  it('a failed account check with the sign-in in place stays unresolved', async () => {
    const flow = await toUnresolved()
    server.read = () => LOST
    flow.checkAgain()
    await settle()
    expect(flow.state()).toEqual({ step: 'unresolved' })
  })

  it('the account check holds even if the page check misses another account', async () => {
    const other = token('u2', 's1')
    gate.handed = other
    local.map.set(TOKEN_KEY, other)
    const flow = makeFlow({ reconcile: () => false })
    flow.start()
    await settle()
    expect(calls).toEqual([])
    expect(flow.state()).toMatchObject({ notice: { code: 'NOT_SIGNED_IN' } })
  })

  it('a password check whose answer has no fresh flag never goes on', async () => {
    for (const value of [{}, null]) {
      server.confirm = () => ({ value })
      field = { value: PW }
      const flow = makeFlow()
      flow.start()
      await settle()
      flow.confirm(field)
      await settle()
      expect(flow.state()).toMatchObject({
        step: 'password',
        notice: { code: 'NOT_CONFIRMED' },
      })
      expect(flow.create()).toBe(false)
      flow.dispose()
    }
    expect(startRegistration).not.toHaveBeenCalled()
  })
})

describe('the password', () => {
  it('a wrong password stays on the field and sends nothing more', async () => {
    server.confirm = () => ({ error: 'INVALID_CREDENTIALS' })
    const flow = makeFlow()
    flow.start()
    await settle()
    flow.confirm(field)
    await settle()
    expect(flow.state()).toEqual({
      step: 'password',
      again: false,
      notice: { at: 'confirm', code: 'INVALID_CREDENTIALS' },
    })
    expect(paths()).toEqual(['route', 'confirm:confirmPassword'])
    expect(flow.create()).toBe(false)
    expect(startRegistration).not.toHaveBeenCalled()
  })

  it('a check that answers "not fresh" never goes on', async () => {
    server.confirm = () => ({ value: { fresh: false } })
    const flow = makeFlow()
    flow.start()
    await settle()
    flow.confirm(field)
    await settle()
    expect(flow.state()).toMatchObject({
      step: 'password',
      notice: { code: 'NOT_CONFIRMED' },
    })
    expect(flow.create()).toBe(false)
  })

  it('too many tries, or a lost answer, never goes on', async () => {
    for (const answer of [{ error: 'TOO_MANY_ATTEMPTS' }, LOST] as Answer[]) {
      server.confirm = () => answer
      const flow = makeFlow()
      flow.start()
      await settle()
      flow.confirm(field)
      await settle()
      expect(flow.state()).toMatchObject({ step: 'password' })
      flow.dispose()
    }
  })

  it('an account with no password ends plainly', async () => {
    server.confirm = () => ({ error: 'NO_PASSWORD' })
    const flow = makeFlow()
    flow.start()
    await settle()
    flow.confirm(field)
    await settle()
    expect(flow.state()).toEqual({
      step: 'ended',
      notice: { at: 'confirm', code: 'NO_PASSWORD' },
    })
    expect(addLine('confirm', 'NO_PASSWORD')).toMatch(/no password/)
    expectNoPassword(flow)
  })

  it('a sign-in that is not fresh at the start goes to the password, then asks for a challenge', async () => {
    let n = 0
    server.route = () =>
      ++n === 1 ? { ok: false, code: 'SIGN_IN_AGAIN' } : fresh()
    const flow = makeFlow()
    flow.start()
    await settle()
    expect(flow.state()).toEqual({ step: 'password', again: false })
    flow.confirm(field)
    await settle()
    expect(flow.state()).toEqual({ step: 'create', ready: true })
    expect(paths()).toEqual(['route', 'confirm:confirmPassword', 'route'])
  })

  it('a passkey added elsewhere before the challenge: said so, and nothing opens', async () => {
    let n = 0
    server.route = () =>
      ++n === 1
        ? { ok: false, code: 'SIGN_IN_AGAIN' }
        : { ok: false, code: 'PASSKEY_EXISTS' }
    const flow = makeFlow()
    flow.start()
    await settle()
    flow.confirm(field)
    await settle()
    expect(flow.state()).toEqual({ step: 'has-passkey' })
    expect(startRegistration).not.toHaveBeenCalled()
    expectNoPassword(flow)
  })

  const endings: [string, (flow: AddFlow) => Promise<void>][] = [
    [
      'saved',
      async (flow) => {
        flow.create()
        await settle()
      },
    ],
    [
      'not added',
      async (flow) => {
        server.add = () => refused('PASSKEY_NOT_VERIFIED')
        flow.create()
        await settle()
      },
    ],
    [
      'not now',
      async (flow) => {
        flow.notNow()
      },
    ],
    [
      'not now while asked again',
      async (flow) => {
        server.add = () => refused('PASSWORD_NOT_ACCEPTED')
        flow.create()
        await settle()
        field.value = PW2
        flow.notNow()
      },
    ],
    [
      'unmount',
      async (flow) => {
        flow.dispose()
      },
    ],
    [
      'unmount with the sheet open',
      async (flow) => {
        const sheet = deferred<unknown>()
        startRegistration.mockImplementationOnce(() => sheet.promise)
        flow.create()
        flow.dispose()
        sheet.resolve({ id: CRED, rawId: CRED, response: {} })
        await settle()
        expect(count('passkeys:addPasskey')).toBe(0)
      },
    ],
    [
      'a changed sign-in',
      async (flow) => {
        local.map.set(TOKEN_KEY, token('u1', 's2'))
        flow.create()
      },
    ],
    [
      'retire',
      async (flow) => {
        gate.retired = true
        flow.create()
      },
    ],
    [
      'an unknown outcome with its resend spent',
      async (flow) => {
        server.add = () => LOST
        flow.create()
        await settle()
        flow.checkAgain()
        await settle()
        expect(flow.state()).toEqual({ step: 'unresolved' })
      },
    ],
  ]
  for (const [name, end] of endings) {
    it(`is kept nowhere after: ${name}`, async () => {
      const flow = await toCreate()
      await end(flow)
      expectNoPassword(flow)
    })
  }
})

describe('one creation at a time', () => {
  it('a second press opens no second sheet and sends one check', async () => {
    const flow = makeFlow()
    flow.start()
    await settle()
    expect(flow.confirm(field)).toBe(true)
    expect(flow.confirm(field)).toBe(false)
    await settle()
    expect(count('confirm:confirmPassword')).toBe(1)
    const sheet = deferred<unknown>()
    startRegistration.mockImplementationOnce(() => sheet.promise)
    expect(flow.create()).toBe(true)
    expect(flow.create()).toBe(false)
    expect(startRegistration).toHaveBeenCalledTimes(1)
    sheet.resolve({ id: CRED, rawId: CRED, response: {} })
    await settle()
    expect(count('passkeys:addPasskey')).toBe(1)
  })

  it('two screens in one tab: the second opens no sheet while the first is open', async () => {
    const sheet = deferred<unknown>()
    startRegistration.mockImplementationOnce(() => sheet.promise)
    const first = await toCreate()
    field = { value: PW }
    const second = await toCreate(makeFlow())
    expect(first.create()).toBe(true)
    expect(second.create()).toBe(false)
    expect(startRegistration).toHaveBeenCalledTimes(1)
    sheet.resolve({ id: CRED, rawId: CRED, response: {} })
    await settle()
    expect(first.state()).toEqual({ step: 'saved' })
  })

  it('a second screen sees the first one’s unknown outcome and offers no new passkey', async () => {
    const first = await toCreate()
    field = { value: PW }
    const second = await toCreate(makeFlow())
    server.add = () => LOST
    first.create()
    await settle()
    expect(second.create()).toBe(false)
    expect(second.state()).toEqual({ step: 'unresolved' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
  })

  it('a closed sheet sends nothing and gets a new challenge', async () => {
    startRegistration.mockRejectedValueOnce(
      fromCreate('NotAllowedError', 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY')
    )
    const flow = await toCreate()
    expect(flow.create()).toBe(true)
    await settlePrompt()
    expect(flow.state()).toEqual({
      step: 'create',
      ready: true,
      notice: { at: 'begin', code: 'ADD_CANCELLED' },
    })
    // It claims only what the page knows: nothing reached the account.
    expect(addLine('begin', 'ADD_CANCELLED')).toBe(
      'No passkey was added to your account. You can try again.'
    )
    expect(count('passkeys:addPasskey')).toBe(0)
    expect(count('route')).toBe(2)
    expect(noteOf('u1')).toBeUndefined()
    expect(flow.create()).toBe(true)
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
  })
})

describe('a late answer to an ended flow changes nothing', () => {
  it('"Not now" while the finish is out: its success later changes nothing, the note stays', async () => {
    const held = deferred<Answer>()
    server.add = () => held.promise
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({ step: 'adding' })
    flow.notNow()
    expect(flow.state()).toEqual({ step: 'idle' })
    held.resolve(ok)
    await settle()
    expect(flow.state()).toEqual({ step: 'idle' })
    expect(noteOf('u1')).toBeDefined()
    expect(count('passkeys:addPasskey')).toBe(1)
    expectNoPassword(flow)
  })

  it('an ended flow’s route answer opens nothing', async () => {
    const held = deferred<unknown>()
    server.route = () => held.promise
    const flow = makeFlow()
    flow.start()
    await settle()
    flow.notNow()
    held.resolve(fresh())
    await settle()
    expect(flow.state()).toEqual({ step: 'idle' })
  })
})

describe('no sign-in', () => {
  it('a whole add calls no sign-in of any kind', async () => {
    const flow = await toCreate()
    flow.create()
    await settle()
    expect(flow.state()).toEqual({ step: 'saved' })
    expect(enter).not.toHaveBeenCalled()
    expect(authSignIn).not.toHaveBeenCalled()
    expect(markSignedIn).not.toHaveBeenCalled()
    for (const c of calls) expect(c.path.startsWith('auth:')).toBe(false)
  })
})

describe('codes and words', () => {
  it('a code outside the list leaves the module as a generic failure', async () => {
    server.route = () => ({ ok: false, code: 'SOMETHING_ELSE' })
    const flow = makeFlow()
    flow.start()
    await settle()
    expect(flow.state()).toEqual({
      step: 'ended',
      notice: { at: 'begin', code: 'PASSKEY_FAILED' },
    })
  })

  it('a closed add switch shows neutral words and opens nothing', async () => {
    server.route = () => ({ ok: false, code: 'PASSKEY_UNAVAILABLE' })
    const flow = makeFlow()
    flow.start()
    await settle()
    expect(flow.state()).toEqual({
      step: 'ended',
      notice: { at: 'begin', code: 'PASSKEY_UNAVAILABLE' },
    })
    expect(addLine('begin', 'PASSKEY_UNAVAILABLE')).toBe(
      'Adding a passkey is not available right now.'
    )
  })

  // What the route (app/api/passkey/add) and the finish (addPasskey) can
  // answer.
  const ROUTE = [
    'ORIGIN_NOT_ALLOWED',
    'NOT_SIGNED_IN',
    'PASSKEY_UNAVAILABLE',
    'SIGN_IN_AGAIN',
    'PASSKEY_EXISTS',
    'ACCOUNTS_PAUSED',
    'RATE_LIMITED',
    'PASSKEY_BUSY',
    'PASSKEY_BUSY_REQUESTS',
    'PASSKEY_BUSY_NETWORK',
    'PASSKEY_NETWORK_FULL',
    'PASSKEY_FAILED',
    'WALLET_NOT_VERIFIED',
  ]
  const FINISH = [
    'NOT_SIGNED_IN',
    'PASSKEY_UNAVAILABLE',
    'SIGN_IN_AGAIN',
    'PASSKEY_PROOF_NEEDED',
    'PASSWORD_NOT_ACCEPTED',
    'PASSKEY_INVALID',
    'CHALLENGE_NOT_FOUND',
    'CHALLENGE_USED',
    'CHALLENGE_EXPIRED',
    'PASSKEY_NOT_VERIFIED',
    'CREDENTIAL_IN_USE',
    'PASSKEY_EXISTS',
    'ACCOUNTS_PAUSED',
    'PASSKEY_NETWORK_FULL',
    'PASSKEY_FAILED',
    'WALLET_NOT_VERIFIED',
  ]

  it('every code the route and the finish can answer has its own line', () => {
    for (const code of [...ROUTE, ...FINISH]) {
      expect(code in PASSKEY_MESSAGES).toBe(true)
      expect(ADD_CODES.has(code)).toBe(true)
    }
    for (const code of ROUTE) {
      expect(addLine('begin', code)).toMatch(/\.$/)
      if (code !== 'PASSKEY_FAILED')
        expect(addLine('begin', code)).not.toBe(addLine('begin', 'x'))
    }
    for (const code of FINISH) {
      expect(addLine('finish', code)).toMatch(/\.$/)
      // After the device saved a passkey, a refusal says it may keep one.
      if (verdictOf(code, false) === 'not-added')
        expect(addLine('finish', code)).toMatch(/may keep a passkey/)
    }
    for (const code of [
      'INVALID_CREDENTIALS',
      'TOO_MANY_ATTEMPTS',
      'NOT_SIGNED_IN',
      'NO_PASSWORD',
    ])
      expect(addLine('confirm', code)).not.toBe(addLine('confirm', 'x'))
  })

  it('the fixed words', () => {
    expect(ADD_WORDS.confirm).toBe('Confirm password')
    expect(ADD_WORDS.device).toMatch(
      /^Your device or password manager saves a passkey/
    )
    expect(ADD_WORDS.saved).toBe('Passkey saved.')
    expect(ADD_WORDS.saved).not.toMatch(/tips/i)
    for (const line of Object.values(ADD_WORDS))
      expect(line).not.toMatch(/Quill[T]ip/)
  })
})
