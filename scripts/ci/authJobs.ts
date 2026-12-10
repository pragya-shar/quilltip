/**
 * The condition that keeps the sign-in jobs' trace upload safe
 * (docs/workflow-security.md): the jobs that upload a failed test's trace
 * use no repository secret and only a backend that exists inside the job.
 * The scrubber (scripts/auth-e2e/scrub-failure-notes.ts) removes the run's
 * password, its signing key and JWT-shaped values; other credentials of the
 * run can stay in a trace, and are harmless only because of this.
 *
 * Read from the raw text of .github/workflows/ci.yml only, without a YAML
 * parser. One YAML value has many spellings, so the file's form is made
 * canonical first, by refusal: no escape that can spell a letter (\x, \u,
 * \U, \N), no `$` joined to the next line, no tag or anchor in any
 * spelling (a value that starts with `!` or `&`), no alias, merge key or
 * explicit `?` key, one document, no line break but LF, `jobs:` the last
 * top-level key with nothing at column 0 after it, and no
 * pull_request_target or workflow_run trigger. Then text matching holds.
 * Where the text cannot be read (no plain `jobs:` line, a job key in
 * another form), the guard fails rather than pass. Job keys are read only
 * below `jobs:`, so a decoy key above it hides nothing.
 * The secret rule covers the whole file (comments, quoted strings, anchors
 * and other jobs included); only the host and backend checks drop comments.
 */

/** The jobs that upload a failed test's trace. */
export const TRACE_JOBS = ['e2e-auth', 'e2e-auth-webkit'] as const

/** What marks a job as one that makes or uploads the sign-in trace. */
const TRACE_MARKS =
  /auth-e2e-failure-notes|scrub-failure-notes|test:e2e:auth|trace\.zip/i

/** Hosts a URL in these jobs may name: the runner itself. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** A job's key under `jobs:`, plain or quoted, with or without a comment. */
const JOB_KEY = /^ {2}(["']?)([A-Za-z0-9_-]+)\1:\s*(#.*)?$/

/** The lines of a job under `jobs:`, from its key to the next job's key. */
export function jobBlock(workflow: string, job: string): string | null {
  const lines = workflow.split('\n')
  const from = lines.indexOf('jobs:')
  if (from === -1) return null
  const start = lines.findIndex(
    (line, at) => at > from && JOB_KEY.exec(line)?.[2] === job
  )
  if (start === -1) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => JOB_KEY.test(line))
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join('\n')
}

/** The job keys under a plain `jobs:` line, and the lines at a job key's
 * indent that are not a key this guard can read (a flow-valued job, say). */
export function jobKeys(workflow: string): { names: string[]; odd: string[] } {
  const lines = workflow.split('\n')
  const from = lines.indexOf('jobs:')
  const names: string[] = []
  const odd: string[] = []
  if (from === -1) return { names, odd }
  for (const line of lines.slice(from + 1)) {
    if (/^[A-Za-z]/.test(line)) break
    const key = JOB_KEY.exec(line)
    if (key) names.push(key[2]!)
    else if (/^ {2}[^\s#]/.test(line)) odd.push(line.trim())
  }
  return { names, odd }
}

/** The jobs under `jobs:` that make or upload the sign-in trace, found by
 * their text, not by name. */
export function traceUploaders(workflow: string): string[] {
  return jobKeys(workflow).names.filter((job) =>
    TRACE_MARKS.test(jobBlock(workflow, job)!)
  )
}

/** A line without its YAML comment (a `#` at the start or after a space,
 * outside quotes, which these jobs do not put a `#` in). */
function withoutComment(line: string): string {
  const at = line.search(/(^|\s)#/)
  return at === -1 ? line : line.slice(0, at)
}

/** Where YAML text reads a secret: a `secrets` context inside an
 * expression, or a `secrets` key (a called workflow's `inherit`) plain,
 * quoted, in a flow mapping or as an explicit `?` key, in any case. A
 * backslash line join is undone first. The word alone, as in a step name
 * or a file name, is not one. */
function secretReads(text: string): string[] {
  const code = text.replace(/\\\r?\n[ \t]*/g, '')
  const found: string[] = []
  for (const expression of code.match(/\$\{\{[\s\S]*?\}\}/g) ?? [])
    if (/\bsecrets\b/i.test(expression)) found.push(expression)
  const keys = [
    /^[ \t]*(?:\?[ \t]*)?(["']?)secrets\1[ \t]*:.*$/gim,
    /[{,][ \t]*(["']?)secrets\1[ \t]*:.*$/gim,
    /^[ \t]*\?[ \t]*(["']?)secrets\1[ \t]*$/gim,
  ]
  for (const key of keys)
    for (const match of code.match(key) ?? []) found.push(match.trim())
  return found
}

/** The YAML forms ci.yml may not use, so that its text says what YAML
 * reads (none is in it today). */
const REFUSED_FORMS: [RegExp, string][] = [
  [/\\[xuUN]/, 'a double-quoted escape (\\x, \\u, \\U or \\N)'],
  [/\$\\\r?$/m, 'a `$` joined to the next line'],
  [/^\s*<<\s*:|[{,]\s*<<\s*:/m, 'a merge key (<<)'],
  // A node starts at a line's first character (after the indent and any
  // `- `, `? ` or `: `), after `: `, and after `[`, `{` or `,` (not the
  // `{` of an expression `${{`). `!!` and `!<` anywhere.
  [
    /!!|!<|^[ \t]*(?:[-?:][ \t]+)*[!&]|:[ \t]+[!&]|(?<!\$\{?)[[{,][ \t]*[!&]/m,
    'a tag or an anchor (a value that starts with ! or &)',
  ],
  [/^\s*\?(\s|$)|[{,]\s*\?\s/m, 'an explicit key (?)'],
  [/\n(---|\.\.\.)(\s|$)/, 'a second document (--- or ...)'],
  [/[\r\u0085\u2028\u2029]/, 'a line break other than LF (CR, NEL, LS or PS)'],
  [
    /^jobs:$(?:\n(?:[ \t].*|#.*|))*\n[^\s#]/m,
    'a line at column 0 after `jobs:` (a second jobs key, a key after jobs or a line of a string)',
  ],
  [
    /^\s*(-\s+|[^\s#][^:#]*:\s+)\*[A-Za-z0-9_-]+\s*(#.*)?$|[[{,]\s*\*[A-Za-z0-9_-]+\s*[\]},]/m,
    'an alias (*name)',
  ],
  [
    /\b(pull_request_target|workflow_run)\b/,
    'a pull_request_target or workflow_run trigger',
  ],
]

/** Why ci.yml's form is not the canonical one this guard reads. */
export function formProblems(workflow: string): string[] {
  return REFUSED_FORMS.filter(([form]) => form.test(workflow)).map(
    ([, what]) =>
      `ci.yml uses ${what}. Write it in the plain form: this guard reads text, not YAML (docs/workflow-security.md).`
  )
}

/** Why the trace upload would no longer be safe; empty when it is. */
export function traceJobProblems(workflow: string): string[] {
  const problems: string[] = formProblems(workflow)
  // A secret anywhere in this workflow (another job's anchor, a needs
  // output, text after a `#` that YAML keeps) can reach a trace job.
  for (const read of secretReads(workflow))
    problems.push(
      `ci.yml reads a secret (${read}). A job that needs one goes in another workflow file; or remove the trace upload, or prove the scrub covers it (docs/workflow-security.md).`
    )
  const { names, odd } = jobKeys(workflow)
  if (names.length === 0)
    problems.push(
      'ci.yml: no jobs found under a plain `jobs:` line, so nothing below is checked (docs/workflow-security.md).'
    )
  for (const line of odd)
    problems.push(
      `ci.yml: a job key this guard cannot read (${line}). Write the job as a plain key with its body below (docs/workflow-security.md).`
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
