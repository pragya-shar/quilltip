/**
 * The record of every id a tip has had (lib/payments/tipEnds.ts): one per
 * tip under its first id, found by any of its ids, per user, live a day,
 * swept and capped, cleared at sign-out; ids only.
 */
import { describe, expect, it } from 'vitest'
import {
  TIP_IDS_MAX,
  TIP_IDS_MAX_AGE_MS,
  forgetTipIds,
  readTipIds,
  sweepTipIds,
  writeTipIds,
} from '../../lib/payments/tipEnds'

function memoryStore() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size
    },
  }
}

const NOW = 1_800_000_000_000

describe('a tip’s record of ids', () => {
  it('is one record under the first id, found by any id, ids only', () => {
    const store = memoryStore()
    expect(writeTipIds('u', ['first'], store, NOW)).toBe(true)
    writeTipIds('u', ['first', 'second'], store, NOW)
    writeTipIds('u', ['first', 'second', 'third'], store, NOW)
    for (const id of ['first', 'second', 'third'])
      expect(readTipIds('u', id, store, NOW)?.ids).toEqual([
        'first',
        'second',
        'third',
      ])
    const records = [...store.data.keys()].filter((k) =>
      k.startsWith('quilltip-tip-ids:')
    )
    expect(records).toEqual(['quilltip-tip-ids:u:first'])
    // Nothing but ids and the time: no end, no words.
    expect(Object.keys(JSON.parse(store.data.get(records[0]!)!))).toEqual([
      'ids',
      'at',
    ])
  })

  it('belongs to one user: another user’s reading finds nothing', () => {
    const store = memoryStore()
    writeTipIds('u', ['first', 'second'], store, NOW)
    expect(readTipIds('v', 'first', store, NOW)).toBeNull()
    expect(readTipIds('v', 'second', store, NOW)).toBeNull()
  })

  it('is live for a day and not after', () => {
    const store = memoryStore()
    writeTipIds('u', ['first'], store, NOW)
    expect(
      readTipIds('u', 'first', store, NOW + TIP_IDS_MAX_AGE_MS)
    ).not.toBeNull()
    expect(
      readTipIds('u', 'first', store, NOW + TIP_IDS_MAX_AGE_MS + 1)
    ).toBeNull()
  })

  it('is swept after a day, with its aliases, and capped in number', () => {
    const store = memoryStore()
    writeTipIds('u', ['old', 'old-2'], store, NOW - TIP_IDS_MAX_AGE_MS - 1)
    for (let i = 0; i < TIP_IDS_MAX + 5; i++)
      writeTipIds('u', [`t-${i}`], store, NOW - (TIP_IDS_MAX + 5 - i))
    sweepTipIds(store, NOW)
    const keys = [...store.data.keys()]
    expect(keys.some((k) => k.includes(':old'))).toBe(false)
    expect(keys.filter((k) => k.startsWith('quilltip-tip-ids:'))).toHaveLength(
      TIP_IDS_MAX
    )
    // The newest stay.
    expect(readTipIds('u', `t-${TIP_IDS_MAX + 4}`, store, NOW)).not.toBeNull()
    expect(readTipIds('u', 't-0', store, NOW)).toBeNull()
  })

  it('goes at sign-out, for every user', () => {
    const store = memoryStore()
    writeTipIds('u', ['a', 'b'], store, NOW)
    writeTipIds('v', ['c'], store, NOW)
    store.setItem('other-key', 'stays')
    forgetTipIds(store)
    expect([...store.data.keys()]).toEqual(['other-key'])
  })

  it('a write that storage refuses says so', () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
    }
    expect(writeTipIds('u', ['first'], refusing, NOW)).toBe(false)
  })

  it('removes an earlier build’s records, which held ends, on the sweep and at sign-out', () => {
    const store = memoryStore()
    store.setItem(
      'quilltip-tip-end:u:x',
      '{"ids":["x"],"end":{"status":"failed"},"at":1}'
    )
    sweepTipIds(store, NOW)
    expect(store.data.size).toBe(0)
    store.setItem('quilltip-tip-end:u:y', '{"ids":["y"],"end":null,"at":1}')
    forgetTipIds(store)
    expect(store.data.size).toBe(0)
    // And they are never read as a record of ids.
    store.setItem('quilltip-tip-end:u:z', '{"ids":["z"],"end":null,"at":1}')
    expect(readTipIds('u', 'z', store, NOW)).toBeNull()
  })
})
