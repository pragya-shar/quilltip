/**
 * Draft pull requests run only the jobs no plan turns off (What changed,
 * Lint & Typecheck, Dependency Audit), and Required fails on every draft
 * run. Marking a draft ready plans from its changes on the same head; the
 * `ci-full` label runs everything; a push and a ready pull request get
 * exactly the plan they got before drafts were told apart.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  draftNow,
  draftPlan,
  fetchPullDraft,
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

describe('the draft state, read when the run plans', () => {
  it('the API decides when it answers', async () => {
    expect(await draftNow(true, async () => false)).toEqual({
      draft: false,
      source: 'api',
    })
    expect(await draftNow(false, async () => true)).toEqual({
      draft: true,
      source: 'api',
    })
  })

  it('the event decides when the API does not answer', async () => {
    const fails = async (): Promise<boolean> => {
      throw new Error('no answer')
    }
    expect(await draftNow(true, fails)).toEqual({
      draft: true,
      source: 'event',
    })
    expect(await draftNow(false, fails)).toEqual({
      draft: false,
      source: 'event',
    })
  })

  it('refuses a malformed repository, number or token before any request', async () => {
    const ok = {
      apiUrl: 'http://127.0.0.1:9',
      repo: 'o/r',
      pull: '7',
      token: 't',
    }
    for (const bad of [
      { repo: 'o/r/../x' },
      { repo: 'o' },
      { pull: '7; rm' },
      { pull: '0' },
      { pull: '' },
      { token: '' },
    ])
      await expect(fetchPullDraft({ ...ok, ...bad })).rejects.toThrow()
  })
})

/** A stand-in for the GitHub API: one answer, and the requests it got. */
async function fakeApi(status: number, body: unknown) {
  const seen: { url?: string; headers: IncomingHttpHeaders }[] = []
  const server = createServer((request, response) => {
    seen.push({ url: request.url, headers: request.headers })
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/** The planner as the workflow runs it, while this process serves the API. */
function cliAsync(
  args: string[],
  env: Record<string, string>
): Promise<{ stdout: string; outputs: string }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'draft-api-'))
  const out = path.join(dir, 'out')
  return new Promise((resolve, reject) => {
    const child = spawn(
      bun!,
      ['scripts/ci/plan.ts', '--github', '--outputs-only', ...args],
      {
        cwd: root,
        env: { ...process.env, GITHUB_OUTPUT: out, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()))
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()))
    child.on('error', reject)
    child.on('exit', (code) => {
      try {
        expect(code, stderr).toBe(0)
        resolve({ stdout, outputs: readFileSync(out, 'utf8') })
      } catch (error) {
        reject(error)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
}

describe('the workflow command, with the draft state from the API', () => {
  const range = ['--base', 'HEAD~1', '--head', 'HEAD']
  const prEvent = (draft: boolean) => [
    '--event',
    'pull_request',
    '--draft',
    String(draft),
    '--full-label',
    'false',
    '--attempt',
    '1',
    '--pull',
    '7',
  ]
  const apiEnv = (url: string) => ({
    GITHUB_API_URL: url,
    GITHUB_REPOSITORY: 'owner/repo',
    GH_TOKEN: 'test-token',
  })

  it('payload says draft, API says ready: the plan of the changes, and draft=false', async () => {
    const api = await fakeApi(200, { number: 7, draft: false })
    try {
      const run = await cliAsync([...prEvent(true), ...range], apiEnv(api.url))
      expect(run.outputs).toBe(`${cli(range).outputs}draft=false\n`)
      expect(run.stdout).toContain('Draft: no (from the API).')
      expect(run.stdout).not.toContain('a draft pull request')
      expect(api.seen).toHaveLength(1)
      expect(api.seen[0]!.url).toBe('/repos/owner/repo/pulls/7')
      expect(api.seen[0]!.headers.authorization).toBe('Bearer test-token')
    } finally {
      await api.close()
    }
  }, 180_000)

  it('payload says ready, API says draft: the draft set, and draft=true', async () => {
    const api = await fakeApi(200, { number: 7, draft: true })
    try {
      const run = await cliAsync([...prEvent(false), ...range], apiEnv(api.url))
      expect(run.outputs).toBe(
        'app=false\ncontracts=false\ncontracts_integration=false\nfixtures=[]\ndraft=true\n'
      )
      expect(run.stdout).toContain('Draft: yes (from the API).')
    } finally {
      await api.close()
    }
  }, 60_000)

  it('the API fails: the event decides, so a draft payload still gets the draft set', async () => {
    for (const [status, body] of [
      [500, { message: 'error' }],
      [200, { number: 7 }],
    ] as const) {
      const api = await fakeApi(status, body)
      try {
        const run = await cliAsync(
          [...prEvent(true), ...range],
          apiEnv(api.url)
        )
        expect(run.outputs).toBe(
          'app=false\ncontracts=false\ncontracts_integration=false\nfixtures=[]\ndraft=true\n'
        )
        expect(run.stdout).toContain('Draft: yes (from the event).')
      } finally {
        await api.close()
      }
    }
  }, 60_000)

  it('a push reads nothing and writes no draft output', async () => {
    const api = await fakeApi(200, { draft: true })
    try {
      const run = await cliAsync(
        [
          '--event',
          'push',
          '--draft',
          'false',
          '--full-label',
          'false',
          '--attempt',
          '1',
          '--pull',
          '',
          ...range,
        ],
        apiEnv(api.url)
      )
      expect(run.outputs).toBe(cli(['--full', '--reason', 'push']).outputs)
      expect(api.seen).toHaveLength(0)
    } finally {
      await api.close()
    }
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
    expect(ci).toContain('--pull "$PULL" --base HEAD^1 --head HEAD')
  })

  it('reads the draft state with the job token, and hands it to Required', () => {
    const changes = ci.slice(ci.indexOf('  changes:'), ci.indexOf('  quality:'))
    expect(changes).toMatch(
      /permissions:\n\s+contents: read\n(\s+#.*\n)*\s+pull-requests: read\n/
    )
    expect(changes).toContain('draft: ${{ steps.plan.outputs.draft }}')
    expect(changes).toContain('PULL: ${{ github.event.pull_request.number }}')
    expect(changes).toContain('GH_TOKEN: ${{ github.token }}')
  })

  it('fails Required on every draft run', () => {
    const required = ci.slice(ci.indexOf('  required:'))
    expect(required).toContain(
      "DRAFT: ${{ github.event_name == 'pull_request' && (needs.changes.outputs.draft == 'true' || (needs.changes.outputs.draft == '' && github.event.pull_request.draft == true)) }}"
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
