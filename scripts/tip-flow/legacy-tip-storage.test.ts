import { describe, expect, it } from 'vitest'
import { clearLegacyTipStorage } from '@/lib/tip/legacyTipStorage'

/** A Map-backed Storage, as localStorage behaves. */
function memoryStorage(entries: Record<string, string>): Storage {
  const map = new Map(Object.entries(entries))
  return {
    get length() {
      return map.size
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  }
}

describe('clearLegacyTipStorage', () => {
  it('removes retired v1 and v2 tip entries for every account and keeps present keys', () => {
    const storage = memoryStorage({
      // Retired v1 tip dialog entries.
      'quilltip:pendingTipIntent': '{}',
      'quilltip:pendingArticleTipReceipts': '[]',
      'quilltip:pendingArticleTipReceipt:v2:a:b:TESTNET': '{"signedXdr":"x"}',
      'quilltip:pendingHighlightTipReceipt:v2:a:b:c': '{"signedXdr":"y"}',
      'quilltip:xlm_usd_tip_rate_v1': '{}',
      // Retired v2 tip dialog entries across two accounts and scopes.
      'quilltip:tip-basket:v2:u1': '{"items":[{"title":"A"}]}',
      'quilltip:tip-basket:v2:u2': '{"items":[{"title":"B"}]}',
      'quilltip:tip-pending:v2:u1:article:a': '{"tx":"1"}',
      'quilltip:tip-pending:v2:u2:highlight:h': '{"tx":"2"}',
      // Present keys: outbox, saved first tip, passkey notes, drafts, wallet, selection.
      'quilltip-balance-tips': '[{"requestId":"r1"}]',
      'quilltip-balance-outbox': '[{"requestId":"r0"}]',
      'qt:first-tip:left': '[{"id":"l1"}]',
      'qt:first-tip:started': '{"id":"s1"}',
      'quilltip:saved-tip:req-1': '{"id":"req-1"}',
      'quilltip:passkey:lost': '{"c":"ch1"}',
      'quilltip:passkey:close': '{"c":"ch1","k":"secret"}',
      'quilltip:passkey:hint': '{"at":1,"until":2}',
      'quilltip:passkey:add-pending': '{"id":"p1"}',
      'quilltip:drafts-here': '1',
      'quilltip:published-drafts:v1': '[]',
      'quilltip:draft-emergency:v1': '{"title":"Draft"}',
      'quilltip:wallet:v1:u1': '{"address":"G1"}',
      'quilltip:pendingHighlightSelection': '{}',
    })
    clearLegacyTipStorage(storage)
    const left = Array.from({ length: storage.length }, (_, i) =>
      storage.key(i)
    )
    expect(left.sort()).toEqual([
      'qt:first-tip:left',
      'qt:first-tip:started',
      'quilltip-balance-outbox',
      'quilltip-balance-tips',
      'quilltip:draft-emergency:v1',
      'quilltip:drafts-here',
      'quilltip:passkey:add-pending',
      'quilltip:passkey:close',
      'quilltip:passkey:hint',
      'quilltip:passkey:lost',
      'quilltip:pendingHighlightSelection',
      'quilltip:published-drafts:v1',
      'quilltip:saved-tip:req-1',
      'quilltip:wallet:v1:u1',
    ])
  })

  it('cleans both local and session storage when no storage is given', () => {
    const local = memoryStorage({
      'quilltip:pendingArticleTipReceipt:v2:a:b:TESTNET': '{}',
      'quilltip:tip-basket:v2:u1': '{}',
      'quilltip:tip-pending:v2:u2:article:a': '{}',
      'quilltip:draft-emergency:v1': '{"title":"Keep"}',
    })
    const session = memoryStorage({
      'quilltip:pendingTipIntent': '{}',
      'quilltip:passkey:lost': '{"c":"ch1"}',
      'quilltip:pendingHighlightSelection': '{}',
    })
    const g = globalThis as unknown as { window?: unknown }
    const before = g.window
    g.window = { localStorage: local, sessionStorage: session }
    try {
      clearLegacyTipStorage()
    } finally {
      g.window = before
    }
    expect(local.getItem('quilltip:tip-basket:v2:u1')).toBeNull()
    expect(local.getItem('quilltip:tip-pending:v2:u2:article:a')).toBeNull()
    expect(local.getItem('quilltip:draft-emergency:v1')).toBe(
      '{"title":"Keep"}'
    )
    expect(local.length).toBe(1)
    expect(session.getItem('quilltip:pendingTipIntent')).toBeNull()
    expect(session.getItem('quilltip:passkey:lost')).toBe('{"c":"ch1"}')
    expect(session.getItem('quilltip:pendingHighlightSelection')).toBe('{}')
    expect(session.length).toBe(2)
  })

  it('does not throw and keeps cleaning when one removeItem fails', () => {
    const backing = memoryStorage({
      'quilltip:tip-basket:v2:u1': '{}',
      'quilltip:tip-basket:v2:u2': '{}',
      'quilltip:tip-pending:v2:u1:article:a': '{}',
      'quilltip:draft-emergency:v1': '{"title":"Keep"}',
    })
    const flaky: Storage = {
      get length() {
        return backing.length
      },
      key: (i) => backing.key(i),
      getItem: (k) => backing.getItem(k),
      setItem: (k, v) => backing.setItem(k, v),
      removeItem: (k) => {
        if (k === 'quilltip:tip-basket:v2:u1') throw new Error('Quota/locked')
        backing.removeItem(k)
      },
      clear: () => backing.clear(),
    }
    expect(() => clearLegacyTipStorage(flaky)).not.toThrow()
    expect(backing.getItem('quilltip:tip-basket:v2:u2')).toBeNull()
    expect(backing.getItem('quilltip:tip-pending:v2:u1:article:a')).toBeNull()
    expect(backing.getItem('quilltip:draft-emergency:v1')).toBe(
      '{"title":"Keep"}'
    )
  })

  it('does nothing when storage is null or cannot be read', () => {
    const blocked = {
      get length(): number {
        throw new Error('SecurityError')
      },
      key: () => {
        throw new Error('SecurityError')
      },
      removeItem: () => {
        throw new Error('SecurityError')
      },
    } as unknown as Storage
    expect(() => clearLegacyTipStorage(null)).not.toThrow()
    expect(() => clearLegacyTipStorage(blocked)).not.toThrow()
  })
})
