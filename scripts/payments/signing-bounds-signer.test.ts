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
import {
  createLocalLedger,
  createSessionKeyStore,
  receiptLeafHex,
} from '@/lib/stellar/v2/tab'
import { FIRST_TIP_FOR_MS } from '@/lib/payments/firstTipRequest'
import { createSigner } from '@/lib/payments/live/signer'
import {
  maxAmountFor,
  minAmountFor,
  notePrice,
} from '@/lib/payments/signBounds'
import { centsToBaseUnits } from '@/lib/payments/money'
import {
  createOutbox,
  type OutboxEntry,
  type SignBase,
} from '@/lib/payments/outbox'
import { createSendQueue } from '@/lib/payments/send-queue'
import type { JobStatus } from '@/lib/payments/tip-machine'
import type { PreparedTabTip, SubmitTipArgs } from '@/lib/stellar/v2/tab'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'

// The testnet native token: the shared vectors sign under testnet's passphrase.
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const OTHER_TOKEN = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
const PRICE = 0.127328
const CENTS = 100
const BOUND = maxAmountFor(CENTS, PRICE)
/** The receipt's article, as Core derives it for the page's writer. */
const ARTICLE = bytesToHex(articleId(WRITER_G, articleRef('article-1')))
/** A refusal shaped as Convex sends it. */
const refusal = (code: string) =>
  Object.assign(new Error(code), { data: { code, message: null } })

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

async function readerWithKeys(keyIds: number[]) {
  const keys = createSessionKeyStore()
  const map = new Map<number, string>()
  for (const keyId of keyIds) {
    const key = await keys.generate(SCOPE)
    await keys.bindKeyIds(SCOPE, [{ keyId, publicKey: key.info.publicKey }])
    map.set(keyId, key.info.publicKey)
  }
  return { server: new FakeTabServer(map), signer: createSigner(READER) }
}

const movedBy = (server: FakeTabServer) =>
  [...server.pairs.values()].reduce((sum, p) => sum + p.cumulative, BigInt(0))

/** The stand-in server's prepare, with what a server could name instead. */
async function send(
  keyId: number,
  entry: OutboxEntry,
  names: (fair: { amount: bigint; writer: string }) => {
    amount: bigint
    writer: string
    articleId?: string
    keyId?: number
  } = (fair) => fair,
  /** The prepare as the server sends it, for fields `names` cannot name. */
  edit: (prepared: PreparedTabTip) => PreparedTabTip = (prepared) => prepared
) {
  const { server, signer } = await readerWithKey(keyId)
  const calls = {
    prepare: 0,
    submit: 0,
    saved: 0,
    bases: [] as SignBase[],
    closed: 0,
  }
  const fair = {
    amount: (BOUND * BigInt(10)) / BigInt(11),
    writer: WRITER_G,
  }
  const outcome = await signer.send(entry, keyId, {
    prepareTip: async (): Promise<PreparedTabTip> => {
      calls.prepare += 1
      const named = names(fair)
      return edit(
        await server.prepare({
          keyId: named.keyId ?? keyId,
          amount: named.amount,
          writer: named.writer,
          articleId: named.articleId ?? ARTICLE,
        })
      )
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
    noteSignBase: (base) => {
      calls.bases.push(base)
      return true
    },
    renameRequest: () => {},
    releasePrepare: async () => {
      calls.closed += 1
      return true
    },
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

    it('signs at the floor itself', async () => {
      const { outcome } = await send(keyId, entryOf(), (fair) => ({
        ...fair,
        amount: minAmountFor(CENTS, PRICE),
      }))
      expect(outcome).toMatchObject({ kind: 'accepted' })
    })

    it('refuses a prepare below the floor before signing, as a price that rose; nothing moves', async () => {
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf(),
        (fair) => ({ ...fair, amount: minAmountFor(CENTS, PRICE) - BigInt(1) })
      )
      expect(outcome).toMatchObject({
        kind: 'stopped',
        reason: 'below_limit',
      })
      expect(calls.submit).toBe(0)
      expect(calls.saved).toBe(0)
      expect(calls.bases).toHaveLength(0)
      expect(moved).toBe(BigInt(0))
    })

    // The floor runs after the prepare's own checks: a prepare that is not
    // a well-formed tip, or names another writer, keeps its own reason.
    for (const [amount, reason] of [
      ['0', 'malformed'],
      ['', 'malformed'],
      ['-5', 'malformed'],
      ['1e3', 'malformed'],
    ] as const)
      it(`refuses a prepare naming ${JSON.stringify(amount)} as ${reason}, not as the price; nothing moves`, async () => {
        const { outcome, calls, moved } = await send(
          keyId,
          entryOf(),
          (fair) => fair,
          (prepared) => ({ ...prepared, amount })
        )
        expect(outcome).toMatchObject({ kind: 'stopped', reason })
        expect(calls.submit).toBe(0)
        expect(calls.saved).toBe(0)
        expect(moved).toBe(BigInt(0))
      })

    it('refuses a prepare below the floor to another writer as another writer; nothing moves', async () => {
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf(),
        (fair) => ({
          ...fair,
          writer: WRITER_C,
          amount: minAmountFor(CENTS, PRICE) - BigInt(1),
        })
      )
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_writer' })
      expect(calls.submit).toBe(0)
      expect(moved).toBe(BigInt(0))
    })

    it('a press at the remembered price whose prepare comes back at three times it: nothing is signed', async () => {
      // The press is made at the price this page shows and remembers; the
      // session's new price arrives before the prepare's answer, and the
      // server prices the $1 at it: a third of the lumens pressed for.
      const pressed = 0.121279
      const atPrepare = 0.363837
      notePrice(READER, pressed, Date.now() - 1_000)
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf({ priceUsd: pressed }),
        (fair) => ({ ...fair, amount: centsToBaseUnits(CENTS, atPrepare) })
      )
      expect(centsToBaseUnits(CENTS, atPrepare)).toBe(BigInt(27_484_835))
      expect(centsToBaseUnits(CENTS, pressed)).toBe(BigInt(82_454_505))
      expect(outcome).toMatchObject({
        kind: 'stopped',
        reason: 'below_limit',
      })
      expect(calls.prepare).toBe(1)
      expect(calls.submit).toBe(0)
      expect(calls.saved).toBe(0)
      expect(moved).toBe(BigInt(0))
    })

    it("a first tip's entry at its press price, for a reader with no price memory: a prepare at 3P or P/3 is refused, nothing signed", async () => {
      // The press was made while the account opened; its price P is on the
      // entry (PaymentsEngine: pressPriceUsd). The new reader's browser
      // remembers no price, so only the press's own bounds judge it.
      const pressed = 0.121279
      const results = []
      for (const atPrepare of [pressed * 3, pressed / 3]) {
        const { outcome, calls, moved } = await send(
          keyId,
          entryOf({ priceUsd: pressed }),
          (fair) => ({ ...fair, amount: centsToBaseUnits(CENTS, atPrepare) })
        )
        results.push({
          reason: (outcome as { reason?: string }).reason,
          prepare: calls.prepare,
          submit: calls.submit,
          saved: calls.saved,
          moved,
        })
      }
      // Each was prepared first, so the server has compared the press with the
      // reader's other tips by then.
      const stopped = { prepare: 1, submit: 0, saved: 0, moved: BigInt(0) }
      expect(results).toEqual([
        { reason: 'below_limit', ...stopped },
        { reason: 'above_limit', ...stopped },
      ])
    })

    // The price moved by more than the bounds allow, and this browser has seen
    // it. It still asks for the prepare: only the server knows of another tip.
    for (const [way, by, reason] of [
      ['rose', 1.3, 'below_limit'],
      ['fell', 1 / 1.3, 'above_limit'],
    ] as const)
      it(`the price ${way} since the press, and another tip came between: the server's refusal ends it, not the price; nothing is signed`, async () => {
        const pressed = 0.121279
        notePrice(READER, pressed * by, Date.now() - 1_000)
        const entry = () => entryOf({ priceUsd: pressed })
        const crossed = await send(keyId, entry(), () => {
          throw refusal('TAB_TIP_CROSSED')
        })
        expect(crossed.outcome).toMatchObject({
          kind: 'refused',
          code: 'TAB_TIP_CROSSED',
        })
        // The same press with no tip between is the price's own stop.
        const alone = await send(keyId, entry(), (fair) => ({
          ...fair,
          amount: centsToBaseUnits(CENTS, pressed * by),
        }))
        expect(alone.outcome).toMatchObject({ kind: 'stopped', reason })
        for (const { calls, moved } of [crossed, alone]) {
          expect(calls).toMatchObject({ prepare: 1, submit: 0, saved: 0 })
          expect(calls.bases).toEqual([])
          expect(moved).toBe(BigInt(0))
        }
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
      notePrice(READER, PRICE, Date.now())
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

    it('signs one voucher for a press: a submit the server keeps but refuses never leads to a second', async () => {
      const { server, signer } = await readerWithKey(keyId)
      let prepares = 0
      const outcome = await signer.send(entryOf(), keyId, {
        prepareTip: async () => {
          prepares += 1
          return server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          })
        },
        submitTip: async (args: SubmitTipArgs) => {
          // Kept by the server, refused to the browser.
          server.submit(args)
          throw refusal('TAB_STALE_PREPARE')
        },
        newRequestId: () => `req-next-${n}`,
        saveSubmit: () => true,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      })
      expect(outcome).toMatchObject({
        kind: 'refused',
        code: 'TAB_STALE_PREPARE',
      })
      expect(prepares).toBe(1)
      expect(movedBy(server) <= BOUND).toBe(true)
    })

    it('forgets a refused voucher: a later prepare that shows it as accepted stops the key', async () => {
      const { server, signer } = await readerWithKey(keyId)
      const deps = (submit: (args: SubmitTipArgs) => Promise<never>) => ({
        prepareTip: async () =>
          server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          }),
        submitTip: submit,
        newRequestId: () => `req-next-${++n}`,
        saveSubmit: () => true,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      })
      await signer.send(
        entryOf(),
        keyId,
        deps(async (args) => {
          server.submit(args)
          throw refusal('TAB_STALE_PREPARE')
        })
      )
      const kept = movedBy(server)
      const second = await signer.send(
        entryOf(),
        keyId,
        deps(async (args) => server.submit(args) as never)
      )
      // The server's state holds a voucher this browser was told was
      // refused: nothing more is signed on top of it.
      expect(second.kind).not.toBe('accepted')
      expect(movedBy(server)).toBe(kept)
    })

    it('resumes a press without a new signature: the same voucher, at most one', async () => {
      const { server, signer } = await readerWithKey(keyId)
      const outbox = createOutbox()
      const reports: Array<[string, JobStatus]> = []
      const binding = { userId: 'reader-user', readerAddress: READER }
      let signedSubmits = 0
      const q = createSendQueue(binding, {
        context: () => ({ binding, signer, keyId }),
        outbox,
        convex: {
          prepareTip: (async () =>
            server.prepare({
              keyId,
              writer: WRITER_G,
              amount: BOUND,
              articleId: ARTICLE,
            })) as never,
          submitTip: (async (args: SubmitTipArgs) => {
            signedSubmits += 1
            try {
              server.submit(args)
            } catch {
              // The same voucher again: already kept.
            }
            // Kept, then refused with a code this browser does not list.
            throw refusal('TAB_TRY_LATER')
          }) as never,
        },
        newRequestId: () => `fresh-${++n}`,
        report: (id, job) => reports.push([id, job]),
        lock: async (_name, fn) => ({ ran: true, value: await fn() }),
        locksSupported: () => true,
      })
      const press = entryOf()
      outbox.put(press)
      for (let resume = 0; resume < 5; resume++) {
        const current = outbox.list(binding.userId)[0]
        if (!current) break
        q.enqueue(current)
        await q.idle()
      }
      // Every resume sent the one saved voucher again; none signed another.
      expect(signedSubmits).toBeGreaterThan(1)
      expect(movedBy(server) <= BOUND).toBe(true)
      expect(reports.at(-1)?.[1]).toEqual({ status: 'checking' })
    })

    it('a page killed after reserving but before saving the signature cannot sign again', async () => {
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf({
          signBase: { keyId, writer: WRITER_G, cumulative: '0' },
        })
      )
      expect(outcome.kind).toBe('unconfirmed')
      expect(calls.saved).toBe(0)
      expect(calls.submit).toBe(0)
      expect(moved).toBe(BigInt(0))
    })

    it('refuses a later signature for a press above its saved base plus the bound', async () => {
      const { outcome, calls, moved } = await send(
        keyId,
        entryOf({
          // A resumed press: its first signature was at cumulative 0.
          signBase: { keyId, writer: WRITER_G, cumulative: '0' },
        }),
        (fair) => ({ ...fair, amount: BOUND + BigInt(1) })
      )
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'above_limit' })
      expect(calls.submit).toBe(0)
      expect(moved).toBe(BigInt(0))
    })

    it('saves the pair before the press’s first signature, from the ledger’s matched state', async () => {
      const expiresAt = 1_811_234_567_890
      const ok = await send(keyId, entryOf(), undefined, (prepared) => ({
        ...prepared,
        expiresAt,
      }))
      expect(ok.calls.bases).toEqual([
        { keyId, writer: WRITER_G, cumulative: '0', expiresAt },
      ])
    })

    it('signs nothing when the press’s base cannot be saved', async () => {
      const { server, signer } = await readerWithKey(keyId)
      let submits = 0
      const unsaved = await signer
        .send(entryOf(), keyId, {
          prepareTip: async () =>
            server.prepare({
              keyId,
              writer: WRITER_G,
              amount: BOUND,
              articleId: ARTICLE,
            }),
          submitTip: async (args) => {
            submits += 1
            return server.submit(args)
          },
          newRequestId: () => `req-next-${n}`,
          saveSubmit: () => true,
          noteSignBase: () => false,
          renameRequest: () => {},
          sleep: async () => {},
        })
        .catch((error: { data?: { code?: string } }) => error.data?.code)
      expect(unsaved).toBe('NOT_SENT')
      expect(submits).toBe(0)
    })

    describe('a phone that slept while the tip was being prepared', () => {
      // Only the wall clock moves in a sleep: every timer of the page stands
      // still in it, so none of them can end the tip.
      beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
      afterEach(() => vi.useRealTimers())
      const sleptFor = (ms: number, over: Partial<OutboxEntry> = {}) =>
        send(keyId, entryOf(over), (fair) => {
          vi.setSystemTime(Date.now() + ms)
          return fair
        })
      const nothing = { submit: 0, saved: 0, bases: [], closed: 1 }

      it('a second under four minutes: the tip is sent', async () => {
        const { outcome, calls } = await sleptFor(FIRST_TIP_FOR_MS - 1_000)
        expect(outcome.kind).toBe('accepted')
        expect(calls).toMatchObject({ prepare: 1, submit: 1, closed: 0 })
      })

      it.each([
        ['four minutes', FIRST_TIP_FOR_MS],
        ['twenty minutes', 20 * 60_000],
        ['a clock set back meanwhile', -5_000],
      ])('%s: nothing is signed, and its prepare is closed', async (_n, ms) => {
        const { outcome, calls, moved } = await sleptFor(ms)
        expect(outcome).toMatchObject({
          kind: 'refused',
          code: 'TAB_PREPARE_EXPIRED',
        })
        expect(calls).toMatchObject({ prepare: 1, ...nothing })
        expect(moved).toBe(BigInt(0))
      })

      // Pressed 3.5 minutes before this send, as a first tip can be.
      it.each([
        ['29 seconds more: the tip is sent', 29_000, { kind: 'accepted' }],
        [
          '30 seconds more: nothing is signed',
          30_000,
          { code: 'TAB_PREPARE_EXPIRED' },
        ],
      ])(
        'the time counts from the press that started it, not from the send, %s',
        async (_name, ms, ended) => {
          const pressedAt = Date.now() - (FIRST_TIP_FOR_MS - 30_000)
          const { outcome, calls } = await sleptFor(ms, { pressedAt })
          expect(outcome).toMatchObject(ended)
          expect(calls.submit).toBe(ms < 30_000 ? 1 : 0)
        }
      )

      it('a later press on the same tip counts from that press', async () => {
        const { outcome } = await send(
          keyId,
          entryOf({
            createdAt: Date.now() - 20 * 60_000,
            pressedAt: Date.now(),
          })
        )
        expect(outcome.kind).toBe('accepted')
      })

      it('a voucher that was signed before it is still sent, however long it slept', async () => {
        const signed = entryOf()
        const { server, signer } = await readerWithKey(keyId)
        const submits: SubmitTipArgs[] = []
        const run = (entry: OutboxEntry, answer: boolean) =>
          signer.send(entry, keyId, {
            prepareTip: async () =>
              server.prepare({
                keyId,
                writer: WRITER_G,
                amount: BOUND,
                articleId: ARTICLE,
              }),
            submitTip: async (args) => {
              submits.push(args)
              if (!answer) throw new TypeError('Failed to fetch')
              return server.submit(args)
            },
            newRequestId: () => `req-next-${n}`,
            saveSubmit: (_id, submit) => {
              signed.submit = submit
              return true
            },
            noteSignBase: () => true,
            renameRequest: () => {},
            sleep: async () => {},
          })
        expect((await run(signed, false)).kind).toBe('unconfirmed')
        vi.setSystemTime(Date.now() + 20 * 60_000)
        expect((await run(signed, true)).kind).toBe('accepted')
        expect(new Set(submits.map((s) => s.signature)).size).toBe(1)
      })
    })

    it('refuses a prepare under another key this browser holds than the press asked for', async () => {
      const other = keyId === 0 ? 1 : 0
      const { server, signer } = await readerWithKeys([keyId, other])
      let submits = 0
      const outcome = await signer.send(entryOf(), keyId, {
        prepareTip: async () =>
          server.prepare({
            keyId: other,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          }),
        submitTip: async (args) => {
          submits += 1
          return server.submit(args)
        },
        newRequestId: () => `req-next-${n}`,
        saveSubmit: () => true,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      })
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_key' })
      expect(submits).toBe(0)
    })

    it('refuses a receipt for another article than the one pressed', async () => {
      const { outcome, calls } = await send(keyId, entryOf(), (fair) => ({
        ...fair,
        articleId: 'ab'.repeat(32),
      }))
      expect(outcome).toMatchObject({
        kind: 'stopped',
        reason: 'wrong_article',
      })
      expect(calls.submit).toBe(0)
    })

    for (const falseBase of [false, true])
      it(`pays one bound when the page reloads between signing and saving (first prepare ${falseBase ? 'names a false base' : 'is honest'})`, async () => {
        const { server, signer } = await readerWithKey(keyId)
        const binding = { userId: 'reader-user', readerAddress: READER }
        const press = entryOf()
        const shared = createOutbox()
        shared.put(press)
        let poisoned = falseBase
        let signedPrepare: PreparedTabTip | null = null
        const prepare = () => {
          const p = server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          })
          if (poisoned) {
            poisoned = false
            // A cumulative this browser never signed.
            const before = BigInt(10) ** BigInt(12)
            return {
              ...p,
              cumulativeBefore: before.toString(),
              receipt: {
                ...p.receipt,
                cumulativeAfter: (before + BOUND).toString(),
              },
            }
          }
          signedPrepare = p
          return p
        }
        const queueOver = (outbox: ReturnType<typeof createOutbox>) =>
          createSendQueue(binding, {
            context: () => ({ binding, signer, keyId }),
            outbox,
            convex: {
              prepareTip: (async () => prepare()) as never,
              submitTip: (async (args: SubmitTipArgs) =>
                server.submit(args)) as never,
            },
            newRequestId: () => `fresh-${++n}`,
            report: () => {},
            lock: async (_name, fn) => ({ ran: true, value: await fn() }),
            locksSupported: () => true,
          })
        // The first page signs, then goes away before the submit is saved:
        // its saves of the submit fail, and nothing it removes is removed.
        const dying = {
          ...shared,
          update: (id: string, patch: Partial<OutboxEntry>) => {
            if (patch.submit) throw new Error('page closed')
            return shared.update(id, patch)
          },
          remove: () => true,
        } as ReturnType<typeof createOutbox>
        const first = queueOver(dying)
        first.enqueue(shared.list(binding.userId)[0]!)
        await first.idle()
        // The server shows the voucher it prepared as accepted, and
        // prepares one more bound on top.
        const leaf = receiptLeafHex(signedPrepare!.receipt)
        const pair = server.pairs.get(`${keyId}|${WRITER_G}`)!
        pair.leaves = [leaf]
        pair.cumulative = BigInt(signedPrepare!.receipt.cumulativeAfter)
        pair.seq = 1
        // After the reload: a new page, the same stored entry.
        const resumed = queueOver(createOutbox())
        const kept = shared.list(binding.userId)[0]
        expect(kept?.signBase).toEqual({
          keyId,
          writer: WRITER_G,
          cumulative: '0',
          expiresAt: signedPrepare!.expiresAt,
        })
        resumed.enqueue(kept!)
        await resumed.idle()
        const settleable = [...server.accepted.values()].reduce(
          (m, a) =>
            BigInt(a.voucher.cumulative) > m ? BigInt(a.voucher.cumulative) : m,
          BigInt(0)
        )
        expect(settleable <= BOUND).toBe(true)
      })

    it('refuses a resumed press under another key than its base', async () => {
      const other = keyId === 0 ? 1 : 0
      const { outcome, calls } = await send(
        keyId,
        entryOf({
          signBase: { keyId: other, writer: WRITER_G, cumulative: '0' },
        })
      )
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'above_limit' })
      expect(calls.submit).toBe(0)
    })

    it('forgets a voucher only on a confirmed refusal: one the server may have accepted stays', async () => {
      const { server, signer } = await readerWithKey(keyId)
      const deps = (submit: (args: SubmitTipArgs) => Promise<never>) => ({
        prepareTip: async () =>
          server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          }),
        submitTip: submit,
        newRequestId: () => `req-next-${++n}`,
        saveSubmit: () => true,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      })
      await signer.send(
        entryOf(),
        keyId,
        deps(async (args) => {
          server.submit(args)
          // Not a confirmed refusal: a receipt exists for this reference.
          throw refusal('TAB_DUPLICATE_REFERENCE')
        })
      )
      // The next press, on top of the voucher the server did accept.
      const second = await signer.send(
        entryOf(),
        keyId,
        deps(async (args) => server.submit(args) as never)
      )
      expect(second.kind).toBe('accepted')
    })

    it.each([
      ['TAB_NOT_ACCEPTED', 'refused'],
      ['TAB_TIP_PENDING', 'unconfirmed'],
      ['TAB_FIRST_TIP_HELD', 'unconfirmed'],
      ['TAB_OVER_BALANCE', 'unconfirmed'],
    ] as const)(
      'keeps the signed leaf on %s when the server may already have accepted it',
      async (code, kind) => {
        const { server, signer } = await readerWithKey(keyId)
        const press = entryOf()
        let saved: OutboxEntry = press
        let prepares = 0
        const signatures: string[] = []
        const submissions: SubmitTipArgs[] = []
        const deps: Parameters<typeof signer.send>[2] = {
          prepareTip: async () => {
            prepares++
            return server.prepare({
              keyId,
              writer: WRITER_G,
              amount: BOUND,
              articleId: ARTICLE,
            })
          },
          submitTip: async (args) => {
            submissions.push(args)
            if (submissions.length === 1) {
              server.submit(args)
              throw refusal('TAB_TRY_LATER')
            }
            throw refusal(code)
          },
          releasePrepare: async () => false,
          noteSignBase: (signBase) => {
            saved = { ...saved, signBase }
            return true
          },
          saveSubmit: (_, submit) => {
            signatures.push(submit.signature)
            saved = { ...saved, submit }
            return true
          },
          renameRequest: () => {
            throw Error('another request')
          },
          newRequestId: () => {
            throw Error('another press')
          },
        }
        await signer.send(press, keyId, deps)
        const before = await held()
        expect(before).toHaveLength(1)
        expect(saved.submit).toBeDefined()
        const replay = await createSigner(READER).send(saved, keyId, deps)
        expect(replay.kind).toBe(kind)
        expect(prepares).toBe(1)
        expect(submissions).toEqual([saved.submit, saved.submit])
        expect(signatures).toEqual([saved.submit!.signature])
        expect(await held()).toEqual(before)
        expect(movedBy(server)).toBe(BOUND)

        // After reconciliation a deliberate second press can build on
        // the first receipt, using the same key and one more signature.
        const second = await createSigner(READER).send(entryOf(), keyId, {
          ...deps,
          submitTip: async (args) => {
            submissions.push(args)
            return server.submit(args)
          },
        })
        expect(second.kind).toBe('accepted')
        expect(prepares).toBe(2)
        expect(submissions).toHaveLength(3)
        expect(signatures).toEqual([
          submissions[0]!.signature,
          submissions[2]!.signature,
        ])
        expect(new Set(signatures).size).toBe(2)
        expect(server.accepted.size).toBe(2)
        expect(movedBy(server)).toBe(BOUND * BigInt(2))
      }
    )

    it('never forgets a committed voucher', async () => {
      const ok = await send(keyId, entryOf())
      expect(ok.outcome.kind).toBe('accepted')
      const ledger = createLocalLedger()
      const before = await ledger.read(SCOPE, keyId, WRITER_G)
      const prepareId = before!.signed[0]!.prepareId
      await ledger.forgetPending(SCOPE, keyId, WRITER_G, prepareId)
      const after = await ledger.read(SCOPE, keyId, WRITER_G)
      expect(after!.signed.map((e) => e.prepareId)).toContain(prepareId)
      expect(after!.committed).toEqual(before!.committed)
    })

    it('refuses an override whose checksum is wrong, though it looks like a contract id', async () => {
      const last = TOKEN.at(-1) === 'A' ? 'B' : 'A'
      const bad = TOKEN.slice(0, -1) + last
      vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', bad)
      // The session priced that same id, and the press recorded it.
      const { outcome, calls } = await send(keyId, entryOf({ priceToken: bad }))
      expect(outcome).toMatchObject({ kind: 'stopped', reason: 'wrong_token' })
      expect(calls.prepare).toBe(0)
    })

    it('forgets a voucher whose save failed: a later press never carries it, though the server claims it', async () => {
      const { server, signer } = await readerWithKey(keyId)
      let firstPrepared: PreparedTabTip | null = null
      const common = {
        newRequestId: () => `req-next-${++n}`,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      }
      // Press 1: signed, then its save fails: nothing is sent.
      const first = await signer.send(entryOf(), keyId, {
        ...common,
        prepareTip: async () => {
          firstPrepared = server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          })
          return firstPrepared
        },
        submitTip: async (args: SubmitTipArgs) => server.submit(args),
        saveSubmit: () => false,
      })
      expect(first).toMatchObject({ kind: 'refused', code: 'NOT_SENT' })
      // Press 2: the server claims press 1's voucher and prepares a bound
      // on top of it.
      const pair = server.pairs.get(`${keyId}|${WRITER_G}`)!
      pair.leaves = [receiptLeafHex(firstPrepared!.receipt)]
      pair.cumulative = BigInt(firstPrepared!.receipt.cumulativeAfter)
      pair.seq = 1
      await signer.send(entryOf(), keyId, {
        ...common,
        prepareTip: async () =>
          server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          }),
        submitTip: async (args: SubmitTipArgs) => server.submit(args),
        saveSubmit: () => true,
      })
      const settleable = [...server.accepted.values()].reduce(
        (m, a) =>
          BigInt(a.voucher.cumulative) > m ? BigInt(a.voucher.cumulative) : m,
        BigInt(0)
      )
      expect(settleable <= BOUND).toBe(true)
    })

    for (const code of ['NOT_SENT', 'NOT_THIS_READER', 'NO_ANSWER'])
      it(`does not forget a voucher whose submit the server answers with ${code}, a code only this device makes`, async () => {
        const { server, signer } = await readerWithKey(keyId)
        const common = {
          prepareTip: async () =>
            server.prepare({
              keyId,
              writer: WRITER_G,
              amount: BOUND,
              articleId: ARTICLE,
            }),
          newRequestId: () => `req-next-${++n}`,
          saveSubmit: () => true,
          noteSignBase: () => true,
          renameRequest: () => {},
          sleep: async () => {},
        }
        // The submit was called, so the voucher left: the server kept it
        // and answered with a device's code.
        await signer.send(entryOf(), keyId, {
          ...common,
          submitTip: async (args: SubmitTipArgs) => {
            server.submit(args)
            throw refusal(code)
          },
        })
        // The next press, on top of the voucher the server kept: the ledger
        // still holds it, so it is promoted and the press goes through.
        const second = await signer.send(entryOf(), keyId, {
          ...common,
          submitTip: async (args: SubmitTipArgs) => server.submit(args),
        })
        expect(second.kind).toBe('accepted')
      })

    it('never forgets a replayed voucher as unsent: an earlier page may have sent it', async () => {
      const { server, signer } = await readerWithKey(keyId)
      let firstId = ''
      const common = {
        newRequestId: () => `req-next-${++n}`,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      }
      // Press 1: sent and kept by the server; every answer is lost.
      await signer.send(entryOf(), keyId, {
        ...common,
        prepareTip: async () => {
          const p = server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          })
          firstId = p.prepareId
          return p
        },
        submitTip: async (args: SubmitTipArgs) => {
          try {
            server.submit(args)
          } catch {
            // Kept already.
          }
          throw new Error('connection lost')
        },
        saveSubmit: () => true,
      })
      // Press 2: the server answers with press 1's prepared row, so the
      // browser replays press 1's signature; its save then fails.
      const replayed = await signer.send(entryOf(), keyId, {
        ...common,
        prepareTip: async () => server.prepareAgain(firstId),
        submitTip: async (args: SubmitTipArgs) => server.submit(args),
        saveSubmit: () => false,
      })
      expect(replayed).toMatchObject({ kind: 'refused', code: 'NOT_SENT' })
      // Press 3, on top of the voucher press 1 sent: still in the ledger.
      const third = await signer.send(entryOf(), keyId, {
        ...common,
        prepareTip: async () =>
          server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          }),
        submitTip: async (args: SubmitTipArgs) => server.submit(args),
        saveSubmit: () => true,
      })
      expect(third.kind).toBe('accepted')
    })

    it('forgets only the exact unsent voucher, never another the server named with the same prepare id', async () => {
      const { server, signer } = await readerWithKey(keyId)
      let first: PreparedTabTip | null = null
      const common = {
        newRequestId: () => `req-next-${++n}`,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      }
      // Press 1: its voucher leaves the device; every answer is lost.
      await signer.send(entryOf(), keyId, {
        ...common,
        prepareTip: async () => {
          first = server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          })
          return first
        },
        submitTip: async () => {
          throw new Error('connection lost')
        },
        saveSubmit: () => true,
      })
      const sentLeaf = receiptLeafHex(first!.receipt)
      // Press 2: another voucher at the same sequence, under press 1's
      // prepare id; its save fails, so it is forgotten, and only it.
      await signer.send(entryOf(), keyId, {
        ...common,
        prepareTip: async () => ({
          ...server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND / BigInt(2),
            articleId: ARTICLE,
          }),
          prepareId: first!.prepareId,
          seq: 1,
          cumulativeBefore: '0',
          leafHashes: [],
        }),
        submitTip: async (args: SubmitTipArgs) => server.submit(args),
        saveSubmit: () => false,
      })
      const record = await createLocalLedger().read(SCOPE, keyId, WRITER_G)
      // Press 1's voucher, which left, is still held.
      expect(
        record!.signed.some(
          (e) => e.prepareId === first!.prepareId && e.leafHash === sentLeaf
        )
      ).toBe(true)
      expect(record!.signed).toHaveLength(1)
    })

    /** Press 1: its voucher leaves the device and every answer is lost. */
    const sendAndLose = async (
      signer: ReturnType<typeof createSigner>,
      server: FakeTabServer
    ) => {
      let sent: PreparedTabTip | null = null
      await signer.send(entryOf(), keyId, {
        prepareTip: async () =>
          (sent = server.prepare({
            keyId,
            writer: WRITER_G,
            amount: BOUND,
            articleId: ARTICLE,
          })),
        submitTip: async () => {
          throw new Error('connection lost')
        },
        newRequestId: () => `req-next-${++n}`,
        saveSubmit: () => true,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      })
      return sent!
    }
    /** Press 2: another voucher at the same sequence, refused at submit. */
    const refuseAnother = async (
      signer: ReturnType<typeof createSigner>,
      server: FakeTabServer,
      prepareId?: string
    ) => {
      // A server that shows the pair as if press 1 never left.
      const hiding = new FakeTabServer(server.publicKeys)
      const other = hiding.prepare({
        keyId,
        writer: WRITER_G,
        amount: BOUND,
        articleId: ARTICLE,
        clientRef: 'ff'.repeat(16),
      })
      return signer.send(entryOf(), keyId, {
        prepareTip: async () => (prepareId ? { ...other, prepareId } : other),
        submitTip: async () => {
          throw refusal('TAB_STALE_PREPARE')
        },
        newRequestId: () => `req-next-${++n}`,
        saveSubmit: () => true,
        noteSignBase: () => true,
        renameRequest: () => {},
        sleep: async () => {},
      })
    }
    const held = async () =>
      (await createLocalLedger().read(SCOPE, keyId, WRITER_G))?.signed ?? []

    it('keeps a voucher that left when the server refuses another under the same prepare id', async () => {
      const { server, signer } = await readerWithKey(keyId)
      const sent = await sendAndLose(signer, server)
      const out = await refuseAnother(signer, server, sent.prepareId)
      expect(out).toMatchObject({ kind: 'refused', code: 'TAB_STALE_PREPARE' })
      const signed = await held()
      expect(
        signed.some((e) => e.leafHash === receiptLeafHex(sent.receipt))
      ).toBe(true)
      // Only the refused voucher went.
      expect(signed).toHaveLength(1)
    })

    it('forgets only the refused voucher, never every pending voucher of the pair', async () => {
      const { server, signer } = await readerWithKey(keyId)
      const sent = await sendAndLose(signer, server)
      // Under a prepare id of its own.
      await refuseAnother(signer, server, `${sent.prepareId}-other`)
      const signed = await held()
      expect(signed.map((e) => e.prepareId)).toEqual([sent.prepareId])
    })

    for (const end of ['refused', 'unsaved'] as const)
      it(`on a pair with an accepted tip, forgets only the second-sequence voucher that was ${end === 'refused' ? 'refused' : 'never saved'}`, async () => {
        const { server, signer } = await readerWithKey(keyId)
        const common = {
          newRequestId: () => `req-next-${++n}`,
          noteSignBase: () => true,
          renameRequest: () => {},
          sleep: async () => {},
        }
        // An accepted tip: the pair's first sequence is committed.
        const accepted = await signer.send(entryOf(), keyId, {
          ...common,
          prepareTip: async () =>
            server.prepare({
              keyId,
              writer: WRITER_G,
              amount: BOUND,
              articleId: ARTICLE,
            }),
          submitTip: async (args: SubmitTipArgs) => server.submit(args),
          saveSubmit: () => true,
        })
        expect(accepted.kind).toBe('accepted')
        // Voucher A, at sequence 2, leaves the device; its answer is lost.
        let sent: PreparedTabTip | null = null
        await signer.send(entryOf(), keyId, {
          ...common,
          prepareTip: async () =>
            (sent = server.prepare({
              keyId,
              writer: WRITER_G,
              amount: BOUND,
              articleId: ARTICLE,
            })),
          submitTip: async () => {
            throw new Error('connection lost')
          },
          saveSubmit: () => true,
        })
        expect(sent!.seq).toBe(2)
        // Voucher B, also at sequence 2, under A's prepare id: refused at
        // submit, or never saved.
        let other: PreparedTabTip | null = null
        await signer.send(entryOf(), keyId, {
          ...common,
          prepareTip: async () => {
            other = {
              ...server.prepare({
                keyId,
                writer: WRITER_G,
                amount: BOUND,
                articleId: ARTICLE,
                clientRef: 'ee'.repeat(16),
              }),
              prepareId: sent!.prepareId,
            }
            return other
          },
          submitTip: async () => {
            throw refusal('TAB_STALE_PREPARE')
          },
          saveSubmit: () => end === 'refused',
        })
        expect(other!.seq).toBe(2)
        const pending = (await held()).filter((e) => e.seq === 2)
        // A, which left, stays; B goes.
        expect(pending.map((e) => e.leafHash)).toEqual([
          receiptLeafHex(sent!.receipt),
        ])
      })
  })
}
