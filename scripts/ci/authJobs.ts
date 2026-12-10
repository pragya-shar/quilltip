/**
 * The condition that keeps the sign-in jobs' trace upload safe
 * (docs/workflow-security.md): the two jobs that upload a failed test's
 * trace use no repository secret and only a backend that exists inside the
 * job. The scrubber (scripts/auth-e2e/scrub-failure-notes.ts) removes the
 * run's password, its signing key and JWT-shaped values; other credentials
 * of the run can stay in a trace, and are harmless only because of this.
 *
 * Read from the workflow's text: each job's block, comments dropped.
 */

/** The jobs that upload a failed test's trace. */
export const TRACE_JOBS = ['e2e-auth', 'e2e-auth-webkit'] as const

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

/** The workflow's top-level `env:` and `defaults:` blocks, which reach
 * every job. */
function topLevelBlocks(workflow: string): string {
  const lines = workflow.split('\n')
  const out: string[] = []
  let inside = false
  for (const line of lines) {
    if (/^[A-Za-z]/.test(line)) inside = /^(env|defaults):/.test(line)
    if (inside) out.push(line)
  }
  return out.join('\n')
}

/** A line without its YAML comment (a `#` at the start or after a space,
 * outside quotes, which these jobs do not put a `#` in). */
function withoutComment(line: string): string {
  const at = line.search(/(^|\s)#/)
  return at === -1 ? line : line.slice(0, at)
}

/** Whether YAML text reads a secret: a `secrets` context inside an
 * expression, or a `secrets:` key (a called workflow's `inherit`). The word
 * alone, as in a step name or a file name, is not one. */
function readsSecret(code: string): boolean {
  for (const expression of code.match(/\$\{\{[\s\S]*?\}\}/g) ?? [])
    if (/\bsecrets\b/.test(expression)) return true
  return /^\s*secrets\s*:/m.test(code)
}

/** Why the trace upload would no longer be safe; empty when it is. */
export function traceJobProblems(workflow: string): string[] {
  const problems: string[] = []
  const top = topLevelBlocks(workflow)
    .split('\n')
    .map(withoutComment)
    .join('\n')
  if (readsSecret(top)) problems.push('the workflow-level env reads a secret')
  for (const job of TRACE_JOBS) {
    const block = jobBlock(workflow, job)
    if (block === null) {
      problems.push(`${job}: not found`)
      continue
    }
    const code = block.split('\n').map(withoutComment).join('\n')
    if (readsSecret(code)) problems.push(`${job}: reads a secret`)
    if (/^\s+environment:/m.test(code))
      problems.push(`${job}: uses an environment`)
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
    if (/CONVEX_(URL|DEPLOYMENT|DEPLOY_KEY|SITE_URL)/.test(code))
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
