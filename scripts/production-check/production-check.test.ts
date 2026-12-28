import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { LEDGERS_PER_DAY } from '../contracts/ops-v2/common'
import {
  codeEntry,
  instanceEntry,
  instanceWasmHash,
} from '../contracts/ops-v2/ledger'
import { codeEntryXdr, instanceEntryXdr } from '../contracts/token-tab/fixtures'
import {
  DEPLOY_GRACE_MS,
  confirmLook,
  gateAgrees,
  healthProblems,
  parseMainHead,
  readHealth,
} from './health'
import { OFFER_QUERY_URL, OFFER_REQUEST, offerResult } from './offer'
import { parsePasskeyRecord, passkeyTtls } from './passkey'
import {
  CONTRACT_RECORD,
  MIN_TTL_DAYS,
  parseContractIds,
  ttlProblem,
} from './ttl'

const HEAD = 'a'.repeat(40)
const OLD = 'b'.repeat(40)
const committedAt = new Date('2026-01-01T00:00:00Z')
const head = { commit: HEAD, committedAt }
const after = (ms: number) => new Date(committedAt.getTime() + ms)
const healthy = {
  status: 'ok',
  commit: HEAD,
  environment: 'production',
  network: 'TESTNET',
  backendDeployment: 'tacit-salmon-216',
}

it('only a successful, bare true proves site and backend gate agreement', () => {
  expect(gateAgrees(200, true)).toBe(true)
  expect(gateAgrees(503, true)).toBe(false)
  for (const body of [false, 'true', { agrees: true }, null, 1]) {
    expect(gateAgrees(200, body)).toBe(false)
  }
})

describe('healthProblems', () => {
  it('accepts production on testnet at the head of main', () => {
    expect(healthProblems(200, healthy, head, after(1e9))).toEqual([])
  })

  it('allows an older commit until the grace period ends', () => {
    const body = { ...healthy, commit: OLD }
    expect(healthProblems(200, body, head, after(DEPLOY_GRACE_MS))).toEqual([])
    const late = healthProblems(200, body, head, after(DEPLOY_GRACE_MS + 1))
    expect(late).toHaveLength(1)
    expect(late[0]).toContain(OLD)
    expect(late[0]).toContain(HEAD)
  })

  it.each([
    ['environment', 'preview'],
    ['network', 'PUBLIC'],
    ['status', 'degraded'],
    ['network', undefined],
    ['backendDeployment', 'upbeat-mockingbird-579'],
    ['backendDeployment', undefined],
  ])('refuses %s %s, also during the grace period', (field, value) => {
    const body = { ...healthy, [field]: value }
    const problems = healthProblems(200, body, head, after(0))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(field)
  })

  it('refuses an error status and an answer that is not an object', () => {
    expect(healthProblems(503, healthy, head, after(0))).toHaveLength(1)
    for (const body of [null, 'ok', []])
      expect(healthProblems(200, body, head, after(0))).toHaveLength(1)
  })

  it('reports an outstanding review only on an explicit yes', () => {
    const check = (needsAttention: unknown) =>
      healthProblems(200, { ...healthy, needsAttention }, head, after(0))
    const [problem, ...others] = check(true)
    expect(others).toEqual([])
    expect(problem).toContain('needsAttention is true: an accepted tip')
    // It is not taken for the practice offer, which has a line of its own.
    expect(problem).not.toMatch(/practice/i)
    expect(offerResult({ status: 'success', value: { mode: 'none' } })).toEqual(
      {
        problem: expect.stringMatching(/^practice offer(?!.*tip can be lost)/),
      }
    )
    for (const value of [false, null, undefined, 'true'])
      expect(check(value)).toEqual([])
  })

  it('refuses tabReady false, and lets an unknown tabReady pass', () => {
    const off = healthProblems(
      200,
      { ...healthy, tabReady: false },
      head,
      after(0)
    )
    expect(off).toEqual(['tabReady is false: tab tips cannot be offered'])
    for (const tabReady of [true, null, undefined])
      expect(
        healthProblems(200, { ...healthy, tabReady }, head, after(0))
      ).toEqual([])
  })

  it('refuses jobsLook false with its own sentence, and lets an unknown pass', () => {
    const check = (jobsLook: unknown) =>
      healthProblems(200, { ...healthy, jobsLook }, head, after(0))
    expect(check(false)).toEqual([expect.stringMatching(/^jobsLook is false/)])
    for (const value of [true, null, undefined, 'false'])
      expect(check(value)).toEqual([])
  })

  it('reports a missing commit', () => {
    const { commit: _commit, ...body } = healthy
    expect(healthProblems(200, body, head, after(1e9))[0]).toContain('missing')
  })
})

describe('readHealth', () => {
  const ok = { status: 200, body: healthy }
  const down = { status: 503, body: { ...healthy, status: 'degraded' } }
  async function run(steps: (typeof ok | Error)[]) {
    const waits: number[] = []
    let reads = 0
    const answer = await readHealth(
      async () => {
        const step = steps[reads++]!
        if (step instanceof Error) throw step
        return step
      },
      async (attempt) => void waits.push(attempt)
    )
    return { answer, reads, waits }
  }

  it('reads again after a 5xx or a failed request', async () => {
    expect(await run([ok])).toEqual({ answer: ok, reads: 1, waits: [] })
    expect(await run([down, new Error('reset'), ok])).toEqual({
      answer: ok,
      reads: 3,
      waits: [1, 2],
    })
  })

  it('returns the last 5xx, or throws the last error', async () => {
    expect((await run([down, down, down])).answer).toEqual(down)
    await expect(run([down, down, new Error('reset')])).rejects.toThrow('reset')
  })

  it('does not read again after another status', async () => {
    const missing = { status: 404, body: null as never }
    expect((await run([missing])).reads).toBe(1)
  })
})

describe('confirmLook', () => {
  const says = (jobsLook: unknown) => ({
    status: 200,
    body: { ...healthy, jobsLook },
  })
  async function run(...answers: Array<{ status: number; body: unknown }>) {
    const steps: string[] = []
    const answer = await confirmLook(
      async () => {
        steps.push('ask')
        return answers.shift()!
      },
      async () => void steps.push('wait')
    )
    return { answer, steps }
  }

  it('asks a second time before it believes that the look stopped', async () => {
    const first = await run(says(false), says(true))
    expect(first).toEqual({ answer: says(true), steps: ['ask', 'wait', 'ask'] })
    const stopped = await run(says(false), says(false), says(true))
    expect(stopped).toEqual({
      answer: says(false),
      steps: ['ask', 'wait', 'ask'],
    })
  })

  it('asks once when the look runs or nothing is known of it', async () => {
    const none = { status: 503, body: null }
    for (const answer of [says(true), says(null), says(undefined), none])
      expect(await run(answer)).toEqual({ answer, steps: ['ask'] })
  })
})

describe('parseMainHead', () => {
  it('reads the commit and its date', () => {
    expect(parseMainHead(`${HEAD} 2026-01-01T05:30:00+05:30\n`)).toEqual(head)
  })

  it.each(['', HEAD, `${HEAD} yesterday`, 'abc 2026-01-01T00:00:00Z'])(
    'refuses %j',
    (line) => {
      expect(() => parseMainHead(line)).toThrow('head commit of main')
    }
  )
})

const record = readFileSync(
  path.resolve(import.meta.dirname, '../..', CONTRACT_RECORD),
  'utf8'
)

describe('parseContractIds', () => {
  it('reads three different ids from the public record', () => {
    const ids = parseContractIds(record)
    expect(Object.keys(ids)).toEqual(['core', 'tab', 'nft'])
    expect(new Set(Object.values(ids)).size).toBe(3)
    for (const id of Object.values(ids)) expect(id).toMatch(/^C[A-Z2-7]{55}$/)
  })

  it('refuses a record without the set, or with a missing or double row', () => {
    expect(() => parseContractIds('# Nothing here')).toThrow('no v3')
    const row = record.match(/^\| tab +\| \[`C.*$/m)![0]
    expect(() => parseContractIds(record.replace(row, ''))).toThrow('0 rows')
    expect(() =>
      parseContractIds(record.replace(row, `${row}\n${row}`))
    ).toThrow('2 rows')
  })
})

describe('instanceWasmHash', () => {
  const hash = '0123456789abcdef'.repeat(4)
  const contract = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

  it('reads the hash of the code that an instance runs', () => {
    expect(instanceWasmHash(instanceEntryXdr(hash, contract))).toBe(hash)
  })

  it('refuses another kind of entry', () => {
    expect(() => instanceWasmHash(codeEntryXdr(hash))).toThrow(
      'not an instance'
    )
  })
})

describe('ttlProblem', () => {
  const latestLedger = 1_000_000
  const entry = (ledgers: number | undefined) => ({
    label: 'core instance',
    liveUntilLedger: ledgers === undefined ? undefined : latestLedger + ledgers,
    latestLedger,
  })
  const limit = MIN_TTL_DAYS * LEDGERS_PER_DAY

  it('accepts only more than the limit', () => {
    expect(ttlProblem(entry(limit + 1))).toBeNull()
    expect(ttlProblem(entry(limit))).toContain('expires in 21.0 days')
  })

  it('reports expired, missing and unreadable entries', () => {
    expect(ttlProblem(entry(-1))).toContain('expired at ledger 999999')
    expect(ttlProblem(entry(undefined))).toContain('no live entry')
    expect(ttlProblem(entry(Number.NaN))).not.toBeNull()
  })
})

describe('the code that passkey accounts need', () => {
  const passkey = parsePasskeyRecord(record)
  const latestLedger = 1_000_000
  const limit = MIN_TTL_DAYS * LEDGERS_PER_DAY
  const account = codeEntry('account', passkey.accountWasm).ledgerKey
  const instance = instanceEntry('verifier', passkey.verifier).ledgerKey
  const code = codeEntry('verifier', passkey.verifierWasm).ledgerKey
  /** What the network answers, in its own order. */
  const answer = (
    left: Record<string, number> = {},
    runs = passkey.verifierWasm
  ) => ({
    latestLedger,
    entries: [code, instance, account].map((key) => ({
      key,
      xdr: key === instance ? instanceEntryXdr(runs, passkey.verifier) : '',
      liveUntilLedger: latestLedger + (left[key] ?? limit + 1),
    })),
  })
  const problems = async (from: ReturnType<typeof answer>) =>
    (await passkeyTtls(passkey, async () => from)).map(ttlProblem)

  it('is in the public record, one row for each value', () => {
    expect(passkey.accountWasm).toMatch(/^[0-9a-f]{64}$/)
    expect(passkey.verifierWasm).toMatch(/^[0-9a-f]{64}$/)
    expect(passkey.accountWasm).not.toBe(passkey.verifierWasm)
    expect(passkey.verifier).toMatch(/^C[A-Z2-7]{55}$/)
    for (const name of [
      'passkey account code',
      'passkey verifier',
      'passkey verifier code',
    ]) {
      const row = record.match(new RegExp(`^\\| ${name} +\\|.*$`, 'm'))![0]
      expect(() => parsePasskeyRecord(record.replace(row, ''))).toThrow(
        /0 rows for .* is not known/
      )
      expect(() =>
        parsePasskeyRecord(record.replace(row, `${row}\n${row}`))
      ).toThrow(`2 rows for ${name},`)
    }
  })

  it('is asked for in one request and named as the renewal tool names it', async () => {
    const ask = vi.fn(async () => answer())
    const ttls = await passkeyTtls(passkey, ask)
    expect(ask.mock.calls).toEqual([[[account, instance, code]]])
    expect(ttls.map((t) => t.label)).toEqual([
      `account code ${passkey.accountWasm}`,
      `verifier instance ${passkey.verifier}`,
      `verifier code ${passkey.verifierWasm}`,
    ])
    expect(ttls.map(ttlProblem)).toEqual([null, null, null])
  })

  it('has the same limit as the contracts, each entry on its own', async () => {
    for (const [i, key] of [account, instance, code].entries()) {
      const late = await problems(answer({ [key]: limit }))
      expect(late[i]).toContain('expires in 21.0 days')
      expect(late.filter((p) => p === null)).toHaveLength(2)

      const from = answer()
      from.entries = from.entries.filter((e) => e.key !== key)
      const gone = await problems(from)
      expect(gone[i]).toContain('no live entry on the network')
      expect(gone.filter((p) => p === null)).toHaveLength(2)
    }
  })

  it('is not known when the verifier runs other code than the record names', async () => {
    await expect(problems(answer({}, 'ab'.repeat(32)))).rejects.toThrow(
      /runs code abab.* is not known/
    )
  })

  it('is not known when the network does not answer, and says why', async () => {
    // The SDK throws the first as it is, not as an Error.
    for (const error of [
      { code: -32603, message: 'internal error' },
      new Error('internal error'),
    ])
      await expect(
        passkeyTtls(passkey, () => Promise.reject(error))
      ).rejects.toThrow(/did not answer \(internal error\)\. .* is not known/)
  })
})

describe('offerResult', () => {
  it('reads the public offer query on the site backend', () => {
    expect(OFFER_QUERY_URL).toBe(
      'https://tacit-salmon-216.convex.cloud/api/query'
    )
    expect(OFFER_REQUEST).toEqual({
      path: 'practiceOffer:offer',
      args: {},
      format: 'json',
    })
  })

  it('accepts a grant with its gift', () => {
    expect(
      offerResult({
        status: 'success',
        value: { mode: 'grant', giftCents: 500 },
      })
    ).toEqual({ ok: 'practice offer: grant, gift 500 cents' })
  })

  it('reports none as no practice money for newcomers', () => {
    const result = offerResult({
      status: 'success',
      value: { mode: 'none', giftCents: null },
    })
    expect(result).toEqual({
      problem: expect.stringContaining('practice offer answers none'),
    })
  })

  it('reports save as a problem too, in its own words', () => {
    const result = offerResult({
      status: 'success',
      value: { mode: 'save', giftCents: 500, maxCents: 100, days: 7 },
    })
    expect(result).toEqual({
      problem: expect.stringMatching(
        /^practice offer answers save: .*saved, not sent/
      ),
    })
    expect(JSON.stringify(result)).not.toContain('answers none')
  })

  it('reports any other answer in one short line', () => {
    for (const body of [
      null,
      'grant',
      { status: 'error', errorMessage: 'x'.repeat(500) },
      { status: 'error', value: { mode: 'grant', giftCents: 500 } },
      { status: 'success', value: { mode: 'grant', giftCents: 0 } },
      { status: 'success', value: { mode: 'grant' } },
      { status: 'success', value: { mode: 'maybe' } },
      { status: 'success' },
    ]) {
      const result = offerResult(body)
      expect('problem' in result, JSON.stringify(body)).toBe(true)
      if ('problem' in result) {
        expect(result.problem).toMatch(/^practice offer answered /)
        expect(result.problem.length).toBeLessThanOrEqual(
          'practice offer answered '.length + 80
        )
      }
    }
  })
})
