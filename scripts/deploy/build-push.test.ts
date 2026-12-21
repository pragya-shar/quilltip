/**
 * The backend push inside the Vercel build. The Convex CLI is a stand-in
 * script in a temporary folder; the head of main comes from a stub. These
 * tests reach no network and no backend.
 */
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { setTimeout as delay } from 'timers/promises'
import { fileURLToPath } from 'url'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import vercelConfig from '../../vercel.json'
import {
  DEPLOY_ARGS,
  REFUSALS,
  FILTER_TOOLS,
  PUSH_TIMEOUT_MS,
  SELF_TEST_URL,
  SITE_URL,
  SKIP_NOT_MAIN,
  SKIP_NO_KEY,
  deploymentVarName,
  filterSelfTest,
  filteredPush,
  runFiltered,
  gate,
  mainHeadFromAdvertisement,
  missingTools,
  pushFailure,
  readMainHead,
  runBuildPush,
  stopLine,
  summaryLine,
  toolsLine,
  type Deps,
  type PushResult,
  type RefusalLabel,
} from './build-push'

vi.setConfig({ testTimeout: 30_000 })

const SITE = 'tacit-salmon-216'
const RETIRED = 'upbeat-mockingbird-579'
const OTHER = 'efficient-tern-39'
const SECRET = 'eyJ2IjoiZmFrZSJ9SECRETPART0123456789abcdef'
const KEY = `dev:${SITE}|${SECRET}`
const HEAD = 'c387c087729a1a2edb9824e7bc10dcbcf5350726'
const OLDER = '9523a546e0000000000000000000000000000000'
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const TOOLS_PRESENT = 'build-push: filter tools: present'

/** The summary of a push that finished cleanly on the site's backend. */
const CLEAN = [
  'Convex functions ready: yes',
  'Deploy finished: yes',
  'Deployed to expected URL: yes',
  'CLI asked a question: no',
  'Command exit: 0',
]

/** A Vercel Production build of main, with a key for the site's backend. */
function production(extra: Record<string, string | undefined> = {}) {
  return {
    QUILLTIP_VERCEL_BUILD: '1',
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_GIT_COMMIT_REF: 'main',
    VERCEL_GIT_COMMIT_SHA: HEAD,
    NEXT_PUBLIC_CONVEX_URL: `https://${SITE}.convex.cloud`,
    CONVEX_DEPLOY_KEY: KEY,
    PATH: process.env.PATH,
    ...extra,
  }
}

type Calls = {
  head: number
  push: Array<Record<string, string | undefined>>
  commits: string[]
}

function deps(
  env: Record<string, string | undefined>,
  options: {
    head?: string | null
    push?: PushResult
    filter?: boolean
    missing?: number
  } = {}
): Deps & { calls: Calls } {
  const calls: Calls = { head: 0, push: [], commits: [] }
  return {
    calls,
    env,
    mainHead: async () => {
      calls.head++
      return options.head === undefined ? HEAD : options.head
    },
    filterReady: async () => options.filter ?? true,
    missingTools: () => options.missing ?? 0,
    push: async (pushEnv, commit) => {
      calls.push.push(pushEnv)
      calls.commits.push(commit)
      return options.push ?? { exit: 0, summary: CLEAN }
    },
  }
}

function refused(lines: string[], label: RefusalLabel) {
  expect(lines.some((line) => line.includes(`refused: ${label}`))).toBe(true)
  expect(lines.join('\n')).toContain(REFUSALS[label])
}

describe('which builds act', () => {
  it.each([
    ['a local build', { PATH: process.env.PATH }],
    ['a preview build', production({ VERCEL_ENV: 'preview' })],
    [
      'a preview build of main',
      production({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'main' }),
    ],
    ['a development build', production({ VERCEL_ENV: 'development' })],
    [
      'a production build of another branch',
      production({ VERCEL_GIT_COMMIT_REF: 'fix/branch' }),
    ],
    [
      'a production build without a branch',
      production({ VERCEL_GIT_COMMIT_REF: undefined }),
    ],
  ])('skips %s with one line, pushes nothing', async (_name, env) => {
    for (const step of ['check', 'push'] as const) {
      const d = deps(env)
      const outcome = await runBuildPush(step, d)
      expect(outcome).toEqual({
        exit: 0,
        lines:
          step === 'check' ? [TOOLS_PRESENT, SKIP_NOT_MAIN] : [SKIP_NOT_MAIN],
      })
      expect(d.calls).toEqual({ head: 0, push: [], commits: [] })
    }
  })

  it('prints the filter tools line in every check, and never fails on it', async () => {
    expect(toolsLine(0)).toBe(TOOLS_PRESENT)
    expect(toolsLine(3)).toBe('build-push: filter tools: missing 3')
    for (const env of [
      { PATH: process.env.PATH },
      production({ VERCEL_ENV: 'preview' }),
      production({ CONVEX_DEPLOY_KEY: undefined }),
    ]) {
      const outcome = await runBuildPush('check', deps(env, { missing: 3 }))
      expect(outcome.exit).toBe(0)
      expect(outcome.lines[0]).toBe('build-push: filter tools: missing 3')
      expect(outcome.lines).toHaveLength(2)
    }
    const push = await runBuildPush('push', deps(production(), { missing: 3 }))
    expect(push.lines.join('\n')).not.toContain('filter tools')
  })

  it('counts the filter tools on PATH', () => {
    expect(missingTools({ PATH: process.env.PATH })).toBe(0)
    expect(missingTools({ PATH: '' })).toBe(FILTER_TOOLS.length)
    expect(missingTools({})).toBe(FILTER_TOOLS.length)
    const bin = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'build-push-tools-'))
    )
    try {
      fs.symlinkSync('/bin/bash', path.join(bin, 'bash'))
      // A folder or a file that is not executable does not count.
      fs.mkdirSync(path.join(bin, 'awk'))
      fs.writeFileSync(path.join(bin, 'sed'), '', { mode: 0o644 })
      expect(missingTools({ PATH: bin })).toBe(FILTER_TOOLS.length - 1)
    } finally {
      fs.rmSync(bin, { recursive: true, force: true })
    }
  })

  it('refuses a Vercel build whose environment is hidden or unknown', async () => {
    for (const value of [undefined, '', 'staging']) {
      const outcome = await runBuildPush(
        'check',
        deps(production({ VERCEL_ENV: value }))
      )
      expect(outcome.exit).toBe(1)
      refused(outcome.lines, 'VERCEL_ENV_UNKNOWN')
    }
  })
})

describe('the switch', () => {
  it('skips the push without a key while the key is optional', async () => {
    for (const value of [undefined, '', '  ']) {
      const d = deps(production({ CONVEX_DEPLOY_KEY: value }))
      expect(await runBuildPush('push', d)).toEqual({
        exit: 0,
        lines: [SKIP_NO_KEY],
      })
      expect(d.calls).toEqual({ head: 0, push: [], commits: [] })
    }
  })

  it('fails the build without a key once the key is required', async () => {
    const d = deps(
      production({
        CONVEX_DEPLOY_KEY: undefined,
        QUILLTIP_BACKEND_PUSH: 'required',
      })
    )
    const outcome = await runBuildPush('check', d)
    expect(outcome.exit).toBe(1)
    refused(outcome.lines, 'KEY_REQUIRED')
    expect(d.calls.push).toEqual([])
  })

  it('pushes with the key when the key is required', async () => {
    const d = deps(production({ QUILLTIP_BACKEND_PUSH: 'required' }))
    expect((await runBuildPush('push', d)).exit).toBe(0)
    expect(d.calls.push).toHaveLength(1)
  })

  it('refuses any other value of the switch', async () => {
    for (const value of ['yes', 'Required', 'optional']) {
      const outcome = await runBuildPush(
        'check',
        deps(production({ QUILLTIP_BACKEND_PUSH: value }))
      )
      expect(outcome.exit).toBe(1)
      refused(outcome.lines, 'SWITCH_INVALID')
    }
  })
})

describe('refusals before any push', () => {
  const cases: Array<
    [string, Record<string, string | undefined>, RefusalLabel]
  > = [
    ['a key without a name', { CONVEX_DEPLOY_KEY: SECRET }, 'KEY_UNNAMED'],
    [
      'a key with an empty secret',
      { CONVEX_DEPLOY_KEY: `dev:${SITE}|` },
      'KEY_UNNAMED',
    ],
    [
      'a URL that is not a Convex deployment',
      { NEXT_PUBLIC_CONVEX_URL: 'https://api.example.test' },
      'URL_INVALID',
    ],
    [
      'a plain HTTP URL',
      { NEXT_PUBLIC_CONVEX_URL: `http://${SITE}.convex.cloud` },
      'URL_INVALID',
    ],
    [
      'a key for the retired backend',
      {
        CONVEX_DEPLOY_KEY: `dev:${RETIRED}|${SECRET}`,
        NEXT_PUBLIC_CONVEX_URL: `https://${RETIRED}.convex.cloud`,
      },
      'RETIRED_BACKEND',
    ],
    [
      'a production key for the retired backend',
      { CONVEX_DEPLOY_KEY: `prod:${RETIRED}|${SECRET}` },
      'RETIRED_BACKEND',
    ],
    [
      'a site built against the retired backend',
      { NEXT_PUBLIC_CONVEX_URL: `https://${RETIRED}.convex.cloud` },
      'RETIRED_BACKEND',
    ],
    [
      'the wrong deployment in the key',
      { CONVEX_DEPLOY_KEY: `dev:${OTHER}|${SECRET}` },
      'KEY_URL_MISMATCH',
    ],
    [
      'a preview deploy key',
      { CONVEX_DEPLOY_KEY: `preview:team:project|${SECRET}` },
      'KEY_URL_MISMATCH',
    ],
    [
      'a backend that is not the site backend',
      {
        CONVEX_DEPLOY_KEY: `dev:${OTHER}|${SECRET}`,
        NEXT_PUBLIC_CONVEX_URL: `https://${OTHER}.convex.cloud`,
      },
      'NOT_SITE_BACKEND',
    ],
    [
      'a build without its commit',
      { VERCEL_GIT_COMMIT_SHA: undefined },
      'COMMIT_UNKNOWN',
    ],
    [
      'a short commit',
      { VERCEL_GIT_COMMIT_SHA: HEAD.slice(0, 12) },
      'COMMIT_UNKNOWN',
    ],
    [
      'a CONVEX_DEPLOYMENT for another deployment',
      { CONVEX_DEPLOYMENT: `dev:${OTHER}` },
      'DEPLOYMENT_VAR_MISMATCH',
    ],
    [
      'a CONVEX_DEPLOYMENT for the retired backend',
      { CONVEX_DEPLOYMENT: `prod:${RETIRED} # team: t, project: p` },
      'DEPLOYMENT_VAR_MISMATCH',
    ],
    [
      'a CONVEX_DEPLOYMENT that only starts with the site name',
      { CONVEX_DEPLOYMENT: `dev:${SITE}0` },
      'DEPLOYMENT_VAR_MISMATCH',
    ],
    [
      'a CONVEX_DEPLOYMENT without a name',
      { CONVEX_DEPLOYMENT: '# a comment' },
      'DEPLOYMENT_VAR_MISMATCH',
    ],
  ]

  it.each(cases)('refuses %s', async (_name, extra, label) => {
    for (const step of ['check', 'push'] as const) {
      const d = deps(production(extra))
      const outcome = await runBuildPush(step, d)
      expect(outcome.exit).toBe(1)
      expect(outcome.lines).toHaveLength(step === 'check' ? 2 : 1)
      refused(outcome.lines, label)
      expect(d.calls).toEqual({ head: 0, push: [], commits: [] })
      expect(outcome.lines.join('\n')).not.toContain(SECRET)
    }
  })

  it.each([
    [
      'a production-type key for the site backend',
      { CONVEX_DEPLOY_KEY: `prod:${SITE}|${SECRET}` },
      'LIVE_BACKEND_DEPLOY',
    ],
    [
      'another URL beside the key',
      { CONVEX_URL: `https://${OTHER}.convex.cloud` },
      'SITE_DEPLOY_OTHER_TARGET',
    ],
    [
      'a second key for another deployment',
      { CONVEX_DEPLOYMENT_TOKEN: `dev:${OTHER}|${SECRET}` },
      'SITE_DEPLOY_OTHER_TARGET',
    ],
    [
      'a live-backend approval',
      { QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL: SITE },
      'APPROVAL_NOT_FOR_DEPLOY',
    ],
  ])('the network guard refuses %s', async (_name, extra, code) => {
    const d = deps(production(extra))
    const outcome = await runBuildPush('push', d)
    expect(outcome.exit).toBe(1)
    refused(outcome.lines, 'GUARD')
    expect(outcome.lines[0]).toContain(code)
    expect(outcome.lines.join('\n')).not.toContain(SECRET)
    expect(d.calls).toEqual({ head: 0, push: [], commits: [] })
  })

  it.each([
    `dev:${SITE}`,
    `prod:${SITE}`,
    SITE,
    `dev:${SITE} # team: t, project: p`,
    ` DEV:${SITE.toUpperCase()}#x`,
  ])(
    'pushes with a CONVEX_DEPLOYMENT of %j and keeps it from the CLI',
    async (value) => {
      expect(deploymentVarName(value)).toBe(SITE)
      const d = deps(production({ CONVEX_DEPLOYMENT: value }))
      const outcome = await runBuildPush('push', d)
      expect(outcome.exit).toBe(0)
      expect(d.calls.push).toHaveLength(1)
      expect(d.calls.push[0]).not.toHaveProperty('CONVEX_DEPLOYMENT')
    }
  )

  it('never prints a CONVEX_DEPLOYMENT value', async () => {
    const value = `dev:${OTHER} # team: private-team-name`
    for (const step of ['check', 'push'] as const) {
      const outcome = await runBuildPush(
        step,
        deps(production({ CONVEX_DEPLOYMENT: value }))
      )
      refused(outcome.lines, 'DEPLOYMENT_VAR_MISMATCH')
      const printed = outcome.lines.join('\n')
      expect(printed).not.toContain(OTHER)
      expect(printed).not.toContain('private-team-name')
    }
  })

  it('sets the site deploy opt-in itself, whatever the environment holds', () => {
    const result = gate(production({ QUILLTIP_SITE_BACKEND_DEPLOY: OTHER }))
    // The build sets the opt-in to the site backend whatever the env holds.
    expect(result.kind).toBe('go')
  })

  it('refuses a redeploy of an older commit, before and after next build', async () => {
    for (const step of ['check', 'push'] as const) {
      const d = deps(production({ VERCEL_GIT_COMMIT_SHA: OLDER }))
      const outcome = await runBuildPush(step, d)
      expect(outcome.exit).toBe(1)
      refused(outcome.lines, 'NOT_MAIN_HEAD')
      expect(d.calls.push).toEqual([])
    }
  })

  it('refuses when the output filter fails its self-test', async () => {
    for (const step of ['check', 'push'] as const) {
      const d = deps(production(), { filter: false })
      const outcome = await runBuildPush(step, d)
      expect(outcome.exit).toBe(1)
      refused(outcome.lines, 'FILTER_UNAVAILABLE')
      expect(d.calls.push).toEqual([])
    }
  })

  it('refuses when the head of main cannot be read', async () => {
    for (const step of ['check', 'push'] as const) {
      const d = deps(production(), { head: null })
      const outcome = await runBuildPush(step, d)
      expect(outcome.exit).toBe(1)
      refused(outcome.lines, 'MAIN_HEAD_UNREACHABLE')
      expect(d.calls.push).toEqual([])
    }
  })
})

describe('a build that pushes', () => {
  it('checks without pushing before next build', async () => {
    const d = deps(production())
    const outcome = await runBuildPush('check', d)
    expect(outcome.exit).toBe(0)
    expect(outcome.lines).toEqual([
      TOOLS_PRESENT,
      `build-push: check passed for ${HEAD.slice(0, 12)} on ${SITE}; the push runs after next build.`,
    ])
    expect(d.calls).toEqual({ head: 1, push: [], commits: [] })
  })

  it('gives the CLI only the listed variables', async () => {
    const d = deps(
      production({
        CONVEX_PROVISION_HOST: 'https://elsewhere.example.test',
        CONVEX_DEPLOYMENT: `dev:${SITE}`,
      })
    )
    const outcome = await runBuildPush('push', d)
    expect(outcome.exit).toBe(0)
    expect(outcome.lines.at(-1)).toBe(
      `build-push: pushed ${HEAD.slice(0, 12)} to ${SITE}.`
    )
    expect(d.calls.commits).toEqual([HEAD])
    expect(d.calls.push).toEqual([
      {
        PATH: process.env.PATH,
        CONVEX_DEPLOY_KEY: KEY,
        DF_DEPLOY_URL: SITE_URL,
      },
    ])
    expect(SITE_URL).toBe(`https://${SITE}.convex.cloud`)
    const withTmp = deps(production({ TMPDIR: '/tmp/build' }))
    await runBuildPush('push', withTmp)
    expect(withTmp.calls.push[0]).toEqual({
      PATH: process.env.PATH,
      CONVEX_DEPLOY_KEY: KEY,
      DF_DEPLOY_URL: SITE_URL,
      TMPDIR: '/tmp/build',
    })
  })

  const without = (line: string) => CLEAN.filter((l) => l !== line)
  const swap = (from: string, to: string) =>
    CLEAN.map((l) => (l === from ? to : l))

  it.each<[string, PushResult, RefusalLabel | null]>([
    ['a clean push', { exit: 0, summary: CLEAN }, null],
    [
      'no success line',
      { exit: 0, summary: swap('Deploy finished: yes', 'Deploy finished: no') },
      'PUSH_FAILED',
    ],
    ['no summary at all', { exit: 1, summary: [] }, 'PUSH_FAILED'],
    [
      'a success line for another URL',
      {
        exit: 0,
        summary: swap(
          'Deployed to expected URL: yes',
          'Deployed to expected URL: no'
        ),
      },
      'PUSHED_ELSEWHERE',
    ],
    [
      'no URL line',
      { exit: 0, summary: without('Deployed to expected URL: yes') },
      'PUSHED_ELSEWHERE',
    ],
    [
      'a finished push the filter stopped (exit 7)',
      { exit: 7, summary: CLEAN },
      'PUSHED_FILTER_STOPPED',
    ],
    [
      'a finished push whose CLI then failed',
      { exit: 0, summary: swap('Command exit: 0', 'Command exit: 1') },
      'PUSHED_FILTER_STOPPED',
    ],
    [
      'a finished push without its command exit',
      { exit: 0, summary: without('Command exit: 0') },
      'PUSHED_FILTER_STOPPED',
    ],
    [
      'a question the CLI could not ask',
      {
        exit: 1,
        summary: swap(
          'CLI asked a question: no',
          'CLI asked a question: yes'
        ).map((l) =>
          l === 'Deploy finished: yes' ? 'Deploy finished: no' : l
        ),
      },
      'PUSH_PROMPTED',
    ],
    [
      'a success line and a question',
      {
        exit: 1,
        summary: swap('CLI asked a question: no', 'CLI asked a question: yes'),
      },
      'PUSHED_FILTER_STOPPED',
    ],
    [
      'a success line for another URL and a question',
      {
        exit: 1,
        summary: swap(
          'CLI asked a question: no',
          'CLI asked a question: yes'
        ).map((l) =>
          l === 'Deployed to expected URL: yes'
            ? 'Deployed to expected URL: no'
            : l
        ),
      },
      'PUSHED_ELSEWHERE',
    ],
    [
      'the time limit',
      { exit: 1, summary: [], timedOut: true },
      'PUSH_TIMEOUT',
    ],
    [
      'the time limit after a success line',
      { exit: 1, summary: CLEAN, timedOut: true },
      'PUSH_TIMEOUT',
    ],
  ])('labels %s', async (_name, result, label) => {
    expect(pushFailure(result)).toBe(label)
    const outcome = await runBuildPush(
      'push',
      deps(production(), { push: result })
    )
    expect(outcome.exit).toBe(label ? 1 : 0)
    if (label) {
      refused(outcome.lines, label)
      expect(outcome.lines.at(-1)).toContain(`(filter exit ${result.exit})`)
    }
  })

  it('says which failures leave the new backend live', () => {
    expect(REFUSALS.PUSHED_FILTER_STOPPED).toContain('the new backend is live')
    expect(REFUSALS.PUSHED_FILTER_STOPPED).toContain('Build this commit again')
    expect(REFUSALS.PUSH_FAILED).toContain('can leave the new backend live')
    expect(REFUSALS.PUSH_FAILED).toContain('read the deploy history')
    // Only a question, which the CLI asks before a push starts, claims it.
    const claims = Object.entries(REFUSALS)
      .filter(([, text]) => text.includes('keeps its last push'))
      .map(([label]) => label)
    expect(claims).toEqual(['PUSH_PROMPTED'])
    expect(REFUSALS.PUSH_TIMEOUT).toContain('may or may not have moved')
    expect(REFUSALS.PUSHED_ELSEWHERE).toContain(SITE_URL)
  })

  it('withholds a summary line that is not a fixed label', () => {
    expect(summaryLine('Error lines: 3')).toBe('build-push:   Error lines: 3')
    expect(summaryLine('Index changes on users: +1 -0')).toContain('users')
    expect(summaryLine('Schema mismatch on other / other: 2')).toContain(
      'other / other'
    )
    for (const line of [
      'Error lines: 3 GABC',
      'Error: Document {"_id": "x"}',
      `Deploy finished: ${SECRET}`,
    ]) {
      expect(summaryLine(line)).toBe(
        'build-push:   (a summary line was withheld)'
      )
    }
  })
})

describe('the filtered push with a stand-in CLI', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // The filter reads origin/main's schema names with about 30 git commands
  // before it starts the command. No case here but the self-test "here" is
  // about those names, so the others put a git that fails first on PATH:
  // the filter then takes the names from the checkout's files alone.
  const noGit = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'build-push-nogit-'))
  )
  fs.symlinkSync('/usr/bin/false', path.join(noGit, 'git'))
  const QUIET_PATH = `${noGit}${path.delimiter}${process.env.PATH}`
  afterAll(() => fs.rmSync(noGit, { recursive: true, force: true }))

  /**
   * Waits until `ready` is true. The case's own budget is the backstop: its
   * abort signal ends the wait, so nothing polls on after a time-out.
   */
  async function until(ready: () => boolean, signal: AbortSignal) {
    while (!ready()) await delay(20, undefined, { signal })
  }

  function alive(pid: number) {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  /** A stand-in for the Convex CLI: prints `output`, records its call. */
  function standIn(output: string, exit: number, sleep = 0) {
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'build-push-cli-'))
    )
    dirs.push(dir)
    fs.writeFileSync(path.join(dir, 'output.txt'), output)
    const cli = path.join(dir, 'convex')
    fs.writeFileSync(
      cli,
      [
        '#!/bin/bash',
        `printf '%s\\n' "$*" > '${dir}/args.txt'`,
        `printf '%s|%s|%s\\n' "\${CONVEX_DEPLOY_KEY:+key}" "\${CONVEX_DEPLOYMENT:-none}" "$(ls -A "\$HOME" | wc -l | tr -d ' ')" > '${dir}/env.txt'`,
        `env | cut -d= -f1 | sort > '${dir}/names.txt'`,
        `cat '${dir}/output.txt'`,
        ...(sleep
          ? [
              // Renamed into place, so a started.txt always holds the pid.
              `echo $$ > '${dir}/started.tmp'`,
              `mv '${dir}/started.tmp' '${dir}/started.txt'`,
              `sleep ${sleep}`,
              `touch '${dir}/woke.txt'`,
            ]
          : []),
        `exit ${exit}`,
        '',
      ].join('\n'),
      { mode: 0o755 }
    )
    return { cli, dir }
  }

  async function run(
    output: string,
    exit: number,
    options: { env?: Record<string, string> } = {}
  ) {
    const { cli, dir } = standIn(output, exit)
    const d = deps(production({ PATH: QUIET_PATH, ...options.env }))
    const outcome = await runBuildPush('push', {
      ...d,
      push: (env, commit) => filteredPush(env, commit, cli, ROOT),
    })
    return { outcome, dir }
  }

  it('passes the filter self-test here, and fails it without the tools', async () => {
    expect(await filterSelfTest({ PATH: process.env.PATH }, ROOT)).toBe(true)
    const bin = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'build-push-bin-'))
    )
    dirs.push(bin)
    fs.symlinkSync('/bin/bash', path.join(bin, 'bash'))
    expect(await filterSelfTest({ PATH: bin }, ROOT)).toBe(false)
  })

  it('fails the self-test without the success line, on another URL, on an address, or when nothing is withheld', async () => {
    const env = { PATH: QUIET_PATH }
    const say = (...lines: string[]) => [
      'bash',
      '-c',
      `printf '%s\\n' ${lines.map((line) => `'${line}'`).join(' ')}`,
    ]
    const done = `Deployed Convex functions to ${SELF_TEST_URL}`
    expect(await filterSelfTest(env, ROOT, say('Bundling', done))).toBe(true)
    expect(await filterSelfTest(env, ROOT, say('Bundling'))).toBe(false)
    expect(
      await filterSelfTest(
        env,
        ROOT,
        say('Bundling', `Deployed Convex functions to ${SITE_URL}`)
      )
    ).toBe(false)
    expect(
      await filterSelfTest(
        env,
        ROOT,
        say(
          'Bundling',
          `${done} GDXQ3LKJ4ZL6Y7BZ7ZQ5V4YB3XRQW2M6P6YH7K3JQ2NQ6LZ2QW3R4T5A`
        )
      )
    ).toBe(false)
    expect(await filterSelfTest(env, ROOT, say(done))).toBe(false)
    // An address on a marker line, and a failed command, with all else right.
    expect(
      await filterSelfTest(
        env,
        ROOT,
        say(
          'Bundling',
          done,
          'Error GDXQ3LKJ4ZL6Y7BZ7ZQ5V4YB3XRQW2M6P6YH7K3JQ2NQ6LZ2QW3R4T5A'
        )
      )
    ).toBe(false)
    expect(
      await filterSelfTest(env, ROOT, [
        'bash',
        '-c',
        `printf '%s\\n' 'Bundling' '${done}'; exit 3`,
      ])
    ).toBe(false)
  })

  it('reports a push that finished', async () => {
    const { outcome, dir } = await run(
      [
        '- Deploying code to deployment:',
        `  https://${SITE}.convex.cloud`,
        '✔ Schema validation complete.',
        `✔ Deployed Convex functions to https://${SITE}.convex.cloud`,
      ].join('\n'),
      0
    )
    expect(outcome.exit).toBe(0)
    expect(outcome.lines).toContain('build-push:   Deploy finished: yes')
    expect(outcome.lines.at(-1)).toBe(
      `build-push: pushed ${HEAD.slice(0, 12)} to ${SITE}.`
    )
    expect(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8').trim()).toBe(
      [...DEPLOY_ARGS, '--message', HEAD].join(' ')
    )
    // The key, no CONVEX_DEPLOYMENT, and an empty HOME of its own.
    expect(fs.readFileSync(path.join(dir, 'env.txt'), 'utf8').trim()).toBe(
      'key|none|0'
    )
    const names = fs
      .readFileSync(path.join(dir, 'names.txt'), 'utf8')
      .split('\n')
      .filter(Boolean)
    for (const name of ['CONVEX_DEPLOY_KEY', 'DF_DEPLOY_URL', 'HOME', 'PATH']) {
      expect(names).toContain(name)
    }
    for (const name of [
      'CONVEX_PROVISION_HOST',
      'NEXT_PUBLIC_CONVEX_URL',
      'VERCEL_ENV',
      'QUILLTIP_VERCEL_BUILD',
      'QUILLTIP_SITE_BACKEND_DEPLOY',
    ]) {
      expect(names).not.toContain(name)
    }
    expect(outcome.lines).toContain(
      'build-push:   Deployed to expected URL: yes'
    )
    expect(outcome.lines.join('\n')).not.toContain('convex.cloud')
  })

  it('keeps a matching CONVEX_DEPLOYMENT out of the CLI environment', async () => {
    const { outcome, dir } = await run(
      // Trailing white space after the URL still matches.
      `✔ Deployed Convex functions to https://${SITE}.convex.cloud \t `,
      0,
      { env: { CONVEX_DEPLOYMENT: `dev:${SITE} # team: t` } }
    )
    expect(outcome.exit).toBe(0)
    expect(fs.readFileSync(path.join(dir, 'env.txt'), 'utf8').trim()).toBe(
      'key|none|0'
    )
  })

  it('labels a finished push to another deployment, printing neither URL', async () => {
    const { outcome } = await run(
      `✔ Deployed Convex functions to https://${OTHER}.convex.cloud`,
      0
    )
    expect(outcome.exit).toBe(1)
    expect(outcome.lines).toContain(
      'build-push:   Deployed to expected URL: no'
    )
    refused(outcome.lines, 'PUSHED_ELSEWHERE')
    expect(outcome.lines.join('\n')).not.toContain(OTHER)
    // One success line for the site and one for another deployment.
    const both = await run(
      [
        `✔ Deployed Convex functions to https://${SITE}.convex.cloud`,
        `✔ Deployed Convex functions to https://${OTHER}.convex.cloud`,
      ].join('\n'),
      0
    )
    refused(both.outcome.lines, 'PUSHED_ELSEWHERE')
  })

  it('names the commit in the push message, and takes nothing else there', async () => {
    const { cli } = standIn('', 0)
    for (const bad of ['', HEAD.slice(0, 12), `${HEAD} --typecheck enable`]) {
      expect(() =>
        filteredPush({ PATH: process.env.PATH }, bad, cli, ROOT)
      ).toThrow()
    }
  })

  it('kills a command that got no process group of its own', async () => {
    const { cli, dir } = standIn('Bundling', 0, 2)
    const result = await runFiltered(
      { PATH: process.env.PATH },
      [cli],
      ROOT,
      60_000,
      false
    )
    expect(result).toEqual({ exit: 1, summary: [], noGroup: true })
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(fs.existsSync(path.join(dir, 'woke.txt'))).toBe(false)
  })

  it.for(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)(
    'kills the command when the build push gets %s',
    async (signal, { signal: aborted }) => {
      // The stand-in would sleep past the case's budget: only the kill ends it.
      const { cli, dir } = standIn('Bundling', 0, 60)
      const driver = path.join(dir, 'driver.ts')
      fs.writeFileSync(
        driver,
        [
          `import { runFiltered } from ${JSON.stringify(path.join(ROOT, 'scripts/deploy/build-push.ts'))}`,
          `await runFiltered({ PATH: process.env.PATH }, [${JSON.stringify(cli)}], ${JSON.stringify(ROOT)}, 60_000)`,
          `console.log('returned')`,
          '',
        ].join('\n')
      )
      // HOME too: on some machines `bun` on PATH is a version-picking shell
      // shim that stops when HOME is unset. The push itself gets its own
      // empty HOME (runFiltered); this is only the driver's.
      const driverEnv: Record<string, string | undefined> = {
        PATH: QUIET_PATH,
        HOME: process.env.HOME,
      }
      const child = spawn('bun', ['--no-env-file', driver], {
        cwd: ROOT,
        env: driverEnv as NodeJS.ProcessEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      let out = ''
      child.stdout.on('data', (chunk) => (out += chunk))
      const closed = new Promise<number | null>((resolve) =>
        child.on('close', (code) => resolve(code))
      )
      // The stand-in writes started.txt once it runs: then the driver is
      // waiting on it. A driver that ends first ends the wait too.
      const started = path.join(dir, 'started.txt')
      await until(
        () =>
          fs.existsSync(started) ||
          child.exitCode !== null ||
          child.signalCode !== null,
        aborted
      )
      expect(fs.existsSync(started)).toBe(true)
      const pid = Number(fs.readFileSync(started, 'utf8').trim())
      expect(pid).toBeGreaterThan(0)
      child.kill(signal)
      const code = await closed
      expect(code).not.toBe(0)
      expect(code).not.toBeNull()
      expect(out).toContain(stopLine(signal))
      expect(stopLine(signal)).toContain('may or may not have moved')
      expect(out).not.toContain('returned')
      // The driver is gone; the stand-in must go with it, not sleep on.
      await until(() => !alive(pid), aborted)
      expect(fs.existsSync(path.join(dir, 'woke.txt'))).toBe(false)
    }
  )

  it('stops a push at the time limit and kills the whole command', async ({
    signal: aborted,
  }) => {
    // The stand-in would sleep past the case's budget: only the limit ends it.
    const { cli, dir } = standIn('Bundling', 0, 60)
    // Only the limit runs on the fake clock, and the clock moves only once
    // the stand-in runs, so a slow start of the filter cannot use it up.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let settled = false
      const pending = runBuildPush('push', {
        ...deps(production({ PATH: QUIET_PATH })),
        push: (env, commit) => filteredPush(env, commit, cli, ROOT),
      }).finally(() => {
        settled = true
      })
      const started = path.join(dir, 'started.txt')
      await until(() => fs.existsSync(started) || settled, aborted)
      expect(fs.existsSync(started)).toBe(true)
      const pid = Number(fs.readFileSync(started, 'utf8').trim())
      expect(pid).toBeGreaterThan(0)
      const kill = vi.spyOn(process, 'kill')
      const groupKilled = () =>
        kill.mock.calls.some(
          ([target, sent]) => sent === 'SIGKILL' && Number(target) < 0
        )
      try {
        // Not a moment before the limit; at the limit, the whole group.
        vi.advanceTimersByTime(PUSH_TIMEOUT_MS - 1)
        expect(kill).not.toHaveBeenCalledWith(expect.anything(), 'SIGKILL')
        expect(alive(pid)).toBe(true)
        vi.advanceTimersByTime(1)
        expect(groupKilled()).toBe(true)
      } finally {
        kill.mockRestore()
      }
      const outcome = await pending
      expect(outcome.exit).toBe(1)
      refused(outcome.lines, 'PUSH_TIMEOUT')
      // The CLI's process is gone, not left sleeping.
      await until(() => !alive(pid), aborted)
      expect(fs.existsSync(path.join(dir, 'woke.txt'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails the build and prints nothing of a failed schema push', async () => {
    const row = [
      'Error: Hit an error while pushing:',
      '✖ Schema validation failed.',
      'Document with ID "k57a3bcdexyz" in table "users" does not match the schema: Object contains extra field `passwordHash` that is not in the validator.',
      'Object: {email: "reader@example.test", passwordHash: "$2b$10$Q9mJx1vZ7p0Lk3sQe2Rr5uYbT8wN6hC4dF1aG0iJ2kL3mN4oP5qR6", wallet: "GDXQ3LKJ4ZL6Y7BZ7ZQ5V4YB3XRQW2M6P6YH7K3JQ2NQ6LZ2QW3R4T5A"}',
    ].join('\n')
    const { outcome } = await run(row, 1)
    expect(outcome.exit).toBe(1)
    refused(outcome.lines, 'PUSH_FAILED')
    const printed = outcome.lines.join('\n')
    expect(printed).toContain('Schema validation failed: yes')
    expect(printed).toContain('Schema mismatch on users / other: 1')
    for (const piece of [
      'reader@example.test',
      'passwordHash',
      '$2b$',
      'GDXQ3',
      'k57a3',
      'Object:',
      SECRET,
    ]) {
      expect(printed).not.toContain(piece)
    }
  })

  it('fails the build when the CLI exits 0 without its success line', async () => {
    for (const output of [
      '✔ Schema validation complete.',
      `✔ Would have deployed Convex functions to https://${SITE}.convex.cloud`,
      `Not Deployed Convex functions to https://${SITE}.convex.cloud`,
      `x ✔ Deployed Convex functions to https://${SITE}.convex.cloud`,
    ]) {
      const { outcome } = await run(output, 0)
      expect(outcome.exit).toBe(1)
      expect(outcome.lines).toContain('build-push:   Deploy finished: no')
      refused(outcome.lines, 'PUSH_FAILED')
    }
  })

  it('says the backend moved when a finished push printed an address', async () => {
    const { outcome } = await run(
      [
        'GDXQ3LKJ4ZL6Y7BZ7ZQ5V4YB3XRQW2M6P6YH7K3JQ2NQ6LZ2QW3R4T5A',
        `✔ Deployed Convex functions to https://${SITE}.convex.cloud`,
      ].join('\n'),
      0
    )
    expect(outcome.exit).toBe(1)
    expect(outcome.lines.join('\n')).toContain('Withheld address: 1')
    refused(outcome.lines, 'PUSHED_FILTER_STOPPED')
    expect(outcome.lines.at(-1)).toContain('(filter exit 7)')
    expect(outcome.lines.join('\n')).not.toContain('GDXQ3')
  })

  it('labels a question the CLI cannot ask in a build', async () => {
    const { outcome } = await run(
      '✖ Cannot prompt for input in non-interactive terminals. (Do you want to continue?)',
      1
    )
    expect(outcome.exit).toBe(1)
    expect(outcome.lines).toContain('build-push:   CLI asked a question: yes')
    refused(outcome.lines, 'PUSH_PROMPTED')
  })
})

describe('the head of main', () => {
  const advertisement = [
    '001e# service=git-upload-pack',
    `0000015b${HEAD} HEAD\0multi_ack symref=HEAD:refs/heads/main`,
    `003f${OLDER} refs/heads/fix/branch`,
    `003f${HEAD} refs/heads/main`,
    '0000',
  ].join('\n')

  it('reads refs/heads/main from the git advertisement', () => {
    expect(mainHeadFromAdvertisement(advertisement)).toBe(HEAD)
    expect(mainHeadFromAdvertisement('0000')).toBeNull()
    expect(
      mainHeadFromAdvertisement(`003f${HEAD} refs/heads/mainline`)
    ).toBeNull()
  })

  function response(status: number, body: string) {
    return new Response(body, { status })
  }

  it('takes the git endpoint first, then the REST API', async () => {
    const urls: string[] = []
    const head = await readMainHead(async (url) => {
      urls.push(url)
      return url.includes('api.github.com')
        ? response(200, `${OLDER}\n`)
        : response(200, advertisement)
    })
    expect(head).toBe(HEAD)
    expect(urls).toHaveLength(1)
  })

  it('falls back to the REST API and returns null when nothing answers', async () => {
    const api = await readMainHead(async (url) => {
      if (url.includes('api.github.com')) return response(200, `${HEAD}\n`)
      throw new Error('unreachable')
    })
    expect(api).toBe(HEAD)
    let calls = 0
    const none = await readMainHead(async () => {
      calls++
      return response(503, '')
    })
    expect(none).toBeNull()
    expect(calls).toBe(4)
    expect(
      await readMainHead(async () => response(200, 'not a commit'))
    ).toBeNull()
  })
})

describe('the Vercel build command', () => {
  it('checks before next build, hides the key from it, and pushes after it', () => {
    const steps = vercelConfig.buildCommand.split(' && ')
    expect(steps).toEqual([
      'export QUILLTIP_VERCEL_BUILD=1',
      'bun --no-env-file scripts/deploy/build-push.ts check',
      'env -u CONVEX_DEPLOY_KEY next build',
      'bun --no-env-file scripts/deploy/build-push.ts push',
    ])
    // Vercel's limit for buildCommand.
    expect(vercelConfig.buildCommand.length).toBeLessThanOrEqual(256)
  })

  it('installs without the key', () => {
    expect(vercelConfig.installCommand).toBe(
      'env -u CONVEX_DEPLOY_KEY bun install --frozen-lockfile'
    )
  })
})
