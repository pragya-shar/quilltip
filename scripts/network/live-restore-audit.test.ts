/// <reference types="vite/client" />
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { convexTest } from 'convex-test'
import { expect, it } from 'vitest'
import { internal } from '../../convex/_generated/api'
import { emailKey } from '../../convex/lib/email'
import schema from '../../convex/schema'
import { USER_FIELD_LIMITS } from '../../lib/profile/storedFieldLimits'
import { inspectRestoreFields } from '../lib/live-restore-fields'
import { writeRestoreFixture } from './live-restore-fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')

it('matches live audit counts to the same archive rows field by field', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-count-fixture-'))
  try {
    const t = convexTest(schema, modules)
    const longEmail = 'R'.repeat(250) + '@example.test'
    const rows = await t.run(async ({ db }) => {
      const userId = await db.insert('users', {
        username: 'FixtureWriter',
        usernameLower: 'fixturewriter',
        email: longEmail,
        name: 'a'.repeat(51),
        createdAt: 1,
        updatedAt: 1,
      })
      await db.insert('authAccounts', {
        userId,
        provider: 'password',
        providerAccountId: longEmail,
        emailKey: emailKey(longEmail),
      })
      await db.insert('authAccounts', {
        userId,
        provider: 'passkey',
        providerAccountId: 'c'.repeat(300),
        emailVerified: longEmail,
      })
      await db.insert('authAccounts', {
        userId,
        provider: 'other',
        providerAccountId: 'c'.repeat(300),
        emailVerified: longEmail,
      })
      await db.insert('articles', {
        authorId: userId,
        authorUsername: 'legacy'.repeat(6),
        authorName: 'n'.repeat(51),
        title: 'Fixture article',
        slug: 'fixture',
        content: {},
        published: false,
        createdAt: 1,
        updatedAt: 1,
      })
      return {
        users: await db.query('users').collect(),
        authAccounts: await db.query('authAccounts').collect(),
        articles: await db.query('articles').collect(),
      }
    })
    const file = path.join(dir, 'archive.zip')
    writeRestoreFixture(file, {
      members: Object.entries(rows).map(([table, documents]) => [
        table + '/documents.jsonl',
        documents.map((row) => JSON.stringify(row) + '\n').join(''),
      ]),
    })
    const scanned = await inspectRestoreFields(file)
    const { counts: users } = await t.action(
      internal.userFieldLimits.countUserFieldsOverLimit,
      {}
    )
    const { tables } = await t.action(
      internal.userFieldLimits.countUserCopiesOverLimit,
      {}
    )
    const source = Object.fromEntries(
      Object.entries(users)
        .filter(
          ([field, count]) =>
            Object.hasOwn(USER_FIELD_LIMITS, field) && count > 0
        )
        .map(([field, count]) => ['users.' + field, count])
    )
    for (const [table, { over }] of Object.entries(tables)) {
      for (const [field, count] of Object.entries(over)) {
        if (count > 0) source[table + '.' + field] = count
      }
    }
    expect(scanned).toEqual(source)
    expect(scanned).toMatchObject({
      'users.email': 1,
      'authAccounts.providerAccountId': 1,
      'authAccounts.emailKey': 1,
      'authAccounts.emailVerified': 2,
      'articles.authorName': 1,
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
