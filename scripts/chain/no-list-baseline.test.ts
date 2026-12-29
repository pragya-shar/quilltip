/// <reference types="vite/client" />
/**
 * A deployment that lists no second balance contract runs as it did before
 * the code knew of one. The traces in `fixtures/no-list-baseline.json` were
 * captured with `no-list-scenarios.ts` on the commit the file names. Every
 * scenario gives the same trace here, but for those that `CHANGED` names.
 *
 * To capture them again, copy this file and `no-list-scenarios.ts` into a
 * checkout of that commit and run there:
 *
 *   NO_LIST_CAPTURE=<commit> bunx vitest run \
 *     --config scripts/chain/convex.config.mts \
 *     scripts/chain/no-list-baseline.test.ts
 *
 * The file holds each run in outline, with a digest of the whole of it. To
 * see what differs when only a digest does, set `NO_LIST_FULL` to a folder in
 * both checkouts: the whole traces go there, to compare as files.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CycleResult } from '../../convex/lib/chain/settler'
import { OTHER_CONTRACT } from './fixtures'
import { EPOCH, READER, TAB, withTabEnv } from './tab-kit'
import {
  CHANGED,
  OUTLIVED,
  outline,
  scenarioEnv,
  scenarios,
} from './no-list-scenarios'

/**
 * The handlers ask for a `moneyMoves` row, and the index asks for a
 * `ledgerMarks` row, which the code the traces are from did not. A row more
 * moves the ids and times of all later rows, so each ask is noted here and
 * writes nothing.
 */
const asked = vi.hoisted(() => ({ moves: [] as string[], marks: 0 }))
vi.mock('../../convex/lib/chain/moneyMoves', () => ({
  recordMoneyMove: async (...of: [unknown, unknown, { eventId: string }]) => {
    asked.moves.push(of[2].eventId)
  },
}))
vi.mock('../../convex/lib/chain/ledgerMark', async (original) => ({
  ...(await original<object>()),
  markLedger: async () => {
    asked.marks++
  },
}))

const FILE = join(__dirname, 'fixtures', 'no-list-baseline.json')
const capture = process.env.NO_LIST_CAPTURE
const full = process.env.NO_LIST_FULL

withTabEnv()
beforeEach(scenarioEnv)

type Outline = ReturnType<typeof outline>
const baseline: { commit: string; traces: Record<string, Outline> } = capture
  ? { commit: capture, traces: {} }
  : JSON.parse(readFileSync(FILE, 'utf8'))
const all = scenarios()

/** Whether a run says it paid a pair, of its own contract or of another. */
function paidAnyone(value: unknown): boolean {
  const { settled, extras = [] } = (value ?? {}) as Partial<CycleResult>
  return [settled, ...extras.map((of) => of.settled)].some((n) => n && n > 0)
}

async function trace(name: string): Promise<Outline> {
  asked.moves = []
  asked.marks = 0
  const whole = await all[name]!()
  // A run stores the end of a hold on the row of a signed transaction of
  // another contract that is open past its time, and on no other row. The
  // commit the traces are from has no such field.
  expect(JSON.stringify(whole).includes('holdEndedAt')).toBe(
    !capture && OUTLIVED.includes(name)
  )
  // A run that paid asks the index to read, once, and no other run does. The
  // code the traces are from asks nobody.
  expect(whole.asks).toEqual(
    whole.runs.map((of) => (!capture && paidAnyone(of.result.value) ? 1 : 0))
  )
  // Each deposit and withdrawal that was applied asks for its row, once, and
  // nothing else does.
  expect(asked.moves.sort()).toEqual(capture ? [] : whole.moved)
  // The index asks for the mark where it writes its own row, and only there.
  // The newer status view scopes each successful run. Check every changed
  // lease before comparing the rest, including the original end time,
  // against the unchanged reference traces.
  if (!capture) {
    // A new row holds the value, a changed one `[from, to]`.
    const scoped = (at: unknown) =>
      at === null
        ? null
        : { network: 'TESTNET', chainEpoch: EPOCH, tabContractId: TAB, at }
    for (const run of whole.runs)
      for (const row of Object.values(run.rows.chainLeases ?? {})) {
        if (row === 'removed') continue
        const at = row.lastOkAt
        expect(row.lastOkScope).toEqual(
          Array.isArray(at)
            ? at.map(scoped)
            : at === undefined
              ? undefined
              : scoped(at)
        )
        delete row.lastOkScope
      }
  }
  const outlined = outline(whole)
  expect(asked.marks > 0).toBe(
    !capture &&
      outlined.runs.some((of) =>
        of.rows.some((row) => row.startsWith('chainCursor:'))
      )
  )
  if (full) {
    mkdirSync(full, { recursive: true })
    const file = `${name.replace(/[^a-z0-9]+/gi, '-')}.json`
    writeFileSync(join(full, file), JSON.stringify(whole, null, 2) + '\n')
  }
  return outlined
}

function captured() {
  it.each(Object.keys(all))('of %s are captured', async (name) => {
    baseline.traces[name] = await trace(name)
  })
  afterAll(() => {
    writeFileSync(FILE, JSON.stringify(baseline, null, 2) + '\n')
  })
}

const changed: string[] = Object.values(CHANGED)

function compared() {
  it('every scenario has a trace', () => {
    expect(Object.keys(baseline.traces)).toEqual(Object.keys(all))
  })

  it.each(Object.keys(all).filter((name) => !changed.includes(name)))(
    '%s: the same results, requests, lines and rows',
    async (name) => {
      expect(await trace(name)).toEqual(baseline.traces[name])
    }
  )
}

function different() {
  const runs = async (name: string) => ({
    before: baseline.traces[name]!.runs,
    now: (await trace(name)).runs,
  })

  it('current pairs are paid where rows of an older epoch fill the selection', async () => {
    const { before, now } = await runs(CHANGED.selection)
    expect(before).toMatchObject([
      { result: { value: { status: 'nothing_due', submitted: 0 } } },
    ])
    expect(now).toMatchObject([
      { result: { value: { status: 'confirmed', settled: 2 } }, logs: [] },
    ])
    expect(before[0]!.rpc).toHaveLength(2)
    expect(now[0]!.rpc.slice(0, 2)).toEqual(before[0]!.rpc)
  })

  it('a current parked pair comes back where due rows of an older epoch fill the page, and they keep their time', async () => {
    const { before, now } = await runs(CHANGED.parked)
    expect(before).toMatchObject([{ result: { value: 0 } }])
    expect(before[0]!.rows).toEqual([
      `tabVouchers: ${Array(8).fill('parked updatedAt').join(', ')}`,
    ])
    expect(now).toMatchObject([{ result: { value: 1 } }])
    expect(now[0]!.rows).toEqual(['tabVouchers: parked settleQueue updatedAt'])
  })

  const paid = { status: 'confirmed', submitted: 1, settled: 1 }
  const idle = { status: 'nothing_due' }

  // The run before read the result of every open transaction itself, with the
  // events of its own contract, and waited for one that has no answer.
  it.each([
    [
      'landed: the pairs of the run wait once, and its own pair is paid, not parked',
      CHANGED.landed,
      [{ ...paid, resumed: 1 }, idle, idle],
      [
        { status: 'pending', extras: [{ status: 'confirmed', settled: 1 }] },
        paid,
        idle,
      ],
    ],
    [
      'was never sent: it ends after the pairs of the run, not before',
      CHANGED.neverSent,
      [{ ...paid, resumed: 1 }, idle, idle],
      [{ ...paid, extras: [{ status: 'failed', resumed: 1 }] }, idle, idle],
    ],
    [
      'is past its time: it expires after the pairs of the run, not before',
      CHANGED.outlived,
      [{ ...paid, resumed: 1 }, idle, idle],
      [{ ...paid, extras: [{ status: 'expired', resumed: 1 }] }, idle, idle],
    ],
    [
      'names no contract: the same, by the contract of its pair',
      CHANGED.outlivedUnnamed,
      [{ ...paid, resumed: 1 }, idle, idle],
      [{ ...paid, extras: [{ status: 'expired', resumed: 1 }] }, idle, idle],
    ],
    [
      'landed and is past its time: its own pair is paid, not parked',
      CHANGED.outlivedLanded,
      [{ ...paid, resumed: 1 }, idle, idle],
      [{ ...paid, extras: [{ status: 'confirmed', settled: 1 }] }, idle, idle],
    ],
    [
      'has no answer past its time: the pairs of the run do not wait for it',
      CHANGED.outlivedUnanswered,
      Array(3).fill({ status: 'pending', submitted: 0 }),
      [paid, idle, idle].map((run) => ({
        ...run,
        extras: [{ status: 'pending', resumed: 1 }],
      })),
    ],
  ])(
    'a settlement of another contract that %s',
    async (_how, name, then, results) => {
      const { before, now } = await runs(name)
      const of = (values: object[]) => values.map((value) => ({ result: { value } })) // prettier-ignore
      expect(before).toMatchObject(of(then))
      expect(now).toMatchObject(of(results))
      const parked = 'error TAB_SETTLER_PAIR_PARKED'
      const landed = [CHANGED.landed, CHANGED.outlivedLanded] as string[]
      expect(before.flatMap((run) => run.logs)).toEqual(
        landed.includes(name) ? [parked] : []
      )
      expect(now.flatMap((run) => run.logs)).toEqual(
        name === CHANGED.landed ? ['error TAB_SETTLER_WAITING'] : []
      )
      // Where the row is signed and past its time, the first run stores it.
      expect(now.map((run) => run.rows.join().includes('holdEndedAt'))).toEqual(
        [OUTLIVED.includes(name), false, false]
      )
    }
  )

  it('a reader with an account in each of two contracts: the pair that was paid is done, not parked', async () => {
    const { before, now } = await runs(CHANGED.twoAccounts)
    const result = { value: { status: 'confirmed', submitted: 1, settled: 1 } }
    expect(before[0]).toMatchObject({
      result,
      logs: ['error TAB_SETTLER_PAIR_PARKED'],
    })
    expect(now[0]).toMatchObject({ result, logs: [] })
    expect(now.map((run) => run.rpc)).toEqual(before.map((run) => run.rpc))
  })

  it('a fenced account of another contract keeps its fence, and the list names the contract', async () => {
    const { before, now } = await runs(CHANGED.fence)
    const own = { status: 'OPEN', fence: 'backfill' }
    const other = { ...own, tabContractId: OTHER_CONTRACT }
    const listed = before[0]!.result.value as Array<Record<string, unknown>>
    expect(before).toMatchObject([
      { result: { value: [own, own] } },
      { result: { value: { started: [expect.anything(), READER] } } },
      {},
      { result: { value: [] } },
    ])
    expect(listed.some((row) => 'tabContractId' in row)).toBe(false)
    expect(now).toMatchObject([
      { result: { value: [other, own] } },
      { result: { value: { started: [READER] } } },
      {},
      { result: { value: [other] } },
    ])
  })
}

if (capture) describe('the traces', captured)
else {
  describe('with no list', compared)
  describe('with no list, and on purpose', different)
}
