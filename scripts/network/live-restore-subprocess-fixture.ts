import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { LIVE_CONVEX_DEPLOYMENTS } from '../../convex/lib/networkGuard'
import { inspectRestoreFields } from '../lib/live-restore-fields'
import { runOperatorExecutable } from '../lib/live-operator-output'
import {
  LIVE_WINDOW_APPROVAL_ENV,
  LIVE_WINDOW_RESTORE_ENV,
  parseLiveWindowApproval,
  readLiveWindowFacts,
  sha256File,
  stageRestoreCopy,
} from '../lib/live-window'
import { runLiveWindowCli, type LiveWindowDeps } from '../live-window'

const [mode, dir] = process.argv.slice(2) as [string, string]
const live = LIVE_CONVEX_DEPLOYMENTS[0]!
const provenance = mode === 'provenance'
const commit = provenance ? process.env.FIXTURE_RELEASE_HEAD! : 'a'.repeat(40)
const file = path.join(dir, 'fixture.zip')
const now = new Date('2026-12-15T03:00:00Z')
const approval = live + '@' + commit + '@2026-12-15T02:00Z+3h'
assert('approval' in parseLiveWindowApproval(approval))
const binding =
  live +
  '@sha256:' +
  sha256File(file) +
  (provenance ? '@legacy:users.name=1' : '')
const mark = (name: string) => fs.writeFileSync(path.join(dir, name), '')
const env = {
  QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  CONVEX_DEPLOY_KEY: 'dev:' + live + '|fixture-only',
  [LIVE_WINDOW_APPROVAL_ENV]: approval,
  [LIVE_WINDOW_RESTORE_ENV]: provenance
    ? process.env[LIVE_WINDOW_RESTORE_ENV]
    : binding,
}

if (provenance) {
  assert.equal(env[LIVE_WINDOW_RESTORE_ENV], binding)
  mark('binding-loaded')
}

const deps: LiveWindowDeps = {
  facts: () => {
    if (provenance) {
      const facts = readLiveWindowFacts(env, {
        checkoutRoot: process.cwd(),
        cwd: process.cwd(),
        now,
      })
      fs.writeFileSync(
        path.join(dir, 'facts'),
        JSON.stringify({
          headMatches: facts.head === commit,
          sameCheckout: facts.checkoutRoot === facts.cwdRoot,
          dirty: facts.dirty,
          dirtyPaths: facts.dirtyPaths?.length ?? 0,
          envFileHits: facts.envFileHits.length,
          committedHits: facts.committedHits.length,
        })
      )
      return facts
    }
    return {
      now,
      head: commit,
      dirty: false,
      checkoutRoot: '/fixture/checkout',
      cwdRoot: '/fixture/checkout',
      envFileHits: [],
      committedHits: [],
    }
  },
  now: () => now,
  build: () => {
    mark('built')
    return { tree: 'b'.repeat(40) }
  },
  close: () => mark('closed'),
  log: (entry) =>
    fs.appendFileSync(
      path.join(dir, 'run.jsonl'),
      JSON.stringify(entry) + '\n'
    ),
  lock: () => ({
    holder: {
      tool: 'live-window',
      operation: 'import',
      deployment: live,
      pid: process.pid,
      host: 'fixture',
      user: 'fixture',
      startedAt: now.toISOString(),
      nonce: 'fixture',
    },
    replaced: null,
    release: () => mark('unlocked'),
  }),
  sha256: sha256File,
  stage: (source) => {
    const stage = stageRestoreCopy(source)
    fs.writeFileSync(path.join(dir, 'staged-path'), stage.path)
    return stage
  },
  scanRestore: async (snapshot, signal) => {
    if (mode === 'signal') {
      // With no writer, the scanner waits on this pipe until it is killed.
      fs.rmSync(snapshot)
      execFileSync('/usr/bin/mkfifo', [snapshot])
    }
    mark('scanning')
    const result = await inspectRestoreFields(snapshot, signal)
    mark('scanned')
    if (mode === 'closed-stdout') fs.closeSync(1)
    return result
  },
  spawn: (_args, _signal, beforeSpawn) => {
    beforeSpawn?.()
    mark('spawned')
    return { status: 0, stdout: '', stderr: '' }
  },
}

process.exitCode = await runOperatorExecutable((signal) =>
  runLiveWindowCli(['run', 'import', file], env, deps, signal)
)
