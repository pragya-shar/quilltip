/// <reference types="vite/client" />
/**
 * Inside the link check before sign-up (convex/handles.ts
 * checkHandleSignedOut): the caller is counted before anything is read, and
 * the owner lookup is the one that reads every index, the same for a taken,
 * a free and a reserved name.
 */
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const steps = vi.hoisted(() => [] as string[])
vi.mock('../../convex/lib/fixedWindowLimit', async (original) => {
  const real =
    await original<typeof import('../../convex/lib/fixedWindowLimit')>()
  return {
    ...real,
    consumeFixedWindow: (
      ...args: Parameters<typeof real.consumeFixedWindow>
    ) => {
      if (String(args[1]).startsWith('handle-check:')) steps.push('count')
      if (args[1] === 'handle-check-all') steps.push('count-all')
      return real.consumeFixedWindow(...args)
    },
  }
})
vi.mock('../../convex/lib/handleOwner', async (original) => {
  const real = await original<typeof import('../../convex/lib/handleOwner')>()
  return {
    ...real,
    findHandleOwner: (...args: Parameters<typeof real.findHandleOwner>) => {
      steps.push('lookup:first-match')
      return real.findHandleOwner(...args)
    },
    findHandleOwnerEveryIndex: (
      ...args: Parameters<typeof real.findHandleOwnerEveryIndex>
    ) => {
      steps.push('lookup:every-index')
      return real.findHandleOwnerEveryIndex(...args)
    },
  }
})

import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { callerKey, signGate } from '../../convex/lib/passkey/callerGate'

const modules = import.meta.glob('../../convex/**/*.ts')
const SECRET = 'test-gate-secret-0123456789abcdef'
const KEYS = ['SITE_URL', 'PASSKEY_GATE_SECRET']
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  process.env.SITE_URL = 'https://app.example.test'
  process.env.PASSKEY_GATE_SECRET = SECRET
  steps.length = 0
})
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

describe('the order inside the check', () => {
  it.each([
    ['taken', 'jess'],
    ['free', 'Mara_writes'],
    ['reserved', 'admin'],
  ])(
    'a %s name: counted first, then the every-index lookup, once',
    async (_kind, handle) => {
      const t = convexTest(schema, modules)
      await t.run(async (ctx) => {
        await ctx.db.insert('users', {
          email: 'jess@example.test',
          username: 'Jess',
          usernameLower: 'jess',
          createdAt: 1,
          updatedAt: 1,
        })
      })
      steps.length = 0
      const gate = await signGate(
        SECRET,
        await callerKey(SECRET, '203.0.113.7'),
        Date.now(),
        'handle-check'
      )
      await t.mutation(api.handles.checkHandleSignedOut, { handle, gate })
      expect(steps).toEqual(['count', 'count-all', 'lookup:every-index'])
    }
  )

  it('a caller past the limit is refused before any lookup', async () => {
    const t = convexTest(schema, modules)
    const key = await callerKey(SECRET, '203.0.113.7')
    await t.run(async (ctx) => {
      await ctx.db.insert('rateLimits', {
        key: `handle-check:${key}`,
        windowStart: Date.now(),
        count: 1_000_000,
      })
    })
    steps.length = 0
    const gate = await signGate(SECRET, key, Date.now(), 'handle-check')
    await expect(
      t.mutation(api.handles.checkHandleSignedOut, { handle: 'jess', gate })
    ).rejects.toThrow()
    expect(steps).toEqual(['count'])
  })
})
