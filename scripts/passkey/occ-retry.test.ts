/// <reference types="vite/client" />
/**
 * Optimistic concurrency (write conflict) retry helper and retryable
 * registration challenge flow (`lib/passkey/occRetry.ts`, `convex/passkeys.ts`).
 */
import { convexTest } from 'convex-test'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  authorizePasskey,
  LATE_COMMIT_MARGIN_MS,
  PASSKEY_PROVIDER,
} from '../../convex/passkeys'
import {
  isWriteConflict,
  retryOnWriteConflict,
} from '../../lib/passkey/occRetry'
import { createCredential } from './authenticator'

const modules = import.meta.glob('../../convex/**/*.ts')
const ORIGIN = 'http://localhost:4510'
const RP = 'localhost'
const OCC_ERROR =
  'Documents read from or written to the "rateLimits" table changed while this mutation was being run and on every subsequent retry. Another call to this mutation changed the document with ID "sd729kwdkj9zhjzzacmaxspxvn8mzws6".'

const ENV: Record<string, string> = {
  SITE_URL: ORIGIN,
  PASSKEY_RP_ID: RP,
  PASSKEY_ORIGINS: ORIGIN,
  PASSKEY_REGISTRATION: 'open',
  SPONSOR_PUBLIC_KEY:
    'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
  STELLAR_NETWORK: 'TESTNET',
  NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  JWT_PRIVATE_KEY: 'test-only-unused-for-register',
}

let savedEnv: Record<string, string | undefined> = {}
beforeEach(() => {
  savedEnv = Object.fromEntries(
    Object.keys(ENV).map((k) => [k, process.env[k]])
  )
  Object.assign(process.env, ENV)
})
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  vi.restoreAllMocks()
})

describe('isWriteConflict and retryOnWriteConflict', () => {
  it('recognizes Convex write conflicts and rejects refusals and transport errors', () => {
    expect(isWriteConflict(new Error(OCC_ERROR))).toBe(true)
    expect(isWriteConflict(new Error('optimistic concurrency failure'))).toBe(
      true
    )
    expect(
      isWriteConflict(
        new ConvexError({ code: 'ACCOUNTS_PAUSED', message: OCC_ERROR })
      )
    ).toBe(false)
    expect(
      isWriteConflict(
        Object.assign(new Error(OCC_ERROR), {
          data: { code: 'PASSKEY_BUSY' },
        })
      )
    ).toBe(false)
    expect(isWriteConflict(new Error('network timeout'))).toBe(false)
    expect(isWriteConflict(new Error('fetch failed'))).toBe(false)
  })

  it('retries write conflicts with bounded random pauses and succeeds', async () => {
    const pauses: number[] = []
    let calls = 0
    const res = await retryOnWriteConflict(
      async () => {
        calls += 1
        if (calls <= 2) throw new Error(OCC_ERROR)
        return 'ok'
      },
      {
        spansMs: [80, 160, 320],
        minPauseMs: 25,
        random: () => 0.5,
        sleep: async (ms) => {
          pauses.push(ms)
        },
      }
    )
    expect(res).toBe('ok')
    expect(calls).toBe(3)
    expect(pauses).toEqual([65, 105])
  })

  it('never retries coded refusals or non-conflict errors', async () => {
    let calls = 0
    await expect(
      retryOnWriteConflict(
        async () => {
          calls += 1
          throw new ConvexError({ code: 'ACCOUNTS_PAUSED', message: 'paused' })
        },
        { sleep: async () => {} }
      )
    ).rejects.toThrow()
    expect(calls).toBe(1)

    calls = 0
    await expect(
      retryOnWriteConflict(
        async () => {
          calls += 1
          throw new Error('socket hang up')
        },
        { sleep: async () => {} }
      )
    ).rejects.toThrow('socket hang up')
    expect(calls).toBe(1)
  })
})

describe('authorizePasskey write-conflict retry and retryable challenge reuse', () => {
  async function startReg(t: ReturnType<typeof convexTest>) {
    const begun = await t.mutation(api.passkeys.beginRegistration, {
      origin: ORIGIN,
    })
    const made = await createCredential({
      challenge: begun.options.challenge,
      origin: ORIGIN,
      rpId: RP,
      userHandle: begun.options.user.id,
    })
    return { begun, ...made }
  }

  function fakeActionCtx(
    t: ReturnType<typeof convexTest>,
    interceptCreate?: (
      callIndex: number,
      runReal: () => Promise<unknown>
    ) => Promise<unknown>
  ) {
    let createCalls = 0
    const callQuery = t.query.bind(t) as (
      fn: unknown,
      args: unknown
    ) => Promise<unknown>
    const callMutation = t.mutation.bind(t) as (
      fn: unknown,
      args: unknown
    ) => Promise<unknown>
    return {
      get createCalls() {
        return createCalls
      },
      runQuery: (fn: unknown, args: unknown) => callQuery(fn, args),
      runMutation: (fn: unknown, args: unknown) => {
        const runReal = () => callMutation(fn, args)
        if (
          getFunctionName(fn as never) === 'passkeys:createAccount' &&
          interceptCreate
        ) {
          createCalls += 1
          return interceptCreate(createCalls, runReal)
        }
        return runReal()
      },
    }
  }

  function getChallenge(
    t: ReturnType<typeof convexTest>,
    id: Id<'passkeyChallenges'>
  ) {
    return t.run((db) => db.db.get(id))
  }

  it('retries createAccount on write conflict and counts the account exactly once', async () => {
    const t = convexTest(schema, modules)
    const r = await startReg(t)
    const ctx = fakeActionCtx(t, async (call, runReal) => {
      if (call <= 2) throw new Error(OCC_ERROR)
      return runReal()
    })

    const bound = await authorizePasskey(
      {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
        address: r.begun.account.contractId,
      },
      ctx as never
    )
    expect(bound.userId).toBeTruthy()
    expect(ctx.createCalls).toBe(3)

    const counts = await t.run(async (db) => {
      const hour = await db.db
        .query('rateLimits')
        .withIndex('by_key', (q) => q.eq('key', 'passkey-accounts:hour'))
        .unique()
      const day = await db.db
        .query('rateLimits')
        .withIndex('by_key', (q) => q.eq('key', 'passkey-accounts:day'))
        .unique()
      const users = await db.db.query('users').collect()
      const creds = await db.db.query('passkeyCredentials').collect()
      const ch = await db.db.get(r.begun.challengeId as Id<'passkeyChallenges'>)
      return {
        hour: hour?.count,
        day: day?.count,
        users: users.length,
        creds: creds.length,
        outcome: ch?.outcome,
      }
    })
    expect(counts).toEqual({
      hour: 1,
      day: 1,
      users: 1,
      creds: 1,
      outcome: 'account',
    })
  })

  it('marks challenge retryable when createAccount fails transiently so the next press reuses the same passkey once', async () => {
    const t = convexTest(schema, modules)
    const r = await startReg(t)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // First attempt: createAccount fails transiently (non-PasskeyCode) -> PASSKEY_FAILED.
    const failCtx = fakeActionCtx(t, async () => {
      throw new Error('transient db error')
    })
    const err = await authorizePasskey(
      {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
        address: r.begun.account.contractId,
      },
      failCtx as never
    ).catch((e: unknown) => e)
    expect((err as ConvexError<{ code: string }>).data.code).toBe(
      'PASSKEY_FAILED'
    )

    // Nothing was written (no user, no credential, no account count) and challenge is retryable.
    const mid = await t.run(async (db) => ({
      users: (await db.db.query('users').collect()).length,
      creds: (await db.db.query('passkeyCredentials').collect()).length,
      outcome: (await db.db.get(r.begun.challengeId as Id<'passkeyChallenges'>))
        ?.outcome,
    }))
    expect(mid).toEqual({ users: 0, creds: 0, outcome: 'retryable' })

    // lostPasskeyOutcome waits while the retryable challenge can still succeed.
    const midOutcome = await t.mutation(api.passkeys.lostPasskeyOutcome, {
      challengeId: r.begun.challengeId,
      credentialId: r.credential.id,
    })
    expect(midOutcome.outcome).toBe('wait')

    // Second press with the EXACT SAME challengeId and response succeeds.
    const okCtx = fakeActionCtx(t)
    const bound = await authorizePasskey(
      {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
        address: r.begun.account.contractId,
      },
      okCtx as never
    )
    expect(bound.userId).toBeTruthy()
    expect(
      (await getChallenge(t, r.begun.challengeId as Id<'passkeyChallenges'>))
        ?.outcome
    ).toBe('account')

    // Third attempt with the same challenge is refused with CHALLENGE_USED.
    const replay = await authorizePasskey(
      {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
        address: r.begun.account.contractId,
      },
      okCtx as never
    ).catch((e: unknown) => e)
    expect((replay as ConvexError<{ code: string }>).data.code).toBe(
      'CHALLENGE_USED'
    )

    // Exactly one user, one credential, and one account counted.
    const after = await t.run(async (db) => ({
      users: (await db.db.query('users').collect()).length,
      creds: (await db.db.query('passkeyCredentials').collect()).length,
      authAccounts: (
        await db.db
          .query('authAccounts')
          .filter((q) => q.eq(q.field('provider'), PASSKEY_PROVIDER))
          .collect()
      ).length,
      hour: (
        await db.db
          .query('rateLimits')
          .withIndex('by_key', (q) => q.eq('key', 'passkey-accounts:hour'))
          .unique()
      )?.count,
    }))
    expect(after).toEqual({
      users: 1,
      creds: 1,
      authAccounts: 1,
      hour: 1,
    })
  })

  it('expires a retryable challenge cleanly past expiresAt and answers none in lostPasskeyOutcome past margin', async () => {
    const t = convexTest(schema, modules)
    const r = await startReg(t)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failCtx = fakeActionCtx(t, async () => {
      throw new Error('transient db error')
    })
    await expect(
      authorizePasskey(
        {
          flow: 'register',
          challengeId: r.begun.challengeId,
          response: JSON.stringify(r.response),
        },
        failCtx as never
      )
    ).rejects.toThrow()

    // Move expiresAt into the past: retry is refused with CHALLENGE_EXPIRED.
    await t.run((db) =>
      db.db.patch(r.begun.challengeId as Id<'passkeyChallenges'>, {
        expiresAt: Date.now() - LATE_COMMIT_MARGIN_MS - 1_000,
      })
    )
    expect(
      await t.mutation(api.passkeys.lostPasskeyOutcome, {
        challengeId: r.begun.challengeId,
        credentialId: r.credential.id,
      })
    ).toEqual({ outcome: 'none' })
    const expired = await authorizePasskey(
      {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
      },
      fakeActionCtx(t) as never
    ).catch((e: unknown) => e)
    expect((expired as ConvexError<{ code: string }>).data.code).toBe(
      'CHALLENGE_EXPIRED'
    )
  })

  it('never marks a business refusal or invalid attestation retryable', async () => {
    const t = convexTest(schema, modules)
    const r = await startReg(t)
    const refusedCtx = fakeActionCtx(t, async () => {
      throw new ConvexError({
        code: 'ACCOUNTS_PAUSED',
        message: 'New accounts are paused.',
      })
    })
    const err = await authorizePasskey(
      {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
      },
      refusedCtx as never
    ).catch((e: unknown) => e)
    expect((err as ConvexError<{ code: string }>).data.code).toBe(
      'ACCOUNTS_PAUSED'
    )
    expect(
      (await getChallenge(t, r.begun.challengeId as Id<'passkeyChallenges'>))
        ?.outcome
    ).toBe('refused')
    // Retry must be rejected with CHALLENGE_USED.
    const again = await authorizePasskey(
      {
        flow: 'register',
        challengeId: r.begun.challengeId,
        response: JSON.stringify(r.response),
      },
      fakeActionCtx(t) as never
    ).catch((e: unknown) => e)
    expect((again as ConvexError<{ code: string }>).data.code).toBe(
      'CHALLENGE_USED'
    )
  })
})
