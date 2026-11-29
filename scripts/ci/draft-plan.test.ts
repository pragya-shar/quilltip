/**
 * Draft pull requests run only the jobs no plan turns off (What changed,
 * Lint & Typecheck, Dependency Audit), and Required fails on every draft
 * run. Marking a draft ready plans from its changes on the same head; the
 * `ci-full` label runs everything; a push and a ready pull request get
 * exactly the plan they got before drafts were told apart.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { draftPlan, fullPlan, modeFor, outputs, type RunEvent } from './plan'

const root = path.join(__dirname, '../..')
const bun = process.env.npm_execpath?.includes('bun')
  ? process.env.npm_execpath
  : 'bun'

const pr = (o: Partial<RunEvent> = {}): RunEvent => ({
  event: 'pull_request',
  draft: false,
  fullLabel: false,
  attempt: 1,
  ...o,
})

describe('which plan a run gets', () => {
  it('a push to a branch runs everything, as before', () => {
    expect(modeFor({ ...pr(), event: 'push' })).toEqual({
      kind: 'full',
      reason: 'push',
    })
    // Whatever the event says about a pull request.
    expect(modeFor({ ...pr({ draft: true }), event: 'push' }).kind).toBe('full')
  })

  it('a ready pull request plans from its changes', () => {
    expect(modeFor(pr())).toEqual({ kind: 'changes' })
  })

  it('a draft runs the draft set, also on a re-run of every job', () => {
    expect(modeFor(pr({ draft: true }))).toEqual({
      kind: 'draft',
      reason: 'a draft pull request',
    })
    expect(modeFor(pr({ draft: true, attempt: 3 })).kind).toBe('draft')
  })

  it('marked ready on an unchanged head: the same plan as any ready run', () => {
    // `ready_for_review` arrives as a pull_request event with draft false.
    expect(modeFor(pr({ draft: false }))).toEqual(modeFor(pr()))
  })

  it('the ci-full label runs everything, a draft too', () => {
    expect(modeFor(pr({ fullLabel: true }))).toEqual({
      kind: 'full',
      reason: 'the ci-full label',
    })
    expect(modeFor(pr({ draft: true, fullLabel: true })).kind).toBe('full')
  })

  it('a re-run of every job on a ready pull request runs everything', () => {
    expect(modeFor(pr({ attempt: 2 }))).toEqual({
      kind: 'full',
      reason: 're-run of every job (attempt 2)',
    })
  })
})

describe('the draft plan', () => {
  it('turns every planned job off', () => {
    expect(outputs(draftPlan('a draft pull request'))).toEqual({
      app: 'false',
      contracts: 'false',
      contracts_integration: 'false',
      fixtures: '[]',
    })
  })

  it('keeps the job outputs a full plan writes, and adds none', () => {
    expect(Object.keys(outputs(draftPlan('x')))).toEqual(
      Object.keys(outputs(fullPlan('x')))
    )
  })
})

/** The planner's printed table and job outputs for these arguments. */
function cli(args: string[]): { stdout: string; outputs: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'draft-plan-'))
  const out = path.join(dir, 'out')
  try {
    const run = spawnSync(
      bun!,
      ['scripts/ci/plan.ts', '--github', '--outputs-only', ...args],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: out },
      }
    )
    expect(run.status, run.stderr).toBe(0)
    return { stdout: run.stdout, outputs: readFileSync(out, 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('the workflow command, against the planner as it was', () => {
  const range = ['--base', 'HEAD~1', '--head', 'HEAD']
  const event = (name: string, draft = false, label = false, attempt = 1) => [
    '--event',
    name,
    '--draft',
    String(draft),
    '--full-label',
    String(label),
    '--attempt',
    String(attempt),
  ]

  it('a ready pull request: byte for byte the plan of the changes', () => {
    expect(cli([...event('pull_request'), ...range])).toEqual(cli(range))
  }, 180_000)

  it('a push: byte for byte the full plan it had', () => {
    expect(cli([...event('push'), ...range])).toEqual(
      cli(['--full', '--reason', 'push'])
    )
    expect(cli([...event('pull_request', false, true), ...range])).toEqual(
      cli(['--full', '--reason', 'the ci-full label'])
    )
    expect(cli([...event('pull_request', false, false, 2), ...range])).toEqual(
      cli(['--full', '--reason', 're-run of every job (attempt 2)'])
    )
  }, 180_000)

  it('a draft: no planned job, and the reason in the table', () => {
    const { stdout, outputs: out } = cli([
      ...event('pull_request', true),
      ...range,
    ])
    expect(out).toBe(
      'app=false\ncontracts=false\ncontracts_integration=false\nfixtures=[]\n'
    )
    expect(stdout).toContain('| App jobs | no | a draft pull request |')
  }, 60_000)
})

describe('ci.yml', () => {
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')

  it('runs when a draft is marked ready, and plans through modeFor', () => {
    expect(ci).toContain(
      'types: [opened, synchronize, reopened, ready_for_review]'
    )
    expect(ci).toContain(
      '--event "$EVENT_NAME" --draft "$DRAFT" --full-label "$FULL_LABEL" \\'
    )
  })

  it('fails Required on every draft run', () => {
    const required = ci.slice(ci.indexOf('  required:'))
    expect(required).toContain(
      "DRAFT: ${{ github.event_name == 'pull_request' && github.event.pull_request.draft == true }}"
    )
    expect(required).toMatch(
      /if \[ "\$DRAFT" = "true" \]; then\n\s+echo "[^"]+"\n\s+failed=1\n\s+fi/
    )
  })
})

describe("Required's script, run", () => {
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
  const required = ci.slice(ci.indexOf('\n  required:'))
  const lines = required.split('\n')
  const start = lines.findIndex((l) => l.trim() === 'run: |')
  const indent = lines[start]!.indexOf('run:') + 2
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.search(/\S/) < indent) break
    body.push(line.slice(indent))
  }
  const passed = {
    CHANGES_RESULT: 'success',
    QUALITY_RESULT: 'success',
    AUDIT_RESULT: 'success',
    PRODUCTION_RESULT: 'success',
    PERF_BUDGET_RESULT: 'success',
    FONT_FALLBACKS_RESULT: 'success',
    E2E_AUTH_RESULT: 'success',
    E2E_AUTH_WEBKIT_RESULT: 'success',
    CONTRACTS_RESULT: 'success',
    CONTRACTS_INTEGRATION_RESULT: 'success',
    E2E_FIXTURES_RESULT: 'success',
    PLAN_APP: 'true',
    PLAN_CONTRACTS: 'true',
    PLAN_CONTRACTS_INTEGRATION: 'true',
    PLAN_FIXTURES: '[{"shard":"a"}]',
  }
  // What a draft's run reports: the planned jobs skipped by the plan.
  const draftRun = {
    ...passed,
    PRODUCTION_RESULT: 'skipped',
    PERF_BUDGET_RESULT: 'skipped',
    FONT_FALLBACKS_RESULT: 'skipped',
    E2E_AUTH_RESULT: 'skipped',
    E2E_AUTH_WEBKIT_RESULT: 'skipped',
    CONTRACTS_RESULT: 'skipped',
    CONTRACTS_INTEGRATION_RESULT: 'skipped',
    E2E_FIXTURES_RESULT: 'skipped',
    PLAN_APP: 'false',
    PLAN_CONTRACTS: 'false',
    PLAN_CONTRACTS_INTEGRATION: 'false',
    PLAN_FIXTURES: '[]',
  }
  const run = (env: Record<string, string>) =>
    spawnSync('bash', ['-c', body.join('\n')], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    })

  it('passes a ready pull request whose jobs passed', () => {
    expect(run({ ...passed, DRAFT: 'false' }).status).toBe(0)
  })

  it('passes a ready pull request whose plan skipped jobs', () => {
    expect(run({ ...draftRun, DRAFT: 'false' }).status).toBe(0)
  })

  it('fails a draft, whatever ran', () => {
    for (const env of [draftRun, passed]) {
      const result = run({ ...env, DRAFT: 'true' })
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('A draft pull request')
    }
  })
})
