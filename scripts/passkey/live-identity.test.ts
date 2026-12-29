/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { expect, it, vi } from 'vitest'
import * as images from '../../convex/lib/imageUpload'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { liveIdentity } from '../../convex/lib/liveSession'
import type { QueryCtx, ActionCtx } from '../../convex/_generated/server'

const modules = import.meta.glob('../../convex/**/*.ts')
/** A whole picture: an upload with none in it is refused. */
const ONE_POINT_GIF = Uint8Array.from(
  atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
  (char) => char.charCodeAt(0)
)

async function fixture() {
  const t = convexTest(schema, modules)
  const data = await t.run(async (ctx) => {
    const now = Date.now()
    const add = (username: string) =>
      ctx.db.insert('users', {
        username,
        usernameLower: username,
        createdAt: now,
        updatedAt: now,
      })
    const userId = await add('reader')
    const other = await add('other')
    const expirationTime = now + 60000
    const sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: 'local',
      publicKey: 'fixture',
      publicKeyRaw: 'fixture',
      userHandle: 'reader',
      rpId: 'localhost',
      counter: 0,
      backupEligible: false,
      backedUp: false,
      aaguid: 'fixture',
      account: null,
      createdAt: now,
      lastUsedAt: now,
    })
    return {
      userId,
      other,
      sessionId,
      binding: {
        userId,
        sessionId,
        parentId,
        credentialId: 'local',
        generation: 0,
        verifiedAt: now,
        expiresAt: expirationTime,
      },
    }
  })
  const caller = t.withIdentity({ subject: data.userId + '|' + data.sessionId })
  return { t, caller, ...data }
}

it('does no database work for a guest', async () => {
  const ctx = {
    auth: { getUserIdentity: async () => null },
    db: {},
  } as unknown as QueryCtx
  expect(await liveIdentity(ctx)).toBeNull()
})

it('resolves password and bound identities through the same internal query for actions', async () => {
  const { caller, t, binding, userId, sessionId } = await fixture()
  const ctx = { runQuery: caller.query.bind(caller) } as unknown as ActionCtx
  expect(await liveIdentity(ctx)).toEqual({ userId, sessionId })
  await t.run((c) => c.db.insert('passkeySessionBindings', binding))
  expect(await liveIdentity(ctx)).toEqual({ userId, sessionId })
  expect((await caller.query(api.users.getCurrentUser, {}))?._id).toBe(userId)
})

it.each([
  'expired',
  'deleted',
  'owner',
  'binding owner',
  'binding expiry',
] as const)(
  'refuses %s while leaving another account usable',
  async (reason) => {
    const { caller, t, binding, other, sessionId } = await fixture()
    const control = await t.run(async (c) => {
      if (reason === 'expired')
        await c.db.patch(sessionId, { expirationTime: Date.now() - 1 })
      if (reason === 'deleted') await c.db.delete(sessionId)
      if (reason === 'owner') await c.db.patch(sessionId, { userId: other })
      if (reason.startsWith('binding'))
        await c.db.insert('passkeySessionBindings', {
          ...binding,
          ...(reason === 'binding owner'
            ? { userId: other }
            : { expiresAt: binding.expiresAt + 1 }),
        })
      return c.db.insert('authSessions', {
        userId: other,
        expirationTime: binding.expiresAt,
      })
    })
    await expect(caller.query(internal.auth.liveCaller, {})).rejects.toThrow(
      reason.startsWith('binding')
        ? 'SIGN_IN_AGAIN'
        : reason === 'deleted'
          ? 'SESSION_RETIRED'
          : reason === 'expired'
            ? 'SESSION_EXPIRED'
            : 'NOT_SIGNED_IN'
    )
    expect(
      await t
        .withIdentity({ subject: other + '|' + control })
        .query(internal.auth.liveCaller, {})
    ).toEqual({ userId: other, sessionId: control })
  }
)

it('keeps a natural-expiry read until token expiry but refuses a mutation and action', async () => {
  const { t, caller, userId, sessionId } = await fixture()
  await t.run((c) => c.db.patch(sessionId, { expirationTime: Date.now() - 1 }))
  expect((await caller.query(api.users.getCurrentUser, {}))?._id).toBe(userId)
  await expect(caller.query(internal.auth.liveCaller, {})).rejects.toThrow(
    'SESSION_EXPIRED'
  )
  await expect(
    caller.mutation(internal.uploadTickets.create, {
      userId,
      sessionId,
      tokenHash: 'fixture',
    })
  ).rejects.toThrow('SESSION_EXPIRED')
  expect(await t.run((c) => c.db.query('uploadTickets').collect())).toEqual([])
})

it.each(['before', 'after'])(
  'checks upload authority when sign-out happens %s consumption',
  async (order) => {
    const { t, caller, userId, sessionId } = await fixture()
    const tokenHash = 'fixture'
    await caller.mutation(internal.uploadTickets.create, {
      userId,
      sessionId,
      tokenHash,
    })
    const consume = () =>
      t.mutation(internal.uploadTickets.consume, { tokenHash })
    if (order === 'after')
      expect(await consume()).toEqual({ userId, sessionId })
    await t.run((c) => c.db.delete(sessionId))
    if (order === 'before')
      await expect(consume()).rejects.toThrow('SESSION_RETIRED')
    else {
      const storageId = await t.run((c) =>
        c.storage.store(new Blob(['local'], { type: 'image/png' }))
      )
      await expect(
        t.mutation(internal.uploadTickets.recordOwner, {
          storageId,
          userId,
          sessionId,
          fileType: 'image/png',
        })
      ).rejects.toThrow('SESSION_RETIRED')
    }
    expect(await t.run((c) => c.db.query('uploadOwners').collect())).toEqual([])
  }
)

it('retirement is distinct from an empty balance, receipt, activity, earnings or withdrawal', async () => {
  const { t, caller, sessionId } = await fixture()
  await t.run((ctx) => ctx.db.delete(sessionId))
  const paginationOpts = { numItems: 5, cursor: null }
  const reads = [
    () => caller.query(api.tabs.getMyTab, {}),
    () => caller.query(api.passkeys.myPasskey, {}),
    () => caller.query(api.thanks.forReceipts, { receiptIds: [] }),
    () => caller.query(api.supporters.mine, { requestId: 'fixture' }),
    () => caller.query(api.walletLink.getMyWalletLink, {}),
    () => caller.query(api.balance.session, {}),
    () => caller.query(api.balance.acceptedRequests, { requestIds: [] }),
    () => caller.query(api.balance.depositReceipt, { txHash: 'a'.repeat(64) }),
    () => caller.query(api.earnings.mine, {}),
    () => caller.query(api.activity.mine, { role: 'reader', paginationOpts }),
    () => caller.query(api.activity.mineDirect, { paginationOpts }),
    () => caller.query(api.tabWithdraw.status, {}),
  ]
  for (const read of reads)
    await expect(read()).rejects.toThrow('SESSION_RETIRED')
})

it.each([
  ['SESSION_RETIRED', 'consume'],
  ['SESSION_EXPIRED', 'consume'],
  ['SESSION_RETIRED', 'recordOwner'],
  ['SESSION_EXPIRED', 'recordOwner'],
])('upload POST returns a readable 401 for %s at %s', async (code, phase) => {
  const { t, caller, userId, sessionId } = await fixture()
  const token = 'a'.repeat(64)
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token)
  )
  const tokenHash = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
  await caller.mutation(internal.uploadTickets.create, {
    userId,
    sessionId,
    tokenHash,
  })
  const end = () =>
    t.run(async (ctx) => {
      if (code === 'SESSION_RETIRED') await ctx.db.delete(sessionId)
      else await ctx.db.patch(sessionId, { expirationTime: Date.now() - 1 })
    })
  const read = images.readImage
  const spy = vi.spyOn(images, 'readImage')
  try {
    if (phase === 'consume') await end()
    else
      spy.mockImplementationOnce(async (request) => {
        const image = await read(request)
        await end()
        return image
      })
    const response = await t.fetch('/image-upload', {
      method: 'POST',
      headers: { 'X-Upload-Token': token, 'Content-Type': 'image/gif' },
      body: ONE_POINT_GIF,
    })
    expect(spy).toHaveBeenCalledTimes(phase === 'consume' ? 0 : 1)
    expect(response.status).toBe(401)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ code })
    await t.run(async (ctx) => {
      expect(await ctx.db.query('uploadOwners').first()).toBeNull()
      expect(await ctx.db.system.query('_storage').first()).toBeNull()
    })
  } finally {
    spy.mockRestore()
  }
})
