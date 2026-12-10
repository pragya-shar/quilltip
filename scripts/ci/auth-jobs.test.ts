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

  it.each(TRACE_JOBS)('%s fails the check when it reads a secret', (job) => {
    expect(
      traceJobProblems(
        withLine(job, '    env:\n      KEY: ${{ secrets.CONVEX_DEPLOY_KEY }}')
      )
    ).toContain(`${job}: reads a secret`)
    expect(
      traceJobProblems(
        withLine(job, '    env:\n      ALL: ${{ toJSON(secrets) }}')
      )
    ).toContain(`${job}: reads a secret`)
    expect(traceJobProblems(withLine(job, '    secrets: inherit'))).toContain(
      `${job}: reads a secret`
    )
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
      'the workflow-level env reads a secret'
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
