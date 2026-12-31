// @vitest-environment happy-dom
/**
 * A read that outlives a failed answer (lib/convex/useSteadyQuery.ts), over
 * convex's real React hooks and a stand-in client that behaves as the real
 * one does: every reader of a query shares one subscription, a subscription
 * the server failed stays failed until the last reader lets it go, and the
 * failed answer stays with the client until the server confirms that.
 */
import { act, Component, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { makeFunctionReference } from 'convex/server'
import {
  ASK_AGAIN_MS,
  KEEP_MS,
  useSteadyQuery,
  useSteadyState,
  type SteadyState,
} from '@/lib/convex/useSteadyQuery'
import { TokenConfirmed } from '@/lib/auth/tokenConfirmed'

/** The session token Convex Auth holds now (null: signed out). */
let token: string | null
vi.mock('@convex-dev/auth/react', () => ({ useAuthToken: () => token }))
/** A session token whose subject is `<account>|<session>`. */
const sessionOf = (account: string, session = 'first') =>
  `head.${btoa(JSON.stringify({ sub: `${account}|${session}` }))}.signature`

const QUERY = makeFunctionReference<'query', Record<string, never>, string>(
  'passkeys:myPasskey'
)
const TIMED_OUT = new Error(
  'Function execution timed out (maximum duration: 1s)'
)

type Held = { error: Error } | { value: string } | undefined
/** The server confirms a dropped query by itself, or when the test says. */
let confirms: boolean
/** A page's client: what it holds of the query, who follows it, and how
 * many times it was asked for. */
function standIn() {
  const side = {
    held: undefined as Held,
    readers: new Set<() => void>(),
    asks: 0,
  }
  const client = {
    watchQuery: () => ({
      onUpdate: (changed: () => void) => {
        if (side.readers.size === 0) side.asks += 1
        side.readers.add(changed)
        return () => {
          side.readers.delete(changed)
          if (side.readers.size === 0 && confirms) side.held = undefined
        }
      },
      localQueryResult: () => {
        if (side.held && 'error' in side.held) throw side.held.error
        return side.held?.value
      },
      journal: () => undefined,
    }),
  } as unknown as ConvexReactClient
  return { client, side }
}
/** The client the page reads through now. */
let page: ReturnType<typeof standIn>
/** Whether that client has confirmed the session the token names. */
let tokenConfirmed: boolean

/** The server's answer to the query as it is followed now. A query nobody
 * follows gets none: the client removed it. */
const answer = (next: Held) =>
  act(async () => {
    if (page.side.readers.size === 0) return
    page.side.held = next
    for (const changed of [...page.side.readers]) changed()
  })
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

/** The name of the reader that asks how its value stands. */
const STANDING = 'standing'
let seen: Record<string, string | undefined>
let caught: Error | null
let lasting: 'keep' | 'throw'
/** What a reader that asks how its value stands was told last. */
let stands: SteadyState<string> | null
function Standing() {
  stands = useSteadyState(QUERY, {})
  return null
}
function Value({ name }: { name: string }) {
  seen[name] = useSteadyQuery(QUERY, {}, { lasting })
  return null
}
const Reader = ({ name }: { name: string }) =>
  name === STANDING ? createElement(Standing) : createElement(Value, { name })
class Boundary extends Component<{ children: ReactNode }, { down: boolean }> {
  override state = { down: false }
  static getDerivedStateFromError() {
    return { down: true }
  }
  override componentDidCatch(error: Error) {
    caught = error
  }
  override render() {
    return this.state.down ? null : this.props.children
  }
}

let root: Root
let attempt = 0
/** The page with these readers, drawn now. With `before`, what the client
 * hears first, in the same task (as one server message). */
const draw = (names: string[], before?: () => void) =>
  act(async () => {
    before?.()
    root.render(
      createElement(
        ConvexProvider,
        { client: page.client },
        createElement(
          TokenConfirmed.Provider,
          { value: tokenConfirmed },
          createElement(
            Boundary,
            { key: attempt, children: null },
            ...names.map((name) => createElement(Reader, { key: name, name }))
          )
        )
      )
    )
  })

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  page = standIn()
  tokenConfirmed = true
  confirms = true
  seen = {}
  stands = null
  caught = null
  lasting = 'keep'
  token = sessionOf('writer')
  attempt += 1
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  // What nobody reads is kept for a while: let it go before the next test.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a read that outlives a failed answer', () => {
  it('a first answer that failed is asked for again, for every reader at once, and nothing throws', async () => {
    await draw(['sheet', 'tips'])
    expect(page.side.asks).toBe(1)
    await answer({ error: TIMED_OUT })
    expect(seen).toEqual({ sheet: undefined, tips: undefined })
    await wait(ASK_AGAIN_MS[0]! - 1)
    expect(page.side.asks).toBe(1)
    await wait(1)
    expect(page.side.asks).toBe(2)
    await answer({ value: 'ready' })
    expect(seen).toEqual({ sheet: 'ready', tips: 'ready' })
    expect(caught).toBeNull()
  })

  it('a later answer that failed: the last answer stands, and a reader that joins has it too', async () => {
    await draw(['sheet'])
    await answer({ value: 'setting-up' })
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBe('setting-up')
    await draw(['sheet', 'tips'])
    expect(seen.tips).toBe('setting-up')
    await wait(ASK_AGAIN_MS[0]!)
    expect(page.side.asks).toBe(2)
    await answer({ value: 'ready' })
    expect(seen).toEqual({ sheet: 'ready', tips: 'ready' })
    expect(caught).toBeNull()
  })

  it('never answered and failed every time: thrown, after two more asks; a new try asks afresh', async () => {
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ error: TIMED_OUT })
    expect(caught).toBeNull()
    await wait(ASK_AGAIN_MS[1]!)
    expect(page.side.asks).toBe(3)
    expect(caught).toBeNull()
    await answer({ error: TIMED_OUT })
    expect(caught).toBe(TIMED_OUT)
    // Try again: the boundary draws the screen afresh.
    caught = null
    attempt += 1
    await draw(['sheet'])
    expect(page.side.asks).toBe(4)
    await answer({ error: TIMED_OUT })
    expect(caught).toBeNull()
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ value: 'ready' })
    expect(seen.sheet).toBe('ready')
  })

  it('answered before, then failing for good: the last answer stands, no more than two new asks, and a later answer is taken', async () => {
    await draw(['sheet'])
    await answer({ value: 'setting-up' })
    for (let failure = 1; failure <= 3; failure++) {
      await answer({ error: TIMED_OUT })
      await wait(60_000)
    }
    expect(page.side.asks).toBe(3)
    expect(seen.sheet).toBe('setting-up')
    expect(caught).toBeNull()
    await answer({ value: 'ready' })
    expect(seen.sheet).toBe('ready')
  })

  it("with `lasting: 'throw'`: the last answer stands while it is asked again, and is never left standing once every ask has failed", async () => {
    lasting = 'throw'
    await draw(['balance'])
    await answer({ value: '$2.00' })
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ error: TIMED_OUT })
    expect(seen.balance).toBe('$2.00')
    expect(caught).toBeNull()
    await wait(ASK_AGAIN_MS[1]!)
    await answer({ error: TIMED_OUT })
    expect(caught).toBe(TIMED_OUT)
  })

  it('says whether its value is the answer of now, or one kept from before a failure', async () => {
    await draw([STANDING, 'sheet'])
    expect(stands).toEqual({ value: undefined, fresh: false, error: null })
    await answer({ value: '$2.00' })
    expect(stands).toEqual({ value: '$2.00', fresh: true, error: null })
    await answer({ error: TIMED_OUT })
    const kept = { value: '$2.00', fresh: false, error: null }
    expect(stands).toEqual(kept)
    await wait(ASK_AGAIN_MS[0]!)
    expect(stands).toEqual(kept)
    await answer({ value: '$1.00' })
    expect(stands).toEqual({ value: '$1.00', fresh: true, error: null })
    // The two hooks are one read.
    expect(seen.sheet).toBe('$1.00')
    expect(page.side.asks).toBe(2)
  })

  it.each([
    ['never answered', undefined],
    ['answered before', '$2.00'],
  ])(
    'never throws into a caller that asks how it stands: %s',
    async (_, value) => {
      await draw([STANDING])
      if (value) await answer({ value })
      for (let failure = 1; failure <= 3; failure++) {
        expect(stands).toMatchObject({ value, error: null })
        await answer({ error: TIMED_OUT })
        await wait(60_000)
      }
      expect(stands).toEqual({ value, fresh: false, error: TIMED_OUT })
      expect(caught).toBeNull()
      await answer({ value: '$1.00' })
      expect(stands).toEqual({ value: '$1.00', fresh: true, error: null })
    }
  )

  it('is not asked again while the client still holds the failed answer', async () => {
    confirms = false
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[0]! + 2_000)
    expect(page.side.asks).toBe(1)
    page.side.held = undefined
    await wait(250)
    expect(page.side.asks).toBe(2)
    await answer({ value: 'ready' })
    expect(seen.sheet).toBe('ready')
  })

  it('keeps no answer once nobody has read it for a while', async () => {
    await draw(['sheet'])
    await answer({ value: 'the first account' })
    await draw([])
    await wait(KEEP_MS)
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBeUndefined()
  })

  it('an answer stands only for the account it was given to: a session for another account, or none, drops it', async () => {
    await draw(['sheet'])
    await answer({ value: "the writer's passkey" })
    // A new session needs its own answer even for the same account.
    token = sessionOf('writer', 'second')
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBeUndefined()
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ value: "the writer's passkey" })
    // The client now holds a session for another account, with no
    // signed-out answer in between, and its read fails.
    token = sessionOf('reader')
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBeUndefined()
    // Back to the first account: what it answered before was dropped.
    token = sessionOf('writer')
    await draw(['sheet'])
    expect(seen.sheet).toBeUndefined()
    // The other account's failure is not this one's: three of its own,
    // and with no answer for it, thrown.
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ error: TIMED_OUT })
    expect(caught).toBeNull()
    await wait(ASK_AGAIN_MS[1]!)
    await answer({ error: TIMED_OUT })
    expect(caught).toBe(TIMED_OUT)
  })

  it('signed out, nothing an account answered stands', async () => {
    await draw(['sheet'])
    await answer({ value: "the writer's passkey" })
    token = null
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBeUndefined()
  })

  it('an answer kept while nobody reads it does not stand for the next account: the last reader goes, and a reader for another account comes within the while', async () => {
    await draw(['sheet'])
    await answer({ value: "the writer's passkey" })
    await draw([])
    await wait(KEEP_MS - 1)
    // Signed out and back in as someone else, before the kept answer goes.
    token = sessionOf('reader')
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBeUndefined()
    expect(caught).toBeNull()
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ value: "the reader's passkey" })
    expect(seen.sheet).toBe("the reader's passkey")
  })

  it("readers that change places in one commit (a sheet's next step) share the rest: still three asks, then thrown", async () => {
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    // The sheet's step changes while the read rests: every reader goes and
    // new ones come, in one commit.
    await draw(['next step'])
    expect(page.side.asks).toBe(1)
    await wait(ASK_AGAIN_MS[0]!)
    expect(page.side.asks).toBe(2)
    await answer({ error: TIMED_OUT })
    await draw(['last step'])
    await wait(ASK_AGAIN_MS[1]!)
    expect(page.side.asks).toBe(3)
    await answer({ error: TIMED_OUT })
    expect(page.side.asks).toBe(3)
    expect(caught).toBe(TIMED_OUT)
  })

  it('readers that change places in one commit keep the last answer', async () => {
    await draw(['sheet'])
    await answer({ value: 'setting-up' })
    await answer({ error: TIMED_OUT })
    await draw(['next step'])
    expect(seen['next step']).toBe('setting-up')
    expect(page.side.asks).toBe(1)
  })

  it('readers that all go before the first answer and come back: the answer that came meanwhile counts, three asks in all, then thrown', async () => {
    await draw(['sheet'])
    expect(page.side.asks).toBe(1)
    // The sheet closes before the server answers, and opens again later.
    await draw([])
    await answer({ error: TIMED_OUT })
    await wait(1_500)
    // Nobody read it after the rest: nothing was asked.
    expect(page.side.asks).toBe(1)
    await draw(['sheet again'])
    expect(page.side.asks).toBe(2)
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[1]!)
    expect(page.side.asks).toBe(3)
    await answer({ error: TIMED_OUT })
    expect(page.side.asks).toBe(3)
    expect(caught).toBe(TIMED_OUT)
  })

  it('a sheet that closes and opens again within the while shows the last answer and asks nothing', async () => {
    await draw(['sheet'])
    await answer({ value: 'setting-up' })
    await draw([])
    await wait(KEEP_MS - 1)
    await draw(['sheet again'])
    expect(seen['sheet again']).toBe('setting-up')
    expect(page.side.asks).toBe(1)
  })

  it("an answer that is not final yet (a deposit not applied), then every ask failing while the client holds the failure: with `lasting: 'throw'` the reader is told", async () => {
    lasting = 'throw'
    confirms = false
    await draw(['receipt'])
    await answer({ value: 'not yet' })
    await answer({ error: TIMED_OUT })
    for (let failure = 1; failure <= 4; failure++) {
      await wait(15_000)
      await answer({ error: TIMED_OUT })
    }
    expect(caught).toBe(TIMED_OUT)
  })

  it("an account's failures are not the next account's: after every ask failed for one, the next one's first render throws nothing, and its read is asked again", async () => {
    await draw(['sheet'])
    await answer({ value: "the writer's passkey" })
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[1]!)
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBe("the writer's passkey")
    const asked = page.side.asks
    token = sessionOf('reader')
    await draw(['sheet'])
    expect(caught).toBeNull()
    expect(seen.sheet).toBeUndefined()
    await wait(ASK_AGAIN_MS[0]!)
    expect(page.side.asks).toBe(asked + 1)
    await answer({ value: "the reader's passkey" })
    expect(seen.sheet).toBe("the reader's passkey")
  })

  it('a sign-in on the page: until the client confirms the session, its answers are the signed-out ones, and none is kept for the account', async () => {
    token = null
    await draw(['sheet'])
    await answer({ value: 'none' })
    // Signed in here: the token names the account, and the client has not
    // confirmed the session yet.
    token = sessionOf('writer')
    tokenConfirmed = false
    await draw(['sheet'])
    // A signed-out answer, sent before the client signed in again.
    await answer({ value: 'none, updated' })
    expect(seen.sheet).toBe('none, updated')
    // One server message confirms the session and brings the account's own
    // answers (convex: the auth change, then the query results, in one
    // task): its read failed.
    await draw(['sheet'], () => {
      tokenConfirmed = true
      page.side.held = { error: TIMED_OUT }
      for (const changed of [...page.side.readers]) changed()
    })
    expect(seen.sheet).toBeUndefined()
    expect(caught).toBeNull()
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ value: "the writer's passkey" })
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBe("the writer's passkey")
  })

  it("another account takes a new client before its token, as the page does (lib/auth/accountMove.ts): the new client's read has none of the earlier client's answer or failures", async () => {
    await draw(['sheet'])
    await answer({ value: "the writer's passkey" })
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[0]!)
    await answer({ error: TIMED_OUT })
    await wait(ASK_AGAIN_MS[1]!)
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBe("the writer's passkey")
    // The new client first, with the earlier token still held.
    page = standIn()
    await draw(['sheet'])
    expect(seen.sheet).toBeUndefined()
    expect(caught).toBeNull()
    expect(page.side.asks).toBe(1)
    token = sessionOf('reader')
    await draw(['sheet'])
    await answer({ error: TIMED_OUT })
    expect(seen.sheet).toBeUndefined()
    expect(caught).toBeNull()
  })
})

it.each(['SESSION_RETIRED', 'SESSION_EXPIRED'])(
  'keeps a sent sheet mounted without a cached answer or retries during %s',
  async (data) => {
    await import('@/lib/auth/sessionEnd')
    token = sessionOf('ending', data)
    lasting = 'throw'
    confirms = false
    await draw(['sheet'])
    await answer({ value: 'private' })
    expect(seen.sheet).toBe('private')
    await answer({ error: Object.assign(new Error('ended'), { data }) })
    expect(seen.sheet).toBeUndefined()
    await wait(60_000)
    expect(caught).toBeNull()
    expect(page.side.asks).toBe(1)
    expect(seen.sheet).toBeUndefined()
  }
)
