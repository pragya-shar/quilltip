/**
 * The sign-in jobs upload a failed test's trace. That is safe only while
 * they read no repository secret and use a backend that exists only inside
 * the job (docs/workflow-security.md): the scrubber removes the run's
 * password, its signing key and JWT-shaped values, not every credential a
 * trace can hold.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  jobBlock,
  runnerProblems,
  traceJobProblems,
  traceUploaders,
  TRACE_JOBS,
} from './authJobs'

const root = path.join(__dirname, '../..')
const workflow = readFileSync(
  path.join(root, '.github/workflows/ci.yml'),
  'utf8'
)
const runScript = readFileSync(
  path.join(root, 'scripts/auth-e2e/run.ts'),
  'utf8'
)

/** A job that neither makes nor uploads the trace. */
function otherJob(): string {
  const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))
  for (const [, name] of jobs.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm))
    if (!traceUploaders(workflow).includes(name!)) return name!
  throw new Error('no other job')
}

/** The workflow with `line` added to a job's first step list. */
function withLine(job: string, line: string): string {
  const block = jobBlock(workflow, job)!
  const at = block.indexOf('    steps:\n')
  const changed = block.slice(0, at) + line + '\n' + block.slice(at)
  return workflow.replace(block, changed)
}

describe('the jobs that upload a trace', () => {
  it('read no secret and use only a backend inside the job', () => {
    expect(traceJobProblems(workflow)).toEqual([])
    expect(runnerProblems(runScript)).toEqual([])
  })

  it('both upload the trace, so both are guarded', () => {
    for (const job of TRACE_JOBS) {
      const block = jobBlock(workflow, job)
      expect(block).not.toBeNull()
      expect(block).toContain('auth-e2e-failure-notes/**/trace.zip')
    }
  })

  it('the jobs that make or upload the trace are found by their text, and are the guarded ones', () => {
    expect(traceUploaders(workflow)).toEqual([...TRACE_JOBS])
    // A third job copied from the first, under another name.
    const copy = jobBlock(workflow, TRACE_JOBS[0])!.replace(
      `  ${TRACE_JOBS[0]}:`,
      '  e2e-auth-copy:'
    )
    const changed = workflow.replace(/^jobs:$/m, `jobs:\n${copy}`)
    expect(traceJobProblems(changed)).toContain(
      'e2e-auth-copy: makes or uploads the sign-in trace but is not in TRACE_JOBS'
    )
  })

  it.each([
    [
      'in a trace job',
      TRACE_JOBS[0],
      '    env:\n      KEY: ${{ secrets.CONVEX_DEPLOY_KEY }}',
    ],
    [
      'as the whole context',
      TRACE_JOBS[1],
      '    env:\n      ALL: ${{ toJSON(secrets) }}',
    ],
    ["as a called workflow's key", TRACE_JOBS[0], '    secrets: inherit'],
    ['in capitals', TRACE_JOBS[0], '    env:\n      KEY: ${{ SECRETS.KEY }}'],
    [
      'after a # inside a quoted string',
      TRACE_JOBS[0],
      '    env:\n      NOTE: "see #12 ${{ secrets.KEY }}"',
    ],
    ['in another job', otherJob(), '    env:\n      KEY: ${{ secrets.KEY }}'],
    [
      'in an anchor another job defines',
      otherJob(),
      '    env: &shared\n      KEY: ${{ secrets.KEY }}',
    ],
  ])('a secret read %s fails the check', (_, job, line) => {
    expect(
      traceJobProblems(withLine(job, line)).some((problem) =>
        problem.startsWith('ci.yml reads a secret')
      )
    ).toBe(true)
  })

  it.each(TRACE_JOBS)('%s fails the check with an environment', (job) => {
    expect(
      traceJobProblems(withLine(job, '    environment: preview'))
    ).toContain(`${job}: uses an environment`)
  })

  it.each(TRACE_JOBS)(
    '%s fails the check when it names a backend that is not local',
    (job) => {
      expect(
        traceJobProblems(
          withLine(
            job,
            '    env:\n      PLAYWRIGHT_BASE_URL: https://example.convex.cloud'
          )
        )
      ).toContain(
        `${job}: names a host that is not local (example.convex.cloud)`
      )
      expect(
        traceJobProblems(
          withLine(job, '    env:\n      CONVEX_DEPLOYMENT: dev:some-team')
        )
      ).toContain(`${job}: sets the backend itself`)
    }
  )

  it('a local address, a comment or a file named for secrets is no problem', () => {
    const job = TRACE_JOBS[0]
    expect(
      traceJobProblems(
        withLine(
          job,
          '    # see https://docs.github.com/en/actions\n    env:\n      PLAYWRIGHT_BASE_URL: http://127.0.0.1:3125\n      SECRETS_FILE: auth-e2e-secrets.json'
        )
      )
    ).toEqual([])
  })

  it('the workflow-level env may not read a secret either', () => {
    const changed = workflow.replace(
      /^jobs:$/m,
      'env:\n  TOKEN: ${{ secrets.GITHUB_TOKEN }}\n\njobs:'
    )
    expect(traceJobProblems(changed)).toContain(
      'ci.yml reads a secret (${{ secrets.GITHUB_TOKEN }}). A job that needs one goes in another workflow file; or remove the trace upload, or prove the scrub covers it (docs/workflow-security.md).'
    )
  })

  it('the runner keeps the anonymous local backend and checks its address', () => {
    expect(
      runnerProblems(
        runScript.replace(
          "const DEPLOYMENT = 'anonymous:anonymous-agent'",
          "const DEPLOYMENT = 'dev:a-team'"
        )
      )
    ).toEqual(['run.ts: the deployment is not the local anonymous one'])
    expect(
      runnerProblems(
        runScript.replace(
          "host !== '127.0.0.1' && host !== 'localhost'",
          'false'
        )
      )
    ).toEqual(['run.ts: the local backend address is not checked'])
  })
})
