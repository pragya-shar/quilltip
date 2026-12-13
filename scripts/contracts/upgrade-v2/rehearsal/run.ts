/**
 * Runs the rehearsal of the collectible upgrade on a local network of its own.
 *
 *   bun scripts/contracts/upgrade-v2/rehearsal/run.ts --wasm-dir <dir> \
 *     [--name <container>] [--port <port>] [--out <dir>]
 *
 * --wasm-dir  directory with quilltip_core.wasm and quilltip_article_nft.wasm
 * --out       directory for nft-upgrade.json (default contracts/target/integration)
 *
 * The network is Quickstart in local mode with the limits of testnet, except
 * that a new persistent entry lives 120 ledgers and archived entries are
 * evicted early: role entries archive, and leave the live state, while the
 * suite waits.
 *
 * It always starts its own container and removes that one by its id. It refuses
 * a port where something already answers, so it never runs on a network that
 * another run started. `scripts/integration/run.ts` does not start this.
 */
import { execFileSync, spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { connect } from 'net'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

const repoRoot = resolve(__dirname, '../../../..')
const LIMITS =
  '/opt/stellar-default/local/core/etc/config-settings/p30/testnet.json'

/** The pinned image of the local-network suite. */
function quickstartImage(): string {
  const found = /'(docker\.io\/stellar\/quickstart@sha256:[0-9a-f]{64})'/.exec(
    readFileSync(join(repoRoot, 'scripts/integration/run.ts'), 'utf8')
  )
  if (!found) throw new Error('run.ts names no pinned Quickstart image')
  return found[1]!
}

const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim()

function portInUse(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host: 'localhost' })
    socket.once('connect', () => {
      socket.destroy()
      done(true)
    })
    socket.once('error', () => done(false))
  })
}

/** Testnet's limits with a short life for new entries. */
function shortLimits(json: string): string {
  const limits = JSON.parse(json) as {
    updated_entry: { state_archival?: Record<string, unknown> }[]
  }
  const archival = limits.updated_entry.find(
    (entry) => entry.state_archival
  )?.state_archival
  if (!archival) throw new Error('the limits file has no archival settings')
  archival.min_persistent_ttl = 120
  archival.starting_eviction_scan_level = 1
  return JSON.stringify(limits)
}

async function waitHealthy(url: string, seconds: number) {
  for (let i = 0; i < seconds; i++) {
    const healthy = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
    })
      .then((reply) => reply.json())
      .then((body) => body?.result?.status === 'healthy')
      .catch(() => false)
    if (healthy) return
    await new Promise((r) => setTimeout(r, 1_000))
  }
  throw new Error(`the network at ${url} is not healthy after ${seconds}s`)
}

async function main(argv: string[]): Promise<number> {
  const option = (name: string, otherwise?: string) => {
    const index = argv.indexOf(`--${name}`)
    const value = index === -1 ? otherwise : argv[index + 1]
    if (!value) throw new Error(`--${name} needs a value`)
    return value
  }
  const wasmDir = resolve(option('wasm-dir', process.env.QUILLTIP_WASM_DIR))
  const name = option('name', 'quilltip-local-network-nft-upgrade')
  const port = Number(option('port', '8012'))
  const out = resolve(
    option('out', join(repoRoot, 'contracts/target/integration'))
  )
  mkdirSync(out, { recursive: true })
  if (await portInUse(port))
    throw new Error(`Port ${port} is in use. This run starts its own network.`)

  const files = mkdtempSync(join(tmpdir(), 'nft-upgrade-'))
  let container: string | undefined
  try {
    container = docker(
      'create',
      '--name',
      name,
      '-p',
      `127.0.0.1:${port}:8000`,
      quickstartImage(),
      '--local',
      '--limits',
      'testnet',
      '--enable',
      'core,rpc'
    )
    const limits = join(files, 'testnet.json')
    docker('cp', `${container}:${LIMITS}`, limits)
    writeFileSync(limits, shortLimits(readFileSync(limits, 'utf8')))
    docker('cp', limits, `${container}:${LIMITS}`)
    docker('start', container)
    console.log(`started ${name} (${container.slice(0, 12)}) on port ${port}`)

    const rpcUrl = `http://localhost:${port}/rpc`
    await waitHealthy(rpcUrl, 300)
    const run = spawnSync(
      'bun',
      [
        'x',
        'vitest',
        'run',
        '--config',
        'scripts/contracts/upgrade-v2/rehearsal/rehearsal.config.mts',
      ],
      {
        stdio: 'inherit',
        cwd: repoRoot,
        env: {
          ...process.env,
          STELLAR_RPC_URL: rpcUrl,
          QUILLTIP_WASM_DIR: wasmDir,
          QUILLTIP_INTEGRATION_OUT: out,
        },
      }
    )
    return run.status ?? 1
  } finally {
    if (container) docker('rm', '-f', container)
    rmSync(files, { recursive: true, force: true })
  }
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
