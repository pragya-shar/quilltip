/**
 * The backend push inside the Vercel build. The Convex CLI is a stand-in
 * script in a temporary folder; the head of main comes from a stub. These
 * tests reach no network and no backend.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import vercelConfig from '../../vercel.json'
import {
  DEPLOY_ARGS,
  REFUSALS,
  SKIP_NOT_MAIN,
  SKIP_NO_KEY,
  filterSelfTest,
  filteredPush,
  gate,
  mainHeadFromAdvertisement,
  readMainHead,
  runBuildPush,
  summaryLine,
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

type Calls = { head: number; push: Array<Record<string, string | undefined>> }

function deps(
  env: Record<string, string | undefined>,
  options: { head?: string | null; push?: PushResult; filter?: boolean } = {}
): Deps & { calls: Calls } {
  const calls: Calls = { head: 0, push: [] }
  return {
    calls,
    env,
    mainHead: async () => {
      calls.head++
      return options.head === undefined ? HEAD : options.head
    },
    filterReady: () => options.filter ?? true,
    push: (pushEnv) => {
      calls.push.push(pushEnv)
      return (
        options.push ?? {
          exit: 0,
          summary: [
            'Convex functions ready: yes',
            'Deploy finished: yes',
            'Command exit: 0',
          ],
        }
      )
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
      expect(outcome).toEqual({ exit: 0, lines: [SKIP_NOT_MAIN] })
      expect(d.calls).toEqual({ head: 0, push: [] })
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
      expect(d.calls).toEqual({ head: 0, push: [] })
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
  ]

  it.each(cases)('refuses %s', async (_name, extra, label) => {
    for (const step of ['check', 'push'] as const) {
      const d = deps(production(extra))
      const outcome = await runBuildPush(step, d)
      expect(outcome.exit).toBe(1)
      expect(outcome.lines).toHaveLength(1)
      refused(outcome.lines, label)
      expect(d.calls).toEqual({ head: 0, push: [] })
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
      'another target beside the key',
      { CONVEX_DEPLOYMENT: `dev:${OTHER}` },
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
    expect(d.calls).toEqual({ head: 0, push: [] })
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
      `build-push: check passed for ${HEAD.slice(0, 12)} on ${SITE}; the push runs after next build.`,
    ])
    expect(d.calls).toEqual({ head: 1, push: [] })
  })

  it('pushes with the key and both opt-ins in the CLI environment', async () => {
    const d = deps(production())
    const outcome = await runBuildPush('push', d)
    expect(outcome.exit).toBe(0)
    expect(outcome.lines.at(-1)).toBe(
      `build-push: pushed ${HEAD.slice(0, 12)} to ${SITE}.`
    )
    expect(d.calls.push).toHaveLength(1)
    expect(d.calls.push[0]).toMatchObject({
      CONVEX_DEPLOY_KEY: KEY,
      QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
      QUILLTIP_SITE_BACKEND_DEPLOY: SITE,
    })
  })

  it('needs the success line, not only exit 0', async () => {
    const d = deps(production(), {
      push: {
        exit: 0,
        summary: [
          'Convex functions ready: yes',
          'Deploy finished: no',
          'Command exit: 0',
        ],
      },
    })
    const outcome = await runBuildPush('push', d)
    expect(outcome.exit).toBe(1)
    refused(outcome.lines, 'PUSH_FAILED')
  })

  it('needs the command exit 0 in the summary too', async () => {
    const d = deps(production(), {
      push: {
        exit: 0,
        summary: ['Deploy finished: yes', 'Command exit: 1'],
      },
    })
    const outcome = await runBuildPush('push', d)
    expect(outcome.exit).toBe(1)
    refused(outcome.lines, 'PUSH_FAILED')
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

  /** A stand-in for the Convex CLI: prints `output`, records its call. */
  function standIn(output: string, exit: number) {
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
        `printf '%s|%s\\n' "\${CONVEX_DEPLOY_KEY:+key}" "\$QUILLTIP_SITE_BACKEND_DEPLOY" > '${dir}/env.txt'`,
        `cat '${dir}/output.txt'`,
        `exit ${exit}`,
        '',
      ].join('\n'),
      { mode: 0o755 }
    )
    return { cli, dir }
  }

  async function run(output: string, exit: number) {
    const { cli, dir } = standIn(output, exit)
    const d = deps(production())
    const outcome = await runBuildPush('push', {
      ...d,
      push: (env) => filteredPush(env, cli, ROOT),
    })
    return { outcome, dir }
  }

  it('passes the filter self-test here, and fails it without the tools', () => {
    expect(filterSelfTest({ PATH: process.env.PATH }, ROOT)).toBe(true)
    const bin = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'build-push-bin-'))
    )
    dirs.push(bin)
    fs.symlinkSync('/bin/bash', path.join(bin, 'bash'))
    expect(filterSelfTest({ PATH: bin }, ROOT)).toBe(false)
  })

  it('fails the self-test without the success line, on an address, or when nothing is withheld', () => {
    const env = { PATH: process.env.PATH }
    const say = (...lines: string[]) => [
      'bash',
      '-c',
      `printf '%s\\n' ${lines.map((line) => `'${line}'`).join(' ')}`,
    ]
    const done = `Deployed Convex functions to https://${SITE}.convex.cloud`
    expect(filterSelfTest(env, ROOT, say('Bundling', done))).toBe(true)
    expect(filterSelfTest(env, ROOT, say('Bundling', 'Done'))).toBe(false)
    expect(
      filterSelfTest(
        env,
        ROOT,
        say(
          'Bundling',
          `${done} GDXQ3LKJ4ZL6Y7BZ7ZQ5V4YB3XRQW2M6P6YH7K3JQ2NQ6LZ2QW3R4T5A`
        )
      )
    ).toBe(false)
    expect(filterSelfTest(env, ROOT, say(done))).toBe(false)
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
      DEPLOY_ARGS.join(' ')
    )
    expect(fs.readFileSync(path.join(dir, 'env.txt'), 'utf8').trim()).toBe(
      `key|${SITE}`
    )
    expect(outcome.lines.join('\n')).not.toContain('convex.cloud')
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
    ]) {
      const { outcome } = await run(output, 0)
      expect(outcome.exit).toBe(1)
      expect(outcome.lines).toContain('build-push:   Deploy finished: no')
      refused(outcome.lines, 'PUSH_FAILED')
    }
  })

  it('fails the build when a finished push printed an address', async () => {
    const { outcome } = await run(
      [
        'GDXQ3LKJ4ZL6Y7BZ7ZQ5V4YB3XRQW2M6P6YH7K3JQ2NQ6LZ2QW3R4T5A',
        `✔ Deployed Convex functions to https://${SITE}.convex.cloud`,
      ].join('\n'),
      0
    )
    expect(outcome.exit).toBe(1)
    expect(outcome.lines.join('\n')).toContain('Withheld address: 1')
    refused(outcome.lines, 'PUSH_FAILED')
  })

  it('fails the build when the CLI asks a question it cannot', async () => {
    const { outcome } = await run(
      'Cannot prompt for input in non-interactive terminals. (Do you want to continue?)',
      1
    )
    expect(outcome.exit).toBe(1)
    refused(outcome.lines, 'PUSH_FAILED')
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
  it('checks before next build and pushes after it', () => {
    const steps = vercelConfig.buildCommand.split(' && ')
    expect(steps).toEqual([
      'export QUILLTIP_VERCEL_BUILD=1',
      'bun --no-env-file scripts/deploy/build-push.ts check',
      'next build',
      'bun --no-env-file scripts/deploy/build-push.ts push',
    ])
  })
})
