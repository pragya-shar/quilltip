/**
 * No text of an outside reply leaves the token-Tab tool. The command runs with
 * its own CLI wrapper, RPC reader, receipt poll and file writes; only the
 * `stellar` process and `fetch` are replaced. One marker at a time goes into
 * every place of every reply. Nothing here uses a network or a key.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { writeFileSync, type Dirent } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { inspect } from 'util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

import { registryFor, tokenById } from '../../lib/tokens/registry'
import { main } from './deploy-token-tab'
import { resolveDeployNetwork, view } from './deploy-v2/network'
import {
  RESULT_XDR,
  resultXdrOf,
  codeEntryXdr,
  instanceEntryXdr,
} from './token-tab/fixtures'

type Spawned = {
  status: number
  stdout: string
  stderr: string
  error?: Error
}
const shell = vi.hoisted(() => ({
  stellar: (_args: string[]): unknown => undefined,
}))
vi.mock('child_process', async (original) => ({
  ...(await original<typeof import('child_process')>()),
  execFileSync: () => '/repository\n',
  spawnSync: (command: string, args: string[]) => {
    if (command !== 'stellar') throw new Error(`unexpected command ${command}`)
    return shell.stellar(args)
  },
}))

const registry = registryFor('TESTNET')
const usdc = tokenById(registry, 'usdc')!
const xlm = tokenById(registry, 'xlm')!
const key = (n: number) =>
  Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(n))
const KEYS = {
  deployer: key(1).publicKey(),
  admin: key(2).publicKey(),
  pauser: key(3).publicKey(),
  upgrader: key(4).publicKey(),
  treasury: key(5).publicKey(),
  settler: key(6).publicKey(),
  acceptor: key(7).publicKey(),
}
const FIRST_TAB = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const NEW_TAB = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const CODE = 'e'.repeat(64)
const TX_HASH = '1'.repeat(64)
const ENV = {
  QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  NEXT_PUBLIC_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
  NEXT_PUBLIC_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
}

const MARKER = 'MARKER'
/** The marker as an RPC URL with a key: what an outside text can quote. */
const TEXT = `https://rpc.example.test/?key=${MARKER}`

type Reply =
  | ({ from: 'cli' } & Spawned)
  | {
      from: 'rpc'
      status: number
      /** The body as JSON, or as raw text. */
      body: unknown
      raw?: string
      thrown?: Error
    }

/** One change of one reply, and where in the reply it is. */
type Change = { at: string; apply: (reply: Reply) => Reply }

/** Every copy of `value` with the marker in one place, keys included. */
function marked(value: unknown, at = '$'): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [[at, TEXT]]
  if (typeof value === 'string') out.push([`${at} (after)`, `${value}${TEXT}`])
  if (Array.isArray(value)) {
    out.push([`${at}[+]`, [...value, TEXT]])
    value.forEach((item, i) => {
      for (const [where, next] of marked(item, `${at}[${i}]`))
        out.push([where, value.map((v, j) => (j === i ? next : v))])
    })
  } else if (value && typeof value === 'object') {
    const entries = Object.entries(value)
    out.push([`${at}{+}`, { ...value, [TEXT]: 1 }])
    entries.forEach(([name, item], i) => {
      const replaced = (entry: [string, unknown]) =>
        Object.fromEntries(entries.map((e, j) => (j === i ? entry : e)))
      out.push([`${at}.${name} (name)`, replaced([TEXT, item])])
      for (const [where, next] of marked(item, `${at}.${name}`))
        out.push([where, replaced([name, next])])
    })
  }
  return out
}

/** Every change of a reply: each place in it, and each way it can fail. */
function changesOf(reply: Reply): Change[] {
  if (reply.from === 'cli') {
    const set = (at: string, over: Partial<Spawned>): Change => ({
      at,
      apply: (r) => ({ ...r, ...over }) as Reply,
    })
    let json: unknown
    try {
      json = JSON.parse(reply.stdout)
    } catch {
      json = undefined
    }
    return [
      ...(json === undefined
        ? []
        : marked(json).map(([at, value]) =>
            set(`stdout ${at}`, { stdout: JSON.stringify(value) })
          )),
      set('stdout', { stdout: TEXT }),
      set('stdout (after)', { stdout: `${reply.stdout}${TEXT}` }),
      set('stdout (next line)', { stdout: `${reply.stdout}\n${TEXT}` }),
      set('stderr', { stderr: TEXT }),
      set('stderr (after)', { stderr: `${reply.stderr}${TEXT}` }),
      set('stderr (hash)', { stderr: `ℹ️ Signing transaction: ${TEXT}\n` }),
      set('failure stderr', { status: 1, stderr: `❌ error: ${TEXT}\n` }),
      set('failure stderr (after)', {
        status: 1,
        stderr: `${reply.stderr}${TEXT}`,
      }),
      set('failure stdout', { status: 1, stdout: TEXT }),
      set('spawn error', { error: new Error(TEXT) }),
    ]
  }
  const set = (at: string, over: object): Change => ({
    at,
    apply: (r) => ({ ...r, ...over }) as Reply,
  })
  const error = { code: -32600, message: 'invalid', data: 'none' }
  return [
    ...marked(reply.body).map(([at, body]) => set(`body ${at}`, { body })),
    ...marked({ jsonrpc: '2.0', id: 1, error }).map(([at, body]) =>
      set(`error body ${at}`, { body })
    ),
    // A receipt that says the transaction failed, with the marker in it.
    ...marked({
      result: { status: 'FAILED', ledger: 9, resultXdr: resultXdrOf(-1) },
    }).map(([at, body]) => set(`failed receipt ${at}`, { body })),
    set('raw text', { raw: TEXT }),
    set('http 503', { status: 503, raw: TEXT }),
    set('transport', { thrown: new TypeError(TEXT) }),
  ]
}

/** Which replies a run changes: those of one call, or only the nth reply. */
type Target = { call?: string; nth?: number; change: Change }

const dirs: string[] = []
beforeEach(() => {
  // The receipt poll waits between tries; here it does not.
  const realTimeout = setTimeout
  vi.stubGlobal('setTimeout', (fn: () => void) => realTimeout(fn, 0))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const acceptorHex = Buffer.from(key(7).rawPublicKey()).toString('hex')

/** The two record files of a set, as the tools write them. */
const RECORDS: { state: unknown; tabs: unknown } = {
  state: {
    version: 1,
    set: 'v3',
    network: 'TESTNET',
    passphrase: ENV.NEXT_PUBLIC_NETWORK_PASSPHRASE,
    commit: 'a'.repeat(40),
    keys: KEYS,
    nativeSac: xlm.sac,
    contracts: { tab: { id: FIRST_TAB, salt: 'c'.repeat(64), tx: null } },
  },
  tabs: {
    version: 1,
    set: 'v3',
    network: 'TESTNET',
    tokens: {
      usdc: {
        tokenId: 'usdc',
        tokenContract: usdc.sac,
        id: NEW_TAB,
        salt: 'f'.repeat(64),
        wasmHash: CODE,
        commit: 'a'.repeat(40),
        tx: { hash: TX_HASH, ledger: 9, feeCharged: '100' },
        verify: { at: '2026-01-01T00:00:00.000Z', checks: [], ok: true },
      },
    },
  },
}

/** A run of the command against a network that answers as planned. */
async function run(
  scenario: { submit: boolean; exists: boolean },
  target?: Target,
  records: {
    state?: unknown
    tabs?: unknown
    /** The TMPDIR setting. */
    temporary?: string
    env?: typeof ENV
    /** A folder stands where the record's temporary file goes. */
    blocked?: boolean
  } = {}
) {
  const keysDir = mkdtempSync(join(tmpdir(), 'token-tab-replies-'))
  dirs.push(keysDir)
  const setDir = join(keysDir, 'v3')
  mkdirSync(setDir)
  const { state, tabs } = { ...RECORDS, ...records }
  writeFileSync(join(setDir, 'deploy-state.json'), JSON.stringify(state))
  if (scenario.exists)
    writeFileSync(join(setDir, 'token-tabs.json'), JSON.stringify(tabs))

  if (records.blocked) mkdirSync(join(setDir, 'token-tabs.json.tmp'))

  let exists = scenario.exists
  let delivered = 0
  const replies: Array<{ call: string; reply: Reply }> = []
  const answer = (call: string, good: Reply): Reply => {
    const nth = replies.length
    replies.push({ call, reply: good })
    if (!target || (target.nth ?? nth) !== nth) return good
    if (target.call !== undefined && target.call !== call) return good
    delivered++
    return target.change.apply(good)
  }

  const read = (id: string, fn: string, args: string[]): unknown => {
    if (id === usdc.sac) return fn === 'decimals' ? 7 : `USDC:${usdc.issuer}`
    if (fn === 'get_role_member')
      return KEYS[args[1] as 'pauser' | 'upgrader' | 'settler']
    return {
      config: {
        acceptor_keys: [acceptorHex],
        max_balance: '2000000000',
        min_deposit: '10000000',
        token: usdc.sac,
        treasury: KEYS.treasury,
      },
      schema_version: 1,
      get_admin: KEYS.admin,
      paused: false,
      get_existing_roles: ['upgrader', 'pauser', 'settler'],
      get_role_member_count: 1,
    }[fn]
  }
  shell.stellar = (args) => {
    const command = args.slice(0, 2).join(' ')
    const ok = (stdout: string, stderr = ''): Reply => ({
      from: 'cli',
      status: 0,
      stdout: `${stdout}\n`,
      stderr,
    })
    if (command === 'contract invoke') {
      const id = args[args.indexOf('--id') + 1]!
      const [fn, ...rest] = args.slice(args.indexOf('--') + 1)
      const call = [id === NEW_TAB ? 'tab' : 'token', fn, rest[1]]
      return answer(
        call.filter(Boolean).join(' '),
        id === NEW_TAB && !exists
          ? {
              from: 'cli',
              status: 1,
              stdout: '',
              stderr: `❌ error: Contract not found: ${NEW_TAB}\n`,
            }
          : ok(JSON.stringify(read(id, fn!, rest)))
      )
    }
    if (command === 'contract deploy') {
      exists = true
      return answer(
        command,
        ok(NEW_TAB, `ℹ️ Signing transaction: ${TX_HASH}\n`)
      )
    }
    if (command === 'contract id') return answer(command, ok(NEW_TAB))
    if (command === 'keys address') return answer(command, ok(KEYS.deployer))
    throw new Error(`unexpected command ${command}`)
  }

  const instances = [FIRST_TAB, NEW_TAB].map((id) => instanceEntryXdr(CODE, id))
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as {
      method: string
      params: { keys?: string[] }
    }
    let call = method
    let result: unknown
    if (method === 'getNetwork')
      result = { passphrase: ENV.NEXT_PUBLIC_NETWORK_PASSPHRASE }
    if (method === 'getTransaction')
      result = { status: 'SUCCESS', ledger: 9, resultXdr: RESULT_XDR }
    if (method === 'getLedgerEntries') {
      // A key holds its type, then the contract's address or the code's hash.
      const asked = Buffer.from(params.keys![0]!, 'base64')
      const at = [FIRST_TAB, NEW_TAB].findIndex((id) =>
        asked.includes(Buffer.from(StrKey.decodeContract(id)))
      )
      call = `${method} ${['live tab', 'tab'][at] ?? 'code'}`
      const entry = at === -1 ? codeEntryXdr(CODE) : instances[at]!
      result = {
        latestLedger: 1_000_000,
        entries:
          at === 1 && !exists
            ? []
            : [{ xdr: entry, liveUntilLedgerSeq: 4_000_000 }],
      }
    }
    const reply = answer(call, {
      from: 'rpc',
      status: 200,
      body: { jsonrpc: '2.0', id: 1, result },
    })
    if (reply.from !== 'rpc') throw new Error('not an RPC reply')
    if (reply.thrown) throw reply.thrown
    return new Response(reply.raw ?? JSON.stringify(reply.body), {
      status: reply.status,
      statusText: reply.status === 200 ? '' : TEXT,
    })
  })

  const printed: string[] = []
  const take = (...parts: unknown[]) => {
    printed.push(parts.map((p) => inspect(p)).join(' '))
    return true
  }
  const spies = [
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(take)
    ),
    vi.spyOn(process.stdout, 'write').mockImplementation(take as never),
    vi.spyOn(process.stderr, 'write').mockImplementation(take as never),
  ]
  const argv = ['--set', 'v3', '--token', 'usdc', '--live-tab', FIRST_TAB]
  argv.push('--wasm-hash', CODE, '--keys-dir', keysDir)
  if (scenario.submit) argv.push('--submit')
  let outcome = 'done'
  let thrown = ''
  if (records.temporary) vi.stubEnv('TMPDIR', records.temporary)
  try {
    await main(argv, records.env ?? ENV)
  } catch (error) {
    outcome = error instanceof Error ? error.message : String(error)
    // The stack, the cause and every property, too.
    thrown = inspect(error, { depth: 10, showHidden: true })
  } finally {
    for (const spy of spies) spy.mockRestore()
    vi.unstubAllEnvs()
  }
  const files = (
    readdirSync(keysDir, { recursive: true, withFileTypes: true }) as Dirent[]
  )
    .filter((f) => f.isFile())
    .map((f) => [f.name, readFileSync(join(f.parentPath, f.name), 'utf8')])
  return {
    outcome,
    replies,
    delivered,
    shown: { files, printed, outcome, thrown },
  }
}

type Run = Awaited<ReturnType<typeof run>>
const polls = (r: Run) =>
  r.replies.filter((reply) => reply.call === 'getTransaction').length
/** The token's record on disk after a run. */
const recordOf = (r: Run) => {
  const [, text] = r.shown.files.find(([name]) => name === 'token-tabs.json')!
  const { tokens } = JSON.parse(text!) as { tokens: { usdc: object } }
  return tokens.usdc as Record<string, unknown> & { verify: { ok: boolean } }
}
const DEPLOY = { submit: true, exists: false }
const RERUN = { submit: true, exists: true }
const DRY = { submit: false, exists: true }
const PRIVATE = 'private-text'

describe('the hash on the signing line of the CLI', () => {
  const deployWith = (hash: string, status: number) =>
    run(DEPLOY, {
      call: 'contract deploy',
      change: {
        at: 'stderr',
        apply: (r) =>
          ({
            ...r,
            status,
            stderr: `ℹ️ Signing transaction: ${hash}\n`,
          }) as Reply,
      },
    })

  it('is polled only when it is exactly 64 hex digits', async () => {
    const good = await deployWith('2'.repeat(64), 0)
    expect(good.outcome).toBe('done')
    expect(polls(good)).toBe(1)
  })

  it.each([0, 1])(
    'gives an uncertain outcome when it is not whole, with exit code %i',
    async (status) => {
      for (const hash of [
        '1'.repeat(65),
        '9'.repeat(66),
        '1'.repeat(63),
        'A'.repeat(64),
        `${TX_HASH} ${TX_HASH}`,
        '',
      ]) {
        const r = await deployWith(hash, status)
        expect(r.outcome, hash).toBe(
          'stellar contract deploy: submission outcome uncertain: the CLI signed a transaction but gave no valid hash for it. Check the network before sending anything again.'
        )
        expect(polls(r), hash).toBe(0)
        if (hash)
          expect(JSON.stringify(r.shown), hash).not.toContain(hash.slice(0, 63))
      }
    }
  )

  it('is not looked for in a read: an answer counts whatever stderr says', async () => {
    const answer = (stderr: string) => {
      shell.stellar = () => ({ status: 0, stdout: '1\n', stderr })
      const net = resolveDeployNetwork(ENV)
      const ctx = { net, configDir: '/none', env: ENV }
      return view(ctx, NEW_TAB, KEYS.deployer, 'schema_version')
    }
    for (const stderr of [
      'warning: mentions Signing transaction: without a hash\n',
      `ℹ️ Signing transaction: ${'9'.repeat(66)}\n`,
      `ℹ️ Signing transaction: ${TX_HASH}\n`,
      TEXT,
      '',
    ]) {
      // The shared read, which the main deployment and ops tools use.
      expect(answer(stderr), stderr).toBe(1)
      const r = await run(DRY, {
        call: 'token decimals',
        change: { at: 'stderr', apply: (c) => ({ ...c, stderr }) as Reply },
      })
      expect(r.delivered).toBe(1)
      expect(r.outcome, stderr).toBe('done')
    }
  })
})

describe('the receipt of the deploy', () => {
  const deployWith = (status: string, ledger: number, resultXdr: string) =>
    run(DEPLOY, {
      call: 'getTransaction',
      change: {
        at: 'receipt',
        apply: () => ({
          from: 'rpc',
          status: 200,
          body: { result: { status, ledger, resultXdr } },
        }),
      },
    })
  /** A result with one operation, as 32-bit words. */
  const words = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4)
    values.forEach((value, i) => bytes.writeInt32BE(value, i * 4))
    return bytes.toString('base64')
  }

  it('is polled to the bound while its parts do not agree', async () => {
    for (const [status, ledger, resultXdr] of [
      ['SUCCESS', 13, resultXdrOf(-3)],
      ['FAILED', 2 ** 32, resultXdrOf(-3)],
      ['FAILED', 13, RESULT_XDR],
    ] as const) {
      const r = await deployWith(status, ledger, resultXdr)
      expect(polls(r)).toBe(20)
      expect(r.outcome).toContain('no receipt in 20 tries')
    }
  })

  it('ends the poll on the first reply when it is well formed', async () => {
    for (const resultXdr of [RESULT_XDR, words(0, 100, 0, 1, 0, 11, 0, 0)]) {
      const r = await deployWith('SUCCESS', 13, resultXdr)
      expect([polls(r), r.outcome]).toEqual([1, 'done'])
    }
    for (const resultXdr of [resultXdrOf(-3), words(0, 100, -1, 1, -1, 0)]) {
      const r = await deployWith('FAILED', 13, resultXdr)
      expect([polls(r), r.outcome]).toEqual([
        1,
        `Transaction ${TX_HASH} failed`,
      ])
    }
  })
})

describe('the record files', () => {
  const tabsWith = (over: object) => {
    const { tokens, ...tabs } = RECORDS.tabs as { tokens: { usdc: object } }
    return { ...tabs, tokens: { usdc: { ...tokens.usdc, ...over } } }
  }
  const stateWith = (over: object) => ({
    ...(RECORDS.state as object),
    ...over,
  })
  const PROPERTIES = [
    'commit',
    'id',
    'salt',
    'tokenContract',
    'tokenId',
    'tx',
    'verify',
    'wasmHash',
  ]

  it('are written again only with the properties the tool knows', async () => {
    const tabs = {
      ...tabsWith({
        other: PRIVATE,
        salt: PRIVATE,
        commit: PRIVATE,
        tokenContract: PRIVATE,
        tx: { hash: TX_HASH, ledger: 9, feeCharged: '-1' },
        verify: {
          at: PRIVATE,
          checks: [{ name: PRIVATE, other: PRIVATE }],
          ok: true,
          other: PRIVATE,
        },
      }),
      other: PRIVATE,
    }
    // Stopped after the first write, and after the write of a pass.
    const stopped = await run(RERUN, undefined, {
      tabs,
      temporary: join(tmpdir(), 'none', 'none'),
    })
    const passed = await run(RERUN, undefined, { tabs })
    expect(stopped.replies).toEqual([])
    expect(passed.outcome).toBe('done')
    for (const [r, ok] of [
      [stopped, false],
      [passed, true],
    ] as const) {
      expect(JSON.stringify(r.shown)).not.toContain(PRIVATE)
      const saved = recordOf(r)
      expect(Object.keys(saved).sort()).toEqual(PROPERTIES)
      expect(Object.keys(saved.verify).sort()).toEqual(['at', 'checks', 'ok'])
      expect(saved).toMatchObject({ id: NEW_TAB, tx: null, verify: { ok } })
    }
  })

  it('refuse a commit that is not a full hash, by the name of its field', async () => {
    for (const commit of [PRIVATE, 'a'.repeat(39), 'A'.repeat(40), 7])
      for (const [state, field] of [
        [stateWith({ commit }), 'commit'],
        [stateWith({ build: { commit } }), 'build.commit'],
      ] as const) {
        const r = await run(RERUN, undefined, { state })
        expect(r.outcome).toBe(
          `The record of set v3 holds no full commit hash in ${field}. Nothing was deployed.`
        )
        expect(r.replies).toEqual([])
        expect(recordOf(r)).toMatchObject({
          commit: 'a'.repeat(40),
          verify: { ok: false },
        })
      }
  })

  it('refuse a record of a token the registry does not hold', async () => {
    const { tokens, ...rest } = tabsWith({})
    for (const given of [
      { ...tokens, [PRIVATE]: tokens.usdc },
      [tokens.usdc],
      undefined,
    ]) {
      const tabs = { ...rest, tokens: given }
      const r = await run(RERUN, undefined, { tabs })
      expect(r.outcome).toMatch(
        /token-tabs\.json holds a malformed record in its field "tokens"\.$/
      )
      expect(r.replies).toEqual([])
      expect(r.shown.files).toContainEqual([
        'token-tabs.json',
        JSON.stringify(tabs),
      ])
    }
  })

  it('stay as they were, with no call, when the first write fails', async () => {
    const r = await run(RERUN, undefined, { blocked: true })
    expect(r.outcome).toMatch(
      /^Could not write the record .*token-tabs\.json\. The run stopped\.$/
    )
    expect(r.replies).toEqual([])
    expect(r.shown.files).toContainEqual([
      'token-tabs.json',
      JSON.stringify(RECORDS.tabs),
    ])
  })

  it('never give a secret seed or other text to the constructor', async () => {
    const plain = await run(DRY)
    expect(
      plain.shown.printed.some(
        (line) => line.includes('constructor:') && line.includes(KEYS.admin)
      )
    ).toBe(true)
    const seed = key(19).secret()
    expect(StrKey.isValidEd25519SecretSeed(seed)).toBe(true)
    for (const role of Object.keys(KEYS).filter((name) => name !== 'deployer'))
      for (const value of [seed, PRIVATE])
        for (const scenario of [DRY, DEPLOY]) {
          const r = await run(scenario, undefined, {
            state: stateWith({ keys: { ...KEYS, [role]: value } }),
          })
          const { printed, outcome, thrown } = r.shown
          expect(JSON.stringify([printed, outcome, thrown])).not.toContain(
            value
          )
          expect(outcome).toBe(
            `The record of set v3 holds no public address for ${role}. Nothing was deployed.`
          )
          expect(r.replies).toEqual([])
        }
  })
})

describe('what is shown of a setting or an RPC error', () => {
  it('is the class of a loopback RPC setting, not its host, port or query', async () => {
    const { shown } = await run(DRY, undefined, {
      env: {
        ...ENV,
        NEXT_PUBLIC_SOROBAN_RPC_URL: `http://127.0.0.1:43219/?key=${PRIVATE}`,
      },
    })
    expect(shown.printed.join('\n')).toContain('RPC setting: loopback')
    expect(JSON.stringify(shown)).not.toMatch(/127\.0\.0\.1|43219|private-text/)
  })

  it('is a class word for a code that JSON-RPC does not reserve', async () => {
    const r = await run(DRY, {
      call: 'getNetwork',
      change: {
        at: 'error code',
        apply: () => ({
          from: 'rpc',
          status: 200,
          body: { error: { code: 647281, message: PRIVATE } },
        }),
      },
    })
    expect(r.outcome).toContain(': getNetwork: rpc error. Nothing')
    expect(JSON.stringify(r.shown)).not.toMatch(/647281|private-text/)
  })
})

const TAB_READS = [
  'tab config',
  'tab schema_version',
  'tab get_admin',
  'tab paused',
  'tab get_existing_roles',
  ...['pauser', 'upgrader', 'settler'].flatMap((role) => [
    `tab get_role_member ${role}`,
    `tab get_role_member_count ${role}`,
  ]),
]
const READS = [
  'getNetwork',
  'getLedgerEntries live tab',
  'getLedgerEntries code',
  'token decimals',
  'token name',
  'contract id',
  'getLedgerEntries tab',
  ...TAB_READS,
]

describe('a marker in an outside reply', () => {
  it.each([
    [
      'a deploy',
      { submit: true, exists: false },
      [...READS, 'keys address', 'contract deploy', 'getTransaction'],
    ],
    ['a rerun over a pass', { submit: true, exists: true }, READS],
    ['a dry run', { submit: false, exists: true }, READS],
  ])(
    'never reaches a file, the output or an error in %s',
    async (_name, scenario, calls) => {
      const plain = await run(scenario)
      expect(plain.outcome).toBe('done')
      // Every outside reply of the run is in the list: a new one must be added.
      expect([...new Set(plain.replies.map((r) => r.call))].sort()).toEqual(
        [...calls].sort()
      )

      const targets: Target[] = plain.replies.flatMap(({ call, reply }, nth) =>
        changesOf(reply).flatMap((change) => [
          // Only this reply, and every reply of the same call.
          { nth, change },
          ...(plain.replies.findIndex((r) => r.call === call) === nth
            ? [{ call, change }]
            : []),
        ])
      )
      const leaks: string[] = []
      const unsent: string[] = []
      for (const target of targets) {
        const at = `${target.call ?? `reply ${target.nth} (${plain.replies[target.nth!]!.call})`}: ${target.change.at}`
        const { delivered, shown } = await run(scenario, target)
        if (delivered === 0) unsent.push(at)
        for (const [where, value] of Object.entries(shown))
          if (JSON.stringify(value).toUpperCase().includes(MARKER))
            leaks.push(`${at} -> ${where}`)
        rmSync(dirs.pop()!, { recursive: true, force: true })
      }
      expect(leaks).toEqual([])
      expect(unsent).toEqual([])
      expect(targets.length).toBeGreaterThan(400)
    },
    120_000
  )
})

describe('a marker in a record file', () => {
  it.each(['state', 'tabs'] as const)(
    'never reaches the output or an error from the %s file',
    async (file) => {
      const leaks: string[] = []
      const places = marked(RECORDS[file])
      for (const [at, value] of places)
        for (const submit of [false, true]) {
          const { shown } = await run({ submit, exists: true }, undefined, {
            [file]: value,
          })
          const { printed, outcome, thrown } = shown
          if (
            JSON.stringify([printed, outcome, thrown])
              .toUpperCase()
              .includes(MARKER)
          )
            leaks.push(`${at}${submit ? ' --submit' : ''}`)
          rmSync(dirs.pop()!, { recursive: true, force: true })
        }
      expect(leaks).toEqual([])
      expect(places.length).toBeGreaterThan(30)
    },
    60_000
  )

  it('never reaches an error from the temporary folder setting', async () => {
    const { shown } = await run({ submit: true, exists: true }, undefined, {
      temporary: join(tmpdir(), MARKER, 'none'),
    })
    expect(shown.outcome).toBe(
      'Could not make a temporary folder (TMPDIR). Nothing was deployed.'
    )
    expect(JSON.stringify(shown)).not.toContain(MARKER)
  })
})
