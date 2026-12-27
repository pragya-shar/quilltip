/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { AVATAR_SOURCE_REFUSAL } from '../../lib/security/imageSourceRefusal'

const modules = import.meta.glob('../../convex/**/*.ts')

const OWN = 'https://own-deployment-123.convex.cloud'
const own = `${OWN}/api/storage/5c1e2f0a-photo`
const unsplash = 'https://images.unsplash.com/photo-1?w=200'
const otherConvex = 'https://someone-else-456.convex.cloud/api/storage/photo'

// Uploaded photos are on CONVEX_CLOUD_URL, as on a real deployment.
beforeEach(() => vi.stubEnv('CONVEX_CLOUD_URL', OWN))
afterEach(() => vi.unstubAllEnvs())

async function setup(avatar?: string) {
  const t = convexTest(schema, modules)
  const id = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'photo-writer',
      name: 'Photo Writer',
      ...(avatar ? { avatar } : {}),
      createdAt: 1,
      updatedAt: 1,
    })
  )
  return { t, id, writer: testReader(t, id) }
}

test('updateProfile takes no photo: every address is refused and the old photo stays (#633)', async () => {
  const { t, id, writer } = await setup(own)
  for (const src of [
    own,
    otherConvex,
    `${OWN}/api/query`,
    'https://tracker.example/pixel.png',
    // A listed host is not an upload: photos are uploaded, never pasted.
    unsplash,
    'https://arweave.net/bNbA3TEQVL60xlgCcqdz4ZPHFZ711cZ3hmkpGttDt_U',
    '',
  ]) {
    await expect(
      writer.mutation(api.users.updateProfile, { avatar: src } as never),
      src
    ).rejects.toThrow(/extra field|validator/i)
  }
  expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBe(own)
})

test('the refusal names no address and says photos are uploaded (#633)', () => {
  expect(AVATAR_SOURCE_REFUSAL).toBe('Profile photos must be uploaded.')
})

test('clearing a photo works, and a name change keeps the stored photo (#633)', async () => {
  const { t, id, writer } = await setup(own)
  await writer.mutation(api.users.clearAvatar, {})
  expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBeUndefined()
  // A name change alone is not checked against a stored photo, which stays.
  await t.run((ctx) => ctx.db.patch(id, { avatar: otherConvex }))
  await writer.mutation(api.users.updateProfile, { name: 'Photo Writer Two' })
  const after = await t.run((ctx) => ctx.db.get(id))
  expect([after?.name, after?.avatar]).toEqual([
    'Photo Writer Two',
    otherConvex,
  ])
})

test('countImageHosts counts a photo on a listed stock host as refused, and an upload as allowed (#633)', async () => {
  const t = convexTest(schema, modules)
  for (const [n, avatar] of [
    own,
    'https://images.unsplash.com/photo-1',
  ].entries())
    await t.run((ctx) =>
      ctx.db.insert('users', {
        email: `stock-${n}@example.test`,
        username: `stock-${n}`,
        name: `Stock Person ${n}`,
        avatar,
        createdAt: 1,
        updatedAt: 1,
      })
    )
  const report = await t.action(internal.articleImageHosts.countImageHosts, {})
  expect(report.avatars).toEqual([
    { host: 'own-deployment-123.convex.cloud', allowed: 1, refused: 0 },
    { host: 'images.unsplash.com', allowed: 0, refused: 1 },
  ])
})

test('countImageHosts counts profile photo hosts, allowed only in own storage, with nothing else (#633)', async () => {
  const t = convexTest(schema, modules)
  const avatars = [
    own,
    own,
    unsplash,
    otherConvex,
    'http://images.unsplash.com/x',
    undefined,
  ]
  for (const [n, avatar] of avatars.entries()) {
    await t.run((ctx) =>
      ctx.db.insert('users', {
        email: `photo-${n}@example.test`,
        username: `photo-${n}`,
        name: `Photo Person ${n}`,
        ...(avatar ? { avatar } : {}),
        createdAt: 1,
        updatedAt: 1,
      })
    )
  }
  const report = await t.action(internal.articleImageHosts.countImageHosts, {})
  expect(report.avatars).toEqual([
    { host: 'own-deployment-123.convex.cloud', allowed: 2, refused: 0 },
    // A listed stock host shows initials, so it counts as refused.
    { host: 'images.unsplash.com', allowed: 0, refused: 2 },
    { host: 'someone-else-456.convex.cloud', allowed: 0, refused: 1 },
  ])
  const text = JSON.stringify(report)
  for (const leak of [
    'Photo Person',
    'photo-',
    '@example.test',
    '/api/storage/',
  ]) {
    expect(text).not.toContain(leak)
  }
})
