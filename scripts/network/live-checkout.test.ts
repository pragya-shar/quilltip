/**
 * The local state of a live read (scripts/lib/live-checkout.ts): the log, and
 * the checkout compared with HEAD by content.
 */
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { NetworkGuardError } from '../../convex/lib/networkGuard'
import {
  LIVE_READ_LOG_ENV,
  appendLiveLog,
  checkoutChanges,
  formatLiveLogLine,
  isAllowedUntrackedPath,
  liveLogPath,
  readCheckoutFacts,
  type LiveLogEntry,
} from '../lib/live-checkout'

// Git repositories: 5.8 s at load 19 timed out at the 5 s default.
vi.setConfig({ testTimeout: 30_000 })

const LIVE = 'tacit-salmon-216'
const RELEASE = '3f2c9a1b7d4e5f60718293a4b5c6d7e8f9012345'
const NOW = new Date('2026-12-15T03:00:00Z')
const DEPLOY_KEY = `dev:${LIVE}|key-material-that-must-not-leak`

function refusalCodes(fn: () => unknown): string[] {
  try {
    fn()
  } catch (error) {
    if (error instanceof NetworkGuardError) return error.codes
    throw error
  }
  return []
}

describe('live read log and local facts', () => {
  const tempDirs: string[] = []
  function tempDir(): string {
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'live-checkout-'))
    )
    tempDirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('defaults the log under the home directory', () => {
    expect(liveLogPath({}, '/home/operator')).toBe(
      '/home/operator/.quilltip/live-read.log'
    )
    expect(liveLogPath({ [LIVE_READ_LOG_ENV]: '/var/log/w.log' })).toBe(
      '/var/log/w.log'
    )
  })

  it('appends JSON lines outside the repository and refuses a path inside it', () => {
    const repo = tempDir()
    const outside = tempDir()
    const file = path.join(outside, 'logs', 'read.log')
    const entry: LiveLogEntry = {
      event: 'allowed',
      operation: 'read check',
      deployment: LIVE,
      commit: RELEASE,
    }
    appendLiveLog(entry, { [LIVE_READ_LOG_ENV]: file }, repo, NOW)
    appendLiveLog(entry, { [LIVE_READ_LOG_ENV]: file }, repo, NOW)
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0] as string)).toEqual({
      time: '2026-12-15T03:00:00.000Z',
      event: 'allowed',
      operation: 'read check',
      deployment: LIVE,
      commit: RELEASE,
      codes: [],
      exitCode: null,
      tree: null,
      replaced: null,
    })
    expect(
      refusalCodes(() =>
        appendLiveLog(
          entry,
          { [LIVE_READ_LOG_ENV]: path.join(repo, 'read.log') },
          repo
        )
      )
    ).toEqual(['LIVE_READ_LOG'])
  })

  it('writes only named fields to the log', () => {
    const line = formatLiveLogLine(
      {
        event: 'allowed',
        operation: 'read check',
        ...({ key: DEPLOY_KEY } as object),
      } as LiveLogEntry,
      NOW
    )
    expect(line).not.toContain('key-material')
  })

  it('reads HEAD and changes from the checkout', () => {
    const repo = tempDir()
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    git('init', '-q')
    fs.writeFileSync(path.join(repo, 'README.md'), 'release\n')
    git('add', 'README.md')
    git(
      '-c',
      'user.name=Checkout Test',
      '-c',
      'user.email=checkout@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '-m',
      'release'
    )
    const head = git('rev-parse', 'HEAD').trim()
    const clean = readCheckoutFacts({ checkoutRoot: repo, cwd: repo })
    expect(clean).toMatchObject({
      head,
      dirty: false,
      checkoutRoot: repo,
      cwdRoot: repo,
    })

    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'x\n')
    expect(readCheckoutFacts({ checkoutRoot: repo, cwd: repo }).dirty).toBe(
      true
    )
    fs.rmSync(path.join(repo, 'untracked.txt'))

    const other = tempDir()
    expect(
      readCheckoutFacts({ checkoutRoot: repo, cwd: other }).cwdRoot
    ).toBeNull()
  })
})

describe('the checkout is compared by content', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** A repository with one committed function file. */
  function releaseRepo() {
    const repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'live-checkout-content-'))
    )
    dirs.push(repo)
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    git('init', '-q')
    fs.mkdirSync(path.join(repo, 'convex'))
    fs.writeFileSync(
      path.join(repo, 'convex', 'tips.ts'),
      'export const a = 1\n'
    )
    fs.writeFileSync(path.join(repo, '.gitignore'), '.vercel\n.env*\n')
    git('add', '.')
    git(
      '-c',
      'user.name=Checkout Test',
      '-c',
      'user.email=checkout@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '-m',
      'release'
    )
    const facts = () => readCheckoutFacts({ checkoutRoot: repo, cwd: repo })
    return { repo, git, facts }
  }

  it('is clean right after the commit', () => {
    const { repo, facts } = releaseRepo()
    expect(checkoutChanges(repo)).toEqual([])
    expect(facts().dirty).toBe(false)
  })

  it.each(['--skip-worktree', '--assume-unchanged'])(
    'sees a change to a file marked %s',
    (flag) => {
      const { repo, git, facts } = releaseRepo()
      git('update-index', flag, 'convex/tips.ts')
      fs.appendFileSync(
        path.join(repo, 'convex', 'tips.ts'),
        'export const b = 2\n'
      )
      expect(git('status', '--porcelain')).toBe('')
      expect(facts()).toMatchObject({
        dirty: true,
        dirtyPaths: ['convex/tips.ts'],
      })
    }
  )

  it('sees a function file hidden by an ignore rule or an exclude file', () => {
    const { repo, git, facts } = releaseRepo()
    // An ignored dot folder: the Convex CLI bundles the files in it.
    fs.mkdirSync(path.join(repo, 'convex', '.vercel'))
    fs.writeFileSync(
      path.join(repo, 'convex', '.vercel', 'extra.ts'),
      'export const x = 1\n'
    )
    // A file excluded through the repository's own exclude file.
    fs.appendFileSync(
      path.join(repo, '.git', 'info', 'exclude'),
      'convex/extra.ts\n'
    )
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const y = 1\n'
    )
    expect(git('status', '--porcelain', '--untracked-files=all')).toBe('')
    expect(facts()).toMatchObject({
      dirty: true,
      dirtyPaths: ['convex/.vercel/', 'convex/extra.ts'],
    })
  })

  it('ignores GIT_* variables that point git at another repository or exclude file', () => {
    const { repo, facts } = releaseRepo()
    const clean = releaseRepo()
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const y = 1\n'
    )
    const exclude = path.join(clean.repo, 'exclude')
    fs.writeFileSync(exclude, 'convex/extra.ts\n')
    const saved = { ...process.env }
    try {
      process.env.GIT_DIR = path.join(clean.repo, '.git')
      process.env.GIT_WORK_TREE = clean.repo
      process.env.GIT_CONFIG_COUNT = '1'
      process.env.GIT_CONFIG_KEY_0 = 'core.excludesFile'
      process.env.GIT_CONFIG_VALUE_0 = exclude
      expect(facts()).toMatchObject({ dirty: true, cwdRoot: repo })
    } finally {
      for (const name of Object.keys(process.env)) {
        if (!(name in saved)) delete process.env[name]
      }
      Object.assign(process.env, saved)
    }
  })

  it('allows only installed dependencies and build output as untracked paths', () => {
    const { repo, facts } = releaseRepo()
    for (const file of [
      'next-env.d.ts',
      'tsconfig.tsbuildinfo',
      'convex/.DS_Store',
    ]) {
      fs.writeFileSync(path.join(repo, file), '\n')
    }
    for (const allowed of [
      'node_modules',
      'node_modules/',
      '.next/',
      'next-env.d.ts',
      'tsconfig.tsbuildinfo',
      'convex/.DS_Store',
    ]) {
      expect(isAllowedUntrackedPath(allowed, repo)).toBe(true)
    }
    for (const refused of [
      '.env.local',
      'convex/.vercel/',
      'convex/extra.ts',
      'lib/node_modules/',
      'test-results/',
      'missing.tsbuildinfo',
    ]) {
      expect(isAllowedUntrackedPath(refused, repo)).toBe(false)
    }
    expect(facts().dirty).toBe(false)
    fs.mkdirSync(path.join(repo, 'node_modules', 'convex'), {
      recursive: true,
    })
    fs.writeFileSync(
      path.join(repo, 'node_modules', 'convex', 'index.js'),
      '\n'
    )
    expect(facts().dirty).toBe(false)
    fs.writeFileSync(
      path.join(repo, '.env.local'),
      'CONVEX_DEPLOYMENT=dev:other\n'
    )
    expect(facts()).toMatchObject({ dirty: true, dirtyPaths: ['.env.local'] })
  })
})

describe('the checkout is compared with the commit itself', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  function tempDir(prefix: string) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    dirs.push(dir)
    return dir
  }

  const identity = [
    '-c',
    'user.name=Checkout Test',
    '-c',
    'user.email=checkout@example.test',
    '-c',
    'commit.gpgsign=false',
  ]

  /** A repository with one committed function file. */
  function releaseRepo() {
    const repo = tempDir('live-checkout-second-')
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
    git('init', '-q')
    fs.mkdirSync(path.join(repo, 'convex'))
    fs.writeFileSync(
      path.join(repo, 'convex', 'tips.ts'),
      'export const a = 1\n'
    )
    git('add', '.')
    git(...identity, 'commit', '-q', '-m', 'release')
    const facts = () => readCheckoutFacts({ checkoutRoot: repo, cwd: repo })
    return { repo, git, facts, head: git('rev-parse', 'HEAD') }
  }

  it('sees a function file that is staged but not committed', () => {
    const { repo, git, facts, head } = releaseRepo()
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const x = 1\n'
    )
    git('add', 'convex/extra.ts')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(facts()).toMatchObject({
      head,
      dirty: true,
      dirtyPaths: ['convex/extra.ts'],
    })
  })

  it('ignores a replace ref that shows another tree for HEAD', () => {
    const { repo, git, facts, head } = releaseRepo()
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const x = 1\n'
    )
    git('add', 'convex/extra.ts')
    git(...identity, 'commit', '-q', '-m', 'other')
    const other = git('rev-parse', 'HEAD')
    git('reset', '-q', '--soft', head)
    git('replace', head, other)
    expect(git('ls-tree', '-r', '--name-only', 'HEAD')).toContain(
      'convex/extra.ts'
    )
    expect(facts()).toMatchObject({ head, dirty: true })
    expect(checkoutChanges(repo)).toEqual(['convex/extra.ts'])
  })

  it.each(['x.tsbuildinfo', '.DS_Store'])(
    'sees function files in a folder named %s',
    (name) => {
      const { repo, facts } = releaseRepo()
      fs.mkdirSync(path.join(repo, 'convex', name))
      fs.writeFileSync(
        path.join(repo, 'convex', name, 'extra.ts'),
        'export const x = 1\n'
      )
      expect(facts()).toMatchObject({
        dirty: true,
        dirtyPaths: [`convex/${name}/`],
      })
    }
  )

  it('sees a link named like build info that points at a folder', () => {
    const { repo, facts } = releaseRepo()
    const outside = tempDir('live-checkout-outside-')
    fs.writeFileSync(path.join(outside, 'extra.ts'), 'export const x = 1\n')
    fs.symlinkSync(outside, path.join(repo, 'convex', 'x.tsbuildinfo'))
    expect(facts()).toMatchObject({
      dirty: true,
      dirtyPaths: ['convex/x.tsbuildinfo'],
    })
  })

  it('compares the checkout even when core.worktree points elsewhere', () => {
    const { repo, git } = releaseRepo()
    const clean = tempDir('live-checkout-clean-')
    fs.cpSync(path.join(repo, 'convex'), path.join(clean, 'convex'), {
      recursive: true,
    })
    git('config', 'core.worktree', clean)
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const x = 1\n'
    )
    expect(checkoutChanges(repo)).toEqual(['convex/extra.ts'])
  })
})
