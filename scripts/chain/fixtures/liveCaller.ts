import type { convexTest } from 'convex-test'
import type { Id } from '../../../convex/_generated/dataModel'
import { pageOf } from './pageCaller'

type Backend = ReturnType<typeof convexTest>

// A real, distinct SDK session row per synthetic person and backend.
const callers = new WeakMap<
  Backend,
  Map<string, ReturnType<Backend['withIdentity']>>
>()
export async function signedInFixture(t: Backend, userId: Id<'users'>) {
  let known = callers.get(t)
  if (!known) {
    known = new Map()
    callers.set(t, known)
  }
  const existing = known.get(userId)
  if (existing) return existing
  const sessionId = await t.run((c) =>
    c.db.insert('authSessions', {
      userId,
      expirationTime: Date.now() + 30 * 86400000,
    })
  )
  const client = pageOf(t, `${userId}|${sessionId}`)
  known.set(userId, client)
  return client
}
export function fixtureCaller(t: Backend, userId: Id<'users'>) {
  const client = callers.get(t)?.get(userId)
  if (!client) throw new Error('Create the synthetic session first')
  return client
}

// Synchronous test helpers often return a client before its first read.
// Seed one real session lazily, including for two simultaneous first calls.
// Never replace a row after it has expired or been retired by a test.
const pending = new WeakMap<
  Backend,
  Map<string, ReturnType<typeof signedInFixture>>
>()
export function testReader<T extends Backend>(
  t: T,
  userId: Id<'users'>
): ReturnType<T['withIdentity']> {
  let sessions = pending.get(t)
  if (!sessions) {
    sessions = new Map()
    pending.set(t, sessions)
  }
  const get = () => {
    let client = sessions.get(userId)
    if (!client) {
      client = signedInFixture(t, userId)
      sessions.set(userId, client)
    }
    return client
  }
  // Keep the fixture's schema-specific method signatures.
  return new Proxy(t, {
    get(target, key) {
      if (
        key !== 'query' &&
        key !== 'mutation' &&
        key !== 'action' &&
        key !== 'run' &&
        key !== 'fetch'
      )
        return Reflect.get(target, key)
      return async (...args: unknown[]) => {
        const client = await get()
        return Reflect.apply(client[key], client, args)
      }
    },
  }) as ReturnType<T['withIdentity']>
}
