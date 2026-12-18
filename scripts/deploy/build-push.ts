/**
 * The backend push inside the Vercel build. vercel.json's buildCommand runs
 *
 *   bun --no-env-file scripts/deploy/build-push.ts check   before next build
 *   bun --no-env-file scripts/deploy/build-push.ts push    after next build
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
 * passes for a deploy to it, and the build's commit is the current head of
 * `main` on GitHub, and the output filter passes a self-test in this build
 * image. The push step checks again just before it pushes, so a redeploy of
 * an older commit pushes nothing and fails.
 *
 * The push runs `convex deploy` through scripts/deploy/filtered.sh, so the
 * build log gets fixed labels and counts only: a failed schema push prints
 * whole rows, and the log is readable by every member of the Vercel team.
 * Success needs the CLI's own "Deployed Convex functions to" line and exit 0;
 * anything else fails the build, so Vercel does not promote the new site.
 *
 * This script prints fixed lines only. It never prints the key, an error
 * message from elsewhere, or the push's own output.
 */
import { spawnSync } from 'child_process'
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
  COMMIT_UNKNOWN: 'VERCEL_GIT_COMMIT_SHA is not a full commit id.',
  GUARD: 'The network guard refused the push.',
  MAIN_HEAD_UNREACHABLE: `The head of ${MAIN_BRANCH} could not be read from GitHub. Nothing was pushed; rebuild when GitHub answers.`,
  NOT_MAIN_HEAD: `This build's commit is not the head of ${MAIN_BRANCH}. An older commit never pushes the backend.`,
  FILTER_UNAVAILABLE:
    'The output filter failed its self-test in this build image. Nothing was pushed.',
  PUSH_FAILED:
    'The backend push did not finish. The site is not promoted; the live backend keeps its last push.',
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
}

export type Deps = {
  env: Env
  /** The head of `main`, or null when no source answers. */
  mainHead: () => Promise<string | null>
  /** True when filtered.sh reports a known success line in this image. */
  filterReady: () => boolean
  /** Runs the filtered push with the key in the CLI's environment. */
  push: (env: Env) => PushResult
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
 * The environment the guard checks and the CLI runs with: the build's own
 * Convex values, the key, the testnet opt-in and the site deploy opt-in.
 * The guard refuses any other target set beside the key.
 */
export function guardEnv(env: Env, key: string): Env {
  return {
    ...env,
    [DEPLOY_KEY_ENV]: key,
    [NETWORK_GUARD_OPT_IN_ENV]: NETWORK_GUARD_OPT_IN_VALUE,
    [SITE_DEPLOY_ENV]: SITE_CONVEX_DEPLOYMENT,
  }
}

export async function runBuildPush(step: Step, deps: Deps): Promise<Outcome> {
  const lines: string[] = []
  const decided = gate(deps.env)
  if (decided.kind !== 'go') {
    return { exit: decided.kind === 'skip' ? 0 : 1, lines: [decided.line] }
  }
  const short = decided.commit.slice(0, 12)

  const head = await deps.mainHead()
  if (!head) return { exit: 1, lines: [refusalLine('MAIN_HEAD_UNREACHABLE')] }
  if (head !== decided.commit) {
    return { exit: 1, lines: [refusalLine('NOT_MAIN_HEAD')] }
  }
  // The filter's tools (bash, awk, tr, grep, sed) must work here before the
  // CLI runs, or a push could finish with no summary to prove it.
  if (!deps.filterReady()) {
    return { exit: 1, lines: [refusalLine('FILTER_UNAVAILABLE')] }
  }

  if (step === 'check') {
    lines.push(
      `${PREFIX} check passed for ${short} on ${SITE_CONVEX_DEPLOYMENT}; the push runs after next build.`
    )
    return { exit: 0, lines }
  }

  lines.push(`${PREFIX} pushing ${short} to ${SITE_CONVEX_DEPLOYMENT}.`)
  const result = deps.push(guardEnv(deps.env, decided.key))
  for (const line of result.summary) lines.push(summaryLine(line))
  const finished =
    result.exit === 0 &&
    result.summary.includes('Deploy finished: yes') &&
    result.summary.includes('Command exit: 0')
  if (!finished) {
    lines.push(refusalLine('PUSH_FAILED', `(filter exit ${result.exit})`))
    return { exit: 1, lines }
  }
  lines.push(`${PREFIX} pushed ${short} to ${SITE_CONVEX_DEPLOYMENT}.`)
  return { exit: 0, lines }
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

/**
 * Runs a command through filtered.sh from the checkout root. The command's
 * output goes only into the filter; this returns the summary.
 */
export function runFiltered(
  env: Env,
  command: readonly string[],
  root = ROOT
): PushResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-push-'))
  const summaryFile = path.join(dir, 'summary.txt')
  try {
    const run = spawnSync(
      'bash',
      [
        path.join(root, 'scripts', 'deploy', 'filtered.sh'),
        summaryFile,
        '--',
        ...command,
      ],
      {
        cwd: root,
        env: env as NodeJS.ProcessEnv,
        stdio: ['ignore', 'ignore', 'ignore'],
      }
    )
    let summary: string[] = []
    try {
      summary = fs
        .readFileSync(summaryFile, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
    } catch {
      summary = []
    }
    return { exit: run.status ?? 1, summary }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** `<cli> deploy ...` through filtered.sh. */
export function filteredPush(
  env: Env,
  cli = path.join(ROOT, 'node_modules', '.bin', 'convex'),
  root = ROOT
): PushResult {
  return runFiltered(env, [cli, ...DEPLOY_ARGS], root)
}

/** Prints one line the filter withholds and the CLI's success line. */
export const SELF_TEST_COMMAND = [
  'bash',
  '-c',
  "printf '%s\\n' 'Bundling the self-test' 'Deployed Convex functions to https://self-test.convex.cloud'",
] as const

/**
 * The filter's self-test: the command must give exit 0 (no address, the
 * command and the filter both exited 0), "Deploy finished: yes" and exactly
 * one withheld line. It needs no key and reaches no network.
 */
export function filterSelfTest(
  env: Env,
  root = ROOT,
  command: readonly string[] = SELF_TEST_COMMAND
): boolean {
  const result = runFiltered({ PATH: env.PATH, LC_ALL: 'C' }, command, root)
  return (
    result.exit === 0 &&
    result.summary.includes('Deploy finished: yes') &&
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
      push: (env) => filteredPush(env),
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
