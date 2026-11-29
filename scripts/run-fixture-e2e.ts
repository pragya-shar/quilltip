/**
 * Run the Playwright suites that need no secrets and no backend: the NFT,
 * recovery, avatar, payment states, wallet, article tips, v2 tips, v2 article
 * NFT and tab session-key fixture pages (`scripts/fixture-suites.ts`). Each
 * fixture server bundles production components with stubbed wallet and Convex
 * collaborators.
 *
 *   bun run test:e2e:fixtures
 *   bun run test:e2e:fixtures --suite payments
 *   bun run test:e2e:fixtures --suite nft,recovery,avatar
 *   bun run test:e2e:fixtures --build-only
 *
 * `--suite` runs only the named suites and starts only their servers. CI runs
 * the suites as parallel shards (`.github/workflows/ci.yml`).
 *
 * `--build-only` loads each selected server in a fresh process and exits
 * after its build and bind complete; no browser runs. A server bundles product code with its own
 * stand-ins, so a stand-in that lacks an export the bundled code imports
 * fails here, as it fails a CI shard, in about a minute for every suite.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { selectFixtures, type Fixture } from './fixture-suites'

const READY_TIMEOUT_MS = 120_000

async function waitForPort(port: number, server: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Fixture server on port ${port} exited early`)
    }
    try {
      await fetch(`http://127.0.0.1:${port}/`)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  throw new Error(`Fixture server on port ${port} did not start`)
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<number>((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit', env })
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

/** True when something already answers on the port. */
async function portAnswers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`)
    return true
  } catch {
    return false
  }
}

/** Each entry builds its bundle and binds its port before its import resolves. */
function buildOnly(selected: readonly Fixture[]): number {
  const failed: string[] = []
  for (const fixture of selected) {
    // Waiting for an HTTP response could mistake another checkout's server
    // for this one. Only the process loading this entry can report success.
    const entry = pathToFileURL(resolve(fixture.server)).href
    const result = spawnSync(
      process.execPath,
      ['--eval', 'await import(process.argv[1]); process.exit(0)', entry],
      { stdio: 'inherit', timeout: READY_TIMEOUT_MS }
    )
    if (result.status === 0) {
      console.log(`FIXTURE-BUILD-OK ${fixture.name}`)
    } else {
      console.error(
        `FIXTURE-BUILD-FAILED ${fixture.name}: ${result.error?.message ?? result.signal ?? result.status}`
      )
      failed.push(fixture.name)
    }
  }
  console.log(
    `FIXTURE-BUILDS ${selected.length - failed.length} of ${selected.length} built${failed.length ? `; failed: ${failed.join(', ')}` : ''}`
  )
  return failed.length ? 1 : 0
}

async function main(): Promise<number> {
  const selected = selectFixtures(process.argv.slice(2))
  if (process.argv.includes('--build-only')) return buildOnly(selected)
  // A server already on a suite's port would answer in place of ours, so the
  // suite would test that server's code. Refuse instead.
  const taken: number[] = []
  for (const fixture of selected) {
    if (await portAnswers(fixture.port)) taken.push(fixture.port)
  }
  if (taken.length > 0) {
    throw new Error(
      `Port ${taken.join(', ')} is already in use. Stop that server first.`
    )
  }
  const servers = selected.map((fixture) =>
    spawn(process.execPath, [fixture.server], { stdio: 'inherit' })
  )
  try {
    await Promise.all(
      selected.map((fixture, index) =>
        waitForPort(fixture.port, servers[index]!)
      )
    )
    let failed = 0
    for (const fixture of selected) {
      const args =
        'config' in fixture
          ? ['x', 'playwright', 'test', '--config', fixture.config]
          : ['x', 'playwright', 'test', fixture.spec]
      const code = await run(process.execPath, args, {
        ...process.env,
        ...fixture.env,
        QUILLTIP_E2E_FIXTURES: '1',
      })
      if (code !== 0) failed = code
    }
    return failed
  } finally {
    for (const server of servers) server.kill()
  }
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
)
