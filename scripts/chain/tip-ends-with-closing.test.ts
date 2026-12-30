/// <reference types="vite/client" />
/**
 * A press from before a withdrawal never becomes a tip after it, also when
 * the page slept through the closing and never saw it. The rule is the
 * server's (`noteClosingEnd`): real public functions, events through the index.
 * The clock is the fake one, and each ledger closes at its own time.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import type { Id } from '../../convex/_generated/dataModel'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  CLOSING_PREPARES,
  DAY_LEDGERS,
  DEFAULT_CLOSING_BUDGET,
  LEDGER_SECONDS,
  TAB_PREPARE_TTL_MS,
  TIP_CLOSED_MARGIN_MS,
} from '../../convex/lib/chain/tabLedger'
import { runTabTip } from '../../lib/tab-ui/tip-flow'
import type { SubmittedTabTip } from '../../lib/stellar/v2/tab'
import { tipOutcome } from '../../system/money/tipOutcome'
import {
  HIGHLIGHT,
  LEDGER,
  READER,
  T0,
  XLM,
  account,
  as,
  errorCode,
  ev,
  ingest,
  modules,
  receiptStatuses,
  seed,
  setLedger,
  sign,
  submit,
  tabEvent,
  i128,
  toSign,
  withTabEnv,
  type Prepared,
} from './tab-kit'
import { seedAddress } from './fixtures'
import { expectRedispatchChangesNothing } from './redispatch'

withTabEnv()

const TEN = BigInt(10) * XLM
const UNLOCK = LEDGER + 1 + 3 * DAY_LEDGERS
/** The time of a ledger, and of whoever acts right after it. */
const at = (step: number) => T0 + step * LEDGER_SECONDS * 1000

async function world(passage: boolean, transactionLimits = false) {
  const t = convexTest({ schema, modules, transactionLimits })
  const s = await seed(t)
  const reader = as(t, s.readerId)
  /** An event of the ledger `step` after the first. */
  const on = (step: number, make: (o: object) => RawRpcEvent) => ({
    ...make({ ledger: LEDGER + step }),
    ledgerClosedAt: new Date(at(step)).toISOString(),
  })
  const started = (step: number) =>
    on(step, (o) => ev.withdrawStarted(TEN, UNLOCK, o))
  const cancelled = (step: number, balance = TEN) =>
    on(step, (o) => ev.withdrawCancelled(balance, o))
  const deposited = (step: number, balance = TEN + XLM) =>
    on(step, (o) => ev.deposited(READER, XLM, balance, o))
  const paidOut = (step: number) => on(step, (o) => ev.withdrawn(TEN, o))
  /** The index reads these events, in one go, at the time of `step`. */
  const read = async (step: number, ...events: RawRpcEvent[]) => {
    vi.setSystemTime(at(step))
    expect((await ingest(t, ...events)).byResult.done).toBe(events.length)
    await setLedger(t, LEDGER + step)
  }
  const make = async (requestId: string, replacesRequestId?: string) =>
    toSign(
      await reader.mutation(api.tabs.prepareTip, {
        articleId: s.articleId,
        amountCents: 100,
        keyId: 0,
        requestId,
        ...(passage ? { highlight: HIGHLIGHT } : {}),
        ...(replacesRequestId ? { replacesRequestId } : {}),
      })
    )
  /** By the request id alone, as a page does that never heard its prepare. */
  const release = (requestId: string, prepareId?: Prepared['prepareId']) =>
    reader.mutation(api.tabs.releasePrepare, { requestId, prepareId })
  const row = (p: Prepared) => t.run(({ db }) => db.get(p.prepareId))
  /** Nothing was accepted and nothing is owed. */
  const none = async () => {
    expect(await receiptStatuses(t)).toEqual([])
    expect((await account(t)).outstanding).toBe('0')
  }
  /** Exactly one tip was accepted, for this prepare. */
  const one = async (p: Prepared) => {
    expect(await receiptStatuses(t)).toEqual(['ACCEPTED'])
    expect((await account(t)).outstanding).toBe(String(XLM))
    expect((await row(p))?.status).toBe('ACCEPTED')
  }
  const open = async () =>
    expect(await reader.query(api.balance.session, {})).toMatchObject({
      status: 'open',
    })
  /** Events out of order stop every tip until the balance is compared with
   * the contract: that is done. */
  const compared = () =>
    t.run(async ({ db }) => {
      const { _id } = (await db.query('tabAccounts').first())!
      await db.patch(_id, { orderFence: undefined })
    })
  /** A code the page takes as "not sent, not charged". */
  const refused = async (code: string, call: Promise<unknown>) => {
    expect(await errorCode(call)).toBe(code)
    expect(tipOutcome(code)).toBe('refused')
  }
  return {
    ...{ t, s, reader, started, cancelled, deposited, paidOut, read, make },
    ...{ release, row, none, one, open, compared, refused },
    send: (p: Prepared) => submit(t, s, p),
  }
}

/** The ways a balance closes and stands open again, read in two steps. */
const REOPENED = {
  'a cancelled withdrawal': (w: World) => [w.cancelled(2)],
  'a deposit, which cancels it in the same transaction': (w: World) => [
    w.cancelled(2, TEN + XLM),
    w.deposited(2),
  ],
  'a full withdrawal and a new deposit': (w: World) => [
    w.paidOut(2),
    w.deposited(3, TEN),
  ],
}
type World = Awaited<ReturnType<typeof world>>
/** The same, all in one read: the index never showed the closing. */
const missed = async (w: World, step = 3) => {
  await w.read(step, w.started(1), w.cancelled(2))
  await w.open()
}

describe.each(['article', 'passage'] as const)(
  'a press on this kind of tip (%s), and a withdrawal the page never saw',
  (target) => {
    const begin = () => world(target === 'passage')

    it.each(Object.entries(REOPENED))(
      'is refused after %s',
      async (_name, ends) => {
        const w = await begin()
        const p = await w.make('before')
        await w.read(1, w.started(1))
        await w.read(3, ...ends(w))
        await w.open()
        await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
        await w.none()
        // For good: not only at the first try.
        await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
        await w.none()
      }
    )

    it('is refused when the index read the start and the end together', async () => {
      const w = await begin()
      const p = await w.make('before')
      await missed(w)
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
      await w.none()
    })

    it('is refused when it was prepared after the start, before the index read it', async () => {
      const w = await begin()
      vi.setSystemTime(at(1) + 3_000)
      const p = await w.make('during')
      await missed(w)
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
      await w.none()
    })

    it('says that the balance is closing while it is', async () => {
      const w = await begin()
      const p = await w.make('before')
      await w.read(1, w.started(1))
      await w.refused('TAB_CLOSING', w.send(p))
      await w.refused('TAB_CLOSING', w.make('another'))
      await w.none()
    })

    it.each([
      'open until the closing',
      'released before the closing',
      'released after the closing',
      'expired before the closing',
    ] as const)(
      'is not made again by the page: a prepare %s',
      async (state) => {
        const w = await begin()
        const p = await w.make('before')
        let step = 0
        if (state === 'released before the closing')
          expect(await w.release('before', p.prepareId)).toBe(true)
        if (state === 'expired before the closing')
          step =
            (TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS) /
              (LEDGER_SECONDS * 1000) +
            1
        await w.read(step + 3, w.started(step + 1), w.cancelled(step + 2))
        await w.open()
        // The page hears that it is closed, also when it asks by the id alone.
        if (state === 'released after the closing') {
          expect(await w.release('before')).toBe(true)
          expect(await w.release('before', p.prepareId)).toBe(true)
        }
        await w.refused('TAB_STALE_PREPARE', w.make('refresh', 'before'))
        await w.none()
        expect((await w.row(p))?.replacedByRequestId).toBeUndefined()
      }
    )

    it('is not made again under its own id', async () => {
      const w = await begin()
      await w.make('before')
      await missed(w)
      await w.refused('TAB_PREPARE_EXPIRED', w.make('before'))
      await w.none()
    })

    it('is not sent by a page that makes an ended prepare again by itself', async () => {
      const w = await begin()
      await w.make('before')
      await missed(w)
      const signed = vi.fn()
      const ids = ['before', 'refresh', 'too many']
      const outcome = await runTabTip(
        {
          prepareTip: async (args) =>
            (await w.make(args.requestId, args.replacesRequestId)) as never,
          releasePrepare: async (args) => {
            const closed = await w.release(
              args.requestId,
              args.prepareId as Id<'tips'> | Id<'highlightTips'>
            )
            // Said only to a press that names itself, which this page never does.
            if (closed === 'another-press') throw new Error(closed)
            return closed
          },
          sign: async (prepared) => {
            signed()
            const p = prepared as unknown as Prepared
            return {
              kind: 'signed',
              submit: {
                prepareId: p.prepareId,
                receipt: p.receipt,
                signature: sign(p),
              },
            } as never
          },
          submitTip: async (args) =>
            (await w.reader.mutation(
              api.tabs.submitTip,
              args as never
            )) as SubmittedTabTip,
          commit: async () => {},
          newRequestId: () => ids.shift()!,
          // The page knows this id is from an earlier ask.
          tooOld: () => true,
          sleep: async () => {},
        },
        { articleId: w.s.articleId, amountCents: 100, keyId: 0 }
      )
      expect(outcome).toMatchObject({
        kind: 'refused',
        code: 'TAB_STALE_PREPARE',
      })
      expect(ids).toEqual(['too many'])
      expect(signed).not.toHaveBeenCalled()
      await w.none()
    })

    it('a prepare the page made again before the index read the withdrawal ends with its press', async () => {
      const w = await begin()
      await w.make('before')
      // The withdrawal has begun and ended; the index is behind.
      vi.setSystemTime(at(2) + 3_000)
      const again = await w.make('refresh', 'before')
      await missed(w)
      // Closed as the end is read, not only refused when it is sent.
      expect((await w.row(again))?.status).toBe('EXPIRED')
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(again))
      await w.refused('TAB_STALE_PREPARE', w.make('third', 'refresh'))
      await w.none()
    })

    it('the same with an index that is minutes behind', async () => {
      const w = await begin()
      await w.make('before')
      vi.setSystemTime(at(2) + 7 * 60_000)
      const again = await w.make('refresh', 'before')
      await missed(w, 90)
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(again))
      await w.refused('TAB_STALE_PREPARE', w.make('third', 'refresh'))
      await w.none()
    })

    it('leaves a new press alone, while the old prepare was never released', async () => {
      const w = await begin()
      const old = await w.make('before')
      await missed(w)
      const p = await w.make('after')
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(old))
      await w.send(p)
      await w.one(p)
      // The page asks about the old one: it is over, and never "on its way".
      expect(
        await w.reader.mutation(api.tabs.checkTipRequests, {
          requestIds: ['before'],
        })
      ).toMatchObject([{ state: 'closed' }])
    })

    it('leaves a new press alone that the page prepares again', async () => {
      const w = await begin()
      await w.make('before')
      await missed(w)
      vi.setSystemTime(at(3) + 1)
      await w.make('after')
      const p = await w.make('after-again', 'after')
      await w.send(p)
      await w.one(p)
    })

    it('a withdrawal read late ends no press made after it', async () => {
      const w = await begin()
      vi.setSystemTime(at(2) + 1_000)
      const p = await w.make('after')
      await missed(w, 20)
      await w.send(p)
      await w.one(p)
    })

    it('a withdrawal read again changes nothing, and ends no press made after it', async () => {
      const w = await begin()
      await w.make('before')
      await missed(w)
      const p = await w.make('after')
      await expectRedispatchChangesNothing(w.t)
      await w.send(p)
      await w.one(p)
    })

    it('a withdrawal found after newer events ends only the presses before it', async () => {
      const w = await begin()
      const old = await w.make('before')
      await w.read(4, w.deposited(4))
      vi.setSystemTime(at(4) + 1_000)
      // The page gives the first one up; the reader presses again.
      expect(await w.release('before', old.prepareId)).toBe(true)
      const p = await w.make('after')
      await w.read(20, w.started(1), w.cancelled(2))
      expect((await w.row(p))?.status).toBe('PREPARED')
      await w.refused('TAB_RECONCILE_PENDING', w.send(p))
      await w.compared()
      await w.send(p)
      await w.one(p)
    })

    it('a second withdrawal ends the presses made after the first one', async () => {
      const w = await begin()
      await missed(w)
      vi.setSystemTime(at(3) + 1_000)
      const p = await w.make('between')
      await w.read(6, w.started(4), w.cancelled(5))
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
      await w.refused('TAB_STALE_PREPARE', w.make('refresh', 'between'))
      await w.none()
    })

    it('an older withdrawal found after a newer one lets no press from between go again', async () => {
      const w = await begin()
      vi.setSystemTime(at(4))
      await w.make('between')
      await w.read(7, w.started(5), w.cancelled(6))
      // A gap in the index is filled: a withdrawal from before that press.
      await w.read(20, w.started(1), w.cancelled(2))
      await w.compared()
      await w.refused('TAB_STALE_PREPARE', w.make('refresh', 'between'))
      await w.none()
    })

    it('the ledger tells whole seconds: a press in the second it closed is before it', async () => {
      const w = await begin()
      vi.setSystemTime(at(2) + 999)
      const p = await w.make('same-second')
      await missed(w)
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
      await w.none()
    })

    it('a server clock two seconds ahead sends no press from before the withdrawal', async () => {
      const w = await begin()
      // Pressed as the withdrawal's ledger closed.
      vi.setSystemTime(at(1) + 2_000)
      const p = await w.make('before')
      await missed(w)
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
      await w.none()
    })

    it('a server clock two seconds behind can refuse a press made right after it, and takes the next', async () => {
      const w = await begin()
      // Pressed a second after the balance was open again, by this clock a
      // second before; the index reads the withdrawal only then.
      vi.setSystemTime(at(2) - 1_000)
      const p = await w.make('after')
      await missed(w)
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
      await w.none()
      const next = await w.make('next')
      await w.send(next)
      await w.one(next)
    })

    it('a prepare that names an ended one is the page making it again, also right after a new press', async () => {
      const w = await begin()
      await w.make('before')
      await missed(w)
      // A new press that takes the id of an ask that never became a tip gets
      // it back as ended, and the page then names that id. The server cannot
      // tell the two apart: refused, and the press after it goes.
      await w.refused('TAB_PREPARE_EXPIRED', w.make('before'))
      await w.refused('TAB_STALE_PREPARE', w.make('refresh', 'before'))
      await w.none()
      const next = await w.make('next')
      await w.send(next)
      await w.one(next)
    })

    it('a deposit alone ends no press, and no refresh of it', async () => {
      const w = await begin()
      await w.make('before')
      await w.read(1, w.deposited(1))
      const p = await w.make('refresh', 'before')
      await w.read(2, w.deposited(2, TEN + XLM + XLM))
      await w.send(p)
      await w.one(p)
    })

    it('an accepted tip stays accepted, and its answer is the same', async () => {
      const w = await begin()
      const p = await w.make('before')
      const first = await w.send(p)
      const same = async () => {
        expect(await w.send(p)).toEqual({ ...first, alreadyAccepted: true })
        await w.one(p)
      }
      await w.read(1, w.started(1))
      await same()
      await w.read(3, w.cancelled(2))
      await same()
    })

    it.each(['no reader', 'another reader'])(
      'an open tip that names %s is not ended, taken over or sent by this one',
      async (whose) => {
        const w = await begin()
        const p = await w.make('before')
        await w.t.run(async ({ db }) => {
          const { _id, _creationTime, ...user } = (await db.get(w.s.readerId))!
          const other = await db.insert('users', { ...user })
          const tipperId = whose === 'no reader' ? undefined : other
          await db.patch(p.prepareId, { tipperId })
        })
        const before = await w.row(p)
        await missed(w)
        await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
        expect(await errorCode(w.make('again', 'before'))).toBe(
          'TAB_TIP_PENDING'
        )
        expect(await w.row(p)).toEqual(before)
        await w.none()
        // This reader's own next press is one tip.
        const next = await w.make('next')
        await w.send(next)
        await w.one(next)
      }
    )
  }
)

it('a withdrawal from one balance ends no press of another reader or balance', async () => {
  const w = await world(false)
  const p = await w.make('before')
  // The same prepare, but of an account that did not close.
  const other = await w.t.run(async ({ db }) => {
    const { _id, _creationTime, ...mine } = (await db
      .query('tabAccounts')
      .first())!
    const id = await db.insert('tabAccounts', {
      ...mine,
      tabContractId: 'another balance',
    })
    const tip = (await db.get(p.prepareId as Id<'tips'>))!
    await db.patch(tip._id, {
      tabPrepare: { ...tip.tabPrepare!, tabAccountId: id },
    })
    return id
  })
  await missed(w)
  expect((await w.row(p))?.status).toBe('PREPARED')
  const noted = await w.t.run(({ db }) => db.query('tabClosings').collect())
  expect(noted).toHaveLength(1)
  expect(noted[0]).toMatchObject({ ledgerCloseTime: at(2) / 1000 })
  expect(noted[0]!.tabAccountId).not.toBe(other)
})

describe.each(['article', 'passage'] as const)(
  'a reader with many open prepares (%s), with the limits of a Convex transaction',
  (target) => {
    /** `many` open prepares, the first one made by the reader's own call. */
    const crowded = async (
      many: number,
      { accepted = false, refreshed = false } = {}
    ) => {
      const w = await world(target === 'passage', true)
      let oldest = await w.make('oldest')
      if (refreshed) {
        // Made again after the end, before the index reads it.
        vi.setSystemTime(at(2) + 2_000)
        oldest = await w.make('refresh', 'oldest')
      }
      const first = accepted ? await w.send(oldest) : null
      await w.t.run(async ({ db }) => {
        const { _id, _creationTime, tabReceiptId, ...row } = (await db.get(
          oldest.prepareId as Id<'tips'>
        ))!
        for (let i = 1; i < many; i++)
          await db.insert(target === 'passage' ? 'highlightTips' : 'tips', {
            ...row,
            status: 'PREPARED',
            createdAt: row.createdAt + i,
            requestId: `more-${i}`,
            clientRef: i.toString(16).padStart(64, '0'),
            amountCents: 100 + i,
          } as never)
      })
      const statuses = () =>
        w.t.run(async ({ db }) =>
          (
            await db
              .query(target === 'passage' ? 'highlightTips' : 'tips')
              .collect()
          )
            .filter((r) => r._id !== oldest.prepareId)
            .sort((a, b) => a.createdAt - b.createdAt)
            .map((r) => r.status)
        )
      return { w, oldest, first, statuses }
    }

    it.each([
      CLOSING_PREPARES - 1,
      CLOSING_PREPARES,
      CLOSING_PREPARES + 1,
      3_000,
    ])(
      'the end is stored beside %i, the newest are closed, and the oldest is not sent',
      async (many) => {
        const { w, oldest, statuses } = await crowded(many)
        await missed(w)
        const left = Math.max(0, many - CLOSING_PREPARES)
        expect((await w.row(oldest))?.status).toBe(
          left ? 'PREPARED' : 'EXPIRED'
        )
        const rest = await statuses()
        expect(rest.filter((s) => s === 'PREPARED')).toHaveLength(
          Math.max(0, left - 1)
        )
        expect(rest.at(-1)).toBe('EXPIRED')
        await w.refused('TAB_PREPARE_NOT_FOUND', w.send(oldest))
        await w.refused('TAB_PREPARE_NOT_FOUND', w.send(oldest))
        await w.none()
        // Beside 100 and more in a few minutes no tip is made at all.
        const code = many > 100 ? 'TAB_NOT_READY' : 'TAB_STALE_PREPARE'
        await w.refused(code, w.make('refresh', 'oldest'))
        await w.none()
      }
    )

    it('one the page made again after the end belongs to its press, and is not sent', async () => {
      const { w, oldest } = await crowded(CLOSING_PREPARES + 1, {
        refreshed: true,
      })
      await missed(w)
      expect((await w.row(oldest))?.status).toBe('PREPARED')
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(oldest))
      await w.none()
    })

    it('a tip accepted before keeps its receipt and its answer', async () => {
      const { w, oldest, first } = await crowded(CLOSING_PREPARES + 2, {
        accepted: true,
      })
      await missed(w)
      expect(await w.send(oldest)).toEqual({ ...first, alreadyAccepted: true })
      await w.one(oldest)
    })

    it('the same end read again closes no more of them', async () => {
      const { w, oldest, statuses } = await crowded(CLOSING_PREPARES + 9)
      await missed(w)
      const before = await statuses()
      expect(before.filter((s) => s === 'PREPARED')).toHaveLength(8)
      // Newer rows give way: what the first read left would be the newest.
      await w.t.run(async ({ db }) => {
        for (const row of await db
          .query(target === 'passage' ? 'highlightTips' : 'tips')
          .collect())
          if (row.status === 'EXPIRED') await db.delete(row._id)
      })
      await expectRedispatchChangesNothing(w.t)
      expect((await w.row(oldest))?.status).toBe('PREPARED')
      await w.refused('TAB_PREPARE_NOT_FOUND', w.send(oldest))
      await w.none()
    })
  }
)

it.each(['withdrawn', 'withdraw_cancelled'])(
  'a whole page of ends (%s) is stored beside two readers with 3,000 open prepares each',
  async (name) => {
    const w = await world(false, true)
    const p = await w.make('before')
    const others = await w.t.run(async ({ db }) => {
      const { _id, _creationTime, ...mine } = (await db
        .query('tabAccounts')
        .first())!
      const user = (await db.get(w.s.readerId))!
      const tip = (await db.get(p.prepareId as Id<'tips'>))!
      const out: string[] = []
      // The first one has a balance and no open prepare.
      for (const fill of [70, 71, 72]) {
        const readerAddress = seedAddress(fill)
        const { _id: _u, _creationTime: _c, ...person } = user
        const userId = await db.insert('users', {
          ...person,
          username: `reader-${fill}`,
          email: `${fill}@example.test`,
          stellarAddress: readerAddress,
        })
        const tabAccountId = await db.insert('tabAccounts', {
          ...mine,
          userId,
          readerAddress,
        })
        const { _id: _t, _creationTime: _d, ...row } = tip
        for (let i = 0; i < (fill === 70 ? 0 : 3_000); i++)
          await db.insert(i % 2 ? 'highlightTips' : 'tips', {
            ...row,
            ...(i % 2
              ? {
                  highlightId: 'h',
                  highlightText: 'x',
                  startOffset: 0,
                  endOffset: 1,
                }
              : {}),
            tipperId: userId,
            tabPrepare: { ...row.tabPrepare!, tabAccountId },
            requestId: `${fill}-${i}`,
            clientRef: (fill * 10_000 + i).toString(16).padStart(64, '0'),
            amountCents: 100 + i,
          } as never)
        out.push(readerAddress)
      }
      return out
    })
    const end = (reader: string, i: number): RawRpcEvent => ({
      ...tabEvent(
        name,
        [reader],
        [[name === 'withdrawn' ? 'amount' : 'balance', i128(TEN)]],
        { ledger: LEDGER + 1, txHash: i.toString(16).padStart(64, '0') }
      ),
      // Each end is newer than the one before it.
      ledgerClosedAt: new Date(at(1) + i * 1_000).toISOString(),
    })
    // The page the index stores in one mutation: 250 events. An end asks for
    // open prepares while there is room, so the two readers come late: the
    // look-ups are then close to the most one page can take. The last event is
    // of a reader with a single prepare.
    const page = Array.from({ length: 249 }, (_, i) =>
      end(others[i < 200 ? 0 : 1 + (i % 2)]!, i)
    )
    await w.read(52, ...page, end(READER, 249))
    const closed = await w.t.run(async ({ db }) => {
      const rows = [
        ...(await db.query('tips').collect()),
        ...(await db.query('highlightTips').collect()),
      ]
      return rows.filter((r) => r.status === 'EXPIRED').length
    })
    expect(closed).toBe(DEFAULT_CLOSING_BUDGET)
    // Nothing was left for this reader's own prepare. It is not sent either.
    expect((await w.row(p))?.status).toBe('PREPARED')
    await w.refused('TAB_PREPARE_NOT_FOUND', w.send(p))
    await w.none()
  }
)
