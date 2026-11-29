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
          rows: [row('a1', 'x@example.test')],
          isDone: true,
          startCursor: null,
          continueCursor: 'c',
        },
        null,
        2
      ),
    ].join('\n')
    expect(pageFromText(text).rows.map((r) => r.accountId)).toEqual(['a1'])
    expect(() => pageFromText('no result')).toThrow('No dry run result')
    expect(() => pageFromText('{"rows":1}')).toThrow('not a page')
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
            rows: [row('a1', 'Secret.Person@Example.test')],
            startCursor: null,
            continueCursor: 'next',
            isDone: false,
          })
        )
        expect(runEmailKeysPlan([file])).toBe(1)
        const out = lines.join('\n')
        expect(out).toContain('To key: 0.')
        expect(out).not.toContain('a1')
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
  })
})
