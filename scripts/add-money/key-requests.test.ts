import { describe, expect, it } from 'vitest'
import {
  CONFIRM_GRACE_MS,
  clearSentKey,
  keysThatCount,
  noteSentKey,
  retirementDue,
  sentKeyRequests,
  sentPublicKeys,
} from '@/lib/addMoney/keyRequests'

const TAB = 'C'.padEnd(56, 'A')
const READER = 'G'.padEnd(56, 'A')
const OTHER = 'G'.padEnd(56, 'B')
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0)
const MAX_TIME = Math.floor(NOW / 1000) + 300

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  }
}

const key = (publicKey: string, keyIds: number[] = []) => ({
  publicKey,
  keyIds,
})
const sent = (publicKey: string, maxTime = MAX_TIME) => ({
  publicKey,
  hash: `h-${publicKey}`,
  maxTime,
})

describe('requests that register this device key', () => {
  it('are noted per reader, in lower case, and cleared one by one', () => {
    const storage = memoryStorage()
    noteSentKey(TAB, READER, sent('AA'), storage)
    noteSentKey(TAB, READER, sent('bb'), storage)
    noteSentKey(TAB, OTHER, sent('cc'), storage)
    expect(
      sentKeyRequests(TAB, READER, storage).map((r) => r.publicKey)
    ).toEqual(['aa', 'bb'])
    clearSentKey(TAB, READER, 'AA', storage)
    expect(
      sentKeyRequests(TAB, READER, storage).map((r) => r.publicKey)
    ).toEqual(['bb'])
    expect(sentKeyRequests(TAB, OTHER, storage)).toHaveLength(1)
  })

  it('count an unbound key only while its request can be confirmed', () => {
    const held = [key('aa', [3]), key('bb'), key('cc')]
    // bb was sent; cc was prepared for a review never sent.
    const list = [sent('bb')]
    expect(keysThatCount(held, list, NOW).map((k) => k.publicKey)).toEqual([
      'aa',
      'bb',
    ])
    const late = MAX_TIME * 1000 + CONFIRM_GRACE_MS + 1
    expect(keysThatCount(held, list, late).map((k) => k.publicKey)).toEqual([
      'aa',
    ])
    // A key never sent counts as nothing, at any time.
    expect(keysThatCount([key('cc')], [], NOW)).toEqual([])
  })

  it('never offer a sent key for another request', () => {
    expect(sentPublicKeys([sent('bb')]).has('bb')).toBe(true)
    expect(sentPublicKeys([sent('bb')]).has('cc')).toBe(false)
  })

  it('retire the older keys once the newest sent key is bound', () => {
    const held = [key('old', [1]), key('new', [2]), key('spare')]
    expect(retirementDue(held, [sent('new')], NOW)).toEqual({
      keep: 'new',
      retire: [key('old', [1]), key('spare')],
      done: ['new'],
    })
    // Nothing yet while the new key is unbound.
    expect(
      retirementDue([key('old', [1]), key('new')], [sent('new')], NOW)
    ).toBe(null)
  })

  it('keep only the newest of two bound renewals, and a key still confirming', () => {
    const held = [key('first', [1]), key('second', [2]), key('third')]
    const list = [sent('first'), sent('second'), sent('third')]
    expect(retirementDue(held, list, NOW)).toEqual({
      keep: 'second',
      retire: [key('first', [1])],
      done: ['first', 'second'],
    })
  })
})

describe('a failed request clears its own note only', () => {
  it('for the reader who sent it, and no other request', async () => {
    const { clearSentHash } = await import('@/lib/addMoney/keyRequests')
    const storage = memoryStorage()
    noteSentKey(TAB, READER, sent('aa'), storage)
    noteSentKey(TAB, READER, sent('bb'), storage)
    noteSentKey(TAB, OTHER, sent('cc'), storage)
    clearSentHash(TAB, 'h-aa', storage)
    expect(
      sentKeyRequests(TAB, READER, storage).map((r) => r.publicKey)
    ).toEqual(['bb'])
    expect(sentKeyRequests(TAB, OTHER, storage)).toHaveLength(1)
  })
})

describe('one note per key', () => {
  it('keeps the earlier request’s note and refuses another for the same key', () => {
    const storage = memoryStorage()
    expect(noteSentKey(TAB, READER, sent('aa'), storage)).toBe(true)
    expect(
      noteSentKey(TAB, READER, { ...sent('aa'), hash: 'later' }, storage)
    ).toBe(false)
    // The same request noted again is fine.
    expect(noteSentKey(TAB, READER, sent('aa'), storage)).toBe(true)
    expect(sentKeyRequests(TAB, READER, storage)).toEqual([sent('aa')])
  })
})
