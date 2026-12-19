import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { LEDGERS_PER_DAY } from '../contracts/ops-v2/common'
import { DAILY_RUN_PATH, dailyRunFileResult, dailyRunResult } from './daily-run'
import { codeEntryXdr, instanceEntryXdr } from '../contracts/token-tab/fixtures'
import {
  DEPLOY_GRACE_MS,
  healthProblems,
  parseMainHead,
  readHealth,
} from './health'
import { OFFER_QUERY_URL, OFFER_REQUEST, offerResult } from './offer'
import {
  CONTRACT_RECORD,
  instanceWasmHash,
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

describe('parseContractIds', () => {
  const record = readFileSync(
    path.resolve(import.meta.dirname, '../..', CONTRACT_RECORD),
    'utf8'
  )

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

describe('dailyRunResult', () => {
  const URL = 'https://github.com/pragya-shar/quilltip/actions/runs/7'
  const answer = (run: Record<string, unknown>) => ({
    total_count: 1,
    workflow_runs: [
      {
        id: 7,
        status: 'completed',
        conclusion: 'success',
        head_sha: HEAD,
        html_url: URL,
        ...run,
      },
    ],
  })

  it('asks for the latest scheduled CI run on main', () => {
    expect(DAILY_RUN_PATH).toBe(
      'repos/pragya-shar/quilltip/actions/workflows/ci.yml/runs?event=schedule&branch=main&per_page=1'
    )
  })

  it('accepts a passed run and names it', () => {
    expect(dailyRunResult(answer({}))).toEqual({
      ok: `daily CI run 7 on aaaaaaaaa: passed (${URL})`,
    })
  })

  it('accepts no daily run yet', () => {
    expect(dailyRunResult({ total_count: 0, workflow_runs: [] })).toEqual({
      ok: 'daily CI run: none yet',
    })
  })

  it('accepts a run still going, whatever its conclusion field says', () => {
    for (const status of ['queued', 'in_progress', 'waiting', 'pending'])
      expect(dailyRunResult(answer({ status, conclusion: null }))).toEqual({
        ok: `daily CI run 7 on aaaaaaaaa: ${status} (${URL})`,
      })
  })

  it('does not count a run that gave no verdict as red', () => {
    for (const conclusion of ['cancelled', 'skipped', 'neutral'])
      expect(dailyRunResult(answer({ conclusion }))).toEqual({
        ok: `daily CI run 7 on aaaaaaaaa: ${conclusion}, not counted as red (${URL})`,
      })
  })

  it('reports a red run, and any conclusion it does not know, with the run', () => {
    for (const conclusion of [
      'failure',
      'timed_out',
      'startup_failure',
      'action_required',
      'stale',
      null,
      'something new',
    ]) {
      const result = dailyRunResult(answer({ conclusion }))
      expect('problem' in result, String(conclusion)).toBe(true)
      if ('problem' in result) {
        expect(result.problem).toContain(
          `daily CI run 7 on aaaaaaaaa ended ${String(conclusion)}: ${URL}`
        )
        expect(result.problem).toContain('red main')
      }
    }
  })

  it('reports an answer it cannot read in one short line', () => {
    for (const body of [
      null,
      'ok',
      { message: 'x'.repeat(500) },
      { workflow_runs: 'none' },
      { workflow_runs: [null] },
      { workflow_runs: [{ id: '7', status: 'completed' }] },
      { workflow_runs: [{ id: 7, status: 'completed', head_sha: HEAD }] },
    ]) {
      const result = dailyRunResult(body)
      expect('problem' in result, JSON.stringify(body)).toBe(true)
      if ('problem' in result) {
        expect(result.problem).toMatch(
          /^daily CI run: the GitHub API answered /
        )
        expect(result.problem.length).toBeLessThanOrEqual(
          'daily CI run: the GitHub API answered '.length + 80
        )
      }
    }
  })
})

describe('dailyRunFileResult', () => {
  it('reads the saved answer, and reports a missing or broken file', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'daily-run-'))
    try {
      const file = path.join(dir, 'daily-run.json')
      expect(dailyRunFileResult(file)).toEqual({
        problem: 'daily CI run: no answer from the GitHub API',
      })
      writeFileSync(file, '{"total_count":0,"workflow_runs":[]}')
      expect(dailyRunFileResult(file)).toEqual({ ok: 'daily CI run: none yet' })
      writeFileSync(file, '{"workflow_runs":')
      expect(dailyRunFileResult(file)).toEqual({
        problem: 'daily CI run: the saved API answer is not JSON',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the workflow reads the daily run', () => {
  const workflow = readFileSync(
    path.join(
      import.meta.dirname,
      '../../.github/workflows/production-check.yml'
    ),
    'utf8'
  )
  const steps = workflow.slice(workflow.indexOf('    steps:'))
  const read = steps.indexOf("- name: Read CI's latest daily run")

  it('asks the API with actions: read, in a step before the checkout', () => {
    expect(workflow).toContain('      actions: read\n')
    expect(read).toBeGreaterThan(-1)
    expect(read).toBeLessThan(steps.indexOf('- uses: actions/checkout'))
    expect(steps).toContain(`gh api '${DAILY_RUN_PATH}'`)
  })

  it('maps the token in that step only, and gives the check the file', () => {
    expect(workflow.match(/github\.token/g)).toHaveLength(1)
    const token = steps.indexOf('GH_TOKEN: ${{ github.token }}')
    expect(token).toBeGreaterThan(read)
    expect(token).toBeLessThan(steps.indexOf('- uses: actions/checkout'))
    const check = steps.slice(
      steps.indexOf('- name: Check the site and the contracts')
    )
    expect(check).toContain('DAILY_RUN_FILE: ${{ runner.temp }}/daily-run.json')
  })
})
