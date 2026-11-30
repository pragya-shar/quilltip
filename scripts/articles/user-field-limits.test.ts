/// <reference types="vite/client" />
// The text limits on a user row (#930): the profile photo address in
// updateProfile, the name and email at sign-up, and the read-only count of
// existing rows above a limit. In memory (convex-test); nothing reaches a
// deployment.
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  SIGN_UP_EMAIL_TOO_LONG,
  SIGN_UP_NAME_TOO_LONG,
  signUpFieldRefusal,
} from '../../convex/auth'
import { EMAIL_MAX_LENGTH } from '../../convex/lib/email'
import {
  PROFILE_AVATAR_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
} from '../../lib/profile/profileRules'
import { parseRegisterSignInError } from '../../lib/auth/map-register-error'
import { USER_LIMIT_PAGE_SIZE } from '../../convex/userFieldLimits'

const modules = import.meta.glob('../../convex/**/*.ts')

const OWN = 'https://own-deployment-123.convex.cloud'
const own = `${OWN}/api/storage/5c1e2f0a-photo`
/** An own-storage address of exactly `length` characters. */
const ownOfLength = (length: number) =>
  `${OWN}/api/storage/${'p'.repeat(length - `${OWN}/api/storage/`.length)}`
const TOO_LONG = `Profile photo address can be up to ${PROFILE_AVATAR_MAX_LENGTH} characters.`

beforeEach(() => vi.stubEnv('CONVEX_CLOUD_URL', OWN))
afterEach(() => vi.unstubAllEnvs())

async function setup(avatar?: string) {
  const t = convexTest(schema, modules)
  const id = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'limit_writer',
      name: 'Limit Writer',
      ...(avatar ? { avatar } : {}),
      createdAt: 1,
      updatedAt: 1,
    })
  )
  return { t, id, writer: t.withIdentity({ subject: `${id}|session` }) }
}

async function refusal(promise: Promise<unknown>) {
  return promise.then(
    () => null,
    (e: unknown) => e
  )
}

describe('updateProfile: the profile photo address (#930)', () => {
  test('one character above the limit is refused, and the stored photo stays', async () => {
    const { t, id, writer } = await setup(own)
    for (const avatar of [
      ownOfLength(PROFILE_AVATAR_MAX_LENGTH + 1),
      ownOfLength(1_000_000),
    ]) {
      const error = await refusal(
        writer.mutation(api.users.updateProfile, { avatar })
      )
      expect(error).toBeInstanceOf(ConvexError)
      expect((error as ConvexError<string>).data).toBe(TOO_LONG)
    }
    expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBe(own)
  })

  test('an address of exactly the limit is stored', async () => {
    const { t, id, writer } = await setup()
    const avatar = ownOfLength(PROFILE_AVATAR_MAX_LENGTH)
    expect(avatar).toHaveLength(PROFILE_AVATAR_MAX_LENGTH)
    await writer.mutation(api.users.updateProfile, { avatar })
    expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBe(avatar)
  })

  test('spaces at either end are not stored, and count against no limit', async () => {
    const { t, id, writer } = await setup()
    await writer.mutation(api.users.updateProfile, { avatar: ` \t${own}\n ` })
    expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBe(own)
    const atLimit = ownOfLength(PROFILE_AVATAR_MAX_LENGTH)
    await writer.mutation(api.users.updateProfile, {
      avatar: `   ${atLimit}   `,
    })
    expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBe(atLimit)
    // Only spaces: the photo is removed, with no spaces kept.
    await writer.mutation(api.users.updateProfile, { avatar: '   ' })
    expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBe('')
  })

  test('clearing the photo still works', async () => {
    const { t, id, writer } = await setup(own)
    await writer.mutation(api.users.clearAvatar, {})
    expect((await t.run((ctx) => ctx.db.get(id)))?.avatar).toBeUndefined()
  })

  test('the upload path still sets the photo', async () => {
    const { t, id, writer } = await setup()
    const storageId = await t.run(async (ctx) => {
      const stored = await ctx.storage.store(
        new Blob(['x'], { type: 'image/png' })
      )
      await ctx.db.insert('uploadOwners', {
        storageId: stored,
        fileType: 'image/png',
        userId: id,
      })
      return stored
    })
    const result = await writer.mutation(api.uploads.updateUserAvatar, {
      storageId,
      fileName: 'photo.png',
    })
    const stored = (await t.run((ctx) => ctx.db.get(id)))?.avatar
    expect(stored).toBeTruthy()
    expect(stored).toBe(result.avatarUrl)
    expect(stored!.length).toBeLessThanOrEqual(PROFILE_AVATAR_MAX_LENGTH)
  })
})

describe('sign-up: the name and the email (#930)', () => {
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

  const PASSWORD = 'RightPassword1'
  const at = (length: number) =>
    `${'a'.repeat(length - '@example.test'.length)}@example.test`

  async function signUp(params: Record<string, string>) {
    const t = convexTest(schema, modules)
    let error: string | null = null
    try {
      await t.action(api.auth.signIn, {
        provider: 'password',
        params: { password: PASSWORD, flow: 'signUp', ...params },
      })
    } catch (caught) {
      error =
        caught instanceof ConvexError
          ? String(caught.data)
          : `plain: ${(caught as Error).message}`
    }
    const users = await t.run((ctx) => ctx.db.query('users').collect())
    // Rows in every table of the schema, by table: a refused sign-up must
    // leave all of them empty, the sign-up claim in rateLimits included.
    const written = await t.run(async (ctx) => {
      const counts: Record<string, number> = {}
      for (const table of Object.keys(schema.tables)) {
        const rows = await ctx.db.query(table as 'users').collect()
        if (rows.length > 0) counts[table] = rows.length
      }
      return counts
    })
    return { error, users, written }
  }

  test('the tables a sign-up writes are in the schema the refusal tests read', () => {
    for (const table of [
      'users',
      'authAccounts',
      'authSessions',
      'authRefreshTokens',
      'authVerificationCodes',
      'authVerifiers',
      'authRateLimits',
      'rateLimits',
      'waitlist',
    ])
      expect(Object.keys(schema.tables), table).toContain(table)
  })

  test('sign-up holds the name to the profile limit, 50', () => {
    expect(PROFILE_NAME_MAX_LENGTH).toBe(50)
    expect(signUpFieldRefusal({ name: 'n'.repeat(50) })).toBe(null)
    expect(signUpFieldRefusal({ name: 'n'.repeat(51) })).toBe(
      SIGN_UP_NAME_TOO_LONG
    )
  })

  test('checks each limit on its own', () => {
    const name = 'n'.repeat(PROFILE_NAME_MAX_LENGTH)
    expect(signUpFieldRefusal({ name, email: at(EMAIL_MAX_LENGTH) })).toBe(null)
    expect(signUpFieldRefusal({ name: ` ${name} ` })).toBe(null)
    expect(signUpFieldRefusal({ name: `${name}n` })).toBe(SIGN_UP_NAME_TOO_LONG)
    expect(signUpFieldRefusal({ email: at(EMAIL_MAX_LENGTH + 1) })).toBe(
      SIGN_UP_EMAIL_TOO_LONG
    )
  })

  test('a name above the limit is refused before any row is written', async () => {
    const { error, users, written } = await signUp({
      email: 'long-name@example.test',
      name: 'n'.repeat(PROFILE_NAME_MAX_LENGTH + 1),
    })
    expect(error).toBe(SIGN_UP_NAME_TOO_LONG)
    expect(users).toEqual([])
    expect(written).toEqual({})
  })

  test('an email above the limit is refused before any row is written', async () => {
    const { error, users, written } = await signUp({
      email: at(EMAIL_MAX_LENGTH + 1),
      name: 'Reader',
    })
    expect(error).toBe(SIGN_UP_EMAIL_TOO_LONG)
    expect(users).toEqual([])
    expect(written).toEqual({})
  })

  test('a name at the limit is stored, trimmed', async () => {
    const name = 'n'.repeat(PROFILE_NAME_MAX_LENGTH)
    const { error, users } = await signUp({
      email: at(EMAIL_MAX_LENGTH),
      name: `  ${name}  `,
    })
    expect(error).toBe(null)
    expect(users.map((u) => [u.name, u.email])).toEqual([
      [name, at(EMAIL_MAX_LENGTH)],
    ])
  })

  test('the sign-up form shows each refusal on its field', () => {
    expect(
      parseRegisterSignInError(new ConvexError(SIGN_UP_NAME_TOO_LONG))
    ).toEqual({ message: 'Use at most 50 characters.', field: 'name' })
    expect(
      parseRegisterSignInError(new ConvexError(SIGN_UP_EMAIL_TOO_LONG))
    ).toEqual({
      message: 'Use an email address of up to 254 characters.',
      field: 'email',
    })
  })
})

describe('countUserFieldsOverLimit: existing rows (#930)', () => {
  test('pages stay under the read limit with rows of almost 1 MiB', async () => {
    // Convex's own limits, 16 MiB read per query among them.
    const t = convexTest({ schema, modules, transactionLimits: true })
    const big = 'b'.repeat(1_000_000)
    // More rows than fit in 16 MiB, so one page of all of them would fail.
    const ROWS = 20
    for (let n = 0; n < ROWS; n++)
      await t.run((ctx) =>
        ctx.db.insert('users', {
          email: `big-${n}@example.test`,
          username: `big_${n}`,
          bio: big,
          createdAt: 1,
          updatedAt: 1,
        })
      )
    const result = await t.action(
      internal.userFieldLimits.countUserFieldsOverLimit,
      {}
    )
    expect(result.counts).toMatchObject({ rows: ROWS, bio: ROWS })
    // The arithmetic the page size rests on: a row is at most 1 MiB.
    // At most half the 16 MiB read limit, as for the image host count.
    expect(USER_LIMIT_PAGE_SIZE * 1024 * 1024).toBeLessThanOrEqual(
      (16 * 1024 * 1024) / 2
    )
  }, 120_000)

  test('counts rows above each limit, and prints no value or id', async () => {
    const t = convexTest(schema, modules)
    const marker = 'qz7vxk9wj3'
    const long = (n: number) => `${marker}${'z'.repeat(n - marker.length)}`
    const rows = [
      // Within every limit, with the photo at its limit.
      { username: 'fits', name: 'Fits', avatar: ownOfLength(512) },
      { username: 'big_photo', avatar: long(513) },
      { username: 'spaced_photo', avatar: ` ${own} ` },
      { username: 'long_name', name: long(51) },
      { username: 'at_limit_name', name: long(50) },
      { username: 'long_bio', bio: long(501) },
      { username: long(31) },
    ]
    for (const [n, row] of rows.entries())
      await t.run((ctx) =>
        ctx.db.insert('users', {
          email: `row-${n}@example.test`,
          createdAt: 1,
          updatedAt: 1,
          ...row,
        })
      )
    // More rows than one page, so the action pages through.
    for (let n = 0; n < 12; n++)
      await t.run((ctx) =>
        ctx.db.insert('users', {
          email: `plain-${n}@example.test`,
          username: `plain_${n}`,
          createdAt: 1,
          updatedAt: 1,
        })
      )
    const result = await t.action(
      internal.userFieldLimits.countUserFieldsOverLimit,
      {}
    )
    expect(result.counts).toEqual({
      rows: 19,
      avatar: 1,
      name: 1,
      bio: 1,
      username: 1,
      usernameLower: 0,
      email: 0,
      avatarUntrimmed: 1,
    })
    expect(result.limits).toMatchObject({ avatar: 512, name: 50, bio: 500 })
    const printed = JSON.stringify(result)
    for (let i = 0; i + 4 <= marker.length; i++)
      expect(printed).not.toContain(marker.slice(i, i + 4))
    expect(printed).not.toContain('example.test')
    expect(printed).not.toContain('storage')
    const ids = await t.run((ctx) => ctx.db.query('users').collect())
    for (const user of ids) expect(printed).not.toContain(user._id)
  })
})
