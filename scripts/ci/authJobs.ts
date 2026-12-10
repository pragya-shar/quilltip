/**
 * The condition that keeps the sign-in jobs' trace upload safe
 * (docs/workflow-security.md): the jobs that upload a failed test's trace
 * use no repository secret and only a backend that exists inside the job.
 * The scrubber (scripts/auth-e2e/scrub-failure-notes.ts) removes the run's
 * password, its signing key and JWT-shaped values; other credentials of the
 * run can stay in a trace, and are harmless only because of this.
 *
 * Read from the workflow's raw text, without a YAML parser. The secret rule
 * covers the whole file (comments, quoted strings, anchors and other jobs
 * included); only the host and backend checks drop comments.
 */

/** The jobs that upload a failed test's trace. */
export const TRACE_JOBS = ['e2e-auth', 'e2e-auth-webkit'] as const

/** What marks a job as one that makes or uploads the sign-in trace. */
const TRACE_MARKS =
  /auth-e2e-failure-notes|scrub-failure-notes|test:e2e:auth|trace\.zip/i

/** Hosts a URL in these jobs may name: the runner itself. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** The lines of a job, from its key to the next job's key. */
export function jobBlock(workflow: string, job: string): string | null {
  const lines = workflow.split('\n')
  const start = lines.findIndex((line) => line === `  ${job}:`)
  if (start === -1) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line))
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join('\n')
}

/** The jobs under `jobs:` that make or upload the sign-in trace, found by
 * their text, not by name. */
export function traceUploaders(workflow: string): string[] {
  const lines = workflow.split('\n')
  const from = lines.indexOf('jobs:')
  const names: string[] = []
  for (const line of lines.slice(from + 1)) {
    if (/^[A-Za-z]/.test(line)) break
    const key = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)
    if (key) names.push(key[1]!)
  }
  return names.filter((job) => TRACE_MARKS.test(jobBlock(workflow, job)!))
}

/** A line without its YAML comment (a `#` at the start or after a space,
 * outside quotes, which these jobs do not put a `#` in). */
function withoutComment(line: string): string {
  const at = line.search(/(^|\s)#/)
  return at === -1 ? line : line.slice(0, at)
}

/** Where YAML text reads a secret: a `secrets` context inside an
 * expression, or a `secrets:` key (a called workflow's `inherit`), in any
 * case. The word alone, as in a step name or a file name, is not one. */
function secretReads(code: string): string[] {
  const found: string[] = []
  for (const expression of code.match(/\$\{\{[\s\S]*?\}\}/g) ?? [])
    if (/\bsecrets\b/i.test(expression)) found.push(expression)
  for (const key of code.match(/^\s*secrets\s*:.*$/gim) ?? [])
    found.push(key.trim())
  return found
}

/** Why the trace upload would no longer be safe; empty when it is. */
export function traceJobProblems(workflow: string): string[] {
  const problems: string[] = []
  // A secret anywhere in this workflow (another job's anchor, a needs
  // output, text after a `#` that YAML keeps) can reach a trace job.
  for (const read of secretReads(workflow))
    problems.push(
      `ci.yml reads a secret (${read}). A job that needs one goes in another workflow file; or remove the trace upload, or prove the scrub covers it (docs/workflow-security.md).`
    )
  const uploaders = traceUploaders(workflow)
  for (const job of uploaders)
    if (!(TRACE_JOBS as readonly string[]).includes(job))
      problems.push(
        `${job}: makes or uploads the sign-in trace but is not in TRACE_JOBS`
      )
  for (const job of TRACE_JOBS) {
    const block = jobBlock(workflow, job)
    if (block === null) {
      problems.push(`${job}: not found`)
      continue
    }
    if (/^\s+environment\s*:/im.test(block))
      problems.push(`${job}: uses an environment`)
    const code = block.split('\n').map(withoutComment).join('\n')
    for (const url of code.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]+/gi) ?? []) {
      let host = ''
      try {
        host = new URL(url.replace(/\$\{\{[^}]*\}\}/g, 'x')).host
      } catch {
        host = url
      }
      const name = host.replace(/:\d+$/, '')
      if (!LOCAL_HOSTS.has(name))
        problems.push(`${job}: names a host that is not local (${name})`)
    }
    if (/CONVEX_(URL|DEPLOYMENT|DEPLOY_KEY|SITE_URL)/i.test(code))
      problems.push(`${job}: sets the backend itself`)
  }
  return problems
}

/** Why scripts/auth-e2e/run.ts would no longer keep the backend inside
 * the job; empty when it does. */
export function runnerProblems(runScript: string): string[] {
  const problems: string[] = []
  if (!/const DEPLOYMENT = 'anonymous:anonymous-agent'/.test(runScript))
    problems.push('run.ts: the deployment is not the local anonymous one')
  if (!/host !== '127\.0\.0\.1' && host !== 'localhost'/.test(runScript))
    problems.push('run.ts: the local backend address is not checked')
  return problems
}
