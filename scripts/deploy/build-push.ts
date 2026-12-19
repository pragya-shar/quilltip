/**
 * The backend push inside the Vercel build. vercel.json's buildCommand runs
 *
 *   bun --no-env-file scripts/deploy/build-push.ts check   before next build
 *   bun --no-env-file scripts/deploy/build-push.ts push    after next build
 *
 * and runs `next build` itself without CONVEX_DEPLOY_KEY.
 *
 * It acts only in a Vercel Production build of `main`. Every other build
 * (previews, other branches, local) prints one skip line and passes.
 *
 * Settings (Vercel, Production scope):
 * - CONVEX_DEPLOY_KEY: a deploy key for the site's backend. Without it the
 *   push is skipped with one line and the build passes.
 * - QUILLTIP_BACKEND_PUSH=required: a missing key then fails the build.
 *
 * Before a push, both steps require: the key names the deployment of
 * NEXT_PUBLIC_CONVEX_URL, that deployment is the site's backend
 * (SITE_CONVEX_DEPLOYMENT, never a retired live backend), the network guard
 * passes for a deploy to it, any CONVEX_DEPLOYMENT names the same
 * deployment, the build's commit is the current head of `main` on GitHub,
 * and the output filter passes a self-test in this build image. The push step checks again just before it pushes, so a redeploy of
 * an older commit pushes nothing and fails.
 *
 * The push runs `convex deploy` through scripts/deploy/filtered.sh, so the
 * build log gets fixed labels and counts only: a failed schema push prints
 * whole rows, and the log is readable by every member of the Vercel team.
 * Success needs the CLI's own "Deployed Convex functions to" line naming the
 * site's backend URL, and exit 0; anything else fails the build, so Vercel
 * does not promote the new site. Each failure has its own fixed label, and
 * the label says whether the backend moved. The push has a time limit well
 * under the build's.
 *
 * The check step also prints, in every build, whether the filter's tools
 * are on PATH. That line never fails a build.
 *
 * This script prints fixed lines only. It never prints the key, an error
 * message from elsewhere, or the push's own output.
 */
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

import {
  LIVE_CONVEX_DEPLOYMENTS,
  NETWORK_GUARD_OPT_IN_ENV,
  NETWORK_GUARD_OPT_IN_VALUE,
  NetworkGuardError,
  SITE_CONVEX_DEPLOYMENT,
  SITE_DEPLOY_ENV,
  convexDeploymentNameFromUrl,
} from '../../convex/lib/networkGuard'
import { assertScriptConvexDeployAllowed } from '../lib/network-guard'

type Env = Record<string, string | undefined>

export type Step = 'check' | 'push'

/** The public repository whose `main` the site builds from. */
export const REPOSITORY = 'pragya-shar/quilltip'
export const MAIN_BRANCH = 'main'
export const DEPLOY_KEY_ENV = 'CONVEX_DEPLOY_KEY'
export const SWITCH_ENV = 'QUILLTIP_BACKEND_PUSH'
export const SWITCH_REQUIRED = 'required'

/** Live deployments that no longer serve the site: refused for every push. */
export const RETIRED_DEPLOYMENTS: readonly string[] =
  LIVE_CONVEX_DEPLOYMENTS.filter((name) => name !== SITE_CONVEX_DEPLOYMENT)

/** The site backend's URL: the CLI's success line must name it. */
export const SITE_URL = `https://${SITE_CONVEX_DEPLOYMENT}.convex.cloud`

/** The push's time limit, well under the build's 45 minutes. */
export const PUSH_TIMEOUT_MS = 20 * 60_000

/** The tools filtered.sh runs. */
export const FILTER_TOOLS = [
  'bash',
  'awk',
  'cat',
  'chmod',
  'grep',
  'mktemp',
  'mv',
  'rm',
  'sed',
  'sort',
  'tr',
] as const

/** Arguments after the Convex CLI path. */
export const DEPLOY_ARGS = [
  'deploy',
  '--typecheck',
  'disable',
  '--codegen',
  'disable',
] as const

const PREFIX = 'build-push:'

export const SKIP_NOT_MAIN = `${PREFIX} skip: not a Vercel Production build of ${MAIN_BRANCH}; the backend is not pushed.`
export const SKIP_NO_KEY = `${PREFIX} skip: no ${DEPLOY_KEY_ENV}; the backend is not pushed (${SWITCH_ENV} is not "${SWITCH_REQUIRED}").`

/** Every refusal, with the one fixed line it prints. */
export const REFUSALS = {
  VERCEL_ENV_UNKNOWN:
    'VERCEL_ENV is not production, preview or development. Enable access to System Environment Variables.',
  SWITCH_INVALID: `${SWITCH_ENV} must be unset or "${SWITCH_REQUIRED}".`,
  KEY_REQUIRED: `${SWITCH_ENV} is "${SWITCH_REQUIRED}" and ${DEPLOY_KEY_ENV} is not set.`,
  KEY_UNNAMED: `${DEPLOY_KEY_ENV} does not name its deployment ("type:name|...").`,
  URL_INVALID:
    "NEXT_PUBLIC_CONVEX_URL is not a Convex deployment's own HTTPS URL.",
  RETIRED_BACKEND:
    'The key or NEXT_PUBLIC_CONVEX_URL names a retired backend. It is refused for every push.',
  KEY_URL_MISMATCH: `${DEPLOY_KEY_ENV} names another deployment than NEXT_PUBLIC_CONVEX_URL.`,
  NOT_SITE_BACKEND: `NEXT_PUBLIC_CONVEX_URL is not the site's backend (${SITE_CONVEX_DEPLOYMENT}).`,
  DEPLOYMENT_VAR_MISMATCH: `CONVEX_DEPLOYMENT names another deployment than ${DEPLOY_KEY_ENV}. Remove it from the Production environment or set it to ${SITE_CONVEX_DEPLOYMENT}.`,
  COMMIT_UNKNOWN: 'VERCEL_GIT_COMMIT_SHA is not a full commit id.',
  GUARD: 'The network guard refused the push.',
  MAIN_HEAD_UNREACHABLE: `The head of ${MAIN_BRANCH} could not be read from GitHub. Nothing was pushed; rebuild when GitHub answers.`,
  NOT_MAIN_HEAD: `This build's commit is not the head of ${MAIN_BRANCH}. An older commit never pushes the backend.`,
  FILTER_UNAVAILABLE:
    'The output filter failed its self-test in this build image (its tools, its success line, or a process group of its own for the command). Nothing was pushed.',
  PUSH_FAILED:
    'The push did not report success. The site is not promoted. Most failures stop before the backend changes, but a failure while the push finishes can leave the new backend live: read the deploy history in the Convex dashboard, then build this commit again.',
  PUSH_PROMPTED:
    'The Convex CLI stopped on a question a build cannot answer (for example a new index on a large table). The CLI asks its questions before it starts a push, so the live backend keeps its last push. Stage the change by hand, then build again.',
  PUSH_TIMEOUT: `The push passed its time limit (${PUSH_TIMEOUT_MS / 60_000} minutes) and was stopped. The site is not promoted. The backend may or may not have moved: read its deploy history in the Convex dashboard, then build this commit again.`,
  PUSHED_ELSEWHERE: `The CLI reports a push to another deployment than ${SITE_URL}. The site is not promoted. Stop releases and check which deployment the key opens.`,
  PUSHED_FILTER_STOPPED:
    'The backend push finished, so the new backend is live, but the build then stopped: the old site still serves it. Build this commit again to promote its site; if it stops again, revert on main and merge.',
  INTERNAL: 'The build push stopped on an unexpected error.',
} as const

export type RefusalLabel = keyof typeof REFUSALS

export function refusalLine(label: RefusalLabel, detail?: string): string {
  return `${PREFIX} refused: ${label}${detail ? ` ${detail}` : ''}. ${REFUSALS[label]}`
}

export type PushResult = {
  /** Exit status of filtered.sh. */
  exit: number
  /** The summary filtered.sh wrote: fixed labels and counts. */
  summary: string[]
  /** True when the time limit stopped the command. */
  timedOut?: boolean
  /** True when the command got no process group of its own; it was killed. */
  noGroup?: boolean
}

export type Deps = {
  env: Env
  /** The head of `main`, or null when no source answers. */
  mainHead: () => Promise<string | null>
  /** True when filtered.sh reports a known success line in this image. */
  filterReady: () => Promise<boolean>
  /** How many of FILTER_TOOLS are not on PATH. */
  missingTools: () => number
  /** Runs the filtered push of `commit` with the key in the CLI's environment. */
  push: (env: Env, commit: string) => Promise<PushResult>
}

export type Outcome = { exit: number; lines: string[] }

type Gate =
  | { kind: 'skip'; line: string }
  | { kind: 'refuse'; line: string }
  | { kind: 'go'; key: string; commit: string }

const COMMIT = /^[0-9a-f]{40}$/
const KEY_SHAPE = /^[a-z]+:[^|]+\|./

function trimmed(value: string | undefined): string {
  return value?.trim() ?? ''
}

/** Every check that needs no network. */
export function gate(env: Env): Gate {
  const marker =
    trimmed(env.QUILLTIP_VERCEL_BUILD) === '1' || trimmed(env.VERCEL) === '1'
  if (!marker) return { kind: 'skip', line: SKIP_NOT_MAIN }
  const environment = trimmed(env.VERCEL_ENV).toLowerCase()
  if (!['production', 'preview', 'development'].includes(environment)) {
    return { kind: 'refuse', line: refusalLine('VERCEL_ENV_UNKNOWN') }
  }
  if (
    environment !== 'production' ||
    trimmed(env.VERCEL_GIT_COMMIT_REF) !== MAIN_BRANCH
  ) {
    return { kind: 'skip', line: SKIP_NOT_MAIN }
  }

  const switchValue = trimmed(env[SWITCH_ENV])
  if (switchValue !== '' && switchValue !== SWITCH_REQUIRED) {
    return { kind: 'refuse', line: refusalLine('SWITCH_INVALID') }
  }
  const key = trimmed(env[DEPLOY_KEY_ENV])
  if (key === '') {
    return switchValue === SWITCH_REQUIRED
      ? { kind: 'refuse', line: refusalLine('KEY_REQUIRED') }
      : { kind: 'skip', line: SKIP_NO_KEY }
  }

  // Only the part before the first "|" is read; the rest is secret.
  if (!KEY_SHAPE.test(key)) {
    return { kind: 'refuse', line: refusalLine('KEY_UNNAMED') }
  }
  const keyName = (key.split('|')[0] as string).split(':').pop() as string
  const url = trimmed(env.NEXT_PUBLIC_CONVEX_URL)
  const urlName = url.startsWith('https://')
    ? convexDeploymentNameFromUrl(url)
    : null
  if (!urlName) return { kind: 'refuse', line: refusalLine('URL_INVALID') }
  if (
    RETIRED_DEPLOYMENTS.includes(keyName.toLowerCase()) ||
    RETIRED_DEPLOYMENTS.includes(urlName)
  ) {
    return { kind: 'refuse', line: refusalLine('RETIRED_BACKEND') }
  }
  if (keyName.toLowerCase() !== urlName) {
    return { kind: 'refuse', line: refusalLine('KEY_URL_MISMATCH') }
  }
  if (urlName !== SITE_CONVEX_DEPLOYMENT) {
    return { kind: 'refuse', line: refusalLine('NOT_SITE_BACKEND') }
  }
  // An old CONVEX_DEPLOYMENT may sit in the environment. It must name the
  // key's deployment; it is then left out of the guard's and the CLI's
  // environment. Its value is never printed.
  const deployment = trimmed(env.CONVEX_DEPLOYMENT)
  if (deployment !== '' && deploymentVarName(deployment) !== urlName) {
    return { kind: 'refuse', line: refusalLine('DEPLOYMENT_VAR_MISMATCH') }
  }

  const commit = trimmed(env.VERCEL_GIT_COMMIT_SHA).toLowerCase()
  if (!COMMIT.test(commit)) {
    return { kind: 'refuse', line: refusalLine('COMMIT_UNKNOWN') }
  }

  try {
    assertScriptConvexDeployAllowed('build push', guardEnv(env, key))
  } catch (error) {
    if (!(error instanceof NetworkGuardError)) throw error
    // Codes only: a refusal message may quote a target from the key.
    const codes = [...new Set(error.codes)].join(',')
    return { kind: 'refuse', line: refusalLine('GUARD', `(${codes})`) }
  }
  return { kind: 'go', key, commit }
}

/**
 * The deployment name in a CONVEX_DEPLOYMENT value: "type:name", or a bare
 * name, cut at the first space or "#" (the CLI's .env.local adds a comment).
 */
export function deploymentVarName(value: string): string {
  const ref = value.trim().split(/[\s#]/)[0] ?? ''
  return (ref.split(':').pop() ?? '').toLowerCase()
}

/**
 * The environment the guard checks and the CLI runs with: the build's own
 * Convex values, the key, the testnet opt-in and the site deploy opt-in.
 * The guard refuses any other target set beside the key. CONVEX_DEPLOYMENT
 * is left out: the gate has checked that it names the key's deployment, and
 * the CLI must take its target from the key alone.
 */
export function guardEnv(env: Env, key: string): Env {
  const { CONVEX_DEPLOYMENT: _checked, ...rest } = env
  return {
    ...rest,
    [DEPLOY_KEY_ENV]: key,
    [NETWORK_GUARD_OPT_IN_ENV]: NETWORK_GUARD_OPT_IN_VALUE,
    [SITE_DEPLOY_ENV]: SITE_CONVEX_DEPLOYMENT,
  }
}

/**
 * The CLI's environment: a listed set, never the whole build environment
 * (the CLI also reads variables such as CONVEX_PROVISION_HOST that would
 * send the key elsewhere).
 * - PATH: finds bash and the filter's tools, and node for the CLI.
 * - TMPDIR: where the CLI bundles the functions, when the image sets it.
 * - CONVEX_DEPLOY_KEY: the target and the credential, already checked.
 * - DF_DEPLOY_URL: the URL filtered.sh requires in the success line.
 * runFiltered adds HOME, an empty folder of its own, so no login or
 * config file from the image is read.
 */
export function pushEnv(env: Env, key: string): Env {
  const listed: Env = {
    PATH: env.PATH,
    [DEPLOY_KEY_ENV]: key,
    DF_DEPLOY_URL: SITE_URL,
  }
  if (env.TMPDIR) listed.TMPDIR = env.TMPDIR
  return listed
}

export function toolsLine(missing: number): string {
  return missing === 0
    ? `${PREFIX} filter tools: present`
    : `${PREFIX} filter tools: missing ${missing}`
}

export async function runBuildPush(step: Step, deps: Deps): Promise<Outcome> {
  // In every build, before any decision: whether the filter could run here.
  const lines: string[] =
    step === 'check' ? [toolsLine(deps.missingTools())] : []
  const decided = gate(deps.env)
  if (decided.kind !== 'go') {
    lines.push(decided.line)
    return { exit: decided.kind === 'skip' ? 0 : 1, lines }
  }
  const short = decided.commit.slice(0, 12)

  const head = await deps.mainHead()
  if (!head) {
    lines.push(refusalLine('MAIN_HEAD_UNREACHABLE'))
    return { exit: 1, lines }
  }
  if (head !== decided.commit) {
    lines.push(refusalLine('NOT_MAIN_HEAD'))
    return { exit: 1, lines }
  }
  // The filter's tools (bash, awk, tr, grep, sed) must work here before the
  // CLI runs, or a push could finish with no summary to prove it.
  if (!(await deps.filterReady())) {
    lines.push(refusalLine('FILTER_UNAVAILABLE'))
    return { exit: 1, lines }
  }

  if (step === 'check') {
    lines.push(
      `${PREFIX} check passed for ${short} on ${SITE_CONVEX_DEPLOYMENT}; the push runs after next build.`
    )
    return { exit: 0, lines }
  }

  lines.push(`${PREFIX} pushing ${short} to ${SITE_CONVEX_DEPLOYMENT}.`)
  const result = await deps.push(pushEnv(deps.env, decided.key), decided.commit)
  for (const line of result.summary) lines.push(summaryLine(line))
  const label = pushFailure(result)
  if (label) {
    lines.push(refusalLine(label, `(filter exit ${result.exit})`))
    return { exit: 1, lines }
  }
  lines.push(`${PREFIX} pushed ${short} to ${SITE_CONVEX_DEPLOYMENT}.`)
  return { exit: 0, lines }
}

/** Why a push did not pass, or null when it finished cleanly on the site's backend. */
export function pushFailure(result: PushResult): RefusalLabel | null {
  const has = (line: string) => result.summary.includes(line)
  if (result.timedOut) return 'PUSH_TIMEOUT'
  // Only a run with no success line may say the backend kept its last push.
  if (!has('Deploy finished: yes')) {
    return has('CLI asked a question: yes') ? 'PUSH_PROMPTED' : 'PUSH_FAILED'
  }
  if (!has('Deployed to expected URL: yes')) return 'PUSHED_ELSEWHERE'
  if (result.exit !== 0 || !has('Command exit: 0')) {
    return 'PUSHED_FILTER_STOPPED'
  }
  return null
}

/**
 * A summary line as filtered.sh writes it: a fixed label, then counts,
 * yes/no or schema identifiers. Anything else is withheld.
 */
const SUMMARY_LINE =
  /^(?:[A-Z][A-Za-z ]*|Index changes on [A-Za-z_][A-Za-z0-9_]*|Schema mismatch on [A-Za-z_][A-Za-z0-9_]* \/ [A-Za-z_][A-Za-z0-9_]*|Withheld [a-z]+|Withheld other above DF_OTHER_MAX): (?:yes|no|\d+|\+\d+ -\d+)$/

export function summaryLine(line: string): string {
  return SUMMARY_LINE.test(line)
    ? `${PREFIX}   ${line}`
    : `${PREFIX}   (a summary line was withheld)`
}

// ---------------------------------------------------------------------------
// The head of main, from public GitHub.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/** The commit `refs/heads/main` names in a git smart HTTP advertisement. */
export function mainHeadFromAdvertisement(body: string): string | null {
  for (const raw of body.split('\n')) {
    // Each pkt-line starts with 4 hex digits of length; a flush is "0000".
    const line = (raw.replace(/^(?:0000)?[0-9a-f]{4}/, '').split('\0')[0] ??
      '') as string
    const match = /^([0-9a-f]{40}) refs\/heads\/main$/.exec(line)
    if (match) return match[1] as string
  }
  return null
}

/**
 * Reads the head of `main` from GitHub's git endpoint, then from its REST
 * API, two tries each. Both are public and need no token. Returns null when
 * neither answers with a commit: the build then refuses to push.
 */
export async function readMainHead(
  fetcher: Fetch = fetch,
  timeoutMs = 10_000
): Promise<string | null> {
  const sources: Array<() => Promise<string | null>> = [
    async () => {
      const response = await fetcher(
        `https://github.com/${REPOSITORY}.git/info/refs?service=git-upload-pack`,
        { signal: AbortSignal.timeout(timeoutMs) }
      )
      if (!response.ok) return null
      return mainHeadFromAdvertisement(await response.text())
    },
    async () => {
      const response = await fetcher(
        `https://api.github.com/repos/${REPOSITORY}/commits/${MAIN_BRANCH}`,
        {
          headers: {
            Accept: 'application/vnd.github.sha',
            'User-Agent': 'quilltip-build-push',
          },
          signal: AbortSignal.timeout(timeoutMs),
        }
      )
      if (!response.ok) return null
      const sha = (await response.text()).trim()
      return COMMIT.test(sha) ? sha : null
    },
  ]
  for (const source of sources) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const head = await source()
        if (head) return head
      } catch {
        // Unreachable or timed out: try again, then the next source.
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// The filtered push.

const ROOT = fileURLToPath(new URL('../../', import.meta.url))

const STOP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const

/** The line printed when a stop signal ends the build push. */
export function stopLine(signal: string): string {
  return `${PREFIX} stopped by ${signal}; the command's process group was killed. The backend may or may not have moved: read the deploy history in the Convex dashboard, then build the newest commit of ${MAIN_BRANCH} again.`
}
const SIGNAL_EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const

/**
 * Runs a command through filtered.sh from the checkout root, in its own
 * process group, with HOME set to an empty folder. The command's output
 * goes only into the filter; this returns the summary.
 * - Without a process group of its own the command is killed at once and
 *   `noGroup` is true: nothing could stop it later.
 * - Past `timeoutMs` the whole group is killed: the summary is then empty
 *   and `timedOut` is true.
 * - When this process gets SIGTERM, SIGINT or SIGHUP (a stopped build), it
 *   kills the whole group first, then exits non-zero.
 */
export async function runFiltered(
  env: Env,
  command: readonly string[],
  root = ROOT,
  timeoutMs = PUSH_TIMEOUT_MS,
  detached = true
): Promise<PushResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-push-'))
  const summaryFile = path.join(dir, 'summary.txt')
  const home = path.join(dir, 'home')
  fs.mkdirSync(home)
  let child: ChildProcess | undefined
  const killGroup = () => {
    if (!child?.pid) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // No group left (or none was made): kill the command itself.
      child.kill('SIGKILL')
    }
  }
  // Registered before the spawn, so no stop signal can end this process
  // while the command runs without being stopped with it.
  const onStop = (signal: (typeof STOP_SIGNALS)[number]) => {
    killGroup()
    process.stdout.write(`${stopLine(signal)}\n`)
    process.exit(SIGNAL_EXIT[signal])
  }
  for (const signal of STOP_SIGNALS) process.on(signal, onStop)
  try {
    const childEnv: Env = { ...env, HOME: home }
    const started = spawn(
      'bash',
      [
        path.join(root, 'scripts', 'deploy', 'filtered.sh'),
        summaryFile,
        '--',
        ...command,
      ],
      {
        cwd: root,
        env: childEnv as NodeJS.ProcessEnv,
        stdio: ['ignore', 'ignore', 'ignore'],
        detached,
      }
    )
    child = started
    // The group must exist now: the child is at least a zombie until it is
    // reaped, so a missing group means the platform ignored `detached`.
    let grouped = false
    try {
      if (started.pid) {
        process.kill(-started.pid, 0)
        grouped = true
      }
    } catch {
      grouped = false
    }
    if (!grouped) started.kill('SIGKILL')
    let timedOut = false
    const exit = await new Promise<number>((resolve) => {
      const timer = setTimeout(() => {
        timedOut = true
        killGroup()
      }, timeoutMs)
      started.on('error', () => {
        clearTimeout(timer)
        resolve(1)
      })
      started.on('close', (code) => {
        clearTimeout(timer)
        resolve(code ?? 1)
      })
    })
    if (!grouped)
      return { exit: exit === 0 ? 1 : exit, summary: [], noGroup: true }
    if (timedOut) return { exit: exit === 0 ? 1 : exit, summary: [], timedOut }
    let summary: string[] = []
    try {
      summary = fs
        .readFileSync(summaryFile, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
    } catch {
      summary = []
    }
    return { exit, summary }
  } finally {
    for (const signal of STOP_SIGNALS) process.off(signal, onStop)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * `<cli> deploy ... --message <commit>` through filtered.sh. The message
 * goes into the deployment's history in the Convex dashboard, so a push
 * there names its commit. The CLI sends it with the push and does not
 * print it. `commit` is a full commit id (checked by the gate).
 */
export function filteredPush(
  env: Env,
  commit: string,
  cli = path.join(ROOT, 'node_modules', '.bin', 'convex'),
  root = ROOT,
  timeoutMs = PUSH_TIMEOUT_MS
): Promise<PushResult> {
  if (!COMMIT.test(commit)) throw new Error('filteredPush needs a commit id')
  return runFiltered(
    env,
    [cli, ...DEPLOY_ARGS, '--message', commit],
    root,
    timeoutMs
  )
}

/** How many of FILTER_TOOLS no PATH folder holds as an executable file. */
export function missingTools(env: Env): number {
  const dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean)
  return FILTER_TOOLS.filter(
    (tool) =>
      !dirs.some((dir) => {
        try {
          const file = path.join(dir, tool)
          fs.accessSync(file, fs.constants.X_OK)
          return fs.statSync(file).isFile()
        } catch {
          return false
        }
      })
  ).length
}

/** The URL the self-test's success line names. */
export const SELF_TEST_URL = 'https://self-test.convex.cloud'

/** Prints one line the filter withholds and the CLI's success line. */
export const SELF_TEST_COMMAND = [
  'bash',
  '-c',
  `printf '%s\\n' 'Bundling the self-test' 'Deployed Convex functions to ${SELF_TEST_URL}'`,
] as const

/**
 * The filter's self-test: the command must give exit 0 (no address, the
 * command and the filter both exited 0), a success line naming the expected
 * URL, and exactly one withheld line. It needs no key and reaches
 * no network.
 */
export async function filterSelfTest(
  env: Env,
  root = ROOT,
  command: readonly string[] = SELF_TEST_COMMAND
): Promise<boolean> {
  const result = await runFiltered(
    { PATH: env.PATH, LC_ALL: 'C', DF_DEPLOY_URL: SELF_TEST_URL },
    command,
    root,
    60_000
  )
  return (
    result.exit === 0 &&
    result.summary.includes('Deployed to expected URL: yes') &&
    result.summary.includes('Lines withheld: 1')
  )
}

async function main(argv: string[]): Promise<void> {
  const step = argv[0]
  if (argv.length !== 1 || (step !== 'check' && step !== 'push')) {
    console.error('Usage: bun scripts/deploy/build-push.ts check|push')
    process.exitCode = 2
    return
  }
  let outcome: Outcome
  try {
    outcome = await runBuildPush(step, {
      env: process.env,
      mainHead: () => readMainHead(),
      filterReady: () => filterSelfTest(process.env),
      missingTools: () => missingTools(process.env),
      push: (env, commit) => filteredPush(env, commit),
    })
  } catch {
    outcome = { exit: 1, lines: [refusalLine('INTERNAL')] }
  }
  for (const line of outcome.lines) console.log(line)
  process.exitCode = outcome.exit
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (scriptPath === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2))
}
