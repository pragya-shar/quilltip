import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emailKey } from '../../convex/lib/email'
import {
  approvedRestoreCounts,
  inspectRestoreFields,
  restoreFieldCounts,
} from '../lib/live-restore-fields'
import { restoreArchiveDigest } from '../lib/live-window'
import { identityMembers, writeRestoreFixture } from './live-restore-fixtures'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

const dirs: string[] = []
function fixture(layout: Parameters<typeof writeRestoreFixture>[1]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltip-field-fixture-'))
  dirs.push(dir)
  const file = path.join(dir, 'private-fixture.zip')
  writeRestoreFixture(file, layout)
  return file
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

const user = {
  _id: 'fixtureuser',
  _creationTime: 1,
  username: 'ArchiveWriter',
  usernameLower: 'archivewriter',
  createdAt: 1,
  updatedAt: 1,
}
const passwordIdentifier = 'W'.repeat(248) + '@example.test'
const account = {
  _id: 'fixtureaccount',
  _creationTime: 1,
  userId: user._id,
  provider: 'password',
  providerAccountId: passwordIdentifier,
  emailKey: emailKey(passwordIdentifier),
}

function row(data: object) {
  return JSON.stringify(data) + '\n'
}

describe('restore approval field counts', () => {
  it('accepts only exact decimal entries keyed to audited fields', () => {
    expect(approvedRestoreCounts(undefined)).toEqual({})
    expect(approvedRestoreCounts('users.name=3,tips.tipperName=0')).toEqual({
      'users.name': 3,
      'tips.tipperName': 0,
    })
    for (const invalid of [
      '',
      'unknown.field=1',
      'users.avatarUntrimmed=1',
      'users.name=1,users.name=0',
      'users.name=9007199254740992',
      'users.name=1e1',
      'users.name=01',
      'users.name=-1',
      'users.name=0,',
      'users.name=1=1',
    ])
      expect(approvedRestoreCounts(invalid)).toBeNull()
  })

  it('reports only audited names and nonzero comparisons', () => {
    expect(
      restoreFieldCounts(
        { 'users.name': 1, 'unknown.field': 5 },
        { 'users.name': 3, 'tips.tipperName': 1, 'users.bio': 0 }
      )
    ).toEqual([
      { field: 'users.name', found: 1, approved: 3 },
      { field: 'tips.tipperName', found: 0, approved: 1 },
    ])
  })
})

describe('restore archive coverage and shape', () => {
  it.each([false, true])(
    'treats explicit empty identity members as empty, ZIP64 %s',
    async (zip64) => {
      const file = fixture({ members: identityMembers, zip64 })
      expect(await inspectRestoreFields(file)).toEqual({})
    }
  )

  it('accepts a canonical identity directory and its generated schema member', async () => {
    const file = fixture({
      members: [
        ...identityMembers,
        ['users/', ''],
        ['users/generated_schema.jsonl', '{}\n'],
      ],
    })
    expect(await inspectRestoreFields(file)).toEqual({})
  })

  it.each(['users', 'authAccounts'])(
    'refuses an omitted %s document stream',
    async (table) => {
      const file = fixture({
        members: identityMembers.filter(
          ([name]) => !name.startsWith(table + '/')
        ),
      })
      await expect(inspectRestoreFields(file)).rejects.toMatchObject({
        refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
      })
    }
  )

  it('counts source and copy lengths separately, including an exact password key pair', async () => {
    const priorHandle = 'W'.repeat(255)
    const nameAtLimit = 'n'.repeat(48) + '🪶'
    const nameOverLimit = 'n'.repeat(49) + '🪶'
    const file = fixture({
      members: [
        [
          'users/documents.jsonl',
          row({
            ...user,
            username: priorHandle,
            usernameLower: priorHandle.toLowerCase(),
            name: nameOverLimit,
            bio: 'b'.repeat(501),
            email: passwordIdentifier,
            avatar: 'https://images.example.test/'.padEnd(513, 'x'),
          }) + row({ ...user, _id: 'anotherfixture', name: nameAtLimit }),
        ],
        [
          'authAccounts/documents.jsonl',
          row(account) +
            row({
              ...account,
              _id: 'passkeyfixture',
              provider: 'passkey',
              providerAccountId: 'c'.repeat(300),
              emailKey: undefined,
            }),
        ],
        [
          'usernameHistory/documents.jsonl',
          row({
            username: priorHandle,
            usernameLower: priorHandle.toLowerCase(),
          }),
        ],
        [
          'articles/documents.jsonl',
          row({ authorUsername: priorHandle, authorName: nameOverLimit }),
        ],
        [
          'highlightTips/documents.jsonl',
          row({ authorName: nameAtLimit, tipperName: nameOverLimit }),
        ],
      ],
    })
    expect(await inspectRestoreFields(file)).toEqual({
      'users.username': 1,
      'users.usernameLower': 1,
      'users.name': 1,
      'users.bio': 1,
      'users.email': 1,
      'users.avatar': 1,
      'authAccounts.providerAccountId': 1,
      'authAccounts.emailKey': 1,
      'usernameHistory.username': 1,
      'usernameHistory.usernameLower': 1,
      'articles.authorUsername': 1,
      'articles.authorName': 1,
      'highlightTips.tipperName': 1,
    })
  })

  it.each([
    ['wrong optional type', { bio: 10 }],
    ['wrong unrelated user type', { articleCount: '0' }],
    ['unknown user field', { unexpected: true }],
    ['bad handle syntax', { username: 'Bad!Link', usernameLower: 'bad!link' }],
    ['mismatched lowercase key', { usernameLower: 'Different' }],
    ['unclean name', { name: ' Padded ' }],
    ['padded photo', { avatar: ' field ' }],
    ['implausible email', { email: 'not-an-address' }],
  ])('refuses a user row with %s', async (_label, problem) => {
    const file = fixture({
      members: [
        ['users/documents.jsonl', row({ ...user, ...problem })],
        identityMembers[1],
      ],
    })
    await expect(inspectRestoreFields(file)).rejects.toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
    })
  })

  it('refuses a mismatched over-limit password key and withholds the input', async () => {
    const file = fixture({
      members: [
        identityMembers[0],
        [
          'authAccounts/documents.jsonl',
          row({
            ...account,
            emailKey: 'z' + account.emailKey,
          }),
        ],
      ],
    })
    const error = await inspectRestoreFields(file).catch(
      (error: unknown) => error
    )
    expect(error).toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
      stack: undefined,
    })
    expect((error as Error).cause).toBeUndefined()
    expect(String(error).includes(file)).toBe(false)
    expect(String(error).includes(passwordIdentifier)).toBe(false)
  })

  it.each([
    ['duplicate nested keys', '{"a":{"x":1,"x":2}}\n'],
    ['NaN', '{"a":NaN}\n'],
    ['overflowing JSON number', '{"a":1e999}\n'],
    ['scalar row', '"row"\n'],
    ['bad JSON', '{"a":}\n'],
    ['unpaired Unicode surrogate', '{"a":"\\ud800"}\n'],
  ])('refuses %s in an unaudited table', async (_kind, body) => {
    const file = fixture({
      members: [...identityMembers, ['unrelated/documents.jsonl', body]],
    })
    await expect(inspectRestoreFields(file)).rejects.toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
    })
  })

  it.each([
    [
      'duplicate identity member',
      { members: [...identityMembers, identityMembers[0]] },
    ],
    [
      'traversal member',
      { members: [...identityMembers, ['other/../other/documents.jsonl', '']] },
    ],
    [
      'nested document member',
      { members: [...identityMembers, ['other/nested/documents.jsonl', '']] },
    ],
    ['symlink member', { members: identityMembers, symlink: true }],
    ['invalid UTF-8', { members: identityMembers, invalidUtf8: true }],
  ] as const)('refuses %s', async (_label, layout) => {
    await expect(inspectRestoreFields(fixture(layout))).rejects.toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
    })
  })

  it('refuses a sparse archive over the byte limit before hashing', () => {
    const file = fixture({ members: identityMembers })
    fs.truncateSync(file, 2 * 1024 ** 3 + 1)
    const open = fs.openSync
    const spy = vi
      .spyOn(fs, 'openSync')
      .mockImplementation((name, flags, mode) => {
        if (name === file) throw new Error('Hashing should not open this file.')
        return open(name, flags, mode)
      })
    expect(() => restoreArchiveDigest(file)).toThrow('LIVE_WINDOW_RESTORE')
    expect(spy.mock.calls.some(([name]) => name === file)).toBe(false)
  })

  it.each([
    ['too many members', { largeMemberCount: true }],
    ['oversized central directory', { largeCentralDirectory: true }],
    ['oversized declared document work', { largeDocumentDeclaration: true }],
    ['oversized declared expanded archive', { largeExpandedDeclaration: true }],
  ])('bounds metadata before working on rows: %s', async (_label, layout) => {
    const file = fixture({ members: identityMembers, ...layout })
    await expect(inspectRestoreFields(file)).rejects.toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
    })
  })

  it('refuses a single line over the byte bound', async () => {
    const file = fixture({
      members: [
        ...identityMembers,
        [
          'unrelated/documents.jsonl',
          row({ words: 'x'.repeat(8 * 1024 ** 2) }),
        ],
      ],
    })
    await expect(inspectRestoreFields(file)).rejects.toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
    })
  })

  it('refuses one document row over the row bound', async () => {
    const file = fixture({ members: identityMembers, rowCount: 3 })
    await expect(inspectRestoreFields(file, undefined, 3)).resolves.toEqual({})
    await expect(
      inspectRestoreFields(file, undefined, 2)
    ).rejects.toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
    })
  })

  it.each([
    ['not an integer', 1.5],
    ['below one', 0],
    ['above the default', 2_000_001],
  ])('refuses a row bound %s before the scan starts', async (_label, rows) => {
    const file = fixture({ members: identityMembers })
    vi.mocked(spawn).mockClear()
    await expect(
      inspectRestoreFields(file, undefined, rows)
    ).rejects.toMatchObject({ refusals: [{ code: 'LIVE_WINDOW_RESTORE' }] })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('gives the scan a bound of two million document rows', async () => {
    vi.mocked(spawn).mockClear()
    await inspectRestoreFields(fixture({ members: identityMembers }))
    expect(spawn).toHaveBeenCalledOnce()
    // The same argument that the row bound above is read from.
    expect(vi.mocked(spawn).mock.calls[0]![1][4]).toBe('2000000')
  })

  it('ends a scan at its wall-clock bound', async () => {
    const file = fixture({ members: identityMembers, rowCount: 20_000 })
    const schedule = globalThis.setTimeout
    const timer = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((callback, delay, ...args) =>
        schedule(callback, delay === 10 * 60 * 1000 ? 1 : delay, ...args)
      )
    await expect(inspectRestoreFields(file)).rejects.toMatchObject({
      refusals: [{ code: 'LIVE_WINDOW_RESTORE' }],
    })
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 10 * 60 * 1000)
  })
})
