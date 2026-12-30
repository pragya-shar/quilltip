// @vitest-environment happy-dom
// A press on a connection that died unnoticed
// (components/providers/heardSocket.ts), on a real Convex client whose
// server is a stand-in: each socket answers, or keeps silent as one that is
// gone does. Convex's client connects again after a failed send; these cases
// hold what reaches the server then, and how often.
import { makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { CONNECTION_LOST } from '@/hooks/payments/usePracticeAsk'
import { pageLoad } from '@/lib/payments/pageLoad'
import { NOT_THIS_LOAD, sentOnce, type TipCall } from '@/lib/payments/sentOnce'

const mutation = makeFunctionReference<'mutation'>('tabs:prepareTip')
const action = makeFunctionReference<'action'>('practice:grantDaily')
const query = makeFunctionReference<'query'>('practice:offer')

type Message = { type: string; requestId?: number; udfPath?: string }

/** Every socket the page opened, and every message a server heard. */
let sockets: ServerSocket[] = []
let heard: (Message & { on: number })[] = []

class ServerSocket {
  static readonly OPEN = 1
  readyState = 0
  /** The connection is gone, and nobody told the page. */
  dead = false
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number; reason: string }) => void
  readonly number = sockets.push(this)
  /** The page's own listeners run first, as they were added first. */
  readonly listeners: [string, () => void][] = []

  constructor() {
    setTimeout(() => {
      this.readyState = 1
      this.tell('open')
      this.onopen?.()
    }, 10)
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.push([type, listener])
  }

  tell(type: string) {
    for (const [of, listener] of this.listeners) if (of === type) listener()
  }

  say(message: Record<string, unknown>) {
    if (this.dead || this.readyState !== 1) return
    this.tell('message')
    this.onmessage?.({ data: JSON.stringify(message) })
  }

  send(data: string) {
    if (this.dead) return
    heard.push({ ...(JSON.parse(data) as Message), on: this.number })
  }

  close() {
    this.readyState = 3
    setTimeout(() => this.closed(1000), 0)
  }

  /** The browser says that the connection ended. */
  closed(code: number) {
    this.readyState = 3
    this.tell('close')
    this.onclose?.({ code, reason: '' })
  }
}

const calls = () =>
  heard.filter(({ type }) => type === 'Mutation' || type === 'Action')
const answer = (value: unknown) => {
  const { requestId, type } = calls().at(-1)!
  sockets.at(-1)!.say({
    type: `${type}Response`,
    requestId,
    success: type !== 'Mutation',
    result: value,
    logLines: [],
  })
}

let client: GatedConvexClient

/** The server says something every 15 seconds, for this long. */
async function awake(seconds: number) {
  for (let left = seconds; left > 0; left -= 15) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 15) * 1000)
    sockets.at(-1)!.say({ type: 'Ping' })
  }
}

/** The device's clock moves by this much; the page's own clock and its
 * timers stand still, as in a phone's sleep. */
const clock = (minutes: number) =>
  vi.setSystemTime(Date.now() + minutes * 60_000)

beforeEach(async () => {
  vi.useFakeTimers()
  sockets = []
  heard = []
  localStorage.clear()
  vi.stubGlobal('WebSocket', ServerSocket)
  client = new GatedConvexClient('https://local.convex.cloud', {
    logger: false,
    unsavedChangesWarning: false,
  })
  // An open read, as every page has one.
  client.watchQuery(query).onUpdate(() => {})
  await awake(16)
  expect(sockets).toHaveLength(1)
  heard = []
})

afterEach(async () => {
  const closed = client.close()
  await vi.advanceTimersByTimeAsync(10)
  await closed
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a press after the connection died in a sleep', () => {
  beforeEach(() => {
    sockets[0]!.dead = true
    clock(12)
  })

  it("is seen although the page's own clock stood still in the sleep", async () => {
    const before = performance.now()
    clock(12)
    expect(performance.now()).toBe(before)
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    expect(sockets).toHaveLength(2)
  })

  it('sends a tip on a new connection within a fifth of a second, once', async () => {
    client.mutation(mutation, { requestId: 'one' }).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    expect(sockets).toHaveLength(2)
    expect(calls()).toMatchObject([
      { type: 'Mutation', udfPath: 'tabs:prepareTip', on: 2 },
    ])
    await awake(120)
    expect(calls()).toHaveLength(1)
  })

  it('sends a practice refill on it once, and brings its answer', async () => {
    const asked = client.action(action, { refillFor: 'one' })
    await vi.advanceTimersByTimeAsync(200)
    expect(sockets).toHaveLength(2)
    expect(calls()).toMatchObject([
      { type: 'Action', udfPath: 'practice:grantDaily', on: 2 },
    ])
    answer('given')
    await expect(asked).resolves.toBe('given')
    await awake(120)
    expect(calls()).toHaveLength(1)
  })

  it('sends each of two presses once', async () => {
    const both = [
      client.action(action, { refillFor: 'one' }),
      client.action(action, { refillFor: 'two' }),
    ]
    both.forEach((asked) => asked.catch(() => {}))
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    expect(sockets).toHaveLength(2)
    expect(calls().map(({ type }) => type)).toEqual([
      'Action',
      'Action',
      'Mutation',
    ])
  })

  it('is not counted again when the browser reports the old one closed', async () => {
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    sockets[0]!.closed(1006)
    sockets[0]!.closed(1006)
    await awake(120)
    expect(sockets).toHaveLength(2)
    expect(calls()).toHaveLength(1)
  })

  it('opens nothing once the page has given its client up', async () => {
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(20)
    // What a retired page does (lib/auth/accountMove.ts).
    const { sync } = client as unknown as { sync: { close(): Promise<void> } }
    void sync.close()
    await vi.advanceTimersByTimeAsync(10)
    expect(vi.getTimerCount()).toBe(0)
    client.mutation(mutation, {}).catch(() => {})
    client.action(action, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sockets).toHaveLength(1)
    expect(calls()).toEqual([])
  })

  it('ends an action under way with the words the refill looks for', async () => {
    // hooks/payments/usePracticeAsk.ts asks once more after exactly these.
    clock(-12)
    const asked = client.action(action, {})
    const ended = expect(asked).rejects.toThrow(CONNECTION_LOST)
    clock(12)
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    await ended
  })

  it('asks the server for nothing it did not have to', async () => {
    client.action(action, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    expect(heard.map(({ type }) => type)).toEqual([
      'Connect',
      'ModifyQuerySet',
      'Action',
    ])
    expect(JSON.stringify(heard)).not.toContain('connection:probe')
  })
})

describe('a connection that lives', () => {
  it('stays the same one in ten quiet minutes', async () => {
    await awake(600)
    expect(sockets).toHaveLength(1)
    expect(heard).toEqual([])
  })

  it('takes a press at once, just before the server speaks again', async () => {
    await awake(600)
    await vi.advanceTimersByTimeAsync(14_900)
    client.mutation(mutation, {}).catch(() => {})
    client.action(action, {}).catch(() => {})
    expect(heard).toMatchObject([
      { type: 'Mutation', on: 1 },
      { type: 'Action', on: 1 },
    ])
    expect(sockets).toHaveLength(1)
  })

  it.each(['auth:signIn', 'auth:signOut', 'practice:grantDaily'])(
    'leaves %s under way alone, however long it takes',
    async (name) => {
      const asked = client.action(makeFunctionReference<'action'>(name), {})
      await awake(90)
      await vi.advanceTimersByTimeAsync(14_900)
      client.mutation(mutation, {}).catch(() => {})
      expect(sockets).toHaveLength(1)
      heard.pop()
      answer('given')
      await expect(asked).resolves.toBe('given')
    }
  )

  it.each(['mutation', 'action'] as const)(
    'whose ping is late keeps the action under way when a second %s is sent',
    async (second) => {
      const asked = client.action(action, {})
      await vi.advanceTimersByTimeAsync(21_000)
      const again = makeFunctionReference<typeof second>('any:press')
      void (
        second === 'action'
          ? client.action(again as typeof action, {})
          : client.mutation(again as typeof mutation, {})
      ).catch(() => {})
      await vi.advanceTimersByTimeAsync(200)
      expect(sockets).toHaveLength(1)
      expect(calls()).toHaveLength(2)
      heard.pop()
      answer('given')
      await expect(asked).resolves.toBe('given')
    }
  )

  it('is looked at as before once the action has its answer', async () => {
    for (const success of [true, false]) {
      const asked = client.action(action, {})
      sockets.at(-1)!.say({
        type: 'ActionResponse',
        requestId: calls().at(-1)!.requestId,
        success,
        result: 'any',
        logLines: [],
      })
      await asked.catch(() => {})
    }
    sockets[0]!.dead = true
    await vi.advanceTimersByTimeAsync(21_000)
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    expect(calls().at(-1)).toMatchObject({ type: 'Mutation', on: 2 })
  })
})

describe('the device clock', () => {
  it('set back, leaves a connection that lives alone', async () => {
    clock(-60)
    client.mutation(mutation, {}).catch(() => {})
    client.action(action, {}).catch(() => {})
    await awake(120)
    expect(sockets).toHaveLength(1)
    expect(calls()).toHaveLength(2)
  })

  it('set back, hides a dead one until a minute of silence is over', async () => {
    sockets[0]!.dead = true
    clock(-60)
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(40_000)
    expect(calls()).toEqual([])
    await vi.advanceTimersByTimeAsync(21_000)
    expect(calls()).toMatchObject([{ type: 'Mutation', on: 2 }])
  })

  it('set back, is followed from the next word of the server on', async () => {
    clock(-60)
    await awake(15)
    sockets[0]!.dead = true
    clock(12)
    client.mutation(mutation, {}).catch(() => {})
    await vi.advanceTimersByTimeAsync(200)
    expect(calls()).toMatchObject([{ type: 'Mutation', on: 2 }])
  })

  it('set forward, costs one new connection, and each press goes once', async () => {
    clock(60)
    client.action(action, {}).catch(() => {})
    client.mutation(mutation, {}).catch(() => {})
    await awake(120)
    expect(sockets).toHaveLength(2)
    expect(calls().map(({ type }) => type)).toEqual(['Action', 'Mutation'])
  })
})

it('counts a new connection as heard from when it opens', async () => {
  sockets[0]!.dead = true
  clock(12)
  client.mutation(mutation, {}).catch(() => {})
  await vi.advanceTimersByTimeAsync(200)
  client.action(action, {}).catch(() => {})
  expect(sockets).toHaveLength(2)
  expect(calls()).toHaveLength(2)
})

describe('a tip under way on a page that is put away and comes back', () => {
  const TIPS = [
    ['tabs:prepareTip', { requestId: 'one' }],
    ['tabs:submitTip', { prepareId: 'one' }],
  ] as const
  const call = (path: string, args: Record<string, unknown>) =>
    client.mutation(makeFunctionReference<'mutation'>(path), args)
  const tip = (path: TipCall, args: Record<string, unknown>) =>
    sentOnce(path, 'one', undefined, () => call(path, args))
  const connection = () => client.connectionState()
  /** The browser ends the connection of a page it keeps. */
  const putAway = () => {
    pageLoad.renew(true)
    sockets.at(-1)!.closed(1006)
  }
  const back = async () => {
    pageLoad.renew()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sockets).toHaveLength(2)
  }

  it.each(TIPS)(
    '%s is not sent again: it ends on the device',
    async (path, args) => {
      const asked = tip(path, args)
      const ended = expect(asked).rejects.toMatchObject({ data: NOT_THIS_LOAD })
      expect(calls()).toMatchObject([{ udfPath: path, on: 1 }])
      putAway()
      await back()
      await ended
      expect(calls()).toHaveLength(1)
      // Nothing of it is left in the client: no resend, no "Leave page?".
      expect(connection().hasInflightRequests).toBe(false)
      await awake(120)
      expect(calls()).toHaveLength(1)
      expect(sockets).toHaveLength(2)
    }
  )

  it.each(TIPS)(
    '%s made with no connection never leaves the page',
    async (path, args) => {
      sockets[0]!.closed(1006)
      const asked = tip(path, args)
      const ended = expect(asked).rejects.toMatchObject({ data: NOT_THIS_LOAD })
      pageLoad.renew(true)
      await back()
      await ended
      expect(calls()).toEqual([])
    }
  )

  it('every other write under way is sent again, once, and gets its answer', async () => {
    const draft = call('write:saveDraft', { title: 'one' })
    tip('tabs:submitTip', { prepareId: 'one' }).catch(() => {})
    const line = call('highlights:keep', { text: 'one' })
    // Another tip's call in the same words, not one of the payments code.
    const other = call('tabs:submitTip', { prepareId: 'two' })
    other.catch(() => {})
    line.catch(() => {})
    draft.catch(() => {})
    heard = []
    putAway()
    await back()
    expect(calls().map(({ udfPath }) => udfPath)).toEqual([
      'write:saveDraft',
      'highlights:keep',
      'tabs:submitTip',
    ])
    expect(connection().inflightMutations).toBe(3)
  })

  it.each(TIPS)(
    '%s is sent again on a page that only lost its connection',
    async (path, args) => {
      tip(path, args).catch(() => {})
      sockets[0]!.closed(1006)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(calls()).toMatchObject([
        { udfPath: path, on: 1 },
        { udfPath: path, on: 2 },
      ])
    }
  )

  it.each(TIPS)(
    '%s goes out for a new press of the same tip',
    async (path, args) => {
      tip(path, args).catch(() => {})
      heard = []
      putAway()
      pageLoad.renew()
      tip(path, args).catch(() => {})
      await vi.advanceTimersByTimeAsync(5_000)
      expect(calls().length).toBeGreaterThan(0)
      expect(connection().inflightMutations).toBeGreaterThan(0)
    }
  )

  it('takes the answer of a connection that lived on', async () => {
    const asked = tip('tabs:submitTip', { prepareId: 'one' })
    pageLoad.renew(true)
    pageLoad.renew()
    const { requestId } = calls().at(-1)!
    sockets[0]!.say({
      type: 'MutationResponse',
      requestId,
      success: false,
      result: 'refused',
      errorData: { code: 'TAB_PREPARE_EXPIRED' },
      logLines: [],
    })
    await expect(asked).rejects.toMatchObject({
      data: { code: 'TAB_PREPARE_EXPIRED' },
    })
    expect(calls()).toHaveLength(1)
  })
})
