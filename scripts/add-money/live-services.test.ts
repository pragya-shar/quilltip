import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { getFunctionName } from 'convex/server'
import type { ConvexReactClient } from 'convex/react'
import { describe, expect, it, vi } from 'vitest'

// The wallet kit reaches the browser's wallets; the tests stand in for it.
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))

import {
  asStep,
  createLiveServices,
  liveDeps,
  readDevice,
  readerKeysLock,
  sentKeyLock,
  type LiveDeps,
} from '@/lib/addMoney/live/services'
import { StepError, type PreparedRequest } from '@/lib/addMoney/services'
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import {
  CONFIRM_GRACE_MS,
  noteSentKey,
  sentKeyRequests,
} from '@/lib/addMoney/keyRequests'
import { ADD_MONEY_REFUSAL_CODES, refusalWords } from '@/lib/addMoney/refusals'
import type { LockManagerLike } from '@/lib/browser/crossTabLock'
import { browser, freeze } from './stand-ins'
import {
  cancelReservation,
  requestSettled,
  reserveKey,
  reservedHere,
  setupLock,
} from '@/lib/addMoney/keyReservation'

const PASSPHRASE = 'Test SDF Network ; September 2015'
const TAB = StrKey.encodeContract(Buffer.alloc(32, 7))
const READER = Keypair.random().publicKey()
const STRANGER = Keypair.random().publicKey()
/** A second reader, for keys of one page that belong to two readers. */
const OTHER = 'G'.padEnd(56, 'O')
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0)
const XLM = 10_000_000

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

type Calls = { name: string; args: Record<string, unknown> }[]

/** The live services on stand-ins for the server, network, wallet and keys. */
function harness(
  o: {
    context?: Partial<{
      networkPassphrase: string
      tabContractId: string
      readerAddress: string
    }>
    fee?: string
    signedHash?: string
    /** The envelope's source account; the reader by default. */
    source?: string
    connected?: string | null
    send?: { status: string; hash?: string }
    poll?: 'SUCCESS' | 'FAILED' | 'TIMEOUT'
    refuse?: Record<string, { code: string; message: string }>
    /** Two tabs of one browser share these. */
    store?: ReturnType<typeof createSessionKeyStore>
    /** null: this browser keeps no storage. */
    storage?: Storage | null
    /** This page's locks; null for a browser without them. */
    locks?: LockManagerLike | null
    /** Ends the wait for the reader's lock. */
    lockWait?: AbortSignal
    /** This page's clock; the shared NOW by default. */
    now?: () => number
    /** The envelope's hash, which differs per request. */
    hash?: string
  } = {}
) {
  const storage = o.storage === null ? null : (o.storage ?? memoryStorage())
  const locks = o.locks === undefined ? browser().open().locks : o.locks
  const store =
    o.store ??
    createSessionKeyStore({
      // A protected key: an in-page pending key is never reused (#764).
      indexedDB: new IDBFactory(),
    })
  const envelopeHash = o.hash ?? 'aa'.repeat(32)
  const calls: Calls = []
  const convex = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never)
      calls.push({ name, args })
      const refusal = o.refuse?.[name]
      if (refusal) throw Object.assign(new Error('refused'), { data: refusal })
      return {
        networkPassphrase: PASSPHRASE,
        tabContractId: TAB,
        readerAddress: READER,
        ...o.context,
      }
    }),
  } as unknown as ConvexReactClient
  const sent: string[] = []
  const deps: LiveDeps = {
    config: () =>
      ({
        passphrase: PASSPHRASE,
        tabContractId: TAB,
        rpcUrl: 'http://127.0.0.1:1',
      }) as ReturnType<LiveDeps['config']>,
    clock: async () => ({ sequence: 1_000, closedAt: NOW }),
    assemble: async () => ({
      xdr: 'UNSIGNED',
      hash: envelopeHash,
      fee: o.fee ?? '953987',
    }),
    parse: (signedXdr) => ({
      hash: signedXdr === 'SIGNED' ? (o.signedHash ?? envelopeHash) : 'x',
      source: o.source ?? READER,
    }),
    send: async (signedXdr) => {
      sent.push(signedXdr)
      return o.send ?? { status: 'PENDING', hash: 'aa'.repeat(32) }
    },
    poll: async () => o.poll ?? 'SUCCESS',
    facts: async () => ({ spendable: null, limits: null }),
    wallet: {
      getConnection: () =>
        o.connected === null
          ? null
          : {
              address: o.connected ?? READER,
              walletId: 'w',
              walletName: 'Wallet',
            },
      signTransaction: vi.fn(async () => ({ signedTxXdr: 'SIGNED' })),
    } as unknown as LiveDeps['wallet'],
    keys: () => store,
    storage: () => storage,
    locks: () => locks,
    lockWait: () => o.lockWait ?? new AbortController().signal,
    now: o.now ?? (() => NOW),
    wait: async () => {},
  }
  const services = createLiveServices(convex, deps)
  const scope = { tabContractId: TAB, readerAddress: READER }
  // Tests with no storage never read it.
  return {
    services,
    deps,
    store,
    storage: storage as Storage,
    calls,
    sent,
    scope,
  }
}

const addWithKey = {
  kind: 'add' as const,
  amount: String(80 * XLM),
  withQuickTips: true,
  balanceAfter: String(80 * XLM),
  priceUsd: 0.125,
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    return error instanceof StepError ? error.failure.kind : String(error)
  }
  return 'no error'
}

describe('the live services build only what the review shows', () => {
  for (const [field, value] of [
    ['networkPassphrase', 'Public Global Stellar Network ; September 2015'],
    ['tabContractId', StrKey.encodeContract(Buffer.alloc(32, 9))],
    ['readerAddress', STRANGER],
  ] as const)
    it(`refuses a server answer that names another ${field}`, async () => {
      const h = harness({ context: { [field]: value } })
      const error = await h.services.prepare(addWithKey, READER).catch((e) => e)
      expect(error).toBeInstanceOf(StepError)
      expect((error as StepError).failure).toMatchObject({ kind: 'refused' })
    })

  it('refuses a fee above the ceiling before the wallet is asked', async () => {
    const h = harness({ fee: (FEE_CEILING_STROOPS + BigInt(1)).toString() })
    expect(await code(h.services.prepare(addWithKey, READER))).toBe(
      'fee-too-high'
    )
    const ok = harness({ fee: FEE_CEILING_STROOPS.toString() })
    expect(await code(ok.services.prepare(addWithKey, READER))).toBe('no error')
  })

  it('registers a key held here, and never a key a request was sent for', async () => {
    const h = harness()
    const first = await h.services.prepare(addWithKey, READER)
    const held = await h.store.getByPublicKey(h.scope, first.key!.publicKey)
    expect(held).not.toBeNull()
    // Declined: the same unsent key is offered again.
    const again = await h.services.prepare(addWithKey, READER)
    expect(again.key!.publicKey).toBe(first.key!.publicKey)
    // Sent: never offered again, even while the server does not list it.
    noteSentKey(
      TAB,
      READER,
      { publicKey: first.key!.publicKey, hash: 'h', maxTime: 0 },
      h.storage
    )
    const after = await h.services.prepare(addWithKey, READER)
    expect(after.key!.publicKey).not.toBe(first.key!.publicKey)
  })
})

describe('the live services sign and send exactly what was shown', () => {
  async function prepared(h: ReturnType<typeof harness>) {
    return h.services.prepare(addWithKey, READER)
  }

  it('refuses a signed envelope whose hash is not the one shown', async () => {
    const h = harness({ signedHash: 'bb'.repeat(32) })
    expect(await code(h.services.approve(await prepared(h), READER))).toBe(
      'envelope-changed'
    )
  })

  it('refuses a request whose device key this browser does not hold', async () => {
    const h = harness()
    const p = await prepared(h)
    const other: PreparedRequest = {
      ...p,
      key: { ...p.key!, publicKey: 'cd'.repeat(32) },
    }
    expect(await code(h.services.approve(other, READER))).toBe('not-ours')
    expect(await code(h.services.approve(p, READER))).toBe('no error')
  })

  it('refuses when the wallet is on another account, or not connected', async () => {
    const h = harness({ connected: STRANGER })
    expect(await code(h.services.approve(await prepared(h), READER))).toBe(
      'wrong-account'
    )
    const none = harness({ connected: null })
    expect(
      await code(none.services.approve(await prepared(none), READER))
    ).not.toBe('no error')
  })

  it('notes a request that registers this key before sending it', async () => {
    const h = harness()
    const p = await prepared(h)
    const signed = await h.services.approve(p, READER)
    expect(await h.services.submit(signed, p)).toBe('aa'.repeat(32))
    expect(h.sent).toEqual(['SIGNED'])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([
      {
        publicKey: p.key!.publicKey,
        hash: 'aa'.repeat(32),
        maxTime: p.maxTime,
      },
    ])
  })

  it('forgets the note when the network refuses the request, or it fails', async () => {
    const refused = harness({ send: { status: 'ERROR' } })
    const p = await prepared(refused)
    const signed = await refused.services.approve(p, READER)
    expect(await code(refused.services.submit(signed, p))).toBe('failed')
    expect(sentKeyRequests(TAB, READER, refused.storage)).toEqual([])

    const failed = harness({ poll: 'FAILED' })
    const q = await prepared(failed)
    const hash = await failed.services.submit(
      await failed.services.approve(q, READER),
      q
    )
    expect(sentKeyRequests(TAB, READER, failed.storage)).toHaveLength(1)
    expect(
      await failed.services.poll(hash, q.maxTime, new AbortController().signal)
    ).toBe('FAILED')
    expect(sentKeyRequests(TAB, READER, failed.storage)).toEqual([])
  })
})

describe('the live services stop and retire keys', () => {
  it('stops a key in Quilltip first, then deletes this browser’s copy', async () => {
    const h = harness()
    const key = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 4, publicKey: key.info.publicKey },
    ])
    await h.services.stopKey(4, READER)
    expect(h.calls).toEqual([
      { name: 'tabs:prepareRevokeKey', args: { keyId: 4 } },
    ])
    expect(await h.store.get(h.scope, 4)).toBeNull()
  })

  it('keeps the key when Quilltip refuses the stop, in the reader’s words', async () => {
    const h = harness({
      refuse: {
        'tabs:prepareRevokeKey': {
          code: 'TAB_CHAIN_STATE_UNKNOWN',
          message: 'The tab ledger is not in step with the chain.',
        },
      },
    })
    const key = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 4, publicKey: key.info.publicKey },
    ])
    const error = await h.services.stopKey(4, READER).catch((e) => e)
    expect((error as StepError).failure).toEqual({
      kind: 'refused',
      message: refusalWords('TAB_CHAIN_STATE_UNKNOWN'),
    })
    expect(await h.store.get(h.scope, 4)).not.toBeNull()
  })

  it('retires every older key but the new one', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(h.calls).toEqual([
      { name: 'tabs:prepareRevokeKey', args: { keyId: 1 } },
    ])
    expect(await h.store.get(h.scope, 1)).toBeNull()
    expect(await h.store.get(h.scope, 2)).not.toBeNull()
  })

  it('never retires a key still confirming for a later request', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    // A later renewal, sent and not yet listed.
    const later = await h.store.generate(h.scope)
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: later.info.publicKey,
        hash: 'h',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(
      await h.store.getByPublicKey(h.scope, later.info.publicKey)
    ).not.toBeNull()
    expect(await h.store.get(h.scope, 1)).toBeNull()
  })

  it('keeps an older key whose stop Quilltip did not confirm, to try again', async () => {
    const h = harness({
      refuse: {
        'tabs:prepareRevokeKey': {
          code: 'TAB_CHAIN_STATE_UNKNOWN',
          message: '',
        },
      },
    })
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(await h.store.get(h.scope, 1)).not.toBeNull()
  })
})

describe('this device’s state', () => {
  const server = (keys: { keyId: number; publicKey: string | null }[] = []) =>
    keys.map((k) => ({
      ...k,
      validUntilLedger: 1_000_000,
      revoked: false,
    }))

  it('reads a key prepared for a review never sent as nothing', async () => {
    const h = harness()
    await h.services.prepare(addWithKey, READER)
    const stop = vi.fn(async () => {})
    const device = await readDevice(h.deps, stop, {
      address: READER,
      serverKeys: server(),
      ledger: { sequence: 1_000, closedAt: NOW },
    })
    expect(device.kind).toBe('none')
  })

  it('reads a sent key as confirming until it is listed, then retires the older one', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
    ])
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.submit(await h.services.approve(p, READER), p)
    const stop = vi.fn(async () => {})
    const ledger = { sequence: 1_000, closedAt: NOW }
    const confirming = await readDevice(h.deps, stop, {
      address: READER,
      serverKeys: server([{ keyId: 1, publicKey: old.info.publicKey }]),
      ledger,
    })
    // The old key still works while the new one is confirmed.
    expect(confirming.kind).toBe('ready')
    expect(stop).not.toHaveBeenCalled()
    const listed = await readDevice(h.deps, stop, {
      address: READER,
      serverKeys: server([
        { keyId: 1, publicKey: old.info.publicKey },
        { keyId: 2, publicKey: p.key!.publicKey },
      ]),
      ledger,
    })
    expect(stop).toHaveBeenCalledWith(1)
    expect(listed).toMatchObject({ kind: 'ready', keyId: 2 })
    expect(await h.store.get(h.scope, 1)).toBeNull()
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })

  it('reads a sent key as pending (confirming) when no other key works', async () => {
    const h = harness()
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.submit(await h.services.approve(p, READER), p)
    const device = await readDevice(
      h.deps,
      vi.fn(async () => {}),
      {
        address: READER,
        serverKeys: server(),
        ledger: { sequence: 1_000, closedAt: NOW },
      }
    )
    expect(device.kind).toBe('pending')
  })
})

describe('the server’s refusals in the reader’s words', () => {
  it('never shows the server’s own message', () => {
    const failure = asStep(
      Object.assign(new Error('x'), {
        data: {
          code: 'TAB_ACCOUNT_OTHER_USER',
          message: 'This address has a tab under another account.',
        },
      })
    ).failure
    expect(failure).toEqual({
      kind: 'refused',
      message: refusalWords('TAB_ACCOUNT_OTHER_USER'),
    })
  })

  it('uses none of the words readers never see', () => {
    for (const code of [...ADD_MONEY_REFUSAL_CODES, 'SOMETHING_NEW'])
      expect(refusalWords(code)).not.toMatch(/\b(tab|ledger|contract)\b/i)
  })
})

describe('one device key is registered once', () => {
  // The contract gives a second registration of one public key a new key
  // id with its own cap; until the indexer lists the first, only this
  // browser's note of sent keys can stop a second.
  async function sentOnce(poll: 'TIMEOUT' | 'FAILED') {
    const h = harness({ poll })
    const p = await h.services.prepare(addWithKey, READER)
    const hash = await h.services.submit(await h.services.approve(p, READER), p)
    const result = await h.services.poll(
      hash,
      p.maxTime,
      new AbortController().signal
    )
    return { h, p, result }
  }

  it('keeps the note when a poll only timed out: no new key while it may land, then a new one', async () => {
    let now = NOW
    const page = browser().open()
    const h = harness({ locks: page.locks, poll: 'TIMEOUT', now: () => now })
    const p = await h.services.prepare(addWithKey, READER)
    const hash = await h.services.submit(await h.services.approve(p, READER), p)
    expect(
      await h.services.poll(hash, p.maxTime, new AbortController().signal)
    ).toBe('TIMEOUT')
    expect(sentKeyRequests(TAB, READER, h.storage)).toHaveLength(1)
    // It may still register its key: no second key is offered.
    await expect(h.services.prepare(addWithKey, READER)).rejects.toMatchObject({
      failure: {
        kind: 'refused',
        message: expect.stringMatching(/still being confirmed/),
        retry: false,
      },
    })
    // Once it can no longer be confirmed, a retry uses a new key.
    now = p.maxTime * 1000 + CONFIRM_GRACE_MS + 1
    const retry = await h.services.prepare(addWithKey, READER)
    expect(retry.key!.publicKey).not.toBe(p.key!.publicKey)
  })

  it('clears the note when the network reports the request failed', async () => {
    const { h, p, result } = await sentOnce('FAILED')
    expect(result).toBe('FAILED')
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
    // Never registered: the same key may be offered again.
    const retry = await h.services.prepare(addWithKey, READER)
    expect(retry.key!.publicKey).toBe(p.key!.publicKey)
  })

  it('keeps the note when the poll was given up (the sheet closed)', async () => {
    const h = harness({ poll: 'FAILED' })
    const p = await h.services.prepare(addWithKey, READER)
    const hash = await h.services.submit(await h.services.approve(p, READER), p)
    const abort = new AbortController()
    abort.abort()
    await h.services.poll(hash, p.maxTime, abort.signal)
    expect(sentKeyRequests(TAB, READER, h.storage)).toHaveLength(1)
  })

  it('refuses a second request for a key this page already sent, and keeps the first one’s hold', async () => {
    // Two flows in one page: both prepared before either sent.
    const page = browser().open()
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const storage = memoryStorage()
    const one = harness({
      store,
      storage,
      locks: page.locks,
      hash: 'aa'.repeat(32),
    })
    const two = harness({
      store,
      storage,
      locks: page.locks,
      hash: 'bb'.repeat(32),
    })
    const first = await one.services.prepare(addWithKey, READER)
    const second = await two.services.prepare(addWithKey, READER)
    expect(second.key!.publicKey).toBe(first.key!.publicKey)
    await one.services.submit(await one.services.approve(first, READER), first)
    const error = await two.services.approve(second, READER).catch((e) => e)
    expect((error as StepError).failure).toMatchObject({
      kind: 'refused',
      retry: false,
    })
    expect(two.deps.wallet.signTransaction).not.toHaveBeenCalled()
    // The refusal let go of nothing the first request holds.
    await new Promise((done) => setTimeout(done, 0))
    expect(page.holding()).toContain(sentKeyLock(TAB, first.key!.publicKey))
    expect(one.sent.length + two.sent.length).toBe(1)
  })

  it('asks the wallet nothing when the note cannot be written, and may be tried again', async () => {
    const h = harness()
    const p = await h.services.prepare(addWithKey, READER)
    h.storage.setItem = () => {
      throw new Error('quota')
    }
    const error = await h.services.approve(p, READER).catch((e) => e)
    // Storage exists: not a missing store, and not for ever.
    expect((error as StepError).failure).toEqual({
      kind: 'refused',
      message: 'Another Quilltip tab is busy with quick tips.',
    })
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
  })

  it('frees the key when the wallet declines, so it can be asked again', async () => {
    const page = browser().open()
    const h = harness({ locks: page.locks })
    const p = await h.services.prepare(addWithKey, READER)
    vi.mocked(h.deps.wallet.signTransaction).mockRejectedValueOnce(
      new Error('declined')
    )
    await h.services.approve(p, READER).catch(() => {})
    await new Promise((done) => setTimeout(done, 0))
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
    expect(page.holding()).toEqual([])
    await h.services.submit(await h.services.approve(p, READER), p)
    expect(h.sent).toHaveLength(1)
  })

  it('lets go of the key’s hold and note when the network refuses it', async () => {
    const page = browser().open()
    const h = harness({ locks: page.locks, send: { status: 'ERROR' } })
    const p = await h.services.prepare(addWithKey, READER)
    const signed = await h.services.approve(p, READER)
    expect(page.holding()).toContain(sentKeyLock(TAB, p.key!.publicKey))
    await h.services.submit(signed, p).catch(() => {})
    await new Promise((done) => setTimeout(done, 0))
    expect(page.holding()).toEqual([])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })

  it('lets go of the key’s hold once the key is bound', async () => {
    const page = browser().open()
    const h = harness({ locks: page.locks })
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.submit(await h.services.approve(p, READER), p)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 3, publicKey: p.key!.publicKey },
    ])
    await h.services.retireAfterBind(READER)
    await new Promise((done) => setTimeout(done, 0))
    expect(page.holding()).toEqual([])
  })
})

describe('retiring keeps the newest key by the order sent', () => {
  it('keeps the key sent last, whichever page retires', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const first = await h.store.generate(h.scope)
    const second = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: first.info.publicKey },
      { keyId: 3, publicKey: second.info.publicKey },
    ])
    for (const [key, hash] of [
      [first, 'h1'],
      [second, 'h2'],
    ] as const)
      noteSentKey(
        TAB,
        READER,
        {
          publicKey: key.info.publicKey,
          hash,
          maxTime: Math.floor(NOW / 1000) + 300,
        },
        h.storage
      )
    // Retired by the sheet that sent the first key: the second is kept.
    await h.services.retireAfterBind(READER)
    expect(h.calls.map((c) => c.args.keyId).sort()).toEqual([1, 2])
    expect(await h.store.get(h.scope, 3)).not.toBeNull()
  })

  it('never deletes an unbound key that was sent, however late', async () => {
    const h = harness()
    const old = await h.store.generate(h.scope)
    const fresh = await h.store.generate(h.scope)
    const late = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 1, publicKey: old.info.publicKey },
      { keyId: 2, publicKey: fresh.info.publicKey },
    ])
    // Sent long ago, past its time bound and its grace, never listed.
    noteSentKey(
      TAB,
      READER,
      { publicKey: late.info.publicKey, hash: 'late', maxTime: 0 },
      h.storage
    )
    noteSentKey(
      TAB,
      READER,
      {
        publicKey: fresh.info.publicKey,
        hash: 'fresh',
        maxTime: Math.floor(NOW / 1000) + 300,
      },
      h.storage
    )
    await h.services.retireAfterBind(READER)
    expect(
      await h.store.getByPublicKey(h.scope, late.info.publicKey)
    ).not.toBeNull()
  })
})

describe('two pages of one browser, both at the wallet at once', () => {
  function tabs(o: { pollB?: 'FAILED' } = {}) {
    const store = createSessionKeyStore({
      // A protected key: an in-page pending key is never reused (#764).
      indexedDB: new IDBFactory(),
    })
    const storage = memoryStorage()
    return {
      storage,
      a: harness({ store, storage, hash: 'aa'.repeat(32) }),
      b: harness({ store, storage, hash: 'bb'.repeat(32), poll: o.pollB }),
    }
  }

  it('sends the key once: the second page is refused before its wallet opens', async () => {
    const { a, b } = tabs()
    const pa = await a.services.prepare(addWithKey, READER)
    const pb = await b.services.prepare(addWithKey, READER)
    expect(pb.key!.publicKey).toBe(pa.key!.publicKey)
    const sa = await a.services.approve(pa, READER)
    const error = await b.services.approve(pb, READER).catch((e) => e)
    expect((error as StepError).failure).toMatchObject({
      kind: 'refused',
      message: expect.stringMatching(/being set up in another Quilltip tab/),
      retry: false,
    })
    expect(b.deps.wallet.signTransaction).not.toHaveBeenCalled()
    await a.services.submit(sa, pa)
    expect(a.sent.length + b.sent.length).toBe(1)
  })

  it('keeps the first page’s note, so the second page clears nothing', async () => {
    const { a, b, storage } = tabs({ pollB: 'FAILED' })
    const pa = await a.services.prepare(addWithKey, READER)
    const pb = await b.services.prepare(addWithKey, READER)
    await a.services.submit(await a.services.approve(pa, READER), pa)
    await b.services.approve(pb, READER).catch(() => {})
    // Even a poll of the second page's hash finds nothing of its own.
    await b.services.poll(
      'bb'.repeat(32),
      pb.maxTime,
      new AbortController().signal
    )
    expect(sentKeyRequests(TAB, READER, storage)).toEqual([
      {
        publicKey: pa.key!.publicKey,
        hash: 'aa'.repeat(32),
        maxTime: pa.maxTime,
      },
    ])
  })
})

describe('the notes of sent keys', () => {
  it('drops none, however many requests are waiting', () => {
    const storage = memoryStorage()
    for (let i = 0; i < 25; i++)
      noteSentKey(
        TAB,
        READER,
        {
          publicKey: i.toString(16).padStart(64, '0'),
          hash: `h${i}`,
          maxTime: 0,
        },
        storage
      )
    expect(sentKeyRequests(TAB, READER, storage)).toHaveLength(25)
  })

  it('deletes this browser’s copy after a turn off confirmed on the network', async () => {
    const h = harness()
    const key = await h.store.generate(h.scope)
    await h.store.bindKeyIds(h.scope, [
      { keyId: 6, publicKey: key.info.publicKey },
    ])
    await h.services.forgetKey(6, READER)
    expect(await h.store.get(h.scope, 6)).toBeNull()
  })

  it('tells an old price in its own words', () => {
    expect(refusalWords('TAB_PRICE_UNAVAILABLE')).toBe(
      'Dollar amounts are not available right now. Try again in a few minutes.'
    )
  })
})

describe('two pages race to send one device key', () => {
  /** Two open pages of one browser whose storage lags between them. */
  function racing(o: { pollA?: 'FAILED' } = {}) {
    const store = createSessionKeyStore({
      // A protected key: an in-page pending key is never reused (#764).
      indexedDB: new IDBFactory(),
    })
    const b = browser()
    const [pa, pb] = [b.open(), b.open()]
    return {
      b,
      pages: [pa, pb] as const,
      a: harness({
        store,
        storage: pa.storage,
        locks: pa.locks,
        hash: 'aa'.repeat(32),
        poll: o.pollA,
      }),
      b2: harness({
        store,
        storage: pb.storage,
        locks: pb.locks,
        hash: 'bb'.repeat(32),
      }),
    }
  }

  async function bothPrepared(r: ReturnType<typeof racing>) {
    const pa = await r.a.services.prepare(addWithKey, READER)
    const pb = await r.b2.services.prepare(addWithKey, READER)
    expect(pb.key!.publicKey).toBe(pa.key!.publicKey)
    return { pa, pb }
  }

  it('asks one wallet when both approve at once, though neither page sees the other’s note', async () => {
    const r = racing()
    const { pa, pb } = await bothPrepared(r)
    const results = await Promise.allSettled([
      r.a.services.approve(pa, READER),
      r.b2.services.approve(pb, READER),
    ])
    const refused = results.filter((x) => x.status === 'rejected')
    expect(refused).toHaveLength(1)
    expect(
      ((refused[0] as PromiseRejectedResult).reason as StepError).failure
    ).toMatchObject({
      kind: 'refused',
      message: expect.stringMatching(/being set up in another Quilltip tab/),
      retry: false,
    })
    const signs =
      vi.mocked(r.a.deps.wallet.signTransaction).mock.calls.length +
      vi.mocked(r.b2.deps.wallet.signTransaction).mock.calls.length
    expect(signs).toBe(1)
    // The losing page's own copy of storage never learned of the note.
    const won = results[0].status === 'fulfilled'
    const loser = won ? r.pages[1] : r.pages[0]
    expect(sentKeyRequests(TAB, READER, loser.storage)).toEqual([])
  })

  it('sends the key once in either order', async () => {
    for (const first of ['a', 'b'] as const) {
      const r = racing()
      const { pa, pb } = await bothPrepared(r)
      const [x, px, y, py] =
        first === 'a' ? [r.a, pa, r.b2, pb] : [r.b2, pb, r.a, pa]
      await x.services.submit(await x.services.approve(px, READER), px)
      await expect(y.services.approve(py, READER)).rejects.toBeInstanceOf(
        StepError
      )
      expect(r.a.sent.length + r.b2.sent.length).toBe(1)
    }
  })

  it('refuses the key after the sending page closed, from the note it left', async () => {
    const r = racing()
    const { pa, pb } = await bothPrepared(r)
    await r.a.services.submit(await r.a.services.approve(pa, READER), pa)
    r.pages[0].close()
    r.pages[1].sync()
    await expect(r.b2.services.approve(pb, READER)).rejects.toMatchObject({
      failure: { kind: 'refused' },
    })
    expect(r.b2.sent).toEqual([])
  })

  it('frees the key for another page once the network reports the request failed', async () => {
    const r = racing({ pollA: 'FAILED' })
    const { pa, pb } = await bothPrepared(r)
    const hash = await r.a.services.submit(
      await r.a.services.approve(pa, READER),
      pa
    )
    expect(r.pages[0].holding()).toContain(sentKeyLock(TAB, pa.key!.publicKey))
    await r.a.services.poll(hash, pa.maxTime, new AbortController().signal)
    await new Promise((done) => setTimeout(done, 0))
    expect(r.pages[0].holding()).toEqual([])
    r.pages[1].sync()
    await r.b2.services.submit(await r.b2.services.approve(pb, READER), pb)
    expect(r.b2.sent).toHaveLength(1)
  })

  it('two pages that prepare at the same moment send one key, not two', async () => {
    const r = racing()
    // Both make a key before either is noted: two different keys.
    const [pa, pb] = await Promise.all([
      r.a.services.prepare(addWithKey, READER),
      r.b2.services.prepare(addWithKey, READER),
    ])
    await r.a.services.submit(await r.a.services.approve(pa, READER), pa)
    // Page b is refused while page a's key may still be registered.
    await expect(
      r.b2.services.prepare(addWithKey, READER)
    ).rejects.toMatchObject({
      failure: {
        kind: 'refused',
        message: expect.stringMatching(/being set up in another Quilltip tab/),
        retry: false,
      },
    })
    await expect(r.b2.services.approve(pb, READER)).rejects.toMatchObject({
      failure: { kind: 'refused', retry: false },
    })
    expect(r.a.sent.length + r.b2.sent.length).toBe(1)
  })
})

describe('a page that froze inside the reader’s lock', () => {
  it('stops the wait, sends nothing and says to try again', async () => {
    const b = browser()
    const [frozen, here] = [b.open(), b.open()]
    const ended = new AbortController()
    const h = harness({
      storage: here.storage,
      locks: here.locks,
      lockWait: ended.signal,
    })
    const p = await h.services.prepare(addWithKey, READER)
    freeze(frozen, readerKeysLock(TAB, READER))
    const approve = h.services.approve(p, READER)
    ended.abort()
    await expect(approve).rejects.toMatchObject({
      failure: {
        kind: 'refused',
        message: expect.stringMatching(/busy with quick tips/),
      },
    })
    // Trying again may work: the refusal keeps its Try again.
    expect(
      ((await approve.catch((e) => e)) as StepError).failure
    ).not.toHaveProperty('retry')
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
    expect(here.holding()).toEqual([])
  })
})

describe('a browser without locks adds money only', () => {
  it('reads the device as unable to keep a key, for want of locks', async () => {
    const h = harness({ locks: null })
    expect(
      await readDevice(h.deps, async () => null, {
        address: READER,
        serverKeys: [],
        ledger: { sequence: 1_000, closedAt: NOW },
      })
    ).toEqual({
      kind: 'storage-unavailable',
      keyId: null,
      here: [],
      cause: 'no-lock',
    })
  })

  it('makes no key and sends none', async () => {
    const h = harness({ locks: null })
    await expect(h.services.prepare(addWithKey, READER)).rejects.toMatchObject({
      failure: {
        kind: 'refused',
        message: 'This browser cannot use quick tips. An updated browser can.',
        retry: false,
      },
    })
    expect(await h.store.list(h.scope)).toEqual([])
    // A key prepared before the locks went is still never sent.
    const before = harness({ store: h.store, storage: h.storage })
    const p = await before.services.prepare(addWithKey, READER)
    await expect(h.services.approve(p, READER)).rejects.toMatchObject({
      failure: { kind: 'refused' },
    })
    expect(h.sent).toEqual([])
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })

  it('still adds money without a key', async () => {
    const h = harness({ locks: null })
    const p = await h.services.prepare(
      { ...addWithKey, withQuickTips: false },
      READER
    )
    expect(p.key).toBeNull()
    expect(
      await h.services.submit(await h.services.approve(p, READER), p)
    ).toBe('aa'.repeat(32))
    expect(h.sent).toHaveLength(1)
  })
})

describe('the setup lock ends with its setup', () => {
  async function sentFrom(
    page: ReturnType<ReturnType<typeof browser>['open']>,
    poll: 'SUCCESS' | 'TIMEOUT'
  ) {
    const h = harness({ locks: page.locks, poll })
    const p = await h.services.prepare(addWithKey, READER)
    const hash = await h.services.submit(await h.services.approve(p, READER), p)
    return { h, p, hash }
  }
  const tick = () => new Promise((done) => setTimeout(done, 0))

  it('lets another tab set up once the request is confirmed, and lets go of the key once it is bound', async () => {
    const page = browser().open()
    const { h, p, hash } = await sentFrom(page, 'SUCCESS')
    expect(page.holding()).toContain(setupLock(TAB, READER))
    await h.services.poll(hash, p.maxTime, new AbortController().signal)
    await tick()
    expect(page.holding()).not.toContain(setupLock(TAB, READER))
    expect(page.holding()).toContain(sentKeyLock(TAB, p.key!.publicKey))
    // Balance's next read binds the key: its hold goes too.
    await readDevice(h.deps, async () => {}, {
      address: READER,
      serverKeys: [
        {
          keyId: 7,
          publicKey: p.key!.publicKey,
          validUntilLedger: 1_000_000,
          revoked: false,
        },
      ],
      ledger: { sequence: 1_000, closedAt: NOW },
    })
    await tick()
    expect(page.holding()).toEqual([])
    expect(reservedHere(page.locks)).toEqual([])
  })

  it('after a time-out, keeps the setup until the request can no longer be confirmed', async () => {
    const page = browser().open()
    const { h, p, hash } = await sentFrom(page, 'TIMEOUT')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await h.services.poll(hash, p.maxTime, new AbortController().signal)
      expect(page.holding()).toContain(setupLock(TAB, READER))
      vi.advanceTimersByTime(p.maxTime * 1000 + CONFIRM_GRACE_MS - NOW - 1)
      expect(page.holding()).toContain(setupLock(TAB, READER))
      vi.advanceTimersByTime(2)
    } finally {
      vi.useRealTimers()
    }
    await tick()
    expect(page.holding()).not.toContain(setupLock(TAB, READER))
  })

  it('keeps several keys of one page apart: one ending leaves the other’s setup', async () => {
    const page = browser().open()
    const deps = {
      locks: () => page.locks,
      storage: () => page.storage,
      lockWait: () => new AbortController().signal,
      now: () => NOW,
    }
    const none = async () => new Set<string>()
    for (const [key, hash] of [
      ['aa'.repeat(32), 'h1'],
      ['bb'.repeat(32), 'h2'],
    ] as const)
      // A request of a second reader, so the first one's note never blocks.
      expect(
        await reserveKey(deps, {
          tab: TAB,
          reader: hash === 'h1' ? READER : OTHER,
          source: hash === 'h1' ? READER : OTHER,
          request: { publicKey: key, hash, maxTime: NOW / 1000 + 300 },
          bound: none,
        })
      ).toBe('reserved')
    expect(reservedHere(page.locks).sort()).toEqual([
      'aa'.repeat(32),
      'bb'.repeat(32),
    ])
    requestSettled(deps, 'aa'.repeat(32), 'SUCCESS')
    await tick()
    expect(page.holding()).not.toContain(setupLock(TAB, READER))
    expect(page.holding()).toContain(setupLock(TAB, OTHER))
    expect(page.holding()).toContain(sentKeyLock(TAB, 'aa'.repeat(32)))
  })
})

describe('approving and sending one request', () => {
  it('approves the same request twice with one note, and sends it once', async () => {
    const h = harness()
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.approve(p, READER)
    const signed = await h.services.approve(p, READER)
    expect(sentKeyRequests(TAB, READER, h.storage)).toHaveLength(1)
    await h.services.submit(signed, p)
    expect(h.sent).toHaveLength(1)
  })

  it('reserves at the send when the approval came from another sheet of this page', async () => {
    const page = browser().open()
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const storage = memoryStorage()
    const one = harness({ store, storage, locks: page.locks })
    const two = harness({ store, storage, locks: page.locks })
    const p = await one.services.prepare(addWithKey, READER)
    const signed = await one.services.approve(p, READER)
    // The approving sheet let go of its reservation; the other one sends.
    cancelReservation(
      { locks: () => page.locks, storage: () => storage },
      TAB,
      READER,
      p.key!.publicKey
    )
    // The browser frees the locks once their callbacks settle.
    await new Promise((done) => setTimeout(done, 0))
    await two.services.submit(signed, p)
    expect(two.sent).toHaveLength(1)
    expect(sentKeyRequests(TAB, READER, storage)).toHaveLength(1)
    expect(page.holding()).toContain(sentKeyLock(TAB, p.key!.publicKey))
  })

  it('names missing storage, not an old browser, where locks exist but storage does not', async () => {
    const h = harness({ storage: null })
    await expect(h.services.prepare(addWithKey, READER)).rejects.toMatchObject({
      failure: {
        kind: 'refused',
        message:
          'This browser cannot save what quick tips need on this device. Allowing site data for Quilltip, or another browser, may fix this.',
        retry: false,
      },
    })
  })

  it('waits a bounded time for the reader’s lock in the live services', async () => {
    const signal = liveDeps().lockWait()
    expect(signal.aborted).toBe(false)
    await new Promise((done) => setTimeout(done, 5_200))
    expect(signal.aborted).toBe(true)
  }, 10_000)
})

describe('one reader’s setup with two keys in one page', () => {
  it('keeps the setup until the last key of the reader is over', async () => {
    const page = browser().open()
    const deps = {
      locks: () => page.locks,
      storage: () => page.storage,
      lockWait: () => new AbortController().signal,
      now: () => NOW,
    }
    const none = async () => new Set<string>()
    // An old request past its time bound, then a new one for the reader.
    for (const [key, hash, maxTime] of [
      ['aa'.repeat(32), 'h1', NOW / 1000 - 3_600],
      ['bb'.repeat(32), 'h2', NOW / 1000 + 300],
    ] as const)
      expect(
        await reserveKey(deps, {
          tab: TAB,
          reader: READER,
          source: READER,
          request: { publicKey: key, hash, maxTime },
          bound: none,
        })
      ).toBe('reserved')
    requestSettled(deps, 'bb'.repeat(32), 'SUCCESS')
    await new Promise((done) => setTimeout(done, 0))
    // The first key's setup is not over: the lock stays.
    expect(page.holding()).toContain(setupLock(TAB, READER))
    requestSettled(deps, 'aa'.repeat(32), 'TIMEOUT')
    await new Promise((done) => setTimeout(done, 0))
    expect(page.holding()).not.toContain(setupLock(TAB, READER))
  })
})

describe('an approval the reader left', () => {
  it('blocks nothing once its page has gone: nothing was sent', async () => {
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    const a = harness({ store, storage: one.storage, locks: one.locks })
    const c = harness({
      store,
      storage: two.storage,
      locks: two.locks,
      hash: 'cc'.repeat(32),
    })
    const p = await a.services.prepare(addWithKey, READER)
    // Approved, then the page closed before the send.
    await a.services.approve(p, READER)
    expect(sentKeyRequests(TAB, READER, one.storage)[0]).toMatchObject({
      approving: true,
    })
    one.close()
    two.sync()
    expect(a.sent).toEqual([])
    // Another tab may set up at once, with a key never sent.
    const next = await c.services.prepare(addWithKey, READER)
    expect(next.key).not.toBeNull()
  })

  it('counts while the approving page is open', async () => {
    const store = createSessionKeyStore({ indexedDB: new IDBFactory() })
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    const a = harness({ store, storage: one.storage, locks: one.locks })
    const c = harness({ store, storage: two.storage, locks: two.locks })
    const p = await a.services.prepare(addWithKey, READER)
    await a.services.approve(p, READER)
    two.sync()
    await expect(c.services.prepare(addWithKey, READER)).rejects.toMatchObject({
      failure: { kind: 'refused', retry: false },
    })
  })

  it('lets go of the reservation when the flow drops a late signature', async () => {
    const page = browser().open()
    const h = harness({ locks: page.locks })
    const p = await h.services.prepare(addWithKey, READER)
    await h.services.approve(p, READER)
    h.services.drop(p, READER)
    await new Promise((done) => setTimeout(done, 0))
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
    expect(page.holding()).toEqual([])
    // A new set-up may start here at once.
    await h.services.prepare(addWithKey, READER)
  })

  it('promotes the note at the send, so it counts after the page closes', async () => {
    const h = harness()
    const p = await h.services.prepare(addWithKey, READER)
    const signed = await h.services.approve(p, READER)
    await h.services.submit(signed, p)
    expect(sentKeyRequests(TAB, READER, h.storage)[0]).not.toHaveProperty(
      'approving'
    )
  })

  it('refuses an envelope whose source is not the reader, before the wallet', async () => {
    const h = harness({ source: 'G'.padEnd(56, 'X') })
    const p = await h.services.prepare(addWithKey, READER)
    expect(await code(h.services.approve(p, READER))).toBe('not-ours')
    expect(h.deps.wallet.signTransaction).not.toHaveBeenCalled()
    expect(sentKeyRequests(TAB, READER, h.storage)).toEqual([])
  })
})

describe('a stale wallet prompt never frees a request that was sent', () => {
  async function staleThenSent(end: 'signs' | 'rejects') {
    const page = browser().open()
    const h = harness({ locks: page.locks })
    const p = await h.services.prepare(addWithKey, READER)
    let finish: (v: { signedTxXdr: string }) => void = () => {}
    let fail: (e: Error) => void = () => {}
    vi.mocked(h.deps.wallet.signTransaction).mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve as never
          fail = reject
        })
    )
    // Attempt 1 opens the wallet and is left open; attempt 2 is sent.
    const first = h.services.approve(p, READER)
    await new Promise((done) => setTimeout(done, 0))
    const signed = await h.services.approve(p, READER)
    await h.services.submit(signed, p)
    expect(h.sent).toHaveLength(1)
    // Then attempt 1 ends, and the flow drops what it brings.
    if (end === 'signs') {
      finish({ signedTxXdr: 'SIGNED' })
      await first
      h.services.drop(p, READER)
    } else {
      fail(new Error('declined'))
      await first.catch(() => {})
    }
    await new Promise((done) => setTimeout(done, 0))
    expect(sentKeyRequests(TAB, READER, h.storage)).toHaveLength(1)
    expect(page.holding()).toContain(sentKeyLock(TAB, p.key!.publicKey))
  }

  it('when the stale prompt signs late', () => staleThenSent('signs'))
  it('when the stale prompt is declined late', () => staleThenSent('rejects'))
})
