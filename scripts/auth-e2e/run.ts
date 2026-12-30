/**
 * Runs the sign-in suite (e2e/auth-return.spec.ts, issue #575) with real
 * Convex Auth on a local, anonymous Convex backend:
 *
 *   bun run test:e2e:auth [--skip-build] [<playwright args>]
 *
 * AUTH_E2E_PORT sets the app's port and AUTH_E2E_CONVEX_PORT the local
 * backend's (its site port is the next one); both are free ports otherwise.
 *
 * 1. Checks the pinned local backend binary against its recorded SHA-256
 *    (downloading it once if needed), starts `convex dev` for the anonymous
 *    local deployment `anonymous-agent` on that version, and waits until the
 *    functions are pushed.
 * 2. Gives that backend a new Convex Auth signing key and SITE_URL.
 * 3. Builds the app against it (unless --skip-build) and serves it on
 *    AUTH_E2E_PORT, or a free port, through the perf checks' start-up helper
 *    (scripts/perf/production-app.ts).
 * 4. Runs the suite in WebKit and Chromium at phone viewports.
 *
 * AUTH_E2E_BACKEND_LOG, when set, names a file that gets everything the
 * backend prints, the suite's time included (its function logs and errors).
 * The job log shows the backend's lines only until the suite starts; CI
 * uploads the file only through the scrub step (scrub-failure-notes.ts).
 *
 * Only local backends are used. The run refuses when .env.local selects any
 * other deployment, because `convex dev` would rewrite that file. The backend
 * and the app stop with this process, also on SIGINT or SIGTERM, and the
 * suite with them; a signal that comes during the build takes effect when
 * the build ends.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { createHash, randomBytes } from 'crypto'
import { homedir, tmpdir } from 'os'
import { join, resolve } from 'path'

import { Keypair } from '@stellar/stellar-sdk'
import { ConvexHttpClient } from 'convex/browser'

import { api } from '../../convex/_generated/api'
import { assertScriptConvexDeployAllowed } from '../lib/network-guard'
import {
  launchProductionApp,
  stopWithThisProcess,
  type ProductionApp,
  type StartOptions,
} from '../perf/production-app'
import type { SuiteSecrets } from './scrub-failure-notes'

const repoRoot = resolve(__dirname, '../..')
const DEPLOYMENT = 'anonymous:anonymous-agent'
const READY_TIMEOUT_MS = 240_000

/**
 * The Convex local backend release this run uses, and the SHA-256 of its
 * release zip and of the binary inside, per platform. `convex dev` would
 * otherwise fetch the newest release with no checksum. To move the pin,
 * download each zip from the release, record both hashes and change them
 * together.
 */
const LOCAL_BACKEND_VERSION = 'precompiled-2026-11-21-cf39368'
const LOCAL_BACKEND_RELEASES =
  'https://github.com/convex/convex-backend/releases/download'
const LOCAL_BACKEND_SHA256: Record<string, { zip: string; binary: string }> = {
  'aarch64-apple-darwin': {
    zip: '32530173dcd215b16e296a09f07e17e71f41f3b261136c8469fcb76af6445119',
    binary: 'c20e92b96ec806211410938c58d9321251d784984eb2a9c62e527a322b955d92',
  },
  'x86_64-apple-darwin': {
    zip: '7e6342aa9fba2d633fbc1f08c282d7b2adaf6dade20683b76292adba65b0c7b5',
    binary: 'c29b57d9d8b2c15f474c35af77bb0c5ba7da306ac9249b7d74fcb53b0f63a03d',
  },
  'x86_64-unknown-linux-gnu': {
    zip: 'a7bf39daa91535b93a4c59943bcf5c963c3852b021f02be132145500904b5f1d',
    binary: '3ed17a59853cf744f50c3b962c5fa15ed0813b6c354c9ba82ba2f7d55fa1cd5f',
  },
}

function fail(message: string): never {
  throw new Error(`auth e2e: ${message}`)
}

function readEnvLocal(): Record<string, string> {
  const file = resolve(repoRoot, '.env.local')
  if (!existsSync(file)) return {}
  const out: Record<string, string> = {}
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match) out[match[1]!] = match[2]!.replace(/^"|"$/g, '')
  }
  return out
}

/**
 * A temporary folder for the backend, removed when this process ends. The
 * backend keeps the functions and the code that runs them in a folder of
 * about 34 MB there, and a backend that is stopped leaves it behind. The
 * name is short: a socket lies in that folder, and macOS takes no socket
 * path over 103 characters.
 */
export function backendTemporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'qt-'))
  process.once('exit', () =>
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  )
  return folder
}

function runOrFail(args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  if (result.status !== 0) fail(`${args.slice(0, 4).join(' ')} failed`)
}

/**
 * Starts a long-running process and resolves when `ready` matches its output.
 * It stops with this process.
 */
export function startUntil(
  args: string[],
  env: NodeJS.ProcessEnv,
  ready: RegExp,
  label: string,
  // Where its output goes: the job log, with its label, unless the caller
  // says otherwise.
  write: (text: string) => void = (text) =>
    process.stdout.write(`[${label}] ${text}`)
): Promise<ChildProcess> {
  return new Promise((done, reject) => {
    // The end of the output, kept so a caller can tell why a start failed.
    let tail = ''
    // Its own process group, so stopping it also stops `convex dev`'s local
    // backend and the Next.js server it starts.
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env,
      detached: true,
    })
    stopWithThisProcess(child)
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`${label} did not start`))
    }, READY_TIMEOUT_MS)
    const onData = (chunk: Buffer) => {
      const text = chunk.toString()
      write(text)
      tail = (tail + text).slice(-OUTPUT_TAIL_CHARS)
      if (ready.test(text)) {
        clearTimeout(timer)
        done(child)
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new StartExitError(`${label} exited with ${code}`, child, tail))
    })
  })
}

const OUTPUT_TAIL_CHARS = 8_000

/** A start whose process exited before it was ready, with its last output. */
export class StartExitError extends Error {
  readonly child: ChildProcess
  readonly output: string
  constructor(message: string, child: ChildProcess, output: string) {
    super(message)
    this.child = child
    this.output = output
  }
}

/**
 * `convex dev` fetches the local dashboard from the backend's GitHub release
 * on each run with an anonymous deployment, with no retry and no option to
 * skip it (CLI 1.48 to 1.51). Any answer but 200 stops it with this line,
 * although the file exists. It is the only failure the start retries.
 */
export const DASHBOARD_DOWNLOAD_FAILED =
  /File not found at https:\/\/github\.com\/convex\/convex-backend\/releases\/download\/[^/\s]+\/dashboard\.zip/

export const DASHBOARD_START_TRIES = 3

/**
 * Starts the backend and tries again, up to DASHBOARD_START_TRIES times in
 * all, only when it exited after the dashboard download failed. Any other
 * failure (another exit, a start that does not get ready) stops at once
 * with its own error. Before a new try, the failed try is stopped with
 * `child.kill()`, which stopWithThisProcess makes a kill of its process group
 * that also removes its exit listeners. A start after a retry and a run out
 * of tries each log a line, so retries can be counted in the job logs.
 */
export async function startBackendWithRetry(
  start: () => Promise<ChildProcess>,
  options: {
    tries?: number
    pauseMs?: number
    log?: (line: string) => void
    stopTry?: (child: ChildProcess) => void
  } = {}
): Promise<ChildProcess> {
  const tries = options.tries ?? DASHBOARD_START_TRIES
  const pauseMs = options.pauseMs ?? 5_000
  const log = options.log ?? ((line: string) => console.log(line))
  const stopTry =
    options.stopTry ??
    ((child: ChildProcess) => {
      child.kill()
    })
  for (let attempt = 1; ; attempt++) {
    try {
      const child = await start()
      if (attempt > 1) {
        log(`auth e2e: the backend started on try ${attempt} of ${tries}`)
      }
      return child
    } catch (error) {
      const dashboardFailed =
        error instanceof StartExitError &&
        DASHBOARD_DOWNLOAD_FAILED.test(error.output)
      if (!dashboardFailed) throw error
      if (attempt >= tries) {
        log(
          `auth e2e: the Convex dashboard download failed on all ${tries} tries; the backend did not start`
        )
        throw error
      }
      log(
        `auth e2e: the Convex dashboard download failed (try ${attempt} of ${tries}); starting the backend again in ${(pauseMs * attempt) / 1000} s`
      )
      stopTry(error.child)
      await new Promise((wait) => setTimeout(wait, pauseMs * attempt))
    }
  }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * Puts the pinned backend binary where `convex dev` looks for it
 * (~/.cache/convex/binaries/<version>/), checked against the recorded
 * SHA-256. A cached binary with another hash is refused, not replaced.
 */
export async function ensurePinnedLocalBackend(): Promise<void> {
  const target =
    process.platform === 'darwin' && process.arch === 'arm64'
      ? 'aarch64-apple-darwin'
      : process.platform === 'darwin' && process.arch === 'x64'
        ? 'x86_64-apple-darwin'
        : process.platform === 'linux' && process.arch === 'x64'
          ? 'x86_64-unknown-linux-gnu'
          : null
  const expected = target ? LOCAL_BACKEND_SHA256[target] : undefined
  if (!target || !expected) {
    fail(
      `no recorded local backend checksum for ${process.platform} ${process.arch}`
    )
  }
  const dir = join(
    homedir(),
    '.cache',
    'convex',
    'binaries',
    LOCAL_BACKEND_VERSION
  )
  const binary = join(dir, 'convex-local-backend')
  if (existsSync(binary)) {
    if (sha256(binary) !== expected.binary) {
      fail(
        `${binary} does not match the recorded SHA-256; remove it to fetch it again`
      )
    }
    return
  }
  const url = `${LOCAL_BACKEND_RELEASES}/${LOCAL_BACKEND_VERSION}/convex-local-backend-${target}.zip`
  const response = await fetch(url)
  if (!response.ok) {
    fail(`downloading the local backend: HTTP ${response.status}`)
  }
  const work = mkdtempSync(join(tmpdir(), 'convex-local-backend-'))
  try {
    const zip = join(work, 'backend.zip')
    writeFileSync(zip, Buffer.from(await response.arrayBuffer()))
    if (sha256(zip) !== expected.zip) {
      fail(
        'the downloaded local backend zip does not match the recorded SHA-256'
      )
    }
    const unzip = spawnSync('unzip', ['-q', zip, '-d', join(work, 'out')], {
      stdio: 'inherit',
    })
    if (unzip.status !== 0) fail('unzipping the local backend failed')
    const extracted = join(work, 'out', 'convex-local-backend')
    if (sha256(extracted) !== expected.binary) {
      fail('the local backend binary does not match the recorded SHA-256')
    }
    mkdirSync(dir, { recursive: true })
    chmodSync(extracted, 0o755)
    renameSync(extracted, binary)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/**
 * Serves the build with `next start` bound to 127.0.0.1, through the perf
 * checks' helper: on AUTH_E2E_PORT, or on a port the app picks and reports.
 * It stops when that named port already answers or is taken, or when the
 * server serves another build than .next/BUILD_ID, and the server stops
 * with this process.
 */
export function startApp(
  env: Record<string, string>,
  testOptions: Pick<StartOptions, 'command' | 'buildDir' | 'port'> = {}
): Promise<ProductionApp> {
  return launchProductionApp({
    portVar: 'AUTH_E2E_PORT',
    env,
    buildDir: resolve(repoRoot, '.next'),
    ...testOptions,
  })
}

/** A new RS256 key for Convex Auth, as scripts/generateKeys.mjs writes it. */
async function signingKey(): Promise<{ privateKey: string; jwks: string }> {
  const keys = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  )
  const pkcs8 = Buffer.from(
    await crypto.subtle.exportKey('pkcs8', keys.privateKey)
  ).toString('base64')
  const pem = `-----BEGIN PRIVATE KEY----- ${pkcs8.match(/.{1,64}/g)!.join(' ')} -----END PRIVATE KEY-----`
  const { kty, n, e } = await crypto.subtle.exportKey('jwk', keys.publicKey)
  return {
    privateKey: pem,
    jwks: JSON.stringify({ keys: [{ use: 'sig', kty, n, e, alg: 'RS256' }] }),
  }
}

/**
 * A new account for this run, on the local backend. Retried: a busy machine
 * can push the password hashing past the local backend's function timeout.
 */
async function createAccount(
  convexUrl: string
): Promise<{ email: string; password: string }> {
  const account = {
    email: `reader-${randomBytes(6).toString('hex')}@example.test`,
    password: `Aa1${randomBytes(12).toString('hex')}`,
  }
  const client = new ConvexHttpClient(convexUrl)
  for (let attempt = 1; ; attempt++) {
    try {
      await client.action(api.auth.signIn, {
        provider: 'password',
        params: { ...account, flow: 'signUp', name: 'Return path reader' },
      })
      return account
    } catch (error) {
      // An earlier attempt may have created it before timing out.
      try {
        await client.action(api.auth.signIn, {
          provider: 'password',
          params: { ...account, flow: 'signIn' },
        })
        return account
      } catch {
        if (attempt >= 3) throw error
      }
    }
  }
}

/**
 * Runs the suite. Before it starts, the run's secrets go to
 * AUTH_E2E_SECRETS_FILE (when set), for CI's copy of the failure notes
 * without them (scrub-failure-notes.ts). With AUTH_E2E_OUTPUT_DIR set,
 * Playwright writes its results there instead of test-results.
 *
 * The suite runs beside this process, not in its place: the backend's
 * output is still read while it runs (AUTH_E2E_BACKEND_LOG). The suite
 * stops when this process exits.
 */
export async function runSuite(
  playwrightArgs: string[],
  env: NodeJS.ProcessEnv,
  secrets: SuiteSecrets,
  options: {
    secretsFile?: string
    outputDir?: string
    run?: typeof spawn
  } = {}
): Promise<number> {
  const secretsFile = options.secretsFile ?? process.env.AUTH_E2E_SECRETS_FILE
  const outputDir = options.outputDir ?? process.env.AUTH_E2E_OUTPUT_DIR
  if (secretsFile)
    writeFileSync(secretsFile, JSON.stringify(secrets), { mode: 0o600 })
  const suite = (options.run ?? spawn)(
    process.execPath,
    [
      'x',
      'playwright',
      'test',
      '--config',
      'e2e/auth/playwright.config.ts',
      ...(outputDir ? ['--output', outputDir] : []),
      ...playwrightArgs,
    ],
    { cwd: repoRoot, stdio: 'inherit', env }
  )
  const stopSuite = () => {
    suite.kill()
  }
  process.once('exit', stopSuite)
  try {
    return await new Promise<number>((done) => {
      suite.once('error', () => done(1))
      suite.once('exit', (code) => done(code ?? 1))
    })
  } finally {
    process.off('exit', stopSuite)
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  // `bun run` drops the first `--`, so every argument except the runner's
  // own flag goes to Playwright.
  const skipBuild = argv.includes('--skip-build')
  const playwrightArgs = argv.filter(
    (arg) => arg !== '--skip-build' && arg !== '--'
  )

  const configured = readEnvLocal().CONVEX_DEPLOYMENT
  if (configured && configured !== DEPLOYMENT) {
    fail(
      `.env.local selects ${configured.split(':')[0]} deployment; this run uses ${DEPLOYMENT} and convex dev would rewrite .env.local. Run it in a separate checkout.`
    )
  }

  const convexEnv: NodeJS.ProcessEnv = {
    ...process.env,
    CONVEX_AGENT_MODE: 'anonymous',
    CONVEX_DEPLOYMENT: DEPLOYMENT,
    TMPDIR: backendTemporaryFolder(),
    // Testnet settings for the app; the backend is local (checked below).
    QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
  }
  assertScriptConvexDeployAllowed('auth e2e backend', convexEnv)
  await ensurePinnedLocalBackend()

  // Everything the backend prints goes to AUTH_E2E_BACKEND_LOG (when set);
  // the job log shows it only until the suite starts.
  const backendLog = process.env.AUTH_E2E_BACKEND_LOG
  if (backendLog) writeFileSync(backendLog, '', { mode: 0o600 })
  let suiteRunning = false
  const writeBackend = (text: string) => {
    if (backendLog) appendFileSync(backendLog, text)
    if (!suiteRunning) process.stdout.write(`[convex] ${text}`)
  }

  const children: ChildProcess[] = []
  try {
    children.push(
      await startBackendWithRetry(() =>
        startUntil(
          [
            'x',
            'convex',
            'dev',
            '--typecheck',
            'disable',
            '--tail-logs',
            'always',
            '--local-backend-version',
            LOCAL_BACKEND_VERSION,
            // A shared machine may give each run its own ports.
            ...(process.env.AUTH_E2E_CONVEX_PORT
              ? [
                  '--local-cloud-port',
                  process.env.AUTH_E2E_CONVEX_PORT,
                  '--local-site-port',
                  String(Number(process.env.AUTH_E2E_CONVEX_PORT) + 1),
                ]
              : []),
          ],
          convexEnv,
          /Convex functions ready/,
          'convex',
          writeBackend
        )
      )
    )
    const convexUrl = readEnvLocal().NEXT_PUBLIC_CONVEX_URL
    const host = convexUrl ? new URL(convexUrl).hostname : ''
    if (host !== '127.0.0.1' && host !== 'localhost') {
      fail('the local backend URL was not written to .env.local')
    }

    const { privateKey, jwks } = await signingKey()
    for (const [name, value] of [
      ['JWT_PRIVATE_KEY', privateKey],
      ['JWKS', jwks],
      // The deployer passkey accounts are derived from. Only its public key:
      // the sponsor stays off here, so nothing is ever deployed.
      ['SPONSOR_PUBLIC_KEY', Keypair.random().publicKey()],
      // Making passkeys is closed unless a deployment opens it; this local
      // backend does, for the passkey tests.
      ['PASSKEY_REGISTRATION', 'open'],
    ] as const) {
      runOrFail(['x', 'convex', 'env', 'set', name, '--', value], convexEnv)
    }

    // After the key: signing up issues a token signed with it.
    const account = await createAccount(convexUrl!)

    const appVars = {
      NEXT_PUBLIC_CONVEX_URL: convexUrl!,
      NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
      NEXT_TELEMETRY_DISABLED: '1',
    }
    const appEnv: NodeJS.ProcessEnv = { ...process.env, ...appVars }
    // The build holds the backend URL, and the backend's port can change
    // between runs, so a reused build must name this backend.
    const builtFor = resolve(repoRoot, '.next', 'auth-e2e-convex-url')
    if (skipBuild) {
      const previous = existsSync(builtFor)
        ? readFileSync(builtFor, 'utf8')
        : null
      if (previous !== convexUrl) {
        fail(
          `the existing build is not for ${convexUrl}; run without --skip-build`
        )
      }
    } else {
      runOrFail(['x', 'next', 'build'], appEnv)
      writeFileSync(builtFor, convexUrl!)
    }
    // The app picks its port (or takes AUTH_E2E_PORT), so SITE_URL follows
    // it. Only sign-in redirects read SITE_URL; the sign-up above does not.
    const app = await startApp(appVars)
    children.push(app)
    const baseURL = app.baseUrl
    runOrFail(
      ['x', 'convex', 'env', 'set', 'SITE_URL', '--', baseURL],
      convexEnv
    )

    suiteRunning = true
    return await runSuite(
      playwrightArgs,
      {
        ...process.env,
        PLAYWRIGHT_BASE_URL: baseURL,
        AUTH_E2E_CONVEX_URL: convexUrl,
        AUTH_E2E_EMAIL: account.email,
        AUTH_E2E_PASSWORD: account.password,
        // This run's throwaway key on the local backend: the suite signs an
        // expired copy of a real token with it.
        AUTH_E2E_JWT_PRIVATE_KEY: privateKey,
        NEXT_PUBLIC_CONVEX_URL: convexUrl,
        CONVEX_DEPLOYMENT: DEPLOYMENT,
        QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
        NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
      },
      { password: account.password, privateKey }
    )
  } finally {
    for (const child of children.reverse()) child.kill()
  }
}

if (import.meta.main) {
  main().then(
    (code) => {
      process.exit(code)
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    }
  )
}
