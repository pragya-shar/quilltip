/**
 * Decides which CI jobs a pull request can affect, from the files it changes
 * (docs/workflow/ci-pipeline.md).
 *
 *   bun scripts/ci/plan.ts --base <rev> [--head <rev>]   print the plan
 *   bun scripts/ci/plan.ts --full [--reason <text>]      print the full plan
 *   bun scripts/ci/plan.ts --github ...                  also write job outputs
 *   bun scripts/ci/plan.ts --github --outputs-only ...   outputs, no job summary
 *   bun scripts/ci/plan.ts --event <name> --draft <bool> --full-label <bool>
 *     --attempt <n> [--pull <n>] --base <rev> [--head <rev>]
 *                                                        the plan this run gets
 *   bun scripts/ci/plan.ts --inputs                      print each suite's inputs
 *
 * Each job group has a set of inputs. A group runs when a changed file is one
 * of its inputs; the fixture shards' inputs come from the code itself: the
 * files each fixture server's `Bun.build` reads (`record-bundle.ts`), the
 * specs Playwright lists for the suite, and the files those specs import.
 * The plan fails closed: a file in `EVERYTHING` or any error runs
 * everything, and a suite whose inputs cannot be computed runs. A deleted
 * file that a remaining file still imports makes its suite's inputs
 * uncomputable, so that suite runs; deleted CSS imports and stand-in paths
 * a server names stay in the input sets.
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SURFACE_SUITES } from '../../e2e/suites'
import {
  FIXTURES,
  SURFACES_GROUP,
  surfacesGroup,
  type Fixture,
} from '../fixture-suites'
import { SHARDS, shardProblems, type Shard } from './shards'
import {
  STRING_INPUTS,
  constructCount,
  entryFor,
  type StringInput,
} from './string-inputs'

const root = path.resolve(import.meta.dirname, '../..')

/** A change to any of these runs every job and every shard. */
export const EVERYTHING = [
  'package.json',
  'bun.lock',
  'bunfig.toml',
  'tsconfig.json',
  '.github/workflows/ci.yml',
  'scripts/ci/**',
  // Patched dependencies: a patch changes a package every job may load.
  'patches/**',
]

/**
 * Files outside the Next app and its checks. The app jobs (build, page-load
 * budget, font fallbacks, production build checks, local auth) are skipped
 * only when every changed file is one of these.
 */
export const OUTSIDE_APP = [
  'docs/**',
  '**/*.md',
  'LICENSE',
  'contracts/**',
  'scripts/contracts/**',
  'scripts/integration/**',
  '.github/workflows/pr-hygiene.yml',
  '.github/CODEOWNERS',
  'scripts/pr-hygiene/**',
]

/** Inputs of the Rust job: the workspace and the reproducible build. */
export const CONTRACTS = ['contracts/**', 'scripts/contracts/**']

/** Inputs of the local-network job, besides the files its scripts import. */
export const CONTRACTS_INTEGRATION = [
  'contracts/**',
  'scripts/contracts/**',
  'scripts/integration/**',
]

/** Inputs of every fixture suite, besides its own. */
export const FIXTURE_COMMON = [
  'scripts/run-fixture-e2e.ts',
  'scripts/fixture-suites.ts',
  'e2e/suites/index.ts',
  'e2e/suites/types.ts',
  'playwright.config.ts',
  'postcss.config.mjs',
  'tailwind.config.ts',
]

/**
 * Files that change what every fixture suite sees but sit in no suite's
 * bundle: the request proxy and the routing registries it reads (a redirect
 * or reserved segment moves another suite's paths), the Next config, the CSP
 * module, the TypeScript and Playwright configs, and the fixture runner with
 * the suite registry. A change to one runs every fixture shard. The files
 * `SHARED_ENTRIES` import count too (`sharedInputs`).
 */
export const SHARED = [
  'proxy.ts',
  'next.config.ts',
  'lib/routing/redirects/**',
  'lib/routing/segments/**',
  'lib/security/contentSecurityPolicy.ts',
  'tsconfig*.json',
  'playwright.config.ts',
  'e2e/**/*.config.ts',
  'scripts/fixture-suites.ts',
  'scripts/run-fixture-e2e.ts',
  'e2e/suites/**',
]

/** Entry points whose imports are shared inputs. */
export const SHARED_ENTRIES = [
  'proxy.ts',
  'next.config.ts',
  'scripts/fixture-suites.ts',
  'scripts/run-fixture-e2e.ts',
]

export type Change = { path: string; deleted: boolean; added?: boolean }

export type Decision = { run: boolean; reason: string }

export type Plan = {
  app: Decision
  contracts: Decision
  contractsIntegration: Decision
  shards: { shard: Shard; decision: Decision; suites: string[] }[]
  /** Sentences printed with the plan, such as problems in the shard list. */
  notes?: string[]
}

/**
 * A glob as a regular expression: `*` is any run of characters but `/`,
 * `**` any run of path segments (`a/**` also matches `a`, `**\/x` also `x`),
 * `{a,b}` either word; every other character stands for itself.
 */
export function globToRegExp(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (glob.startsWith('/**', i) && i + 3 === glob.length) {
      out += '(?:/.*)?'
      i += 2
    } else if (glob.startsWith('**/', i)) {
      out += '(?:.*/)?'
      i += 2
    } else if (glob.startsWith('**', i)) {
      out += '.*'
      i += 1
    } else if (c === '*') {
      out += '[^/]*'
    } else if (c === '{' && glob.indexOf('}', i) > i) {
      const end = glob.indexOf('}', i)
      const options = glob.slice(i + 1, end).split(',')
      out += `(?:${options.map((o) => o.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('|')})`
      i = end
    } else {
      out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

/** True when `file` (relative to the root) matches one of the globs. */
export function matches(file: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(file))
}

/** An input set: exact files and glob patterns, relative to the root. */
export type Inputs = {
  files: ReadonlySet<string>
  patterns: readonly string[]
  /** Globs read by name only: a file added or deleted there counts. */
  paths?: readonly string[]
}

function hit(changes: readonly Change[], inputs: Inputs): Change | undefined {
  return changes.find(
    (c) =>
      inputs.files.has(c.path) ||
      matches(c.path, inputs.patterns) ||
      ((c.added === true || c.deleted) && matches(c.path, inputs.paths ?? []))
  )
}

const run = (reason: string): Decision => ({ run: true, reason })
const skip = (reason: string): Decision => ({ run: false, reason })

/** What `decide` knows besides the changes; `undefined` when not computed. */
export type Context = {
  suiteInputs: ReadonlyMap<string, Inputs | undefined>
  /** The local-network job's inputs besides `CONTRACTS_INTEGRATION`. */
  integration: Inputs | undefined
  /** Shared inputs besides `SHARED`: what `SHARED_ENTRIES` import. */
  shared: Inputs | undefined
  knownRoots?: ReadonlySet<string>
  shards?: readonly Shard[]
  allSuites?: readonly Fixture[]
}

/**
 * The plan for a list of changes, given each suite's inputs (`undefined`
 * when they could not be computed). Pure, for the tests.
 */
export function decide(changes: readonly Change[], context: Context): Plan {
  const {
    suiteInputs,
    integration,
    shared: sharedSet,
    knownRoots,
    shards = SHARDS,
    allSuites = FIXTURES,
  } = context
  const why = (c: Change) =>
    c.deleted
      ? `${c.path} (deleted)`
      : unknownRoot(c)
        ? `${c.path} (new top-level path)`
        : c.path
  // A path under a top-level entry the base does not have is one no rule
  // was written for.
  const unknownRoot = (c: Change) =>
    knownRoots !== undefined && !knownRoots.has(c.path.split('/')[0]!)
  const forced =
    changes.find((c) => matches(c.path, EVERYTHING)) ??
    changes.find(unknownRoot)
  // A README in a shared folder is not an input.
  const shared = changes.find(
    (c) =>
      !c.path.endsWith('.md') &&
      (matches(c.path, SHARED) ||
        (sharedSet !== undefined && hit([c], sharedSet) !== undefined))
  )

  const appChange = changes.find((c) => !matches(c.path, OUTSIDE_APP))
  const app = forced
    ? run(why(forced))
    : appChange
      ? run(why(appChange))
      : skip(changes.length === 0 ? 'no changed files' : 'no app file changed')

  const contractsHit = hit(changes, { files: new Set(), patterns: CONTRACTS })
  const contracts = forced
    ? run(why(forced))
    : contractsHit
      ? run(why(contractsHit))
      : skip('no contract file changed')

  const integrationHit = integration
    ? hit(changes, {
        files: integration.files,
        patterns: [...CONTRACTS_INTEGRATION, ...integration.patterns],
        paths: integration.paths,
      })
    : undefined
  const contractsIntegration = forced
    ? run(why(forced))
    : !integration
      ? run('inputs unknown')
      : integrationHit
        ? run(why(integrationHit))
        : skip('no input changed')

  const planned = shards.map((shard) => {
    const names = shardSuiteNames(shard, allSuites)
    if (names.length === 0) {
      return { shard, decision: skip('no suites'), suites: [] }
    }
    if (forced) return { shard, decision: run(why(forced)), suites: names }
    if (!sharedSet) {
      return { shard, decision: run('shared inputs unknown'), suites: names }
    }
    if (shared)
      return { shard, decision: run(`shared: ${why(shared)}`), suites: names }
    const reasons: string[] = []
    const chosen = names.filter((name) => {
      const inputs = suiteInputs.get(name)
      if (!inputs) {
        reasons.push(`${name}: inputs unknown`)
        return true
      }
      const change = hit(changes, inputs)
      if (change) reasons.push(`${name}: ${why(change)}`)
      return change !== undefined
    })
    return chosen.length > 0
      ? { shard, decision: run(reasons.join('; ')), suites: chosen }
      : { shard, decision: skip('no input changed'), suites: [] }
  })

  return { app, contracts, contractsIntegration, shards: planned }
}

/**
 * The suites a shard runs; `@surfaces` names every suite from e2e/suites/
 * that has no shard of its own.
 */
export function shardSuiteNames(
  shard: Shard,
  allSuites: readonly Fixture[] = FIXTURES,
  surfaces: readonly Fixture[] = SURFACE_SUITES
): string[] {
  return shard.suites
    .split(',')
    .map((name) => name.trim())
    .flatMap((name) =>
      name === SURFACES_GROUP
        ? surfacesGroup(surfaces).map((s) => s.name)
        : [name]
    )
    .filter((name) => allSuites.some((s) => s.name === name))
}

/** The run the workflow is planning, as GitHub describes it. */
export type RunEvent = {
  /** `github.event_name`: `push`, `pull_request`, ... */
  event: string
  /** The pull request is a draft (false for any other event). */
  draft: boolean
  /** The pull request carries the `ci-full` label. */
  fullLabel: boolean
  /** `github.run_attempt`: 2 and later are re-runs of every job. */
  attempt: number
}

/** How a run is planned: everything, the draft set, or from its changes. */
export type Mode =
  | { kind: 'full'; reason: string }
  | { kind: 'draft'; reason: string }
  | { kind: 'changes' }

/**
 * Which plan a run gets. A push runs everything. On a pull request: the
 * `ci-full` label runs everything, a draft runs only the jobs no plan can
 * turn off (What changed, Lint & Typecheck, Dependency Audit), a re-run of
 * every job runs everything, and otherwise the changed files decide. Marking
 * a draft ready (`ready_for_review`) is a pull request event like any other,
 * so it gets the plan from its changes on the same head. Required fails for
 * every draft run, whatever ran (ci.yml), so a draft is never green.
 */
export function modeFor(e: RunEvent): Mode {
  if (e.event !== 'pull_request') return { kind: 'full', reason: e.event }
  if (e.fullLabel) return { kind: 'full', reason: 'the ci-full label' }
  if (e.draft) return { kind: 'draft', reason: 'a draft pull request' }
  if (e.attempt > 1)
    return {
      kind: 'full',
      reason: `re-run of every job (attempt ${e.attempt})`,
    }
  return { kind: 'changes' }
}

/** Whether the pull request is a draft now, and where that was read. */
export type DraftState = { draft: boolean; source: 'api' | 'event' }

/**
 * The pull request's draft state when the run plans, read from the GitHub
 * API. The event payload is the state when the event was sent: a push and a
 * "ready" mark seconds apart start two runs in one concurrency group, and
 * the one that survives may carry `draft: true` for a pull request that is
 * already ready. When the API cannot answer, the payload decides, which at
 * worst plans a draft run that Required fails.
 */
export async function draftNow(
  payloadDraft: boolean,
  lookup: () => Promise<boolean>
): Promise<DraftState> {
  try {
    return { draft: await lookup(), source: 'api' }
  } catch (error) {
    console.error(
      `Draft state from the event, not the API: ${error instanceof Error ? error.message : error}`
    )
    return { draft: payloadDraft, source: 'event' }
  }
}

/** `GET /repos/{repo}/pulls/{number}`: its `draft` field. */
export async function fetchPullDraft(options: {
  apiUrl: string
  repo: string
  pull: string
  token: string
  timeoutMs?: number
}): Promise<boolean> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo))
    throw new Error('GITHUB_REPOSITORY is not owner/name')
  if (!/^[1-9][0-9]*$/.test(options.pull))
    throw new Error('the pull request number is not a number')
  if (!options.token) throw new Error('GH_TOKEN is not set')
  const response = await fetch(
    `${options.apiUrl.replace(/\/$/, '')}/repos/${options.repo}/pulls/${options.pull}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${options.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    }
  )
  if (!response.ok) throw new Error(`the API answered ${response.status}`)
  const body = (await response.json()) as { draft?: unknown }
  if (typeof body.draft !== 'boolean')
    throw new Error('the API answer has no draft field')
  return body.draft
}

/** Every planned job off: what a draft pull request runs. */
export function draftPlan(reason: string): Plan {
  return {
    app: skip(reason),
    contracts: skip(reason),
    contractsIntegration: skip(reason),
    shards: SHARDS.map((shard) => ({
      shard,
      decision: skip(reason),
      suites: shardSuiteNames(shard),
    })),
  }
}

/** The plan with every job and every shard on. */
export function fullPlan(reason: string): Plan {
  return {
    app: run(reason),
    contracts: run(reason),
    contractsIntegration: run(reason),
    shards: SHARDS.map((shard) => {
      const suites = shardSuiteNames(shard)
      return {
        shard,
        decision: suites.length > 0 ? run(reason) : skip('no suites'),
        suites,
      }
    }),
  }
}

// ---------------------------------------------------------------------------
// Input sets from the code.

const rel = (file: string) => path.relative(root, path.resolve(root, file))
const inRepo = (file: string) =>
  !rel(file).startsWith('..') && !file.includes('node_modules')

function exec(
  command: string,
  args: string[],
  env: Record<string, string> = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: root,
      env: { ...process.env, ...env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('exit', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

/** Repository files that `entrypoints` import, transitively (packages excluded). */
async function importClosure(entrypoints: string[]): Promise<Set<string>> {
  const result = await Bun.build({
    entrypoints: entrypoints.map((e) => path.resolve(root, e)),
    target: 'bun',
    packages: 'external',
    metafile: true,
    throw: false,
    plugins: [
      {
        // Site URLs in CSS (`/landing/fonts/...`) are not files.
        name: 'site-urls',
        setup(build) {
          build.onResolve({ filter: /^\// }, (args) =>
            existsSync(args.path)
              ? undefined
              : { path: args.path, external: true }
          )
        },
      },
    ],
  })
  if (!result.success || !result.metafile) {
    throw new AggregateError(
      result.logs,
      `Cannot read the imports of ${entrypoints.join(', ')}`
    )
  }
  return new Set(Object.keys(result.metafile.inputs).filter(inRepo).map(rel))
}

/** CSS files that `entries` pull in with relative `@import`s. */
export function cssClosure(
  entries: readonly string[] = ['app/globals.css']
): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    // A missing file still counts: a change may have deleted it.
    seen.add(file)
    if (!existsSync(path.join(root, file))) return
    const css = readFileSync(path.join(root, file), 'utf8')
    for (const m of css.matchAll(/@import\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
      visit(rel(path.join(path.dirname(file), m[1]!)))
    }
  }
  for (const entry of entries) visit(entry)
  return seen
}

/**
 * Paths a fixture server names as string literals (stand-in modules from
 * other fixtures, `public`, font folders it reads at request time). Folders
 * become patterns. Deleted paths still count, as a literal names them.
 */
export function serverLiterals(
  server: string,
  source: string,
  base: string = root
): string[] {
  const dir = path.dirname(server)
  const rel = (file: string) => path.relative(base, path.resolve(base, file))
  const out = new Set<string>()
  for (const m of source.matchAll(/['"`]([\w@.-]+(?:\/[\w@.-]+)*)\/?['"`]/g)) {
    const literal = m[1]!
    const isFile = /\.(m?[jt]sx?|css|json)$/.test(literal)
    const relative = literal.startsWith('./') || literal.startsWith('../')
    // `public` and `app/...` are read from the root; `./x` and `x.ts` from
    // the server's folder, except CSS, which postcss reads from the root.
    const css = literal.endsWith('.css')
    const bases =
      literal === 'public'
        ? ['.']
        : css
          ? [dir, '.']
          : !literal.includes('/') || relative
            ? [dir]
            : [dir, '.']
    if (!literal.includes('/') && !isFile && literal !== 'public') continue
    for (const from of bases) {
      const candidate = rel(path.join(base, from, literal))
      if (candidate === '' || candidate.startsWith('..')) continue
      if (candidate.startsWith('node_modules')) continue
      const full = path.join(base, candidate)
      if (existsSync(full)) {
        out.add(statSync(full).isDirectory() ? `${candidate}/**` : candidate)
      } else if (isFile && literal.includes('/') && literal.length > 4) {
        // A stand-in module that a change deleted still counts.
        out.add(candidate)
      }
    }
  }
  return [...out].sort()
}

type PlaywrightList = {
  config: { rootDir: string; configFile?: string; globalSetup?: string | null }
  suites: { file: string }[]
}

async function suiteInputs(fixture: Fixture, scratch: string): Promise<Inputs> {
  const out = path.join(scratch, `${fixture.name}.json`)
  const recorded = await exec(
    process.execPath,
    [
      '--preload',
      path.join(root, 'scripts/ci/record-bundle.ts'),
      fixture.server,
    ],
    { PLAN_BUNDLE_OUT: out }
  )
  if (recorded.code !== 0 || !existsSync(out)) {
    throw new Error(
      `${fixture.server} did not reach Bun.serve: ${recorded.stderr.slice(-400)}`
    )
  }
  const bundle = JSON.parse(readFileSync(out, 'utf8')) as {
    builds: number
    inputs: string[]
  }
  if (bundle.builds === 0)
    throw new Error(`${fixture.server} built nothing before serving`)

  const listArgs = fixture.config
    ? [
        'x',
        'playwright',
        'test',
        '--list',
        '--reporter=json',
        '--config',
        fixture.config,
      ]
    : ['x', 'playwright', 'test', '--list', '--reporter=json', fixture.spec]
  const listed = await exec(process.execPath, listArgs, {
    ...fixture.env,
    QUILLTIP_E2E_FIXTURES: '1',
  })
  if (listed.code !== 0) {
    throw new Error(
      `Playwright cannot list ${fixture.name}: ${listed.stderr.slice(-400)}`
    )
  }
  const list = JSON.parse(listed.stdout) as PlaywrightList
  const specs = list.suites.map((s) => path.join(list.config.rootDir, s.file))
  if (specs.length === 0) throw new Error(`${fixture.name} lists no specs`)
  const configFile =
    list.config.configFile ?? path.join(root, 'playwright.config.ts')
  const entries = closureEntries(
    fixture,
    specs,
    configFile,
    list.config.globalSetup
  )

  const source = readFileSync(path.join(root, fixture.server), 'utf8')
  const literals = serverLiterals(rel(fixture.server), source)
  const bundled = bundle.inputs.filter(inRepo).map(rel)
  const files = new Set<string>([
    ...bundled,
    ...(await importClosure(entries)),
    rel(fixture.server),
    ...cssClosure([
      'app/globals.css',
      ...literals.filter((l) => l.endsWith('.css')),
      ...bundled.filter((f) => f.endsWith('.css')),
    ]),
  ])
  const patterns = [
    ...FIXTURE_COMMON,
    `${path.dirname(rel(fixture.server))}/**`,
    ...literals,
    // A rebuilt surface's suite is defined in its package's file.
    ...(SURFACE_SUITES.some((s) => s.name === fixture.name)
      ? ['e2e/suites/**']
      : []),
  ]
  return { files, patterns }
}

/**
 * The files whose imports are a suite's inputs: its specs, its config and
 * global setup, and its server process, not only what the server bundles.
 */
export function closureEntries(
  fixture: Pick<Fixture, 'server'>,
  specs: readonly string[],
  configFile: string,
  globalSetup?: string | null
): string[] {
  const entries = [...specs, configFile, path.join(root, fixture.server)]
  if (globalSetup) entries.push(globalSetup)
  return entries
}

/** Every suite's inputs; a suite whose inputs fail is `undefined` (it runs). */
export async function allSuiteInputs(
  suites: readonly Fixture[] = FIXTURES,
  log: (line: string) => void = console.error
): Promise<Map<string, Inputs | undefined>> {
  const scratch = mkdtempSync(path.join(tmpdir(), 'ci-plan-'))
  try {
    const entries = await Promise.all(
      suites.map(async (fixture) => {
        try {
          return [fixture.name, await suiteInputs(fixture, scratch)] as const
        } catch (error) {
          log(
            `${fixture.name}: ${error instanceof Error ? error.message : error}`
          )
          return [fixture.name, undefined] as const
        }
      })
    )
    return new Map(entries)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The files `SHARED_ENTRIES` import. */
export function sharedInputs(): Promise<Set<string>> {
  return importClosure(SHARED_ENTRIES)
}

/** The local-network job's scripts and everything they import. */
export async function integrationInputs(): Promise<Set<string>> {
  const glob = new Bun.Glob('scripts/integration/*.{ts,mts}')
  const entries = [...glob.scanSync({ cwd: root })]
  entries.push('scripts/contracts/bindings.ts')
  return importClosure(entries)
}

/**
 * Files changed between two revisions, with renames as delete plus add.
 * Without `head`, the working tree against `base`, untracked files included.
 */
export function changedFiles(base: string, head?: string): Change[] {
  const git = (args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    if (r.status !== 0)
      throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    return r.stdout.split('\0').filter(Boolean)
  }
  const parts = git([
    'diff',
    '--name-status',
    '--no-renames',
    '-z',
    base,
    ...(head ? [head] : []),
  ])
  const changes: Change[] = []
  for (let i = 0; i < parts.length; i += 2) {
    changes.push({
      path: parts[i + 1]!,
      deleted: parts[i]!.startsWith('D'),
      added: parts[i]!.startsWith('A'),
    })
  }
  if (!head) {
    for (const file of git([
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
    ])) {
      changes.push({ path: file, deleted: false, added: true })
    }
  }
  return changes
}

/** The top-level entries of a revision's tree. */
export function topLevel(rev: string): Set<string> {
  const r = spawnSync('git', ['ls-tree', '--name-only', '-z', rev], {
    cwd: root,
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ls-tree ${rev} failed: ${r.stderr}`)
  return new Set(r.stdout.split('\0').filter(Boolean))
}

/**
 * `inputs` with the inputs its files name as strings (`string-inputs.ts`).
 * An entry applies whether or not a construct is found. `uncovered` lists
 * each file that has constructs and no entry, or a count its entry does not
 * expect; the caller treats those inputs as unknown.
 */
export function withStringInputs(
  inputs: Inputs,
  source: (file: string) => string | undefined = readSource,
  only: Iterable<string> = inputs.files,
  entries: readonly StringInput[] = STRING_INPUTS
): { inputs: Inputs; uncovered: string[] } {
  const patterns = [...inputs.patterns]
  const paths = [...(inputs.paths ?? [])]
  const uncovered: string[] = []
  for (const file of only) {
    const text = source(file)
    const count = text === undefined ? 0 : constructCount(text)
    const entry = entryFor(file, count, matches, entries)
    if (entry) {
      patterns.push(...(entry.to ?? []))
      paths.push(...(entry.paths ?? []))
      if (text !== undefined && count !== entry.constructs) {
        uncovered.push(
          `${file} (${count} reads, its entry says ${entry.constructs})`
        )
      }
    } else if (count > 0) {
      uncovered.push(`${file} (${count} reads, no entry)`)
    }
  }
  return {
    inputs: { files: inputs.files, patterns, paths },
    uncovered: uncovered.sort(),
  }
}

/** Tracked files, for expanding globs. */
function trackedFiles(): string[] {
  const r = spawnSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`)
  return r.stdout.split('\0').filter(Boolean)
}

const CODE = /\.(m?[jt]sx?|cjs)$/

/**
 * `inputs` grown to a fixed point: the code files its content globs reach
 * are added with everything they import, and each new file is scanned for
 * inputs named as strings, until nothing new appears. Globs read by name only
 * (`paths`) are not followed: their contents are not inputs.
 */
/** What the input checks read; the tests pass a tree of their own. */
export type Deps = {
  source: (file: string) => string | undefined
  closure: (entries: string[]) => Promise<Set<string>>
  tracked: readonly string[]
  entries: readonly StringInput[]
}

export async function toFixedPoint(
  inputs: Inputs,
  deps: Deps
): Promise<{ inputs: Inputs; uncovered: string[] }> {
  const { source, closure: importClosure, tracked, entries } = deps
  let current = withStringInputs(inputs, source, inputs.files, entries)
  const uncovered = [...current.uncovered]
  for (let round = 0; round < 10; round++) {
    const files = current.inputs.files
    const reached = tracked.filter(
      (f) =>
        CODE.test(f) && !files.has(f) && matches(f, current.inputs.patterns)
    )
    const closure =
      reached.length > 0 ? await importClosure(reached) : new Set<string>()
    const added = [...new Set([...reached, ...closure])].filter(
      (f) => !files.has(f)
    )
    if (added.length === 0)
      return { inputs: current.inputs, uncovered: uncovered.sort() }
    const grown = { ...current.inputs, files: new Set([...files, ...added]) }
    current = withStringInputs(grown, source, added, entries)
    uncovered.push(...current.uncovered)
  }
  throw new Error('inputs did not reach a fixed point in 10 rounds')
}

function readSource(file: string): string | undefined {
  try {
    return /\.(m?[jt]sx?|cjs)$/.test(file)
      ? readFileSync(path.join(root, file), 'utf8')
      : undefined
  } catch {
    return undefined
  }
}

/** What made an input set unknown, by set: uncovered files or an error. */
export type Problems = Map<string, string[]>

/** Input sets as computed, before their string-named inputs are checked. */
export type RawInputs = {
  suites: ReadonlyMap<string, Inputs | undefined>
  integration: Inputs | undefined
  shared: Inputs | undefined
  /** Why a set could not be computed, by set. */
  reasons?: ReadonlyMap<string, string>
}

/**
 * Each set grown to a fixed point and checked for inputs named as strings.
 * A set that could not be computed, or that has a file with no entry or a
 * count its entry does not expect, is `undefined` (its job runs) and is
 * listed in `problems`.
 */
export async function checkInputs(
  raw: RawInputs,
  deps: Deps,
  problems: Problems = new Map()
): Promise<Pick<Context, 'suiteInputs' | 'integration' | 'shared'>> {
  const note = (name: string, lines: string[]) => {
    problems.set(name, [...(problems.get(name) ?? []), ...lines])
    console.error(`${name}: ${lines.join('; ')}`)
  }
  const checked = async (name: string, inputs: Inputs | undefined) => {
    if (!inputs) {
      note(name, [
        `inputs unknown: ${raw.reasons?.get(name) ?? 'not computed'}`,
      ])
      return undefined
    }
    try {
      const result = await toFixedPoint(inputs, deps)
      if (result.uncovered.length === 0) return result.inputs
      note(
        name,
        result.uncovered.map((u) => `${u}: update scripts/ci/string-inputs.ts`)
      )
    } catch (error) {
      note(name, [
        `inputs unknown: ${error instanceof Error ? error.message : error}`,
      ])
    }
    return undefined
  }
  const suiteInputs = new Map<string, Inputs | undefined>()
  for (const [name, inputs] of raw.suites) {
    suiteInputs.set(name, await checked(name, inputs))
  }
  return {
    suiteInputs,
    integration: await checked('contracts-integration', raw.integration),
    shared: await checked('shared', raw.shared),
  }
}

/** Everything `decide` needs from the code; a part that fails is `undefined`. */
export async function computeContext(
  base: string,
  problems: Problems = new Map()
): Promise<Context> {
  const reasons = new Map<string, string>()
  const unknown = (name: string) => (error: unknown) => {
    reasons.set(name, error instanceof Error ? error.message : String(error))
    return undefined
  }
  const [suites, integrationFiles, sharedFiles] = await Promise.all([
    allSuiteInputs(FIXTURES, (line) => {
      const [name, ...rest] = line.split(': ')
      reasons.set(name!, rest.join(': '))
    }),
    integrationInputs().catch(unknown('contracts-integration')),
    sharedInputs().catch(unknown('shared')),
  ])
  const asInputs = (files: Set<string> | undefined) =>
    files && { files, patterns: [] }
  const checked = await checkInputs(
    {
      suites,
      integration: asInputs(integrationFiles),
      shared: asInputs(sharedFiles),
      reasons,
    },
    {
      source: readSource,
      closure: importClosure,
      tracked: trackedFiles(),
      entries: STRING_INPUTS,
    },
    problems
  )
  return { ...checked, knownRoots: topLevel(base) }
}

// ---------------------------------------------------------------------------
// Output.

/** Every engine a shard uses. */
const ALL_ENGINES = 'chromium firefox webkit'

/**
 * The plan when the shard list has problems: everything, with one more shard
 * for the suites in no shard, and the problems as notes. A shard that names
 * a missing suite cannot run it; the note says which entry to remove.
 */
export function withShardCheck(
  plan: Plan,
  problems: readonly string[],
  unsharded: readonly string[]
): Plan {
  if (problems.length === 0) return plan
  const reason = 'the shard list has problems, so everything runs'
  const full = fullPlan(reason)
  if (unsharded.length > 0) {
    full.shards.push({
      shard: {
        shard: 'unsharded',
        suites: unsharded.join(','),
        browsers: ALL_ENGINES,
      },
      decision: run('in no shard'),
      suites: [...unsharded],
    })
  }
  return { ...full, notes: [...problems] }
}

/** The shard list's problems in this tree, and the suites in no shard. */
export function shardCheck(): { problems: string[]; unsharded: string[] } {
  const problems = shardProblems(SHARDS, FIXTURES, SURFACE_SUITES, (file) =>
    existsSync(path.join(root, file))
  )
  const sharded = new Set(SHARDS.flatMap((s) => shardSuiteNames(s)))
  const unsharded = FIXTURES.map((f) => f.name).filter((n) => !sharded.has(n))
  return { problems, unsharded }
}

export function table(plan: Plan): string {
  const rows: [string, Decision][] = [
    ['App jobs', plan.app],
    ['Contracts', plan.contracts],
    ['Contracts (local network)', plan.contractsIntegration],
    ...plan.shards.map(
      (s) =>
        [`Playwright (fixtures, ${s.shard.shard})`, s.decision] as [
          string,
          Decision,
        ]
    ),
  ]
  const cell = (s: string) => s.replace(/\|/g, '\\|')
  return [
    '| Job | Runs | Because |',
    '| --- | --- | --- |',
    ...rows.map(
      ([name, d]) => `| ${name} | ${d.run ? 'yes' : 'no'} | ${cell(d.reason)} |`
    ),
    ...(plan.notes ?? []).flatMap((note, i) => (i === 0 ? ['', note] : [note])),
  ].join('\n')
}

export function outputs(plan: Plan): Record<string, string> {
  return {
    app: String(plan.app.run),
    contracts: String(plan.contracts.run),
    contracts_integration: String(plan.contractsIntegration.run),
    fixtures: JSON.stringify(
      plan.shards
        .filter((s) => s.decision.run)
        .map((s) => ({ ...s.shard, suites: s.suites.join(',') }))
    ),
  }
}

async function main(argv: string[]): Promise<void> {
  const value = (flag: string) => {
    const at = argv.indexOf(flag)
    return at === -1 ? undefined : argv[at + 1]
  }
  if (argv.includes('--check-string-inputs')) {
    const problems: Problems = new Map()
    await computeContext('HEAD', problems)
    for (const [name, lines] of problems)
      console.log(`${name}: ${lines.join('; ')}`)
    if (problems.size > 0) process.exitCode = 1
    return
  }
  if (argv.includes('--probe')) {
    // One plan per argument: a path, `path:A` (added) or `path:D` (deleted).
    const context = await computeContext('HEAD')
    const rows = argv.slice(argv.indexOf('--probe') + 1).map((arg) => {
      const [file, mark] = arg.split(/:(?=[AD]$)/)
      const p = decide(
        [{ path: file!, deleted: mark === 'D', added: mark === 'A' }],
        context
      )
      return {
        file: arg,
        app: p.app.run,
        contracts: p.contracts.run,
        integration: p.contractsIntegration.run,
        shards: p.shards
          .filter((s) => s.decision.run)
          .map((s) => s.shard.shard),
        shardsWithSuites: p.shards
          .filter((s) => s.decision.reason !== 'no suites')
          .map((s) => s.shard.shard),
      }
    })
    console.log(JSON.stringify(rows))
    return
  }
  if (argv.includes('--inputs')) {
    const suites = await allSuiteInputs()
    const integration = await integrationInputs()
    const dump = Object.fromEntries(
      [...suites].map(([name, inputs]) => [
        name,
        inputs && {
          files: [...inputs.files].sort(),
          patterns: inputs.patterns,
        },
      ])
    )
    console.log(
      JSON.stringify(
        { ...dump, 'contracts-integration': [...integration].sort() },
        null,
        1
      )
    )
    return
  }
  const base = value('--base')
  const head = value('--head') ?? 'HEAD'
  let plan: Plan
  let changes: Change[] = []
  const event = value('--event')
  const payloadDraft = value('--draft') === 'true'
  // On a pull request with --pull, the draft state is read now (draftNow);
  // Required reads the same value from the `draft` output.
  const pull = value('--pull')
  const draft: DraftState | null =
    event === 'pull_request' && pull
      ? await draftNow(payloadDraft, () =>
          fetchPullDraft({
            apiUrl: process.env.GITHUB_API_URL || 'https://api.github.com',
            repo: process.env.GITHUB_REPOSITORY ?? '',
            pull,
            token: process.env.GH_TOKEN ?? '',
          })
        )
      : null
  const mode: Mode | null = event
    ? modeFor({
        event,
        draft: draft ? draft.draft : payloadDraft,
        fullLabel: value('--full-label') === 'true',
        attempt: Number(value('--attempt') ?? '1') || 1,
      })
    : null
  try {
    if (mode?.kind === 'draft') {
      plan = draftPlan(mode.reason)
    } else if (mode?.kind === 'full') {
      plan = fullPlan(mode.reason)
    } else if (argv.includes('--full') || !base) {
      plan = fullPlan(
        argv.includes('--full')
          ? (value('--reason') ?? 'full run')
          : 'no base revision'
      )
    } else {
      changes = changedFiles(base, head)
      plan = decide(changes, await computeContext(base))
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    plan = fullPlan('planning failed, so everything runs')
  }

  const check = shardCheck()
  plan = withShardCheck(plan, check.problems, check.unsharded)
  const text =
    `${table(plan)}\n\n${changes.length} changed files.` +
    (draft
      ? `\nDraft: ${draft.draft ? 'yes' : 'no'} (from the ${draft.source === 'api' ? 'API' : 'event'}).`
      : '')
  console.log(text)
  if (argv.includes('--github')) {
    const out = process.env.GITHUB_OUTPUT
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (!out) throw new Error('GITHUB_OUTPUT is not set')
    const lines = Object.entries(outputs(plan)).map(([k, v]) => `${k}=${v}`)
    if (draft) lines.push(`draft=${draft.draft}`)
    appendFileSync(out, `${lines.join('\n')}\n`)
    if (summary && !argv.includes('--outputs-only'))
      appendFileSync(summary, `### What this change runs\n\n${text}\n`)
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
