import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import { internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { LIMIT } from '../../convex/windowCounts'

const modules = import.meta.glob('../../convex/**/*.ts')
const count = internal.windowCounts.passkeyRows

const countTest = () =>
  convexTest({
    schema,
    modules,
    transactionLimits: { documentsRead: LIMIT + 1 },
  })

let users = 0

/** One user with this many passkey rows. */
async function user(t: ReturnType<typeof countTest>, rows: number) {
  await t.run(async ({ db }) => {
    const userId = await db.insert('users', {
      username: `reader-${++users}`,
      createdAt: 1,
      updatedAt: 1,
    })
    for (let i = 0; i < rows; i++)
      await db.insert('passkeyCredentials', {
        userId,
        credentialId: `credential-${userId}-${i}`,
        publicKey: 'pk',
        publicKeyRaw: '04',
        userHandle: 'handle',
        rpId: 'localhost',
        counter: 0,
        backupEligible: false,
        backedUp: false,
        aaguid: '00000000-0000-0000-0000-000000000000',
        account: null,
        createdAt: 1,
        lastUsedAt: 1,
      })
  })
}

it('counts the rows, and each user with more than one of them once', async () => {
  const t = countTest()
  expect(await t.query(count, {})).toStrictEqual({
    rows: { count: 0, capped: false },
    usersWithSeveral: 0,
  })
  await user(t, 0)
  await user(t, 1)
  await user(t, 1)
  expect(await t.query(count, {})).toStrictEqual({
    rows: { count: 2, capped: false },
    usersWithSeveral: 0,
  })
  await user(t, 2)
  await user(t, 3)
  expect(await t.query(count, {})).toStrictEqual({
    rows: { count: 7, capped: false },
    usersWithSeveral: 2,
  })
})

it('gives no number of users when it did not read every row', async () => {
  const t = countTest()
  await user(t, LIMIT)
  expect(await t.query(count, {})).toStrictEqual({
    rows: { count: LIMIT, capped: false },
    usersWithSeveral: 1,
  })
  await user(t, 2)
  expect(await t.query(count, {})).toStrictEqual({
    rows: { count: LIMIT, capped: true },
    usersWithSeveral: null,
  })
})
