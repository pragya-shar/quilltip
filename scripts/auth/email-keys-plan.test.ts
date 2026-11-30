import { randomBytes } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  pageFromText,
  runEmailKeysPlan,
  summarizePlan,
  type PlanRow,
} from '../email-keys-plan'

const row = (
  accountId: string,
  storedId: string,
  keyed = false,
  sharesKey = false
): PlanRow => ({
  accountId,
  storedId,
  key: storedId.trim().replace(/[A-Z]/g, (c) => c.toLowerCase()),
  keyed,
  sharesKey,
})

// Ids in the shape the window tool accepts for auth:applyEmailKey.
const ID_A = 'k57a1b2c3d4e5f6g7h8j9k0m1n2p3q4r'
const ID_B = 'j97b2c3d4e5f6g7h8j9k0m1n2p3q4r5s'

describe('email key dry run summary', () => {
  it('keys only accounts without a key whose key no other account has', () => {
    const summary = summarizePlan([
      {
        rows: [
          row('a1', 'Plain@Example.test'),
          row('a2', 'done@example.test', true),
          // Two unkeyed accounts that differ only by case: the dry run shows
          // sharesKey false for both, but the step must leave them.
          row('a3', 'Twin@Example.test'),
        ],
        startCursor: null,
        continueCursor: 'next',
        isDone: false,
      },
      {
        rows: [
          row('a4', 'twin@example.test'),
          // An unkeyed account whose key a keyed one already has.
          row('a5', 'DONE@example.test', false, true),
          row('a6', 'zed@example.test'),
        ],
        startCursor: 'next',
        continueCursor: 'end',
        isDone: true,
      },
    ])
    expect(summary).toEqual({
      accounts: 6,
      keyed: 1,
      toKey: ['a1', 'a6'],
      collisions: 2,
      collisionAccounts: 4,
      complete: true,
    })
  })

  it('reads a page from a file that also holds the tool lines', () => {
    const text = [
      'Exporting 3f2c… into a private folder…',
      'Installing dependencies from the lockfile (frozen, no scripts)…',
      JSON.stringify(
        {
          rows: [row(ID_A, 'x@example.test')],
          isDone: true,
          startCursor: null,
          continueCursor: 'c',
        },
        null,
        2
      ),
    ].join('\n')
    expect(pageFromText(text).rows.map((r) => r.accountId)).toEqual([ID_A])
    expect(() => pageFromText('no result')).toThrow('No dry run result')
    expect(() => pageFromText('{"rows":1}')).toThrow('not a page')
  })

  it('lists generated account ids in the shape Convex gives them', () => {
    // Ids of lower-case letters and digits, the window tool's rule for a
    // Convex document id. (convex-test ids end in the table name and are
    // not in this shape.)
    const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
    const generated = Array.from({ length: 50 }, () =>
      Array.from(randomBytes(32), (b) => alphabet[b % 32]).join('')
    )
    const page = {
      rows: generated.map((id) => row(id, `Reader.${id}@Example.test`)),
      startCursor: null,
      continueCursor: 'end',
      isDone: true,
    }
    const summary = summarizePlan([pageFromText(JSON.stringify(page))])
    expect(summary).toMatchObject({ complete: true, accounts: 50 })
    expect(summary.toKey).toEqual([...generated].sort())
  })

  it('counts an account once when a page is read twice', () => {
    const page = {
      rows: [row('a1', 'x@example.test')],
      startCursor: null,
      continueCursor: 'end',
      isDone: true,
    }
    expect(summarizePlan([page, page]).accounts).toBe(1)
  })

  it('withholds all IDs if the first or a middle page is missing or pages are out of order', () => {
    const first = {
      rows: [row('one', 'twin@example.test')],
      startCursor: null,
      continueCursor: 'middle',
      isDone: false,
    }
    const middle = {
      rows: [row('two', 'Twin@example.test')],
      startCursor: 'middle',
      continueCursor: 'last',
      isDone: false,
    }
    const last = {
      rows: [row('three', 'unique@example.test')],
      startCursor: 'last',
      continueCursor: 'end',
      isDone: true,
    }
    for (const pages of [
      [last],
      [first, last],
      [middle, first, last],
      [first, middle],
    ]) {
      expect(summarizePlan(pages)).toMatchObject({ complete: false, toKey: [] })
    }
    expect(summarizePlan([first, middle, last])).toMatchObject({
      complete: true,
      toKey: ['three'],
    })
  })

  describe('output', () => {
    afterEach(() => vi.restoreAllMocks())

    it('prints counts and ids, never an address, and fails while pages remain', () => {
      const lines: string[] = []
      vi.spyOn(console, 'log').mockImplementation((t) => lines.push(String(t)))
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-keys-'))
      try {
        const file = path.join(dir, 'page.json')
        fs.writeFileSync(
          file,
          JSON.stringify({
            rows: [row(ID_A, 'Secret.Person@Example.test')],
            startCursor: null,
            continueCursor: 'next',
            isDone: false,
          })
        )
        expect(runEmailKeysPlan([file])).toBe(1)
        const out = lines.join('\n')
        expect(out).toContain('To key: 0.')
        expect(out).not.toContain(ID_A)
        expect(out).not.toMatch(/secret\.person|Secret\.Person/i)
        expect(out).toContain('Read every page in order')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('a page that is not valid JSON fails with a fixed message: no part of an address, no account id', () => {
      const lines: string[] = []
      const keep = (...parts: unknown[]) =>
        lines.push(parts.map(String).join(' '))
      vi.spyOn(console, 'log').mockImplementation(keep)
      vi.spyOn(console, 'error').mockImplementation(keep)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-keys-'))
      try {
        const file = path.join(dir, 'page.json')
        // An unquoted address: a parser stops at "secret" and may quote it.
        fs.writeFileSync(
          file,
          '{\n "rows": [ { "accountId": "a1", "key": secret.person@example.test } ]\n'
        )
        expect(runEmailKeysPlan([file])).toBe(1)
        const out = lines.join('\n')
        expect(out).toContain('This file is not valid JSON.')
        expect(out).not.toMatch(/secret|person|example/i)
        expect(out).not.toContain('a1')
        // A file that cannot be read says only that.
        lines.length = 0
        expect(runEmailKeysPlan([path.join(dir, 'missing.json')])).toBe(1)
        expect(lines.join('\n')).toContain('It cannot be read.')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('a row with something else than an account id there is refused before any id is printed', () => {
      const lines: string[] = []
      const keep = (...parts: unknown[]) =>
        lines.push(parts.map(String).join(' '))
      vi.spyOn(console, 'log').mockImplementation(keep)
      vi.spyOn(console, 'error').mockImplementation(keep)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-keys-'))
      try {
        const write = (name: string, page: object) => {
          const file = path.join(dir, name)
          fs.writeFileSync(file, JSON.stringify(page, null, 2))
          return file
        }
        // A good first page: its id must not be printed either.
        const first = write('email-keys-0001.json', {
          rows: [row(ID_A, 'Plain@Example.test')],
          startCursor: null,
          continueCursor: 'next',
          isDone: false,
        })
        for (const accountId of [
          // The wrong field: the stored address where the id belongs.
          'Secret.Person@Example.test',
          ID_B.toUpperCase(),
          `${ID_B}/`,
          'short1',
        ]) {
          lines.length = 0
          const second = write('email-keys-0002.json', {
            rows: [{ ...row(ID_B, 'Secret.Person@Example.test'), accountId }],
            startCursor: 'next',
            continueCursor: 'end',
            isDone: true,
          })
          expect(runEmailKeysPlan([first, second])).toBe(1)
          const out = lines.join('\n')
          expect(out).toContain('A row is not in the dry run shape.')
          expect(out).not.toContain(ID_A)
          expect(out).not.toMatch(new RegExp(ID_B, 'i'))
          expect(out).not.toMatch(/secret|person|plain|example\.test/i)
        }
        // A row with no stored address is refused too.
        lines.length = 0
        const { storedId: _omit, ...noStored } = row(ID_B, 'x@example.test')
        void _omit
        const missing = write('email-keys-0002.json', {
          rows: [noStored],
          startCursor: 'next',
          continueCursor: 'end',
          isDone: true,
        })
        expect(runEmailKeysPlan([first, missing])).toBe(1)
        expect(lines.join('\n')).toContain('A row is not in the dry run shape.')
        // The same pages with good rows list both ids.
        lines.length = 0
        const good = write('email-keys-0002.json', {
          rows: [row(ID_B, 'other@example.test')],
          startCursor: 'next',
          continueCursor: 'end',
          isDone: true,
        })
        expect(runEmailKeysPlan([first, good])).toBe(0)
        // Sorted, one id a line, after the counts.
        expect(lines.join('\n').split('\n').slice(-2)).toEqual([ID_B, ID_A])
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('a page file that fails is named by its place in the list, never by a path that may hold an address', () => {
      const lines: string[] = []
      const keep = (...parts: unknown[]) =>
        lines.push(parts.map(String).join(' '))
      vi.spyOn(console, 'log').mockImplementation(keep)
      vi.spyOn(console, 'error').mockImplementation(keep)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-keys-'))
      try {
        const first = path.join(dir, 'email-keys-0001.json')
        fs.writeFileSync(
          first,
          JSON.stringify({
            rows: [row(ID_A, 'Plain@Example.test')],
            startCursor: null,
            continueCursor: 'next',
            isDone: false,
          })
        )
        // A folder and a file named after a synthetic address.
        const named = path.join(dir, 'Named.Person@Example.test')
        fs.mkdirSync(named)
        const second = path.join(named, 'Named.Person@Example.test.json')
        const cases: [string, () => void][] = [
          [
            'This file is not valid JSON.',
            () => fs.writeFileSync(second, '{ "rows": ['),
          ],
          [
            'A row is not in the dry run shape.',
            () =>
              fs.writeFileSync(
                second,
                JSON.stringify({
                  rows: [{ ...row(ID_B, 'x@example.test'), accountId: 'bad' }],
                  startCursor: 'next',
                  continueCursor: 'end',
                  isDone: true,
                })
              ),
          ],
          ['It cannot be read.', () => fs.rmSync(second, { force: true })],
        ]
        for (const [message, make] of cases) {
          lines.length = 0
          make()
          expect(runEmailKeysPlan([first, second])).toBe(1)
          const out = lines.join('\n')
          expect(out).toContain(`Page file 2: ${message}`)
          expect(out).not.toMatch(/named|person|example|email-keys-|\.json/i)
          expect(out).not.toContain(dir)
          expect(out).not.toContain(ID_A)
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})
