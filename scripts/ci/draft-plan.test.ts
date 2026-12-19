/**
 * Draft pull requests run only the jobs no plan turns off (What changed,
 * Lint & Typecheck, Dependency Audit), and Required fails on every draft
 * run. Marking a draft ready plans from its changes on the same head; the
 * `ci-full` label runs everything; a push and a ready pull request get
 * exactly the plan they got before drafts were told apart. The daily run on
 * main plans everything, as a push did.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  draftPlan,
  draftState,
  fullPlan,
  modeFor,
  outputs,
  type RunEvent,
} from './plan'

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

  it('the daily run on main runs everything', () => {
    expect(modeFor({ ...pr(), event: 'schedule' })).toEqual({
      kind: 'full',
      reason: 'schedule',
    })
  })

  it('a run started by hand on a branch runs everything', () => {
    expect(modeFor({ ...pr(), event: 'workflow_dispatch' })).toEqual({
      kind: 'full',
      reason: 'workflow_dispatch',
    })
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

describe('the draft state: the API answer, else the event', () => {
  it('takes the answer of the first step when it is true or false', () => {
    expect(draftState(true, 'false')).toEqual({ draft: false, source: 'api' })
    expect(draftState(false, 'true')).toEqual({ draft: true, source: 'api' })
  })

  it('takes the event flag for no answer or any other value', () => {
    for (const read of [undefined, '', 'null', 'False', 'True', '0', ' false'])
      for (const payload of [true, false])
        expect(draftState(payload, read), String(read)).toEqual({
          draft: payload,
          source: 'event',
        })
  })
})

describe('the workflow command, with the draft state from the first step', () => {
  const range = ['--base', 'HEAD~1', '--head', 'HEAD']
  const prEvent = (draft: boolean, now: string) => [
    '--event',
    'pull_request',
    '--draft',
    String(draft),
    '--full-label',
    'false',
    '--attempt',
    '1',
    '--draft-now',
    now,
  ]
  const DRAFT_SET =
    'app=false\ncontracts=false\ncontracts_integration=false\nfixtures=[]\n'

  it('event says draft, API says ready: the plan of the changes, and draft=false', () => {
    const run = cli([...prEvent(true, 'false'), ...range])
    expect(run.outputs).toBe(`${cli(range).outputs}draft=false\n`)
    expect(run.stdout).toContain('Draft: no (from the API).')
    expect(run.stdout).not.toContain('a draft pull request')
  }, 180_000)

  it('event says ready, API says draft: the draft set, and draft=true', () => {
    const run = cli([...prEvent(false, 'true'), ...range])
    expect(run.outputs).toBe(`${DRAFT_SET}draft=true\n`)
    expect(run.stdout).toContain('Draft: yes (from the API).')
  }, 60_000)

  it('no answer from the API: the event decides, so a draft event gets the draft set', () => {
    const run = cli([...prEvent(true, ''), ...range])
    expect(run.outputs).toBe(`${DRAFT_SET}draft=true\n`)
    expect(run.stdout).toContain('Draft: yes (from the event).')
  }, 60_000)

  it('a push writes no draft output', () => {
    const run = cli([
      '--event',
      'push',
      '--draft',
      'false',
      '--full-label',
      'false',
      '--attempt',
      '1',
      '--draft-now',
      '',
      ...range,
    ])
    expect(run).toEqual(cli(['--full', '--reason', 'push']))
  }, 60_000)

  it('the daily run writes no draft output: the full plan', () => {
    const run = cli([
      '--event',
      'schedule',
      '--draft',
      'false',
      '--full-label',
      'false',
      '--attempt',
      '1',
      '--draft-now',
      '',
      ...range,
    ])
    expect(run).toEqual(cli(['--full', '--reason', 'schedule']))
  }, 60_000)
})

/** The `run:` script of the first step after `marker` in `yaml`. */
function stepScript(yaml: string, marker: string): string {
  const lines = yaml.slice(yaml.indexOf(marker)).split('\n')
  const start = lines.findIndex((l) => l.trim() === 'run: |')
  const indent = lines[start]!.indexOf('run:') + 2
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.search(/\S/) < indent) break
    body.push(line.slice(indent))
  }
  return body.join('\n')
}

describe("the draft step's script, run with a stand-in gh", () => {
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
  const script = stepScript(ci, "- name: Read the pull request's draft state")
  /** Runs the step with `gh` printing `answer` and exiting `code`. */
  const step = (answer: string, code = 0) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'draft-step-'))
    const out = path.join(dir, 'out')
    const calls = path.join(dir, 'calls')
    try {
      const gh = `gh() { echo "$*" >>"${calls}"; printf '%s\\n' "$GH_ANSWER"; return ${code}; }`
      const run = spawnSync(
        'bash',
        ['-eo', 'pipefail', '-c', `${gh}\n${script}`],
        {
          encoding: 'utf8',
          env: {
            NODE_ENV: 'test',
            PATH: process.env.PATH,
            GITHUB_OUTPUT: out,
            GH_ANSWER: answer,
            REPO: 'owner/repo',
            PULL: '7',
            GH_TOKEN: 'test-token',
          },
        }
      )
      const read = (f: string) => {
        try {
          return readFileSync(f, 'utf8')
        } catch {
          return ''
        }
      }
      return { status: run.status, output: read(out), calls: read(calls) }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('asks for the one pull request and writes its answer', () => {
    expect(step('false')).toEqual({
      status: 0,
      output: 'draft=false\n',
      calls: 'api repos/owner/repo/pulls/7 --jq .draft\n',
    })
    expect(step('true').output).toBe('draft=true\n')
  })

  it('writes nothing for any other answer, or when gh fails', () => {
    for (const answer of [
      'null',
      '',
      'False',
      '0',
      'true false',
      '{"draft":false}',
    ])
      expect(step(answer), answer).toMatchObject({ status: 0, output: '' })
    // A refused request (403 and the like) whose body still says false.
    expect(step('false', 1)).toMatchObject({ status: 0, output: '' })
  })

  it('runs first, alone with the token, ends on a hang, and never stops the job', () => {
    const changes = ci.slice(
      ci.indexOf('\n  changes:'),
      ci.indexOf('\n  quality:')
    )
    const first = changes.indexOf('    steps:\n      # ')
    const draftStep = changes.indexOf(
      "- name: Read the pull request's draft state"
    )
    // Before the checkout and before any step that runs bun.
    expect(draftStep).toBeGreaterThan(first)
    expect(draftStep).toBeLessThan(changes.indexOf('uses: actions/checkout'))
    expect(draftStep).toBeLessThan(changes.indexOf('bun '))
    const block = changes.slice(
      draftStep,
      changes.indexOf('uses: actions/checkout')
    )
    expect(block).toContain("if: github.event_name == 'pull_request'")
    expect(block).toContain('continue-on-error: true')
    expect(block).toContain('timeout-minutes: 1')
    // The token is in this step's env and nowhere else in the workflow.
    expect(block).toContain('GH_TOKEN: ${{ github.token }}')
    expect(ci.match(/GH_TOKEN|github\.token/g)).toHaveLength(2)
    expect(changes).toContain('DRAFT_NOW: ${{ steps.draft.outputs.draft }}')
  })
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
    expect(ci).toContain('--draft-now "$DRAFT_NOW" --base HEAD^1 --head HEAD')
  })

  it('reads the draft state with pull-requests: read, and hands it to Required', () => {
    const changes = ci.slice(ci.indexOf('  changes:'), ci.indexOf('  quality:'))
    expect(changes).toMatch(
      /permissions:\n\s+contents: read\n(\s+#.*\n)*\s+pull-requests: read\n/
    )
    expect(changes).toContain('draft: ${{ steps.plan.outputs.draft }}')
  })

  it('gives Required the draft flag What changed used and the event flag as they are', () => {
    // The script decides (run below); the expressions only pass values on.
    const required = ci.slice(ci.indexOf('  required:'))
    expect(required).toContain(
      "IS_PR: ${{ github.event_name == 'pull_request' }}"
    )
    expect(required).toContain('PLAN_DRAFT: ${{ needs.changes.outputs.draft }}')
    expect(required).toContain(
      'EVENT_DRAFT: ${{ github.event.pull_request.draft == true }}'
    )
    expect(required).not.toMatch(/\bDRAFT: \$\{\{/)
  })

  it('starts by hand on a branch without standing in for a pull request', () => {
    const on = ci.slice(ci.indexOf('\non:\n'), ci.indexOf('\nconcurrency:\n'))
    expect(on).toMatch(/\n {2}workflow_dispatch:\n/)
    // Grouped by branch, and only pull request runs cancel: a run by hand
    // and the branch's pull request runs never stop each other.
    expect(ci).toContain(
      'group: ci-${{ github.event.pull_request.number || github.ref }}'
    )
    expect(ci).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    )
    // Branch protection requires the check named Required; a run by hand
    // reports under another name on the same commit.
    const required = ci.slice(ci.indexOf('  required:'))
    expect(required).toMatch(
      /^ {2}required:\n {4}name: \$\{\{ github\.event_name == 'workflow_dispatch' && 'Required \(branch run\)' \|\| 'Required' \}\}\n/
    )
  })
})

describe("Required's script, run", () => {
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
  const required = ci.slice(ci.indexOf('\n  required:'))
  const body = [stepScript(required, '- name: Check required CI jobs')]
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
    spawnSync('bash', ['-eo', 'pipefail', '-c', body.join('\n')], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    })

  const ready = { IS_PR: 'true', PLAN_DRAFT: 'false', EVENT_DRAFT: 'true' }

  it('passes a ready pull request whose jobs passed, or whose plan skipped jobs', () => {
    expect(run({ ...passed, ...ready }).status).toBe(0)
    expect(run({ ...draftRun, ...ready }).status).toBe(0)
  })

  it('passes a push, whatever the draft values say', () => {
    for (const PLAN_DRAFT of ['', 'true'])
      expect(
        run({ ...passed, IS_PR: 'false', PLAN_DRAFT, EVENT_DRAFT: 'false' })
          .status
      ).toBe(0)
  })

  it('fails closed: only a "false" from What changed, or with none an event "false", is ready', () => {
    for (const PLAN_DRAFT of ['false', 'true', '', 'False', 'null', '0', 'yes'])
      for (const EVENT_DRAFT of ['true', 'false', '']) {
        const draft =
          PLAN_DRAFT !== 'false' &&
          !(PLAN_DRAFT === '' && EVENT_DRAFT === 'false')
        for (const env of [draftRun, passed]) {
          const result = run({ ...env, IS_PR: 'true', PLAN_DRAFT, EVENT_DRAFT })
          const label = `${PLAN_DRAFT}/${EVENT_DRAFT}`
          expect(result.status, label).toBe(draft ? 1 : 0)
          if (draft)
            expect(result.stdout, label).toContain('A draft pull request')
        }
      }
  })
})
