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
        isDone: false,
      },
      {
        rows: [
          row('a4', 'twin@example.test'),
          // An unkeyed account whose key a keyed one already has.
          row('a5', 'DONE@example.test', false, true),
          row('a6', 'zed@example.test'),
        ],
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
    const page = { rows: [row('a1', 'x@example.test')], isDone: true }
    expect(summarizePlan([page, page]).accounts).toBe(1)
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
            isDone: false,
          })
        )
        expect(runEmailKeysPlan([file])).toBe(1)
        const out = lines.join('\n')
        expect(out).toContain('To key: 1.')
        expect(out).toContain('a1')
        expect(out).not.toMatch(/secret\.person|Secret\.Person/i)
        expect(out).toContain('read the next page first')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})
