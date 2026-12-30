import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FIXTURES,
  SURFACES_GROUP,
  playwrightArgs,
  selectFixtures,
} from '../fixture-suites'
import { SURFACE_SUITES } from '../../e2e/suites'
import { shardSuiteNames } from './plan'
import { SHARDS, shardProblems } from './shards'
import { POCKET_PROJECTS } from '../../e2e/fixtures/pocket/projects'
import { READ_PROJECTS } from '../../e2e/fixtures/read/projects'
import { WRITE_PROJECTS } from '../../e2e/fixtures/write/projects'

const workflow = readFileSync(
  path.join(__dirname, '../../.github/workflows/ci.yml'),
  'utf8'
)

/**
 * The suites of each shard in scripts/ci/shards.ts, one entry per shard, as
 * the planner gives them to CI.
 */
function shardSuites(): string[][] {
  return SHARDS.map((shard) => shardSuiteNames(shard))
}

describe('concurrency', () => {
  it('cancels an older run for pull requests only', () => {
    expect(workflow).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    )
  })
})

describe("a failed suite's files", () => {
  // Playwright empties its output folder when it starts, and a shard runs its
  // suites one after the other.
  it('stay: every suite writes into a folder of its own', () => {
    const folders = FIXTURES.map((suite) => {
      const args = playwrightArgs(suite)
      return args[args.indexOf('--output') + 1]!
    })
    expect(new Set(folders).size).toBe(FIXTURES.length)
    // The folder the workflow uploads and failure-summary.ts reads.
    for (const folder of folders)
      expect(folder).toMatch(/^test-results\/[^/]+$/)
  })
})

describe('the shard list', () => {
  it('names only suites that exist, and every suite once', () => {
    const problems = shardProblems(SHARDS, FIXTURES, SURFACE_SUITES, (file) =>
      existsSync(path.join(__dirname, '../..', file))
    )
    expect(problems.join('\n')).toBe('')
  })

  it('says which entry to remove when a suite is deleted', () => {
    const shards = [
      { shard: 'tips', suites: 'tips-v2', browsers: 'chromium' },
      { shard: 'mix', suites: 'wallet,nft', browsers: 'chromium' },
    ]
    const suites = [
      { name: 'wallet', server: 'e2e/fixtures/wallet/server.mjs' },
      { name: 'nft', server: 'e2e/fixtures/nft/server.mjs' },
      { name: 'balance', server: 'e2e/fixtures/balance/server.mjs' },
    ]
    const problems = shardProblems(
      shards,
      suites,
      [],
      (f) => !f.includes('nft')
    )
    expect(problems).toEqual([
      'Shard "tips" names suite "tips-v2", which scripts/fixture-suites.ts does not define: remove "tips-v2" from that shard in scripts/ci/shards.ts.',
      'Shard "tips" has no suite left: remove it from scripts/ci/shards.ts.',
      'Suite "nft" has no server at e2e/fixtures/nft/server.mjs: remove it from scripts/fixture-suites.ts and from shard "mix" in scripts/ci/shards.ts.',
      'Suite "balance" is in no shard: add it to a shard in scripts/ci/shards.ts.',
    ])
  })
})

describe('fixture shards in CI', () => {
  it('run every fixture suite exactly once', () => {
    const shards = shardSuites()
    expect(shards.length).toBeGreaterThan(1)
    expect(shards.flat().sort()).toEqual(
      FIXTURES.map((fixture) => fixture.name).sort()
    )
  })

  it('keep Required failing when any shard fails', () => {
    const required = workflow.slice(workflow.indexOf('\n  required:'))
    expect(required).toMatch(/needs:[\s\S]*\be2e-fixtures\b/)
    expect(required).toContain(
      'E2E_FIXTURES_RESULT: ${{ needs.e2e-fixtures.result }}'
    )
    expect(required).toContain('if: always()')
    expect(workflow).toMatch(/e2e-fixtures:[\s\S]*?fail-fast: false/)
  })

  it('take their matrix from What changed', () => {
    const job = workflow.slice(
      workflow.indexOf('\n  e2e-fixtures:'),
      workflow.indexOf('\n  contracts-integration:')
    )
    const include = job.match(
      /include: \$\{\{ fromJSON\(needs\.changes\.outputs\.fixtures \|\| '(.*)'\) \}\}/
    )
    expect(include).not.toBeNull()
    // Without a plan, one job runs every suite in every engine a shard uses.
    const fallback = JSON.parse(include![1]!) as {
      suites: string
      browsers: string
    }[]
    expect(fallback).toHaveLength(1)
    expect(fallback[0]!.suites).toBe('')
    const engines = new Set(SHARDS.flatMap((s) => s.browsers.split(' ')))
    expect(new Set(fallback[0]!.browsers.split(' '))).toEqual(engines)
    expect(job).toContain('bun run test:e2e:fixtures\n')
    expect(job).toContain(
      "timeout-minutes: ${{ matrix.shard == 'all' && 103 || 43 }}"
    )
    expect(new Set(SHARDS.map((s) => s.shard)).size).toBe(SHARDS.length)
  })
})

describe('What changed in CI', () => {
  it('falls back to the full plan, and every planned job runs without a plan', () => {
    const changes = workflow.slice(
      workflow.indexOf('\n  changes:'),
      workflow.indexOf('\n  quality:')
    )
    for (const key of [
      'app',
      'contracts',
      'contracts_integration',
      'fixtures',
    ]) {
      expect(changes).toContain(
        `${key}: \${{ steps.plan.outputs.${key} || steps.full.outputs.${key} }}`
      )
    }
    expect(changes.indexOf('id: full')).toBeLessThan(
      changes.indexOf('bun install')
    )
    expect(changes).toMatch(/id: plan\n\s+continue-on-error: true/)
    const gated = [
      ...workflow.matchAll(/^    if: (.*needs\.changes.*)$/gm),
    ].map((m) => m[1]!)
    expect(gated.length).toBeGreaterThanOrEqual(6)
    for (const condition of gated) {
      expect(condition).toContain(
        "!cancelled() && (needs.changes.result != 'success' ||"
      )
    }
  })
})

describe('Forcing the full plan', () => {
  // The planning step's script, run with \`bun\` replaced by an echo.
  const changes = workflow.slice(
    workflow.indexOf('\n  changes:'),
    workflow.indexOf('\n  quality:')
  )
  const step = changes.slice(changes.indexOf('id: plan'))
  const lines = step.split('\n')
  const start = lines.findIndex((l) => l.trim() === 'run: |')
  const indent = lines[start]!.indexOf('run:') + 2
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.search(/\S/) < indent) break
    body.push(line.slice(indent))
  }
  const plan = (env: Record<string, string>) =>
    spawnSync('bash', ['-c', `bun() { echo "$*"; }\n${body.join('\n')}`], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    }).stdout.trim()
  const pr = {
    EVENT_NAME: 'pull_request',
    DRAFT: 'false',
    FULL_LABEL: 'false',
    RUN_ATTEMPT: '1',
    DRAFT_NOW: 'false',
  }

  it('reads the ci-full label and the draft flag from the pull request', () => {
    expect(step).toContain(
      "FULL_LABEL: ${{ contains(github.event.pull_request.labels.*.name, 'ci-full') }}"
    )
    expect(step).toContain(
      'DRAFT: ${{ github.event.pull_request.draft == true }}'
    )
  })

  it('hands the event, the draft flag, the label, the attempt and the draft state read now to the planner', () => {
    // The choice itself is `modeFor` (scripts/ci/draft-plan.test.ts).
    const command = (env: Record<string, string>) =>
      `scripts/ci/plan.ts --github --event ${env.EVENT_NAME} --draft ${env.DRAFT} --full-label ${env.FULL_LABEL} --attempt ${env.RUN_ATTEMPT} --draft-now ${env.DRAFT_NOW} --base HEAD^1 --head HEAD`
    for (const env of [
      pr,
      { ...pr, FULL_LABEL: 'true' },
      { ...pr, RUN_ATTEMPT: '2' },
      { ...pr, EVENT_NAME: 'push', DRAFT: 'false', DRAFT_NOW: '' },
      { ...pr, DRAFT: 'true' },
    ])
      expect(plan(env)).toBe(command(env))
  })
})

describe('suites from e2e/suites/', () => {
  it('run in the one surfaces shard', () => {
    expect(SHARDS.filter((s) => s.suites === SURFACES_GROUP)).toHaveLength(1)
  })

  it('run in a shard of their own when they name one, and only there', () => {
    const own = SURFACE_SUITES.filter((s) => s.shard)
    expect(own.map((s) => [s.name, s.shard])).toEqual([
      ['newcomer', 'newcomer'],
      ['newcomer-article', 'newcomer'],
      ['pocket-chromium-phone', 'pocket-chromium-phone'],
      ['pocket-chromium-wide', 'pocket-chromium-wide'],
      ['pocket-webkit-phone', 'pocket-webkit-phone'],
      ['pocket-webkit-wide', 'pocket-webkit-wide'],
      ['add-money', 'add-money'],
      ['read-chromium', 'read-chromium'],
      ['read-webkit', 'read-webkit'],
      ['signin', 'account'],
      ['write-phone', 'write-phone'],
      ['write-wide', 'write-wide'],
      ['write-webkit-wide', 'write-webkit-wide'],
      ['you', 'account'],
    ])
    for (const suite of own) {
      const lists = shardSuites()
        .map((names, i) => ({ shard: SHARDS[i]!.shard, names }))
        .filter((s) => s.names.includes(suite.name))
      expect(lists.map((s) => s.shard)).toEqual([suite.shard])
    }
    const extra = {
      name: 'long',
      server: 'e2e/fixtures/long/server.mjs',
      port: 4299,
      spec: 'e2e/long.spec.ts',
      env: {},
      shard: 'long',
    }
    expect(selectFixtures(['--suite', '@surfaces'], [extra])).toEqual([])
    expect(
      shardProblems(
        [{ shard: 'surfaces', suites: SURFACES_GROUP, browsers: 'chromium' }],
        [extra],
        [extra],
        () => true
      )
    ).toEqual([
      'Suite "long" names shard "long", which does not list it: add a shard "long" with suite "long" to scripts/ci/shards.ts.',
      'Suite "long" is in no shard: add it to a shard in scripts/ci/shards.ts.',
    ])
  })

  it('are a problem when they name one shard and another shard lists them', () => {
    const extra = {
      name: 'long',
      server: 'e2e/fixtures/long/server.mjs',
      port: 4299,
      spec: 'e2e/long.spec.ts',
      env: {},
      shard: 'x',
    }
    expect(
      shardProblems(
        [
          { shard: 'surfaces', suites: SURFACES_GROUP, browsers: 'chromium' },
          { shard: 'y', suites: 'long', browsers: 'chromium' },
        ],
        [extra],
        [extra],
        () => true
      )
    ).toEqual([
      'Suite "long" names shard "x", which does not list it: add a shard "x" with suite "long" to scripts/ci/shards.ts.',
    ])
  })

  it('keep names and ports unique across every suite', () => {
    const names = FIXTURES.map((f) => f.name)
    const ports = FIXTURES.map((f) => f.port)
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(ports).size).toBe(ports.length)
  })

  it('are selected together by @surfaces, and none is an empty run', () => {
    const extra = {
      name: 'read-article',
      server: 'e2e/fixtures/read/server.mjs',
      port: 4200,
      spec: 'e2e/read-article.spec.ts',
      env: {},
    }
    expect(selectFixtures(['--suite', '@surfaces'], [extra])).toEqual([extra])
    expect(selectFixtures(['--suite', '@surfaces'], [])).toEqual([])
    expect(
      selectFixtures(['--suite', 'recovery,@surfaces'], [extra]).map(
        (f) => f.name
      )
    ).toEqual(['recovery', 'read-article'])
  })
})

describe('selectFixtures', () => {
  it('runs every suite without --suite', () => {
    expect(selectFixtures([])).toEqual([...FIXTURES])
  })

  it('selects named suites in either form, in list order', () => {
    expect(
      selectFixtures(['--suite', 'payments,recovery']).map((f) => f.name)
    ).toEqual(['recovery', 'payments'])
    expect(selectFixtures(['--suite=tab']).map((f) => f.name)).toEqual(['tab'])
  })

  it('refuses an unknown or empty selection', () => {
    expect(() => selectFixtures(['--suite', 'nope'])).toThrow(
      'Unknown fixture suite: nope'
    )
    expect(() => selectFixtures(['--suite'])).toThrow('one or more')
  })
})

describe('the Write spec in three shards', () => {
  const writeSuites = SURFACE_SUITES.filter(
    (suite) => suite.config === 'e2e/fixtures/write/playwright.config.ts'
  )
  const projectsOf = (suite: (typeof writeSuites)[number]) =>
    (suite.env.WRITE_PROJECTS ?? '').split(',').filter(Boolean)

  it('names every project of the config exactly once', () => {
    expect(writeSuites.map((suite) => suite.name)).toEqual([
      'write-phone',
      'write-wide',
      'write-webkit-wide',
    ])
    const named = writeSuites.flatMap(projectsOf).sort()
    expect(named).toEqual(WRITE_PROJECTS.map((p) => p.name).sort())
  })

  it('runs each project in a shard that installs its engine', () => {
    for (const suite of writeSuites) {
      const shard = SHARDS.find((s) => s.shard === suite.shard)!
      expect(shard.suites.split(','), suite.name).toContain(suite.name)
      const engines = shard.browsers.split(' ')
      for (const name of projectsOf(suite)) {
        const project = WRITE_PROJECTS.find((p) => p.name === name)
        expect(project, name).toBeDefined()
        expect(engines, `${suite.name} ${name}`).toContain(project!.engine)
      }
    }
  })

  it('gives each suite its own port, the server the same as the specs', () => {
    const ports = writeSuites.map((suite) => suite.port)
    expect(new Set(ports).size).toBe(ports.length)
    for (const suite of writeSuites) {
      expect(suite.env.WRITE_FIXTURE_PORT).toBe(String(suite.port))
      expect(suite.serverEnv?.WRITE_FIXTURE_PORT).toBe(String(suite.port))
    }
  })
})

describe('the article suite in two shards', () => {
  const readSuites = SURFACE_SUITES.filter(
    (suite) => suite.config === 'e2e/fixtures/read/playwright.config.ts'
  )
  const projectsOf = (suite: (typeof readSuites)[number]) =>
    (suite.env.READ_PROJECTS ?? '').split(',').filter(Boolean)

  it('names every project of the config exactly once', () => {
    expect(readSuites.map((suite) => suite.name)).toEqual([
      'read-chromium',
      'read-webkit',
    ])
    const named = readSuites.flatMap(projectsOf).sort()
    expect(named).toEqual(READ_PROJECTS.map((p) => p.name).sort())
  })

  it('runs each project in a shard that installs its engine', () => {
    for (const suite of readSuites) {
      const shard = SHARDS.find((s) => s.shard === suite.shard)!
      expect(shard.suites.split(','), suite.name).toContain(suite.name)
      const engines = shard.browsers.split(' ')
      for (const name of projectsOf(suite)) {
        const project = READ_PROJECTS.find((p) => p.name === name)
        expect(project, name).toBeDefined()
        expect(engines, `${suite.name} ${name}`).toContain(project!.engine)
      }
    }
  })

  it('gives each suite its own port, the server the same as the specs', () => {
    const ports = readSuites.map((suite) => suite.port)
    expect(new Set(ports).size).toBe(ports.length)
    for (const suite of readSuites) {
      expect(suite.env.READ_FIXTURE_PORT).toBe(String(suite.port))
      expect(suite.serverEnv?.READ_FIXTURE_PORT).toBe(String(suite.port))
    }
  })
})

describe('the Pocket suite in four shards', () => {
  const pocketSuites = SURFACE_SUITES.filter(
    (suite) => suite.config === 'e2e/fixtures/pocket/playwright.config.ts'
  )
  const projectsOf = (suite: (typeof pocketSuites)[number]) =>
    (suite.env.POCKET_PROJECTS ?? '').split(',').filter(Boolean)

  it('names every project of the config exactly once', () => {
    expect(pocketSuites.map((suite) => suite.name)).toEqual([
      'pocket-chromium-phone',
      'pocket-chromium-wide',
      'pocket-webkit-phone',
      'pocket-webkit-wide',
    ])
    const named = pocketSuites.flatMap(projectsOf).sort()
    expect(named).toEqual(POCKET_PROJECTS.map((p) => p.name).sort())
  })

  it('runs each project in a shard that installs its engine', () => {
    for (const suite of pocketSuites) {
      const shard = SHARDS.find((s) => s.shard === suite.shard)!
      expect(shard.suites.split(','), suite.name).toContain(suite.name)
      const engines = shard.browsers.split(' ')
      for (const name of projectsOf(suite)) {
        const project = POCKET_PROJECTS.find((p) => p.name === name)
        expect(project, name).toBeDefined()
        expect(engines, `${suite.name} ${name}`).toContain(project!.engine)
      }
    }
  })

  it('gives each suite its own port, the server the same as the specs', () => {
    const ports = pocketSuites.map((suite) => suite.port)
    expect(new Set(ports).size).toBe(ports.length)
    for (const suite of pocketSuites) {
      expect(suite.env.POCKET_FIXTURE_PORT).toBe(String(suite.port))
      expect(suite.serverEnv?.POCKET_FIXTURE_PORT).toBe(String(suite.port))
    }
  })
})

describe('a server that several suites start', () => {
  // The planner starts every suite's server at the same time, and a build
  // writes its file in place. With one fixed folder, a server can load the
  // half-written file of the other one, and its suite then runs for every
  // change.
  it('builds into a folder of its own', () => {
    const servers = FIXTURES.map((suite) => suite.server)
    const shared = new Set(servers.filter((s, i) => servers.indexOf(s) !== i))
    expect(shared).toContain('e2e/fixtures/pocket/server.mjs')
    for (const server of shared) {
      const source = readFileSync(path.join(__dirname, '../..', server), 'utf8')
      if (!source.includes('outdir:')) continue
      expect(source, server).toContain('mkdtemp(')
      expect(source, server).not.toMatch(/outdir: path\.join\((os\.)?tmpdir\(/)
    }
  })
})
