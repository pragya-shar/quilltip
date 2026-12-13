/// <reference types="vite/client" />
/**
 * A deployment that lists no second balance contract runs as it did before
 * the code knew of one. The traces in `fixtures/no-list-baseline.json` were
 * captured with `no-list-scenarios.ts` on the commit the file names. Every
 * scenario gives the same trace here, but for the three that `CHANGED` names.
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
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { withTabEnv } from './tab-kit'
import { CHANGED, outline, scenarioEnv, scenarios } from './no-list-scenarios'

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

async function trace(name: string): Promise<Outline> {
  const whole = await all[name]!()
  // Only an open transaction of another contract that outlives its time
  // gives a row this field, and no scenario has one.
  expect(JSON.stringify(whole)).not.toContain('holdEndedAt')
  if (full) {
    mkdirSync(full, { recursive: true })
    const file = `${name.replace(/[^a-z0-9]+/gi, '-')}.json`
    writeFileSync(join(full, file), JSON.stringify(whole, null, 2) + '\n')
  }
  return outline(whole)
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

  it("a run does not look up another contract's open transaction: its own pairs wait one run", async () => {
    const { before, now } = await runs(CHANGED.foreign)
    expect(before).toMatchObject([
      { result: { value: { status: 'confirmed', resumed: 1, submitted: 1 } } },
      { result: { value: { status: 'nothing_due' } } },
    ])
    expect(now).toMatchObject([
      {
        result: {
          value: {
            status: 'pending',
            resumed: 0,
            submitted: 0,
            extras: [{ status: 'confirmed', resumed: 1 }],
          },
        },
        logs: ['error TAB_SETTLER_WAITING'],
      },
      { result: { value: { status: 'confirmed', submitted: 1 } }, logs: [] },
    ])
  })
}

if (capture) describe('the traces', captured)
else {
  describe('with no list', compared)
  describe('with no list, and on purpose', different)
}
