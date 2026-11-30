/// <reference types="vite/client" />
// An account whose name was stored when sign-up allowed 80 characters
// (#953): it signs in, and saves its bio, its photo and its handle, while its
// name stays as stored. In memory (convex-test); nothing reaches a
// deployment.
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { PROFILE_NAME_MAX_LENGTH } from '../../lib/profile/profileRules'

const modules = import.meta.glob('../../convex/**/*.ts')
const OWN = 'https://own-deployment-123.convex.cloud'
const EMAIL = 'earlier-reader@example.test'
const PASSWORD = 'RightPassword1'
const LONG_NAME = 'An earlier name '.repeat(5).trim()

beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { extractable: true })
  process.env.JWT_PRIVATE_KEY = (await exportPKCS8(keys.privateKey))
    .trimEnd()
    .replace(/\n/g, ' ')
  process.env.JWKS = JSON.stringify({
    keys: [{ use: 'sig', ...(await exportJWK(keys.publicKey)) }],
  })
  process.env.CONVEX_SITE_URL = 'https://backend.example.test'
  process.env.SITE_URL = 'https://app.example.test'
})
beforeEach(() => vi.stubEnv('CONVEX_CLOUD_URL', OWN))
afterEach(() => vi.unstubAllEnvs())

/** The `sub` claim of a session token: "<userId>|<sessionId>". */
function subjectOf(token: string): string {
  const payload = token.split('.')[1] ?? ''
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
  return String((JSON.parse(json) as { sub: string }).sub)
}

async function signIn(t: ReturnType<typeof convexTest>, flow: string) {
  const result = await t.action(api.auth.signIn, {
    provider: 'password',
    params: { email: EMAIL, password: PASSWORD, flow, name: 'Reader' },
  })
  return subjectOf(result.tokens!.token)
}

test('an account with a name of 51 to 80 signs in and saves its other fields', async () => {
  expect(LONG_NAME.length).toBeGreaterThan(PROFILE_NAME_MAX_LENGTH)
  expect(LONG_NAME.length).toBeLessThanOrEqual(80)
  const t = convexTest(schema, modules)

  // An account made before the single limit: its stored name is long.
  const created = await signIn(t, 'signUp')
  const userId = created.split('|')[0] as Id<'users'>
  await t.run((ctx) => ctx.db.patch(userId, { name: LONG_NAME }))

  // It signs in as before.
  const subject = await signIn(t, 'signIn')
  expect(subject.split('|')[0]).toBe(userId)
  const reader = t.withIdentity({ subject })

  // The bio, as the settings form now sends it: without the name.
  await reader.mutation(api.users.updateProfile, { bio: 'I read slowly.' })
  // The photo, saved by address and by upload.
  const photo = `${OWN}/api/storage/earlier-photo`
  await reader.mutation(api.users.updateProfile, { avatar: photo })
  const storageId = await t.run(async (ctx) => {
    const stored = await ctx.storage.store(
      new Blob(['x'], { type: 'image/png' })
    )
    await ctx.db.insert('uploadOwners', {
      storageId: stored,
      fileType: 'image/png',
      userId,
    })
    return stored
  })
  const upload = await reader.mutation(api.uploads.updateUserAvatar, {
    storageId,
    fileName: 'photo.png',
  })
  // The handle.
  await reader.mutation(api.handles.changeHandle, { handle: 'earlier_reader' })

  const row = await t.run((ctx) => ctx.db.get(userId))
  expect(row).toMatchObject({
    name: LONG_NAME,
    bio: 'I read slowly.',
    avatar: upload.avatarUrl,
    username: 'earlier_reader',
  })
})

test('sending the long name again is still refused, so the form must leave it out', async () => {
  const t = convexTest(schema, modules)
  const created = await signIn(t, 'signUp')
  const userId = created.split('|')[0] as Id<'users'>
  await t.run((ctx) => ctx.db.patch(userId, { name: LONG_NAME }))
  const reader = t.withIdentity({ subject: created })
  const error = await reader
    .mutation(api.users.updateProfile, { name: LONG_NAME, bio: 'New' })
    .then(
      () => null,
      (e: unknown) => e
    )
  expect(error).toBeInstanceOf(ConvexError)
  expect((error as ConvexError<string>).data).toBe(
    'Display name can be up to 50 characters.'
  )
  expect((await t.run((ctx) => ctx.db.get(userId)))?.bio).toBeUndefined()
})
