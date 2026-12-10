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
  formProblems,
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

  it.each([
    [
      'with a \\x escape for the $',
      '    env:\n      KEY: "\\x24{{ secrets.KEY }}"',
    ],
    [
      'with a \\x escape inside the word',
      '    env:\n      KEY: "${{ \\x73ecrets.KEY }}"',
    ],
    ['with a \\u escape', '    env:\n      KEY: "\\u0024{{ secrets.KEY }}"'],
    [
      'with a \\U escape',
      '    env:\n      KEY: "\\U00000024{{ secrets.KEY }}"',
    ],
    ['with a \\N escape', '    env:\n      KEY: "\\N${{ secrets.KEY }}"'],
    [
      'with the $ joined to the next line',
      '    env:\n      KEY: "$\\\n        {{ secrets.KEY }}"',
    ],
    [
      'with the word split over a line join',
      '    env:\n      KEY: "${{ sec\\\n        rets.KEY }}"',
    ],
    ['as a quoted key', '    "secrets": inherit'],
    ['as a single-quoted key', "    'secrets': inherit"],
    [
      'in a flow mapping',
      '    with: { uses: ./.github/workflows/x.yml, secrets: inherit }',
    ],
    ['as an explicit key', '    ? secrets\n    : inherit'],
  ])('a secret read %s fails the check', (_, line) => {
    expect(traceJobProblems(withLine(TRACE_JOBS[0], line))).not.toEqual([])
  })

  it('ci.yml uses none of the refused YAML forms today', () => {
    expect(formProblems(workflow)).toEqual([])
  })

  it.each([
    ['an alias', '    env: *shared', 'an alias (*name)'],
    ['an alias in a list', '    needs: [*first]', 'an alias (*name)'],
    [
      "a job's steps borrowed by alias",
      '    steps: *tracesteps',
      'an alias (*name)',
    ],
    ['a merge key', '    env:\n      <<: *shared', 'a merge key (<<)'],
  ])('%s under jobs: fails the check', (_, line, what) => {
    expect(formProblems(withLine(otherJob(), line))).toContain(
      `ci.yml uses ${what}. Write it in the plain form: this guard reads text, not YAML (docs/workflow-security.md).`
    )
  })

  it.each([
    [
      'a !!str tag on the key',
      '    !!str secrets: inherit',
      'a tag or an anchor (a value that starts with ! or &)',
    ],
    [
      'a tag in an explicit key',
      '    ? !!str secrets\n    : inherit',
      'a tag or an anchor (a value that starts with ! or &)',
    ],
    [
      'an anchor on the key',
      '    &k secrets: inherit',
      'a tag or an anchor (a value that starts with ! or &)',
    ],
    [
      'an explicit key as a block scalar',
      '    ? >-\n      secrets\n    : inherit',
      'an explicit key (?)',
    ],
  ])('a secrets key spelled with %s fails the check', (_, line, what) => {
    expect(formProblems(withLine(TRACE_JOBS[0], line))).toContain(
      `ci.yml uses ${what}. Write it in the plain form: this guard reads text, not YAML (docs/workflow-security.md).`
    )
  })

  it('a second document fails the check', () => {
    expect(formProblems(`${workflow}---\nname: other\n`)).toContain(
      refused(ANY_COLUMN_0)
    )
  })

  it('CR line ends fail the check', () => {
    expect(traceJobProblems(workflow.replace(/\n/g, '\r\n'))).toContain(
      'ci.yml uses a line break other than LF (CR, NEL, LS or PS). Write it in the plain form: this guard reads text, not YAML (docs/workflow-security.md).'
    )
  })

  it.each([
    ['a comment', 'jobs: # every job'],
    ['quotes', '"jobs":'],
  ])('a jobs line with %s fails the check, as no job is found', (_, line) => {
    expect(traceJobProblems(workflow.replace(/^jobs:$/m, line))).toContain(
      'ci.yml: no jobs found under a plain `jobs:` line, so nothing below is checked (docs/workflow-security.md).'
    )
  })

  it('a flow-valued job, placed first, fails the check', () => {
    const flow =
      '  first: { runs-on: ubuntu-latest, steps: [{ run: bun run test:e2e:auth }] }'
    expect(
      traceJobProblems(workflow.replace(/^jobs:$/m, `jobs:\n${flow}`))
    ).toContain(
      `ci.yml: a job key this guard cannot read (${flow.trim()}). Write the job as a plain key with its body below (docs/workflow-security.md).`
    )
  })

  it.each(['pull_request_target', 'workflow_run'])(
    'a %s trigger fails the check',
    (trigger) => {
      const changed = workflow.replace(/^on:$/m, `on:\n  ${trigger}:`)
      expect(formProblems(changed)).toContain(
        'ci.yml uses a pull_request_target or workflow_run trigger. Write it in the plain form: this guard reads text, not YAML (docs/workflow-security.md).'
      )
    }
  )

  it.each([
    ['a trailing comment', '  e2e-auth-copy: # a copy'],
    ['a quoted key', '  "e2e-auth-copy":'],
    ['a single-quoted key', "  'e2e-auth-copy':"],
  ])('a trace job copied under a key with %s is found', (_, key) => {
    const copy = jobBlock(workflow, TRACE_JOBS[0])!.replace(
      `  ${TRACE_JOBS[0]}:`,
      key
    )
    const changed = workflow.replace(/^jobs:$/m, `jobs:\n${copy}`)
    expect(traceUploaders(changed)).toContain('e2e-auth-copy')
    expect(traceJobProblems(changed)).toContain(
      'e2e-auth-copy: makes or uploads the sign-in trace but is not in TRACE_JOBS'
    )
  })

  it('a guarded job that is gone fails the check', () => {
    // Renamed into a job that makes no trace, so only "not found" tells.
    const block = jobBlock(workflow, TRACE_JOBS[1])!
    const changed = workflow.replace(block, '  placeholder:\n    runs-on: x\n')
    expect(traceJobProblems(changed)).toContain(`${TRACE_JOBS[1]}: not found`)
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

/** The message for a form this guard refuses. */
const refused = (what: string) =>
  `ci.yml uses ${what}. Write it in the plain form: this guard reads text, not YAML (docs/workflow-security.md).`

const TAG_OR_ANCHOR = 'a tag or an anchor (a value that starts with ! or &)'
const LINE_BREAK = 'a line break other than LF (CR, NEL, LS or PS)'
/** Whether a problem says a line sits at column 0 after `jobs:`. */
const afterJobs = (problems: string[]) =>
  problems.some((problem) => problem.includes('at column 0 after `jobs:`'))
const OPEN_QUOTE = 'a quoted string that does not end on its line'
const ANY_COLUMN_0 =
  'a line at column 0 that is not a plain key, a comment or a blank line (a document marker, a flow document, a quoted or spaced key, a line of a string)'
const JOBS_KEY = 'a jobs key other than one plain `jobs:` line'
const ALIAS = 'an alias (*name)'
const QUOTED_KEY = 'a quoted key ("key": or \'key\':)'
const SPACED_KEY = "a space before a key's colon (key :)"
const ODD_KEY = 'a key that is not plain ([A-Za-z0-9_-]+)'
const WHITE_SPACE =
  'white space other than space and tab (a BOM, NBSP or another space)'

describe('forms the guard cannot read fail, whatever their spelling', () => {
  it.each([
    ['a non-specific tag', '    ! secrets: inherit'],
    ['a local tag', '    !t secrets: inherit'],
    ['a !!str tag', '    !!str secrets: inherit'],
    ['a tag in an explicit key', '    ? !!str secrets\n    : inherit'],
    ['an anchor of a punctuation name', '    &.k secrets: inherit'],
    ['an anchor of a non-ASCII name', '    &é secrets: inherit'],
    ['an anchor on a value', '    env: &.t\n      A: b'],
    ['a tag in a flow mapping', '    with: { ! secrets: inherit }'],
    ['a tag in a list', '    needs: [ !t x ]'],
  ])('%s fails the check', (_, line) => {
    expect(formProblems(withLine(TRACE_JOBS[0], line))).toContain(
      refused(TAG_OR_ANCHOR)
    )
  })

  it('an expression that starts with ! is no tag', () => {
    expect(
      formProblems(
        withLine(otherJob(), '    if: ${{ !cancelled() && !failure() }}')
      )
    ).toEqual([])
  })

  it('shell and URL text with ! and & is no tag or anchor', () => {
    const lines = [
      '    env:',
      '      A: a && b 2>&1 &>/dev/null & wait',
      '      B: https://example.test/?a=1&b=2',
      '      C: ${X:?msg}',
      '    steps:',
      '      - run: |',
      '          test -n "$A" && echo ok',
      '          ---',
    ]
    expect(formProblems(withLine(otherJob(), lines.join('\n')))).toEqual([])
  })

  it.each([
    ['NEL', '\u0085'],
    ['LS', ' '],
    ['PS', ' '],
    ['CR', '\r'],
  ])('a %s line break fails the check', (_, mark) => {
    const changed = withLine(
      TRACE_JOBS[0],
      `    with: {a: b}${mark}    secrets: inherit`
    )
    expect(formProblems(changed)).toContain(refused(LINE_BREAK))
  })

  it.each([
    [
      'a run-name string',
      'run-name: "CI\n  e2e-auth:\n  e2e-auth-webkit:\n  run"',
    ],
    ['a top-level env', 'env:\n  e2e-auth:\n  e2e-auth-webkit:'],
  ])(
    'a decoy trace job key before jobs: in %s does not hide the real job',
    (_, decoy) => {
      const changed = withLine(
        TRACE_JOBS[0],
        '    environment: preview'
      ).replace(/^permissions: \{\}$/m, `permissions: {}\n${decoy}`)
      expect(traceJobProblems(changed)).toContain(
        `${TRACE_JOBS[0]}: uses an environment`
      )
    }
  )

  const copy =
    '  e2e-copy:\n    environment: preview\n    steps:\n      - run: bun run test:e2e:auth\n'

  it('a second jobs: key fails the check', () => {
    expect(formProblems(`${workflow}jobs:\n${copy}`)).toContain(
      refused(JOBS_KEY)
    )
  })

  it('jobs: and job keys at column 0 inside a string before the real jobs fail the check', () => {
    const changed = workflow.replace(
      /^permissions: \{\}$/m,
      'permissions: {}\nrun-name: "CI\njobs:\n  e2e-auth:\n  e2e-auth-webkit:\n"'
    )
    expect(formProblems(changed)).toContain(refused(JOBS_KEY))
  })

  it('a line of a string at column 0 inside a job fails the check', () => {
    const changed = withLine(
      otherJob(),
      '    env:\n      NOTE: "one\nhide\n      two"'
    )
    expect(afterJobs(formProblems(`${changed}${copy}`))).toBe(true)
  })

  it('a line of a string at column 0 after jobs: that looks like a key fails the check', () => {
    const changed = withLine(
      otherJob(),
      '    env:\n      NOTE: "one\nhide: x\n      two"'
    )
    expect(afterJobs(formProblems(`${changed}${copy}`))).toBe(true)
  })
})

/** The workflow with `jobs:` spelled `key`, an environment on e2e-auth,
 * and a decoy plain `jobs:` inside a string at the end. */
function decoyJobs(key: string): string {
  return `${withLine(TRACE_JOBS[0], '    environment: preview').replace(/^jobs:$/m, key)}run-name: 'x\njobs:\n'\n`
}

describe('ci.yml keeps to the subset the guard reads', () => {
  it('a $ joined to the next line fails the check as a form', () => {
    expect(
      formProblems(
        withLine(otherJob(), '    env:\n      KEY: "$\\\n        {{ x }}"')
      )
    ).toContain(refused('a `$` joined to the next line'))
  })

  it('ci.yml, pr-hygiene.yml and the Playwright action use only that subset', () => {
    for (const file of [
      '.github/workflows/ci.yml',
      '.github/workflows/pr-hygiene.yml',
      '.github/actions/playwright-browsers/action.yml',
    ])
      expect(formProblems(readFileSync(path.join(root, file), 'utf8'))).toEqual(
        []
      )
  })

  it('a secrets key spelled through an anchor and an alias fails the check', () => {
    const anchored = withLine(otherJob(), '    env: {"K":&s secrets}')
    const changed = anchored.replace(
      /^jobs:$/m,
      'jobs:\n  called:\n    uses: ./.github/workflows/x.yml\n    *s : inherit'
    )
    expect(traceJobProblems(changed)).toContain(refused(TAG_OR_ANCHOR))
    expect(traceJobProblems(changed)).toContain(refused(ALIAS))
  })

  it('an environment key spelled through an anchor and an alias fails the check', () => {
    const changed = withLine(
      TRACE_JOBS[0],
      '    env: {"K":&e environment}\n    *e : preview'
    )
    expect(traceJobProblems(changed)).toContain(refused(TAG_OR_ANCHOR))
    expect(traceJobProblems(changed)).toContain(refused(ALIAS))
  })

  it.each([
    ['a tag next to a quoted key', '    with: {"K":!t v}'],
    ['an anchor next to a quoted key', '    with: {"K":&x v}'],
    ['a tag after - ', '    services:\n      - !t x'],
    ['an anchor after - ', '    services:\n      - &x y'],
  ])('%s fails the check', (_, line) => {
    expect(formProblems(withLine(otherJob(), line))).toContain(
      refused(TAG_OR_ANCHOR)
    )
  })

  it.each([
    ['an alias as a block key', '    *s : inherit'],
    ['an alias next to a colon', '    with: {a:*s}'],
    ['an alias in a block list', '    services:\n      - *s'],
    ['an alias in a flow list', '    needs: [ *s ]'],
  ])('%s fails the check', (_, line) => {
    expect(formProblems(withLine(otherJob(), line))).toContain(refused(ALIAS))
  })

  it.each([
    ['a double-quoted key', '    "environment": preview'],
    ['a single-quoted key', "    'environment': preview"],
    ['a quoted key in a flow mapping', '    with: {"a": b}'],
  ])('%s fails the check', (_, line) => {
    expect(formProblems(withLine(TRACE_JOBS[0], line))).toContain(
      refused(QUOTED_KEY)
    )
  })

  it.each([
    ['a block key', '    environment : preview'],
    ['a flow key', '    with: {a : b}'],
  ])('a space before the colon of %s fails the check', (_, line) => {
    expect(formProblems(withLine(TRACE_JOBS[0], line))).toContain(
      refused(SPACED_KEY)
    )
  })

  it.each([
    ['a block key with a dot', '    env.x: y'],
    ['a flow key with a dot', '    with: {a.b: c}'],
  ])('%s fails the check', (_, line) => {
    expect(formProblems(withLine(otherJob(), line))).toContain(refused(ODD_KEY))
  })

  it.each([
    ['a quoted jobs key', '"jobs":'],
    ['a spaced jobs key', 'jobs :'],
  ])('%s with a decoy plain jobs: in a string fails the check', (_, key) => {
    expect(formProblems(decoyJobs(key))).toContain(refused(ANY_COLUMN_0))
  })

  it('a jobs key with a comment and a decoy plain jobs: in a string fails the check', () => {
    expect(formProblems(decoyJobs('jobs: # all'))).toContain(refused(JOBS_KEY))
  })

  it.each([
    ['a flow document', `{name: CI, jobs: {}}\n${workflow}`],
    ['a document marker with an anchor', `--- &a\n${workflow}`],
    ['a document marker with a tag', `--- !t\n${workflow}`],
  ])('%s fails the check', (_, changed) => {
    expect(formProblems(changed)).toContain(refused(ANY_COLUMN_0))
  })

  it.each([
    ['a BOM at the start', `\ufeff${workflow}`],
    ['an NBSP that starts a line after jobs:', `${workflow}\u00a0x: y\n`],
  ])('%s fails the check', (_, changed) => {
    expect(formProblems(changed)).toContain(refused(WHITE_SPACE))
  })

  it('a key after jobs: fails the check, with its line and where it goes', () => {
    const changed = `${workflow}env:\n  A: b\n`
    const line = changed.split('\n').indexOf('env:') + 1
    expect(
      formProblems(changed).some(
        (problem) =>
          problem.includes(`(line ${line}: env:)`) &&
          problem.includes('Move a key above `jobs:`')
      )
    ).toBe(true)
  })

  it('a job body written as a flow mapping on the next line fails the check', () => {
    const block = jobBlock(workflow, TRACE_JOBS[0])!
    const flow = `  ${TRACE_JOBS[0]}:\n    {runs-on: ubuntu-latest, environment: preview, steps: [{run: "bun run test:e2e:auth"}]}\n`
    const changed = workflow.replace(block, flow)
    expect(formProblems(changed)).toContain(
      refused(
        `a body for the job ${TRACE_JOBS[0]} that does not start with a plain key at indent 4`
      )
    )
    expect(traceJobProblems(changed)).toContain(
      `${TRACE_JOBS[0]}: uses an environment`
    )
  })

  it.each([
    ['a double-quoted', '"a', 'b"'],
    ['a single-quoted', "'a", "b'"],
  ])(
    '%s string that swallows a decoy job line fails the check',
    (_, open, close) => {
      const changed = withLine(
        TRACE_JOBS[0],
        `    env:\n      X: ${open}\n  quality:\n        ${close}\n    environment: preview`
      )
      expect(formProblems(changed)).toContain(refused(OPEN_QUOTE))
    }
  )

  it('quoted strings that end on their line, with quotes inside, are no problem', () => {
    const lines = [
      '    env:',
      "      A: 'it''s'",
      '      B: "a \\"b\\" c"',
      '      C: [ "x", \'y\' ]',
    ]
    expect(formProblems(withLine(otherJob(), lines.join('\n')))).toEqual([])
  })

  it('a job given twice fails the check', () => {
    const changed = `${workflow}  ${TRACE_JOBS[0]}:\n    environment: preview\n`
    expect(formProblems(changed)).toContain(
      refused(`the job ${TRACE_JOBS[0]} twice (YAML parsers keep one)`)
    )
  })
})
