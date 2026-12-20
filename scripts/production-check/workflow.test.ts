import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { formProblems, jobBlock, jobKeys } from '../ci/authJobs'

// The production check's workflow holds the only write permission in any
// workflow: `issues: write`, on the job that tells the collaborators. These
// are text checks on the workflow files (docs/workflow-security.md); they
// catch an accidental change, and review covers a deliberate one.

const root = path.resolve(import.meta.dirname, '../..')
const WORKFLOWS = path.join(root, '.github/workflows')
const FILE = 'production-check.yml'
const workflow = readFileSync(path.join(WORKFLOWS, FILE), 'utf8')

/** A line without its comment: from a `#` at its start or after a space. */
function withoutComment(line: string): string {
  return line.replace(/(^|\s)#.*$/, '')
}

/** Each line that grants a write permission, as `file job: line`; the job
 * is `(workflow)` above the `jobs:` line. */
function writeGrants(file: string, text: string): string[] {
  const grants: string[] = []
  let job = '(workflow)'
  let inJobs = false
  for (const raw of text.split('\n')) {
    if (raw === 'jobs:') inJobs = true
    const key = inJobs ? /^ {2}([A-Za-z0-9_-]+):/.exec(raw) : null
    if (key) job = key[1]!
    const line = withoutComment(raw)
    if (/:\s*write\b|\bwrite-all\b/.test(line))
      grants.push(`${file} ${job}: ${line.trim()}`)
  }
  return grants
}

/** The text of every `run:` script, a one-line value or a block. */
function runScripts(text: string): string[] {
  const lines = text.split('\n')
  const scripts: string[] = []
  lines.forEach((line, at) => {
    const run = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line)
    if (!run) return
    if (run[2] && !/^[|>]/.test(run[2])) {
      scripts.push(run[2])
      return
    }
    const body: string[] = []
    for (const next of lines.slice(at + 1)) {
      if (next.trim() !== '' && next.search(/\S/) <= run[1]!.length) break
      body.push(next)
    }
    scripts.push(body.join('\n'))
  })
  return scripts
}

/** A job's text, or a failed test when the job is missing. */
function job(name: string): string {
  const block = jobBlock(workflow, name)
  expect(block, `job ${name} in ${FILE}`).not.toBeNull()
  return block!
}

/** One step of a job, from its `- name:` line to the next step. */
function step(jobText: string, name: string): string {
  const start = jobText.indexOf(`      - name: ${name}\n`)
  expect(start, `step ${name}`).toBeGreaterThan(-1)
  const next = jobText.indexOf('\n      - ', start + 1)
  return jobText.slice(start, next === -1 ? undefined : next)
}

describe('write permissions in the workflows', () => {
  const files = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))

  it('every workflow starts with no permission', () => {
    for (const file of files)
      expect(readFileSync(path.join(WORKFLOWS, file), 'utf8'), file).toMatch(
        /^permissions: \{\}$/m
      )
  })

  it('the only write grant is issues on the alert job of the production check', () => {
    const grants = files.flatMap((file) =>
      writeGrants(file, readFileSync(path.join(WORKFLOWS, file), 'utf8'))
    )
    expect(grants).toEqual([`${FILE} alert: issues: write`])
  })

  it('finds a grant in another spelling', () => {
    expect(
      writeGrants('x.yml', 'jobs:\n  a:\n    permissions: write-all\n')
    ).toEqual(['x.yml a: permissions: write-all'])
    expect(
      writeGrants('x.yml', 'permissions: { contents: write }\njobs:\n')
    ).toEqual(['x.yml (workflow): permissions: { contents: write }'])
    expect(
      writeGrants('x.yml', 'jobs:\n  a:\n    # contents: write\n')
    ).toEqual([])
  })
})

describe('the production check workflow', () => {
  it('keeps to the subset of YAML the workflow guard reads', () => {
    expect(formProblems(workflow)).toEqual([])
    expect(jobKeys(workflow)).toEqual({
      names: ['production', 'drill', 'alert'],
      odd: [],
    })
  })

  it('puts no expression in a run script: values come through env', () => {
    const scripts = runScripts(workflow)
    expect(scripts.length).toBe(5)
    for (const script of scripts) expect(script).not.toContain('${{')
  })

  it('checks production only on main, and never in a drill', () => {
    expect(job('production')).toContain(
      "    if: github.ref == 'refs/heads/main' && inputs.drill != true\n"
    )
  })

  it('a drill fails on purpose and reads nothing', () => {
    const drill = job('drill')
    expect(drill).toContain('    if: inputs.drill == true\n')
    expect(drill).toContain('    permissions: {}\n')
    expect(drill).not.toMatch(/uses:|checkout|\bbun\b|curl|https?:/)
    expect(
      runScripts(drill).map((script) => script.trim().split(/\s+/))
    ).toEqual([['echo', 'drill', 'exit', '1']])
  })

  it('the alert job grants issues only, and runs no repository code or action', () => {
    const alert = job('alert')
    expect(alert).toContain(
      '    permissions:\n      issues: write\n    steps:\n'
    )
    expect(alert).toContain('    needs: [production, drill]\n')
    expect(alert).not.toMatch(/uses:|checkout|\bbun\b|scripts\/|\.\/|secrets/)
    expect(alert).toContain('GH_TOKEN: ${{ github.token }}')
  })

  it('a real result counts only on main; a drill from any branch', () => {
    const condition = /^ {4}if: \$\{\{ (.*) \}\}$/m.exec(job('alert'))?.[1]
    expect(condition).toBe(
      "always() && ((github.ref == 'refs/heads/main' && (needs.production.result == 'failure' || needs.production.result == 'success')) || needs.drill.result == 'failure')"
    )
  })

  it('a drill opens a drill issue, and a pass closes only the real one', () => {
    const open = step(job('alert'), 'Open the issue, or add this run to it')
    expect(open).toContain(
      "if: needs.production.result == 'failure' || needs.drill.result == 'failure'"
    )
    expect(open).toContain("DRILL: ${{ needs.drill.result == 'failure' }}")
    expect(open).toContain('label=production-check-drill')
    expect(open).toContain("tag='[drill] '")
    expect(open).toContain('--title "${tag}Production check is failing"')
    expect(open).toContain('--assignee pragya-shar --assignee 0xbhvn')

    const close = step(job('alert'), 'Close the issue after a passing run')
    expect(close).toContain(
      "if: github.ref == 'refs/heads/main' && needs.production.result == 'success'"
    )
    expect(close).toContain('--label production-check --state open')
    expect(close).not.toMatch(/drill/)
  })

  it('runs one at a time, so two failing runs cannot both open an issue', () => {
    expect(workflow).toContain(
      'concurrency:\n  group: production-check\n  cancel-in-progress: false\n'
    )
  })
})
