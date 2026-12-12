/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { StrKey } from '@stellar/stellar-sdk'
import { expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { prepareOpen, prepareRegisterKey } from '../../convex/tabs'
import { reserve } from '../../convex/sponsorStore'
import {
  PASSPHRASE,
  SESSION_PUBLIC,
  VALID_UNTIL,
  XLM,
  as,
  errorCode,
  modules,
  seed,
  withTabEnv,
} from './tab-kit'

withTabEnv()

const key = {
  publicKey: SESSION_PUBLIC,
  validUntil: VALID_UNTIL,
  spendLimit: XLM.toString(),
}

it('wallet, sponsor and practice require a boolean protection declaration', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t, { open: false })
  const reader = as(t, s.readerId)
  for (const bad of [{}, { extractable: 'false' }, { extractable: null }]) {
    const invalid = { ...key, ...bad }
    const flags = { devicePublicKey: SESSION_PUBLIC, ...bad }
    const results = [
      () =>
        reader.mutation(api.tabs.prepareOpen, {
          amount: XLM.toString(),
          ...invalid,
        } as never),
      () => reader.mutation(api.tabs.prepareRegisterKey, invalid as never),
      () =>
        reader.action(api.sponsor.prepare, {
          call: 'open_session',
          amount: XLM.toString(),
          key: invalid,
          keyId: null,
        } as never),
      () =>
        reader.action(api.sponsor.prepare, {
          call: 'register_key',
          amount: '0',
          key: invalid,
          keyId: null,
        } as never),
      () => reader.action(api.practice.grantFirst, flags as never),
      () => reader.action(api.practice.grantKey, flags as never),
      () =>
        t.mutation(internal.sponsorStore.reserve, {
          ...sponsorArgs(s.readerId),
          key: invalid,
        } as never),
    ]
    for (const call of results) {
      await expect(call()).rejects.toThrow(/validator|missing required field/i)
    }
    // Daily grants can omit both fields to raise an existing key. A supplied
    // key still requires an explicit false declaration in the handler.
    const daily = reader.action(api.practice.grantDaily, flags as never)
    if ('extractable' in bad) {
      await expect(daily).rejects.toThrow(/validator/i)
    } else {
      expect(await errorCode(daily)).toBe('TAB_KEY_UNPROTECTED')
    }
  }
})

it('public sponsored open, sponsored registration and all practice prepares refuse extractable declarations', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t, { open: false })
  const reader = as(t, s.readerId)
  const extractable = { ...key, extractable: true }
  const device = { devicePublicKey: SESSION_PUBLIC, extractable: true }
  const calls = [
    () =>
      reader.action(api.sponsor.prepare, {
        call: 'open_session',
        amount: XLM.toString(),
        key: extractable,
        keyId: null,
      }),
    () =>
      reader.action(api.sponsor.prepare, {
        call: 'register_key',
        amount: '0',
        key: extractable,
        keyId: null,
      }),
    () => reader.action(api.practice.grantFirst, device),
    () => reader.action(api.practice.grantDaily, device),
    () => reader.action(api.practice.grantKey, device),
  ]
  for (const call of calls)
    expect(await errorCode(call())).toBe('TAB_KEY_UNPROTECTED')
})

function sponsorArgs(userId: Awaited<ReturnType<typeof seed>>['readerId']) {
  return {
    userId,
    call: 'register_key' as const,
    amount: '0',
    key: { ...key, extractable: true },
    keyId: null,
    passphrase: PASSPHRASE,
    dailyBudgetStroops: '20000000000',
    now: Date.now(),
  }
}

function watchedWrites(ctx: MutationCtx) {
  return [
    vi.spyOn(ctx.db, 'insert'),
    vi.spyOn(ctx.db, 'patch'),
    vi.spyOn(ctx.db, 'replace'),
  ]
}

function handler<Args>(fn: unknown) {
  return (fn as { _handler(ctx: MutationCtx, args: Args): Promise<unknown> })
    ._handler
}

it('wallet prepares refuse before attempting an account write even if rollback could hide it', async () => {
  for (const fn of [prepareOpen, prepareRegisterKey]) {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    const args = { amount: XLM.toString(), ...key, extractable: true }
    await as(t, s.readerId).run(async (ctx) => {
      const writes = watchedWrites(ctx)
      expect(await errorCode(handler<typeof args>(fn)(ctx, args))).toBe(
        'TAB_KEY_UNPROTECTED'
      )
      for (const write of writes) expect(write).not.toHaveBeenCalled()
    })
  }
})

it('the sponsor store refuses before attempting a rate-limit or request write', async () => {
  const t = convexTest(schema, modules)
  const s = await seed(t, { open: false })
  await t.run(async (ctx) => {
    await ctx.db.patch(s.readerId, {
      stellarAddress: StrKey.encodeContract(Buffer.alloc(32, 7)),
      stellarAddressVerifiedAt: Date.now(),
      stellarAddressVerifiedNetwork: PASSPHRASE,
    })
    const args = sponsorArgs(s.readerId)
    const writes = watchedWrites(ctx)
    expect(await errorCode(handler<typeof args>(reserve)(ctx, args))).toBe(
      'TAB_KEY_UNPROTECTED'
    )
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })
})
