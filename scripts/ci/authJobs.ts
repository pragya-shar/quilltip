/**
 * The condition that keeps the sign-in jobs' trace upload safe
 * (docs/workflow-security.md): the jobs that upload a failed test's trace
 * use no repository secret and only a backend that exists inside the job.
 * The scrubber (scripts/auth-e2e/scrub-failure-notes.ts) removes the run's
 * password, its signing key and JWT-shaped values; other credentials of the
 * run can stay in a trace, and are harmless only because of this.
 *
 * Read from the raw text of .github/workflows/ci.yml only, without a YAML
 * parser. One YAML value has many spellings, so the file is first held to
 * a subset that a line reader reads as a YAML parser does (REFUSED_FORMS):
 * plain keys only, no tag, anchor or alias, a block mapping at the top with
 * one `jobs:` line last, each job once with a block body, quoted strings
 * that end on their line, space, tab and LF as the only white space. Then
 * text matching holds. Where the text cannot be read (no `jobs:` line, a
 * job key in another form), the guard fails rather than pass. Job keys are
 * read only below `jobs:`, so a decoy key above it hides nothing.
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

/** A character that may follow `&` or `*` in an anchor or alias name. */
const NAME = String.raw`[^ \t\n,[\]{}()]`

/** Where a YAML node can start: a line's first character after the indent
 * and any `- `, `? ` or `: `; after `:` (with or without a space); after
 * `[`, `{` or `,` (not the `{` of an expression `${{`). */
const NODE_START = String.raw`^[ \t]*(?:[-?:][ \t]+)*|:[ \t]*|(?<!\$\{?)[[{,][ \t]*`

/**
 * The text the key rules read: a block value that starts with an
 * expression (`key: ${{ ... }}` or `- ${{ ... }}`) is a plain scalar to
 * the end of its line, so its JSON or quotes are not keys.
 */
function keyText(workflow: string): string {
  return workflow.replace(
    /^([ \t]*(?:-[ \t]+)*(?:[A-Za-z0-9_-]+:[ \t]+)?)\$\{\{.*$/gm,
    '$1'
  )
}

/**
 * The form ci.yml must keep, so that its text says what YAML reads: every
 * key is plain (`[A-Za-z0-9_-]+` then `:` with no space before it), with
 * no tag, anchor, alias, merge key or `?` key; the top level is a block
 * mapping with `jobs:` exactly once and last; only space, tab and LF as
 * white space and line breaks. Each rule refuses what is outside it
 * (none is in ci.yml today).
 */
const REFUSED_FORMS: { form: RegExp; what: string; keys?: true }[] = [
  { form: /\\[xuUN]/, what: 'a double-quoted escape (\\x, \\u, \\U or \\N)' },
  { form: /\$\\\r?$/m, what: 'a `$` joined to the next line' },
  {
    form: /^[ \t]*(?:-[ \t]+)*<<[ \t]*:|[{,][ \t]*<<[ \t]*:/m,
    what: 'a merge key (<<)',
  },
  {
    form: new RegExp(String.raw`!!|!<|(?:${NODE_START})[!&]`, 'm'),
    what: 'a tag or an anchor (a value that starts with ! or &)',
  },
  {
    form: new RegExp(String.raw`(?:${NODE_START})\*${NAME}`, 'm'),
    what: 'an alias (*name)',
  },
  {
    form: /^[ \t]*(?:-[ \t]+)*\?(?:[ \t]|$)|[{,][ \t]*\?(?:[ \t]|$)/m,
    what: 'an explicit key (?)',
  },
  {
    form: /["'][ \t]*:(?!:)/,
    what: 'a quoted key ("key": or \'key\':)',
    keys: true,
  },
  {
    form: /[^ \t\n][ \t]+:(?=[ \t,\]}]|$)/m,
    what: "a space before a key's colon (key :)",
    keys: true,
  },
  {
    form: /(?:^[ \t]*(?:-[ \t]+)*|(?<!\$\{?)[{,][ \t]*)(?![A-Za-z0-9_-]+:)[^ \t\n#'"[\]{},]+:(?=[ \t,\]}]|$)/m,
    what: 'a key that is not plain ([A-Za-z0-9_-]+)',
    keys: true,
  },
  {
    form: /^(?![ \t]|#|$|[A-Za-z0-9_-]+:(?:[ \t]|$))/m,
    what: 'a line at column 0 that is not a plain key, a comment or a blank line (a document marker, a flow document, a quoted or spaced key, a line of a string)',
  },
  {
    form: /^jobs(?![A-Za-z0-9_-])(?!:$)|^jobs:$[\s\S]*^jobs(?![A-Za-z0-9_-])/m,
    what: 'a jobs key other than one plain `jobs:` line',
  },
  {
    form: /[\r\u0085\u2028\u2029]/,
    what: 'a line break other than LF (CR, NEL, LS or PS)',
  },
  {
    form: /[^\S \t\n\r\u2028\u2029]/,
    what: 'white space other than space and tab (a BOM, NBSP or another space)',
  },
  {
    form: /\b(pull_request_target|workflow_run)\b/,
    what: 'a pull_request_target or workflow_run trigger',
  },
]

/** A message for a form outside the subset. */
function refusal(what: string): string {
  return `ci.yml uses ${what}. Write it in the plain form: this guard reads text, not YAML (docs/workflow-security.md).`
}

/** The first line at column 0 after `jobs:` that is not a comment: a key
 * after jobs (which must come last) or a line of a string. */
function afterJobs(lines: string[]): string | null {
  const from = lines.indexOf('jobs:')
  if (from === -1) return null
  const at = lines.findIndex(
    (line, index) => index > from && /^[^ \t#]/.test(line)
  )
  if (at === -1) return null
  return refusal(
    `a line at column 0 after \`jobs:\` (line ${at + 1}: ${lines[at]!.slice(0, 60)}). Move a key above \`jobs:\`; a string ends on its own line`
  )
}

/** Whether a quoted scalar starts at a node start and does not end on
 * its line: YAML reads its next lines as text, though they look like
 * keys or jobs. */
function openQuote(lines: string[]): boolean {
  const start = new RegExp(String.raw`(?:${NODE_START})(["'])`, 'g')
  for (const line of lines) {
    start.lastIndex = 0
    for (let m = start.exec(line); m; m = start.exec(line)) {
      const rest = line.slice(m.index + m[0].length)
      const end = m[1] === '"' ? /^(?:[^"\\]|\\.)*"/ : /^(?:[^']|'')*'(?!')/
      if (!end.test(rest)) return true
    }
  }
  return false
}

/** Jobs under `jobs:` given twice, or whose body does not start with a
 * plain key at indent 4 (a flow mapping on the next line, say). */
function jobShapeProblems(lines: string[]): string[] {
  const from = lines.indexOf('jobs:')
  const problems: string[] = []
  const seen = new Set<string>()
  if (from === -1) return problems
  lines.forEach((line, at) => {
    const job = at > from ? JOB_KEY.exec(line)?.[2] : undefined
    if (job === undefined) return
    if (seen.has(job))
      problems.push(refusal(`the job ${job} twice (YAML parsers keep one)`))
    seen.add(job)
    const body = lines
      .slice(at + 1)
      .find((next) => next.trim() !== '' && !/^[ \t]*#/.test(next))
    if (!body || !/^ {4}[A-Za-z0-9_-]+:(?:[ \t]|$)/.test(body))
      problems.push(
        refusal(
          `a body for the job ${job} that does not start with a plain key at indent 4`
        )
      )
  })
  return problems
}

/** Why ci.yml's form is not the canonical one this guard reads. */
export function formProblems(workflow: string): string[] {
  const keys = keyText(workflow)
  const lines = workflow.split('\n')
  const problems = REFUSED_FORMS.filter(({ form, keys: onKeys }) =>
    form.test(onKeys ? keys : workflow)
  ).map(({ what }) => refusal(what))
  const after = afterJobs(lines)
  if (after) problems.push(after)
  if (openQuote(keys.split('\n')))
    problems.push(refusal('a quoted string that does not end on its line'))
  return problems.concat(jobShapeProblems(lines))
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
    if (/(?:^[ \t]+|[{,][ \t]*)environment[ \t]*:/im.test(block))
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
