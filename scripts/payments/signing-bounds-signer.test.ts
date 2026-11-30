// @vitest-environment happy-dom
/**
 * The real balance signer (`createSigner(...).send`) with a stand-in tab
 * server, for the two kinds of reader: one whose balance is their own
 * deposited money, and a practice reader spending a gift. In the browser
 * both are the same path to the signer: a session key in this browser's
 * key store, with an id the server names. Only the server knows which money
 * a key spends, so the bounds cannot depend on it, and these tests show
 * they do not: a prepare naming more than the bound or another writer, and
 * a press priced for another token or at a price this browser refuses, are
 * refused before anything is signed, and nothing reaches the server.
 */
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FakeTabServer,
  PASSPHRASE,
  READER,
  SCOPE,
  TAB,
  WRITER_C,
  WRITER_G,
} from '../tab/helpers'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { createSigner } from '@/lib/payments/live/signer'
import { maxAmountFor, notePrice } from '@/lib/payments/signBounds'
import type { OutboxEntry } from '@/lib/payments/outbox'
import type { PreparedTabTip } from '@/lib/stellar/v2/tab'

// The testnet native token: the shared vectors sign under testnet's passphrase.
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const OTHER_TOKEN = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
const PRICE = 0.127328
const CENTS = 100

const KINDS = [
  { kind: 'a reader spending their own deposited money', keyId: 0 },
  { kind: 'a practice reader spending a gift', keyId: 1 },
] as const

beforeEach(() => {
  // A fresh key store for each reader: keys never carry over.
  globalThis.indexedDB = new IDBFactory()
  vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
  vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
  // No override: the network's native token, committed per network.
  vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
  localStorage.clear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

let n = 0
function entryOf(over: Partial<OutboxEntry> = {}): OutboxEntry {
  n += 1
  return {
    requestId: `req-${n}`,
    userId: 'reader-user',
    articleId: 'article-1',
    passage: null,
    amountCents: CENTS,
    estimate: '0',
    priceUsd: PRICE,
    priceToken: TOKEN,
    payTo: WRITER_G,
    createdAt: Date.now(),
    meta: { articleTitle: 'A', writerName: 'W', href: null },
    ...over,
  }
}

async function readerWithKey(keyId: number) {
  const keys = createSessionKeyStore()
  const key = await keys.generate(SCOPE)
  await keys.bindKeyIds(SCOPE, [{ keyId, publicKey: key.info.publicKey }])
  const server = new FakeTabServer(new Map([[keyId, key.info.publicKey]]))
  return { server, signer: createSigner(READER) }
}

/** The stand-in server's prepare, with what a server could name instead. */
async function send(
  keyId: number,
  entry: OutboxEntry,
  names: (fair: { amount: bigint; writer: string }) => {
    amount: bigint
    writer: string
  } = (fair) => fair
) {
  const { server, signer } = await readerWithKey(keyId)
  const calls = { prepare: 0, submit: 0, saved: 0 }
  const fair = {
    amount: (maxAmountFor(CENTS, PRICE) * BigInt(10)) / BigInt(11),
    writer: WRITER_G,
  }
  const outcome = await signer.send(entry, keyId, {
    prepareTip: async (): Promise<PreparedTabTip> => {
      calls.prepare += 1
      return server.prepare({ keyId, ...names(fair) })
    },
    submitTip: async (args) => {
      calls.submit += 1
      return server.submit(args)
    },
    newRequestId: () => `req-next-${n}`,
    saveSubmit: () => {
      calls.saved += 1
      return true
    },
    renameRequest: () => {},
    sleep: async () => {},
  })
  const moved = [...server.pairs.values()].reduce(
    (sum, pair) => sum + pair.cumulative,
    BigInt(0)
  )
  return { outcome, calls, moved }
}

for (const { kind, keyId } of KINDS) {
  describe(`what the browser signs for ${kind}`, () => {
    it('signs a tip inside the bounds, and it is accepted', async () => {
      const { outcome, calls, moved } = await send(keyId, entryOf())
      expect(outcome.kind).toBe('accepted')
      expect(calls.submit).toBe(1)
      expect(moved > BigInt(0)).toBe(true)
    })

    it('signs at the bound itself', async () => {
      const { outcome } = await send(keyId, entryOf(), (fair) => ({
        ...fair,
        amount: maxAmountFor(CENTS, PRICE),
      }))
      expect(outcome).toMatchObject({ kind: 'accepted' })
    })

    it('refuses a prepare above the bound before signing; nothing moves', async () => {
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf(),
        (fair) => ({ ...fair, amount: maxAmountFor(CENTS, PRICE) + BigInt(1) })
      )
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'above_limit' })
      expect(calls.submit).toBe(0)
      expect(calls.saved).toBe(0)
      expect(moved).toBe(BigInt(0))
    })

    it('refuses a prepare to another writer before signing; nothing moves', async () => {
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf(),
        (fair) => ({ ...fair, writer: WRITER_C })
      )
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_writer' })
      expect(calls.submit).toBe(0)
      expect(moved).toBe(BigInt(0))
    })

    it('refuses a press priced for another token before any prepare', async () => {
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf({ priceToken: OTHER_TOKEN })
      )
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_token' })
      expect(calls.prepare).toBe(0)
      expect(moved).toBe(BigInt(0))
    })

    it('refuses a price outside the fixed range before any prepare', async () => {
      const { outcome, calls } = await send(keyId, entryOf({ priceUsd: 0.005 }))
      expect(outcome).toMatchObject({
        kind: 'stopped',
        reason: 'price_out_of_bounds',
      })
      expect(calls.prepare).toBe(0)
    })

    it('refuses a price far from the one this browser remembers before any prepare', async () => {
      notePrice('reader-user', PRICE, Date.now())
      const { outcome, calls } = await send(
        keyId,
        entryOf({ priceUsd: PRICE / 1.6 })
      )
      expect(outcome).toMatchObject({
        kind: 'stopped',
        reason: 'price_out_of_bounds',
      })
      expect(calls.prepare).toBe(0)
    })

    it('refuses an entry with no writer from the page (an earlier build’s) before any prepare', async () => {
      const { outcome, calls } = await send(
        keyId,
        entryOf({ payTo: undefined })
      )
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_writer' })
      expect(calls.prepare).toBe(0)
    })

    it('refuses every tip before any prepare when an override names another token than the session prices', async () => {
      vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', OTHER_TOKEN)
      const { outcome, calls } = await send(keyId, entryOf())
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_token' })
      expect(calls.prepare).toBe(0)
    })

    it('refuses every tip before any prepare when the build’s token setting is malformed', async () => {
      vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', 'xlm')
      const { outcome, calls } = await send(keyId, entryOf())
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_token' })
      expect(calls.prepare).toBe(0)
    })
  })
}
