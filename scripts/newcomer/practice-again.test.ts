// @vitest-environment happy-dom
/**
 * Practice money again with a new key of this phone
 * (components/newcomer/practiceAgain.ts): one press opens at most one
 * passkey prompt and makes at most one ask, the prompt opens only inside the
 * tap, and a press whose prompt did not end in a sign-in asks for nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ASK_WAY_MS,
  SIGN_IN_GOOD_MS,
  askAgain,
  resetPracticeAgain,
  warmAgain,
} from '@/components/newcomer/practiceAgain'
import {
  NewcomerError,
  installNewcomerServices,
  type NewcomerServices,
} from '@/components/newcomer/services'
import { paymentsStore } from '@/lib/payments/store'
import type { RefillAnswer } from '@/lib/pocket/practiceRefill'
import { KEY_SESSION_MS } from '../../convex/lib/passkey/sessionCredential'

const READER = 'reader-a'
const NOW = Date.UTC(2026, 11, 22, 12, 0, 0)
const page = { convex: {} as never, signIn: undefined }
const offer = (signedInUntil: number | null = null, refillFor = 'one') => ({
  refillFor,
  newKey: { signedInUntil },
})

let calls: string[]
let tap: boolean
let gift: () => Promise<RefillAnswer>
let prompt: () => Promise<{ account: string; user: string | null }>
let ready: () => Promise<'here' | 'refused' | 'no-answer'>
let passkey: () => Promise<string | null>
/** The presses this case drew: each listens to the page until it ends. */
let ends: (() => void)[]

const services = () =>
  ({
    accountPasskey: () => {
      calls.push('read')
      return passkey()
    },
    readySignIn: () => {
      calls.push('challenge')
      return ready()
    },
    restSignIn: () => void calls.push('rest'),
    signInWithPasskey: ({ passkey: p }: { passkey: { lost: string } }) => {
      calls.push(`prompt ${p.lost}`)
      return prompt()
    },
    giftAgain: ({ refillFor }: { refillFor: string }) => {
      calls.push(`ask ${refillFor}`)
      return gift()
    },
  }) as unknown as NewcomerServices

const settle = () => vi.advanceTimersByTimeAsync(0)
const see = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  calls = []
  ends = []
  tap = true
  gift = () => Promise.resolve({ ok: true, ready: true })
  prompt = () => Promise.resolve({ account: 'cred', user: READER })
  ready = () => Promise.resolve('here')
  passkey = () => Promise.resolve('cred')
  Object.defineProperty(navigator, 'userActivation', {
    configurable: true,
    get: () => ({ isActive: tap }),
  })
  see('visible')
  resetPracticeAgain()
  installNewcomerServices(services())
  localStorage.clear()
})
afterEach(async () => {
  ends.forEach((end) => end())
  await settle()
  installNewcomerServices(null)
  vi.useRealTimers()
})

function draw(o = offer(), reader = READER) {
  let ended = false
  const stop = warmAgain(page, reader, o)
  const end = () => {
    if (!ended) stop()
    ended = true
  }
  ends.push(end)
  return end
}

/** The offer drawn, with its challenge asked for and here. */
async function drawn(o = offer()) {
  const end = draw(o)
  await settle()
  await settle()
  return end
}

it("counts a sign-in as the server's own check does", () => {
  expect(SIGN_IN_GOOD_MS).toBe(KEY_SESSION_MS)
})

describe('a press', () => {
  it('opens the prompt inside the tap, then asks once', async () => {
    await drawn()
    expect(calls).toEqual(['read', 'challenge'])
    calls = []
    const answer = askAgain(page, READER, offer())
    // Before anything was awaited.
    expect(calls).toEqual(['prompt cred'])
    expect(await answer).toEqual({ ok: true, ready: true })
    expect(calls).toEqual(['prompt cred', 'ask one'])
  })

  it('opens no prompt while the sign-in stands, and one near its end', async () => {
    const until = NOW + ASK_WAY_MS + 1_000
    await drawn(offer(until))
    calls = []
    await askAgain(page, READER, offer(until))
    expect(calls).toEqual(['ask one'])
    vi.setSystemTime(until - ASK_WAY_MS)
    calls = []
    await askAgain(page, READER, offer(until))
    expect(calls).toEqual(['prompt cred', 'ask one'])
  })

  it("asks again with no prompt for as long as this page's own sign-in stands", async () => {
    await drawn()
    gift = () => Promise.resolve({ ok: false, code: null })
    await askAgain(page, READER, offer())
    calls = []
    vi.setSystemTime(NOW + SIGN_IN_GOOD_MS - ASK_WAY_MS - 1)
    await askAgain(page, READER, offer())
    expect(calls).toEqual(['ask one'])
    vi.setSystemTime(NOW + SIGN_IN_GOOD_MS - ASK_WAY_MS)
    calls = []
    await askAgain(page, READER, offer())
    expect(calls).toEqual(['prompt cred', 'ask one'])
  })

  it.each([
    ['closed', () => Promise.reject(new NewcomerError('cancelled'))],
    [
      'closed, its passkey on another device',
      () => Promise.reject(new NewcomerError('account-elsewhere')),
    ],
    [
      'answered for another account',
      () => Promise.resolve({ account: 'cred', user: 'reader-b' }),
    ],
    [
      'answered with no session',
      () => Promise.resolve({ account: 'cred', user: null }),
    ],
  ])(
    'asks for nothing after a prompt %s, and the next one opens again',
    async (_, end) => {
      await drawn()
      calls = []
      prompt = end
      expect(await askAgain(page, READER, offer())).toEqual({
        ok: false,
        asked: false,
      })
      expect(calls).toEqual(['prompt cred'])
      prompt = () => Promise.resolve({ account: 'cred', user: READER })
      expect(await askAgain(page, READER, offer())).toEqual({
        ok: true,
        ready: true,
      })
      expect(calls).toEqual(['prompt cred', 'prompt cred', 'ask one'])
    }
  )

  it.each([
    ['the sign-in had no answer', new NewcomerError('network')],
    ['the prompt could not be used', new NewcomerError('failed')],
    ['a read failed', new TypeError('Failed to fetch')],
  ])(
    'after an approval says no answer came when %s, and asks for nothing',
    async (_, error) => {
      await drawn()
      calls = []
      prompt = () => Promise.reject(error)
      expect(await askAgain(page, READER, offer())).toEqual({
        ok: false,
        code: null,
      })
      expect(calls).toEqual(['prompt cred'])
      prompt = () => Promise.resolve({ account: 'cred', user: READER })
      gift = () => Promise.reject(error)
      expect(await askAgain(page, READER, offer())).toEqual({
        ok: false,
        code: null,
      })
    }
  )

  it('after the server refused the sign-in says it cannot go now, not that no answer came', async () => {
    await drawn()
    calls = []
    prompt = () =>
      Promise.reject(
        new NewcomerError('network', { kind: 'refused', code: 'BUSY' })
      )
    expect(await askAgain(page, READER, offer())).toEqual({
      ok: false,
      code: 'PASSKEY_NOT_NOW',
    })
    // The passkey code's own word for an answer that did not come.
    for (const cause of [
      { kind: 'refused', code: 'PASSKEY_FAILED' },
      { kind: 'offline' },
    ]) {
      prompt = () => Promise.reject(new NewcomerError('network', cause))
      expect(await askAgain(page, READER, offer())).toEqual({
        ok: false,
        code: null,
      })
    }
    expect(calls).not.toContain('ask one')
  })

  it("keeps the reader's figures while the prompt is open, and lets them go after it", async () => {
    paymentsStore.setAuth('signed-in')
    paymentsStore.setSession(`${READER}|session-1`)
    paymentsStore.set({
      owner: `${READER}|session-1`,
      balance: { status: 'none' } as never,
    })
    ends.push(() => {
      paymentsStore.setAuth('signed-out')
      paymentsStore.setSession(null)
    })
    await drawn()
    for (const end of [
      () => Promise.reject(new NewcomerError('cancelled')),
      () => Promise.resolve({ account: 'cred', user: READER }),
    ]) {
      const seen: unknown[] = []
      prompt = () => {
        seen.push(paymentsStore.get().held?.reader)
        return end()
      }
      await askAgain(page, READER, offer())
      expect(seen).toEqual([READER])
      expect(paymentsStore.get().held).toBeNull()
    }
  })

  it('marks this phone only once the money was given', async () => {
    await drawn()
    const { giftMark } = await import('@/components/newcomer/giftMark')
    gift = () => Promise.resolve({ ok: false, code: 'PRACTICE_BUSY' })
    await askAgain(page, READER, offer())
    expect(giftMark.had(READER)).toBe(false)
    gift = () => Promise.resolve({ ok: true, ready: false })
    await askAgain(page, READER, offer())
    expect(giftMark.had(READER)).toBe(true)
  })

  it('when the server wants a newer sign-in: says so, and the next press opens the prompt whatever the clocks say', async () => {
    const until = NOW + SIGN_IN_GOOD_MS
    await drawn(offer(until))
    calls = []
    gift = () => Promise.resolve({ ok: false, code: 'SIGN_IN_AGAIN' })
    expect(await askAgain(page, READER, offer(until))).toEqual({
      ok: false,
      code: 'SIGN_IN_AGAIN',
    })
    // Its challenge is on its way before the next press.
    expect(calls).toEqual(['ask one', 'challenge'])
    calls = []
    gift = () => Promise.resolve({ ok: true, ready: true })
    await askAgain(page, READER, offer(until))
    expect(calls).toEqual(['prompt cred', 'ask one'])
  })

  it("also when that sign-in was this page's own a moment ago", async () => {
    await drawn()
    gift = () => Promise.resolve({ ok: false, code: 'SIGN_IN_AGAIN' })
    await askAgain(page, READER, offer())
    calls = []
    await askAgain(page, READER, offer())
    expect(calls).toEqual(['prompt cred', 'ask one', 'challenge'])
  })
})

describe('a press that comes before the challenge', () => {
  beforeEach(() => {
    let first = true
    prompt = () => {
      if (first) {
        first = false
        return Promise.reject(new NewcomerError('not-ready'))
      }
      return Promise.resolve({ account: 'cred', user: READER })
    }
  })

  it('waits for it while the tap counts, and opens the prompt then', async () => {
    let here = (_: 'here') => {}
    await drawn()
    calls = []
    ready = () => new Promise((resolve) => (here = resolve))
    const answer = askAgain(page, READER, offer())
    await settle()
    expect(calls).toEqual(['prompt cred', 'challenge'])
    await vi.advanceTimersByTimeAsync(900)
    here('here')
    expect(await answer).toEqual({ ok: true, ready: true })
    expect(calls).toEqual([
      'prompt cred',
      'challenge',
      'prompt cred',
      'ask one',
    ])
  })

  it('ends with the tap: no late prompt, and nothing asked', async () => {
    let here = (_: 'here') => {}
    await drawn()
    calls = []
    ready = () => new Promise((resolve) => (here = resolve))
    const answer = askAgain(page, READER, offer())
    await vi.advanceTimersByTimeAsync(400)
    tap = false
    await vi.advanceTimersByTimeAsync(100)
    expect(await answer).toEqual({ ok: false, asked: false })
    here('here')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls).toEqual(['prompt cred', 'challenge'])
  })

  it('opens none either when the challenge comes just after the tap ended', async () => {
    let here = (_: 'here') => {}
    await drawn()
    calls = []
    ready = () => new Promise((resolve) => (here = resolve))
    const answer = askAgain(page, READER, offer())
    await vi.advanceTimersByTimeAsync(450)
    // Between two looks at the tap.
    tap = false
    here('here')
    expect(await answer).toEqual({ ok: false, asked: false })
    expect(calls).toEqual(['prompt cred', 'challenge'])
  })

  it('and with the challenge refused, or no passkey named, says it cannot go now', async () => {
    const notNow = { ok: false, code: 'PASSKEY_NOT_NOW' }
    await drawn()
    calls = []
    ready = () => Promise.resolve('refused')
    expect(await askAgain(page, READER, offer())).toEqual(notNow)
    resetPracticeAgain()
    passkey = () => Promise.resolve(null)
    expect(await askAgain(page, READER, offer())).toEqual(notNow)
    expect(calls).not.toContain('ask one')
  })

  it('and with no connection, says no answer came', async () => {
    const none = { ok: false, code: null }
    await drawn()
    calls = []
    ready = () => Promise.resolve('no-answer')
    expect(await askAgain(page, READER, offer())).toEqual(none)
    resetPracticeAgain()
    passkey = () => Promise.reject(new TypeError('Failed to fetch'))
    expect(await askAgain(page, READER, offer())).toEqual(none)
    expect(calls).not.toContain('ask one')
  })
})

describe('while the press is drawn', () => {
  it('asks for the challenge a minute before the sign-in counts as over', async () => {
    const until = NOW + 5 * 60_000
    await drawn(offer(until))
    expect(calls).toEqual(['read'])
    await vi.advanceTimersByTimeAsync(5 * 60_000 - ASK_WAY_MS - 60_000 - 1)
    expect(calls).toEqual(['read'])
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual(['read', 'challenge'])
  })

  it('asks for none on a page that is hidden, and for one when it is shown', async () => {
    see('hidden')
    await drawn()
    expect(calls).not.toContain('challenge')
    see('visible')
    await settle()
    await settle()
    expect(calls).toContain('challenge')
  })

  it('asks for none when its time comes on a page that was put away since', async () => {
    const until = NOW + 5 * 60_000
    await drawn(offer(until))
    see('hidden')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(calls).toEqual(['read'])
    see('visible')
    await settle()
    await settle()
    expect(calls).toEqual(['read', 'challenge'])
  })

  it('lets the challenge go when no press is drawn any more, not when another took its place', async () => {
    const first = await drawn()
    calls = []
    first()
    const second = draw(offer(null, 'two'))
    await settle()
    expect(calls).not.toContain('rest')
    second()
    await settle()
    expect(calls).toContain('rest')
    calls = []
    see('visible')
    await settle()
    expect(calls).toEqual([])
  })
})

it('another reader starts afresh: their own passkey, their own sign-in', async () => {
  await drawn()
  await askAgain(page, READER, offer())
  calls = []
  passkey = () => Promise.resolve('other-cred')
  prompt = () => Promise.resolve({ account: 'other-cred', user: 'reader-b' })
  draw(offer(), 'reader-b')
  await settle()
  await settle()
  calls = []
  await askAgain(page, 'reader-b', offer())
  expect(calls).toEqual(['prompt other-cred', 'ask one'])
})
