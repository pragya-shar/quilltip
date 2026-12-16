import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { LIVE_CONVEX_DEPLOYMENTS } from '../../convex/lib/networkGuard'
import { LIVE_WINDOW_RESTORE_ENV, sha256File } from '../lib/live-window'
import { identityMembers, writeRestoreFixture } from './live-restore-fixtures'

const script = fileURLToPath(
  new URL('./live-restore-subprocess-fixture.ts', import.meta.url)
)
const dirs: string[] = []
// These children end by themselves, or by the signal under test. The budgets
// only stop a hang: a busy machine can take many seconds to start a child.
const childBudgetMs = 60_000
vi.setConfig({ testTimeout: 90_000 })
const fixtureEnv: NodeJS.ProcessEnv = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  NODE_ENV: 'test',
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function fixture(layout: Parameters<typeof writeRestoreFixture>[1]) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'restore-child-'))
  )
  dirs.push(dir)
  const file = path.join(dir, 'fixture.zip')
  writeRestoreFixture(file, layout)
  return { dir, file }
}

function checkout(dir: string) {
  const repo = path.join(dir, 'checkout')
  fs.mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', repo, ...args], {
      encoding: 'utf8',
      env: {
        ...fixtureEnv,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Fixture Author',
        GIT_COMMITTER_NAME: 'Fixture Author',
        GIT_AUTHOR_EMAIL: 'fixture' + '@example.test',
        GIT_COMMITTER_EMAIL: 'fixture' + '@example.test',
      },
    })
  git('init', '-q')
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env*\n')
  git('add', '--', '.gitignore')
  return { repo, git }
}

it.each([
  'tracked dotenv',
  'untracked dotenv',
  'tracked exact value',
  'tracked assignment',
  'custom dotenv',
  'shell',
] as const)('checks restore approval from %s on a clean checkout', (source) => {
  const { dir, file } = fixture({
    members: [
      [
        'users/documents.jsonl',
        JSON.stringify({
          _id: 'fixture-user',
          _creationTime: 1,
          createdAt: 1,
          updatedAt: 1,
          username: 'FixtureReader',
          name: 'x'.repeat(51),
        }) + '\n',
      ],
      identityMembers[1],
    ],
  })
  const { repo, git } = checkout(dir)
  const value =
    LIVE_CONVEX_DEPLOYMENTS[0]! +
    '@sha256:' +
    sha256File(file) +
    '@legacy:users.name=1'
  const assignment = LIVE_WINDOW_RESTORE_ENV + '=' + value + '\n'
  const extra: string[] = []
  const env: NodeJS.ProcessEnv = { ...fixtureEnv }
  if (source === 'shell') {
    env[LIVE_WINDOW_RESTORE_ENV] = value
  } else if (source === 'custom dotenv') {
    const custom = path.join(dir, 'runtime-settings')
    fs.writeFileSync(custom, assignment)
    extra.push('--env-file', custom)
  } else if (
    source === 'tracked exact value' ||
    source === 'tracked assignment'
  ) {
    const text =
      source === 'tracked exact value'
        ? 'reviewed ' + value
        : LIVE_WINDOW_RESTORE_ENV +
          '=' +
          LIVE_CONVEX_DEPLOYMENTS[0]! +
          '@sha256:' +
          'a'.repeat(64)
    fs.writeFileSync(path.join(repo, 'notes.txt'), text + '\n')
    git('add', '--', 'notes.txt')
    env[LIVE_WINDOW_RESTORE_ENV] = value
  } else {
    fs.writeFileSync(path.join(repo, '.env'), assignment)
    if (source === 'tracked dotenv') git('add', '-f', '--', '.env')
  }
  git('commit', '-qm', 'fixture')
  expect(git('status', '--porcelain')).toBe('')
  env.FIXTURE_RELEASE_HEAD = git('rev-parse', 'HEAD').trim()
  const result = spawnSync('bun', [...extra, script, 'provenance', dir], {
    cwd: repo,
    env,
    encoding: 'utf8',
    timeout: childBudgetMs,
  })
  expect(fs.existsSync(path.join(dir, 'binding-loaded'))).toBe(true)
  const fromShell = source === 'shell'
  expect(result.status).toBe(fromShell ? 0 : 1)
  if (!fromShell) {
    const facts = fs.readFileSync(path.join(dir, 'facts'), 'utf8')
    expect(result.stderr, facts).toContain('LIVE_WINDOW_IN_FILE')
  }
  expect((result.stdout + result.stderr).includes(value)).toBe(false)
  expect((result.stdout + result.stderr).includes(repo)).toBe(false)
  expect(fs.existsSync(path.join(dir, 'built'))).toBe(fromShell)
  expect(fs.existsSync(path.join(dir, 'spawned'))).toBe(fromShell)
})

/** The wrapper's scanner, once that child runs the scan script. */
function scannerOf(pid: number) {
  try {
    const pids = execFileSync(
      '/usr/bin/pgrep',
      ['-P', String(pid), '-f', 'live-restore-scan'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
      .trim()
      .split('\n')
      .map(Number)
    return pids.length === 1 ? pids[0] : undefined
  } catch {
    return undefined
  }
}

function assertStageRemoved(dir: string) {
  const stage = fs.readFileSync(path.join(dir, 'staged-path'), 'utf8')
  expect(fs.existsSync(path.dirname(stage))).toBe(false)
  expect(fs.existsSync(path.join(dir, 'spawned'))).toBe(false)
  expect(fs.existsSync(path.join(dir, 'unlocked'))).toBe(true)
  return stage
}

it.each([
  ['SIGINT', 130],
  ['SIGTERM', 143],
] as const)('reaps the active Python scan on %s', async (signal, exit) => {
  const { dir } = fixture({ members: identityMembers })
  const wrapper = spawn('bun', [script, 'signal', dir], {
    cwd: dir,
    env: fixtureEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let terminal = ''
  wrapper.stdout.on('data', (chunk) => {
    terminal += chunk
  })
  wrapper.stderr.on('data', (chunk) => {
    terminal += chunk
  })
  const closed = new Promise<number | null>((resolve, reject) => {
    wrapper.once('error', reject)
    wrapper.once('close', resolve)
  })
  let scanner: number | undefined
  try {
    const deadline = Date.now() + childBudgetMs
    while (wrapper.exitCode === null && Date.now() < deadline) {
      if (fs.existsSync(path.join(dir, 'scanning')) && wrapper.pid) {
        scanner = scannerOf(wrapper.pid)
        if (scanner) break
      }
      await delay(10)
    }
    expect(scanner).toBeGreaterThan(0)
    if (!scanner) throw new Error('The scanner did not start.')
    process.kill(scanner, 'SIGSTOP')
    expect(fs.existsSync(path.join(dir, 'scanned'))).toBe(false)
    expect(wrapper.kill(signal)).toBe(true)
    expect(
      await Promise.race([
        closed,
        delay(20_000, 'still running', { ref: false }),
      ])
    ).toBe(exit)
    expect(() => process.kill(scanner!, 0)).toThrow(
      expect.objectContaining({ code: 'ESRCH' })
    )
    const stage = assertStageRemoved(dir)
    expect(terminal).toContain('OPERATOR_INTERRUPTED')
    expect(terminal.includes(stage)).toBe(false)
    expect(terminal).not.toMatch(/Traceback| at .+\.ts:/)
  } finally {
    if (scanner) {
      try {
        process.kill(scanner, 'SIGKILL')
      } catch {
        /* Already reaped. */
      }
    }
    if (wrapper.exitCode === null && wrapper.signalCode === null)
      wrapper.kill('SIGKILL')
    await closed
  }
})

it('refuses closed stdout at the restore summary without running import', () => {
  const { dir } = fixture({ members: identityMembers })
  const result = spawnSync('bun', [script, 'closed-stdout', dir], {
    cwd: dir,
    env: fixtureEnv,
    encoding: 'utf8',
    timeout: childBudgetMs,
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('OPERATOR_OUTPUT_FAILED')
  expect(fs.existsSync(path.join(dir, 'scanned'))).toBe(true)
  const stage = assertStageRemoved(dir)
  const log = fs.readFileSync(path.join(dir, 'run.jsonl'), 'utf8')
  expect((result.stderr + log).includes(stage)).toBe(false)
  expect(result.stderr).not.toMatch(/Traceback| at .+\.ts:/)
  expect(log).not.toContain('restoreFields')
})

it('routes the documented live push, snapshots and replace-all import through the wrapper', () => {
  const runbook = fs.readFileSync(
    new URL('../../docs/operations/payments-v2-cutover.md', import.meta.url),
    'utf8'
  )
  const deployment = fs.readFileSync(
    new URL('../../docs/DEPLOYMENT.md', import.meta.url),
    'utf8'
  )
  expect(runbook + deployment).not.toMatch(
    /\b(?:bunx|npx|bun x) convex (?:import|export|deploy)(?:\s|\x60)/
  )
  const restore = runbook
    .split('#### Step 5. Import')[1]
    ?.split('#### Step 6.')[0]
  expect(restore).toContain('export QUILLTIP_LIVE_WINDOW_RESTORE=')
  expect(restore).toContain('bun scripts/live-window.ts run import')
  expect(runbook).toContain('bun scripts/live-window.ts run deploy-dry-run')
  expect(runbook).toContain('bun scripts/live-window.ts run deploy`')
  expect(runbook).toContain('bun scripts/live-window.ts run export')
  expect(runbook).toContain(
    'bun scripts/live-read.ts run userFieldLimits:countUserFieldsOverLimit'
  )
  expect(runbook).toContain(
    'bun scripts/live-read.ts run userFieldLimits:countUserCopiesOverLimit'
  )
})
