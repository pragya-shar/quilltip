/**
 * The plan for a further token's balance contract: its address salt, its
 * constructor values, the check of the code against the live XLM balance
 * contract, the read-back, the setting it prints, and the command's
 * arguments and order. Nothing here uses a network or a key store: the
 * command runs with its network reads replaced.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

import {
  activeTokens,
  heldTokens,
  registryFor,
  tokenById,
} from '../../lib/tokens/registry'
import {
  CORE_MIN_TIP,
  TAB_MAX_BALANCE,
  TAB_MIN_DEPOSIT,
} from './deploy-v2/config'
import type { DeployState } from './deploy-v2/state'
import {
  main,
  notDeployedError,
  parseArgs,
  readLiveTabCode,
  type TokenTabDeps,
} from './deploy-token-tab'
import {
  RpcError,
  TransactionError,
  type CliContext,
  type DeployNetwork,
  type TxRecord,
} from './deploy-v2/network'
import { codeEntryXdr, instanceEntryXdr } from './token-tab/fixtures'
import {
  MIN_CODE_LEDGERS_LEFT,
  TokenTabPlanError,
  balanceContractsValue,
  checkLiveTabCode,
  configCheck,
  constructorArgs,
  planTokenTab,
  tokenContractChecks,
  tokenTabSalt,
  type LiveTabCode,
  type TokenTabRecord,
  type TokenTabsState,
} from './token-tab/plan'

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
const COMMIT = 'a'.repeat(40)
/** The set's recorded upload: never what a new contract runs. */
const WASM = 'b'.repeat(64)
/** The code the live XLM balance contract runs. */
const LIVE = 'e'.repeat(64)
const planOf = (state = deployed()) =>
  planTokenTab({ state, token: usdc, wasmHash: LIVE, liveTab: FIRST_TAB })

function deployed(over: Partial<DeployState> = {}): DeployState {
  return {
    version: 1,
    set: 'v3',
    network: 'TESTNET',
    passphrase: 'Test SDF Network ; September 2015',
    commit: COMMIT,
    keys: KEYS,
    nativeSac: xlm.sac,
    uploads: { tab: { wasmHash: WASM, tx: null } },
    contracts: { tab: { id: FIRST_TAB, salt: 'c'.repeat(64), tx: null } },
    ...over,
  }
}

describe('the plan', () => {
  it('uses the set roles, treasury and acceptor, and the token limits', () => {
    const plan = planOf()
    expect(plan).toMatchObject({
      set: 'v3',
      wasmHash: LIVE,
      commit: COMMIT,
      first: { contractId: FIRST_TAB, tokenContract: xlm.sac },
      roles: {
        admin: KEYS.admin,
        pauser: KEYS.pauser,
        upgrader: KEYS.upgrader,
        settler: KEYS.settler,
        treasury: KEYS.treasury,
      },
    })
    expect(plan.acceptorKeyHex).toBe(
      Buffer.from(key(7).rawPublicKey()).toString('hex')
    )
    expect(constructorArgs(plan)).toEqual([
      '--admin',
      KEYS.admin,
      '--pauser',
      KEYS.pauser,
      '--upgrader',
      KEYS.upgrader,
      '--settler',
      KEYS.settler,
      '--token',
      usdc.sac,
      '--treasury',
      KEYS.treasury,
      '--max_balance',
      '2000000000',
      '--min_deposit',
      '10000000',
      '--acceptor_key',
      plan.acceptorKeyHex,
    ])
    // No secret can be in the plan: the record holds addresses only.
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      expect(
        JSON.stringify(plan, (_, v) => (typeof v === 'bigint' ? `${v}` : v))
      ).not.toContain(key(n).secret())
    }
  })

  it('gives each token and each commit its own address salt', () => {
    const a = tokenTabSalt('v3', 'usdc', COMMIT)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(tokenTabSalt('v3', 'usdc', COMMIT)).toBe(a)
    expect(tokenTabSalt('v3', 'eurc', COMMIT)).not.toBe(a)
    expect(tokenTabSalt('integration', 'usdc', COMMIT)).not.toBe(a)
    expect(tokenTabSalt('v3', 'usdc', 'd'.repeat(40))).not.toBe(a)
    expect(planOf().salt).toBe(a)
  })

  it('refuses the token the first balance contract already holds', () => {
    expect(() =>
      planTokenTab({
        state: deployed(),
        token: xlm,
        wasmHash: LIVE,
        liveTab: FIRST_TAB,
      })
    ).toThrow(/first balance contract/)
  })

  it('deploys the code the operator named, never the recorded upload', () => {
    expect(planOf().wasmHash).toBe(LIVE)
    // A set whose record holds no upload still plans: the record is not read.
    expect(planOf(deployed({ uploads: undefined })).wasmHash).toBe(LIVE)
    for (const wasmHash of [
      undefined,
      '',
      WASM.toUpperCase(),
      'e'.repeat(63),
    ]) {
      expect(
        () =>
          planTokenTab({
            state: deployed(),
            token: usdc,
            wasmHash: wasmHash as string,
            liveTab: FIRST_TAB,
          }),
        String(wasmHash)
      ).toThrow(/--wasm-hash/)
    }
  })

  it('refuses a record whose XLM balance contract is not the one named', () => {
    const named = (id: string) =>
      deployed({ contracts: { tab: { id, salt: 'c'.repeat(64), tx: null } } })
    expect(() => planOf(named(NEW_TAB))).toThrow(
      '--live-tab is not the XLM balance contract in the record of set v3 (contracts.tab.id). Nothing was deployed.'
    )
    // The record's value is never printed, a contract id or not.
    expect(() => planOf(named('not-an-id'))).toThrow(
      '--live-tab is not the XLM balance contract in the record of set v3 (contracts.tab.id). Nothing was deployed.'
    )
  })

  it('refuses a role or treasury value that is not a public address, and never prints it', () => {
    for (const name of [
      'admin',
      'pauser',
      'upgrader',
      'settler',
      'treasury',
      'acceptor',
    ]) {
      for (const value of [
        'MARKER',
        `${KEYS.admin} MARKER`,
        NEW_TAB,
        '',
        undefined,
      ]) {
        let message = ''
        try {
          planOf(deployed({ keys: { ...KEYS, [name]: value as string } }))
        } catch (error) {
          message = (error as Error).message
        }
        expect(message, `${name} ${value}`).toBe(
          `The record of set v3 holds no public address for ${name}. Nothing was deployed.`
        )
      }
    }
  })

  it('refuses a set that is not fully deployed, or another network', () => {
    for (const missing of [
      { keys: undefined },
      { contracts: undefined },
      { nativeSac: undefined },
      { commit: undefined },
      { keys: { ...KEYS, settler: '' } },
      { keys: { ...KEYS, acceptor: 'not a key' } },
    ] as Partial<DeployState>[]) {
      expect(() => planOf(deployed(missing))).toThrow(TokenTabPlanError)
    }
    expect(() => planOf(deployed({ network: 'LOCAL' }))).toThrow(
      /TESTNET token/
    )
  })
})

const LATEST = 1_000_000
const live = (over: Partial<LiveTabCode & { ok: true }> = {}): LiveTabCode => ({
  ok: true,
  contractId: FIRST_TAB,
  wasmHash: LIVE,
  codeLiveUntil: LATEST + 3_000_000,
  latestLedger: LATEST,
  ...over,
})

describe('the check against the live XLM balance contract', () => {
  it('passes and prints the code, the contract it compared with and the ledgers left', () => {
    expect(checkLiveTabCode(planOf(), live())).toEqual([
      `code to deploy: ${LIVE}`,
      `compared with the XLM balance contract ${FIRST_TAB}: it runs the same code`,
      `code lives 3000000 more ledgers (until ledger 4000000, latest 1000000)`,
    ])
  })

  it('refuses other code, the recorded upload included', () => {
    expect(() => checkLiveTabCode(planOf(), live({ wasmHash: WASM }))).toThrow(
      `--wasm-hash ${LIVE} is not the code the XLM balance contract ${FIRST_TAB} runs (${WASM}). Nothing was deployed.`
    )
  })

  it('refuses code that lives 2,000,000 ledgers or fewer', () => {
    for (const left of [2_000_000, 1_999_999, 1_000_000, 200_001, 0, -5]) {
      expect(
        () =>
          checkLiveTabCode(planOf(), live({ codeLiveUntil: LATEST + left })),
        String(left)
      ).toThrow(
        `The code ${LIVE} lives ${left} more ledgers (until ledger ${LATEST + left}); more than 2000000 are needed. Extend it first. Nothing was deployed.`
      )
    }
    expect(
      checkLiveTabCode(planOf(), live({ codeLiveUntil: LATEST + 2_000_001 }))
    ).toHaveLength(3)
    expect(MIN_CODE_LEDGERS_LEFT).toBe(2_000_000)
  })

  it('refuses when the read failed, never passes it', () => {
    expect(() =>
      checkLiveTabCode(planOf(), {
        ok: false,
        contractId: FIRST_TAB,
        error: 'getLedgerEntries failed: 503',
      })
    ).toThrow(
      `Could not read the code of the XLM balance contract ${FIRST_TAB}: getLedgerEntries failed: 503. Nothing was deployed.`
    )
  })

  it('refuses a read of another contract', () => {
    expect(() =>
      checkLiveTabCode(planOf(), live({ contractId: NEW_TAB }))
    ).toThrow(
      `The code was read from ${NEW_TAB}, not from the set's XLM balance contract ${FIRST_TAB}. Nothing was deployed.`
    )
  })
})

const TESTNET_NET: DeployNetwork = {
  network: 'TESTNET',
  passphrase: 'Test SDF Network ; September 2015',
  rpcUrl: 'https://rpc.example.test',
  explorer: null,
}
const instanceXdr = (hash: string, contractId = FIRST_TAB) =>
  instanceEntryXdr(hash, contractId)
const codeXdr = codeEntryXdr

/** An RPC that answers from a script; records each method it was asked. */
function fakeRpc(answers: Record<string, unknown[]>) {
  const asked: string[] = []
  const fetcher = (async (_url: string, init: RequestInit) => {
    const { method } = JSON.parse(String(init.body)) as { method: string }
    asked.push(method)
    const next = answers[method]?.shift()
    if (next instanceof Error) throw next
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: 1, ...(next as object) })
    )
  }) as typeof fetch
  return { fetcher, asked }
}
const network = {
  result: { passphrase: 'Test SDF Network ; September 2015' },
}

/** The replies of a good read, with any field of the two entries replaced. */
const codeReply = (over: Record<string, unknown> = {}) => {
  const { instance, code, liveUntilLedgerSeq, latestLedger } = {
    instance: instanceXdr(LIVE),
    code: codeXdr(LIVE),
    liveUntilLedgerSeq: LATEST + 3_000_000,
    latestLedger: LATEST,
    ...over,
  }
  return {
    getNetwork: [network],
    getLedgerEntries: [
      { result: { latestLedger: LATEST, entries: [{ xdr: instance }] } },
      {
        result: { latestLedger, entries: [{ xdr: code, liveUntilLedgerSeq }] },
      },
    ],
  }
}

describe('the read of the live code', () => {
  it('reads the code hash of the instance and the code entry lifetime', async () => {
    const { fetcher, asked } = fakeRpc(codeReply())
    expect(await readLiveTabCode(TESTNET_NET, FIRST_TAB, fetcher)).toEqual(
      live()
    )
    expect(asked).toEqual([
      'getNetwork',
      'getLedgerEntries',
      'getLedgerEntries',
    ])
  })

  it('returns a failed read, never a hash, when anything is missing or fails', async () => {
    const cases: Array<Record<string, unknown[]>> = [
      { getNetwork: [new Error('offline')] },
      {
        getNetwork: [
          {
            result: {
              passphrase: 'Public Global Stellar Network ; September 2015',
            },
          },
        ],
      },
      {
        getNetwork: [network],
        getLedgerEntries: [{ result: { latestLedger: LATEST, entries: [] } }],
      },
      {
        getNetwork: [network],
        getLedgerEntries: [{ error: { message: 'busy' } }],
      },
      {
        getNetwork: [network],
        getLedgerEntries: [
          {
            result: {
              latestLedger: LATEST,
              entries: [{ xdr: instanceXdr(LIVE) }],
            },
          },
          { result: { latestLedger: LATEST, entries: [] } },
        ],
      },
    ]
    for (const answers of cases) {
      const { fetcher } = fakeRpc(answers)
      const read = await readLiveTabCode(TESTNET_NET, FIRST_TAB, fetcher)
      expect(read.ok, JSON.stringify(answers)).toBe(false)
      expect(() => checkLiveTabCode(planOf(), read)).toThrow(
        /^Could not read the code of the XLM balance contract/
      )
    }
  })
})

describe('the entries of the live code read', () => {
  const other = 'the reply holds another entry, not the'
  const cases: Array<[string, Record<string, unknown>, string]> = [
    [
      'the instance of another contract',
      { instance: instanceXdr(LIVE, NEW_TAB) },
      `${other} contract instance asked for`,
    ],
    [
      'a code entry where the instance belongs',
      { instance: codeXdr(LIVE) },
      `${other} contract instance asked for`,
    ],
    [
      'an instance that does not decode',
      { instance: 'not-XDR' },
      'the contract instance in the reply does not decode',
    ],
    [
      'the code entry of other code',
      { code: codeXdr(WASM) },
      `${other} code entry asked for`,
    ],
    [
      'an instance where the code entry belongs',
      { code: instanceXdr(LIVE) },
      `${other} code entry asked for`,
    ],
    [
      'a code entry that does not decode',
      { code: 'not-XDR' },
      'the code entry in the reply does not decode',
    ],
    [
      'a code entry with no data',
      { code: undefined },
      'the code entry in the reply does not decode',
    ],
  ]
  it.each(cases)('refuses %s', async (_name, over, reason) => {
    const { fetcher } = fakeRpc(codeReply(over))
    const read = await readLiveTabCode(TESTNET_NET, FIRST_TAB, fetcher)
    expect(read).toEqual({ ok: false, contractId: FIRST_TAB, error: reason })
    expect(() => checkLiveTabCode(planOf(), read)).toThrow(
      `Could not read the code of the XLM balance contract ${FIRST_TAB}: ${reason}. Nothing was deployed.`
    )
  })

  it('refuses a good body under a failed HTTP status', async () => {
    const good = fakeRpc(codeReply()).fetcher
    const failing = (async (url: string, init: RequestInit) =>
      new Response(await (await good(url, init)).text(), {
        status: 503,
      })) as typeof fetch
    expect(await readLiveTabCode(TESTNET_NET, FIRST_TAB, failing)).toEqual({
      ok: false,
      contractId: FIRST_TAB,
      error: 'getNetwork: http 503',
    })
  })
})

/** What a ledger number in a reply must never be. */
const NOT_LEDGERS = [null, '0', '4000000', true, false, -1, 1.5, 2 ** 53, {}]

describe('the ledger numbers of the live code read', () => {
  it('refuses a reply whose ledger number is not one, and names the field', async () => {
    for (const field of ['latestLedger', 'liveUntilLedgerSeq']) {
      for (const value of [...NOT_LEDGERS, undefined]) {
        const { fetcher } = fakeRpc(codeReply({ [field]: value }))
        const read = await readLiveTabCode(TESTNET_NET, FIRST_TAB, fetcher)
        expect(
          () => checkLiveTabCode(planOf(), read),
          `${field} ${JSON.stringify(value)}`
        ).toThrow(
          `Could not read the code of the XLM balance contract ${FIRST_TAB}: ${field} in the reply is not a ledger number. Nothing was deployed.`
        )
      }
    }
  })

  it('never passes a lifetime that is not a number', () => {
    for (const over of [
      { latestLedger: NaN },
      { codeLiveUntil: NaN },
      { latestLedger: undefined as never },
      { codeLiveUntil: undefined as never },
    ]) {
      expect(() => checkLiveTabCode(planOf(), live(over))).toThrow(
        /Nothing was deployed\.$/
      )
    }
  })
})

describe('the command', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const env = {
    QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
    NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
    NEXT_PUBLIC_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
    NEXT_PUBLIC_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  }
  const IDENTITY = 'qt-v2-v3-deployer'

  const TX: TxRecord = { hash: '1'.repeat(64), ledger: 5, feeCharged: '100' }

  /** What a contract deployed as planned answers to each read. */
  const asPlanned = (fn: string, args: string[]) => {
    const plan = planOf()
    if (fn === 'config')
      return {
        acceptor_keys: [plan.acceptorKeyHex],
        max_balance: '2000000000',
        min_deposit: '10000000',
        token: usdc.sac,
        treasury: KEYS.treasury,
      }
    if (fn === 'get_role_member')
      return KEYS[args[1] as 'pauser' | 'upgrader' | 'settler']
    return {
      schema_version: 1,
      get_admin: KEYS.admin,
      paused: false,
      get_existing_roles: ['upgrader', 'pauser', 'settler'],
      get_role_member_count: 1,
    }[fn]
  }

  type Step = { step: string; configDir?: string; source?: string }

  /** The CLI's failure when the network holds no contract at the address. */
  const notFound = (id: string) => new Error(notDeployedError(id))

  const absent = (): unknown => {
    throw notFound(NEW_TAB)
  }
  const NO_INSTANCE: LiveTabCode = {
    ok: false,
    contractId: NEW_TAB,
    error: 'no contract instance on the network',
  }

  /** Runs the command with every network and key step replaced by a recorder. */
  async function runWith(
    read: LiveTabCode | typeof fetch,
    extra: string[] = [],
    {
      signer = KEYS.deployer,
      deployed: answer = absent,
      computedId = NEW_TAB,
      state = deployed(),
      rpcUrl = env.NEXT_PUBLIC_SOROBAN_RPC_URL,
      settings = {},
      tokenRead,
      ownCode,
      submitted,
      tabs,
      tabsText,
      blocked = false,
    }: {
      signer?: string
      /** What the network answers to a read of the new contract. */
      deployed?: (fn: string, args: string[]) => unknown
      /** What the address calculation answers. */
      computedId?: string | (() => never)
      /** A failing read of the token contract. */
      tokenRead?: () => never
      /** The set's deployment record. */
      state?: DeployState
      rpcUrl?: string
      /** Further environment settings. */
      settings?: Record<string, string>
      /** What the read of the new contract's own code answers. */
      ownCode?: LiveTabCode | typeof fetch
      /** The deploy's transaction; without it the run stops at the deploy. */
      submitted?: TxRecord | (() => never)
      /** The set's `token-tabs.json` before the run. */
      tabs?: TokenTabsState
      /** The text of that file instead. */
      tabsText?: string
      /** A folder stands where the record's temporary file goes. */
      blocked?: boolean
    } = {}
  ) {
    const keys = mkdtempSync(join(tmpdir(), 'token-tab-'))
    dirs.push(keys)
    const stateFile = join(keys, 'state.json')
    writeFileSync(stateFile, JSON.stringify(state))
    const setDir = join(keys, 'v3')
    const tabsPath = join(setDir, 'token-tabs.json')
    const identity = join(setDir, 'identity')
    if (tabs) {
      mkdirSync(identity, { recursive: true })
      writeFileSync(join(identity, 'any.toml'), '', { mode: 0o644 })
      chmodSync(identity, 0o755)
      chmodSync(setDir, 0o755)
      writeFileSync(tabsPath, tabsText ?? JSON.stringify(tabs))
    }
    if (blocked) mkdirSync(`${tabsPath}.tmp`)
    /** Every file under the key directory, with its content. */
    const files = () =>
      (readdirSync(keys, { recursive: true, withFileTypes: true }) as Dirent[])
        .map((f) => join(f.parentPath, f.name))
        .sort()
        .map((f) => [f, statSync(f).isFile() ? readFileSync(f, 'utf8') : 'dir'])
    const modes = () =>
      [setDir, identity, join(identity, 'any.toml')].map((f) =>
        existsSync(f) ? (statSync(f).mode & 0o777).toString(8) : null
      )
    const before = files()
    let isDeployed = false
    /** The record on disk at the first read of the new contract. */
    let recordAtRead: TokenTabsState | undefined
    const steps: Step[] = []
    const deps: TokenTabDeps = {
      readLiveTabCode: async (net, contractId) => {
        steps.push({ step: `read ${contractId}` })
        const planned = isDeployed || answer === asPlanned
        const own =
          (planned || answer !== absent) && ownCode
            ? ownCode
            : planned
              ? live({ contractId: NEW_TAB })
              : NO_INSTANCE
        const reply = contractId === NEW_TAB ? own : read
        // A fetcher stands for the RPC server: the tool's own read runs.
        return typeof reply === 'function'
          ? readLiveTabCode(net, contractId, reply)
          : reply
      },
      view: ((
        ctx: CliContext,
        id: string,
        source: string,
        fn: string,
        args: string[] = []
      ) => {
        steps.push({ step: `view ${fn}`, configDir: ctx.configDir, source })
        if (id === usdc.sac) tokenRead?.()
        if (id === usdc.sac)
          return fn === 'decimals' ? 7 : `USDC:${usdc.issuer}`
        recordAtRead ??= existsSync(tabsPath)
          ? (JSON.parse(readFileSync(tabsPath, 'utf8')) as TokenTabsState)
          : undefined
        return isDeployed ? asPlanned(fn, args) : answer(fn, args)
      }) as TokenTabDeps['view'],
      cli: ((ctx: CliContext, args: string[]) => {
        const at = args.indexOf('--source')
        steps.push({
          step: `cli ${args.slice(0, 3).join(' ')}`,
          configDir: ctx.configDir,
          source: at === -1 ? undefined : args[at + 1],
        })
        return {
          stdout: typeof computedId === 'function' ? computedId() : computedId,
          txHash: null,
        }
      }) as TokenTabDeps['cli'],
      submit: (async (ctx: CliContext, args: string[]) => {
        const at = args.indexOf('--source')
        steps.push({
          step: `submit ${args.slice(0, 2).join(' ')}`,
          configDir: ctx.configDir,
          source: args[at + 1],
        })
        if (!submitted) throw new Error('stop after the deploy step')
        if (typeof submitted === 'function') return submitted()
        isDeployed = true
        return { stdout: NEW_TAB, txHash: submitted.hash, tx: submitted }
      }) as TokenTabDeps['submit'],
      keyAddress: ((ctx: CliContext, name: string) => {
        steps.push({
          step: 'key address',
          configDir: ctx.configDir,
          source: name,
        })
        return signer
      }) as TokenTabDeps['keyAddress'],
      restrictKeyFiles: (dir: string) => {
        mkdirSync(dir, { recursive: true })
        steps.push({ step: 'restrict key files', configDir: dir })
      },
    }
    const argv = [
      '--set',
      'v3',
      '--token',
      'usdc',
      '--live-tab',
      FIRST_TAB,
      '--wasm-hash',
      LIVE,
      '--keys-dir',
      keys,
      '--state-file',
      stateFile,
      ...extra,
    ]
    const lines: string[] = []
    const print = vi.spyOn(console, 'log').mockImplementation((line) => {
      lines.push(String(line))
    })
    const outcome = await main(
      argv,
      { ...env, NEXT_PUBLIC_SOROBAN_RPC_URL: rpcUrl, ...settings },
      deps
    )
      .then(
        () => 'done',
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      )
      .finally(() => print.mockRestore())
    /** A step that reaches the key directory or names an identity. */
    const usesKeys = (s: Step) =>
      s.source === IDENTITY ||
      (s.configDir !== undefined && s.configDir.startsWith(keys))
    const saved =
      existsSync(tabsPath) && tabsText === undefined
        ? (JSON.parse(readFileSync(tabsPath, 'utf8')) as TokenTabsState)
        : null
    return {
      steps,
      outcome,
      usesKeys,
      keys,
      lines,
      saved,
      recordAtRead,
      modes: modes(),
      wrote: JSON.stringify(before) !== JSON.stringify(files()),
    }
  }

  it('without --submit, reads keylessly: no identity, no key directory, nothing sent', async () => {
    const { steps, outcome, usesKeys } = await runWith(live())
    expect(outcome).toBe('done')
    expect(steps[0]!.step).toBe(`read ${FIRST_TAB}`)
    expect(steps.filter(usesKeys)).toEqual([])
    const reads = steps.filter((s) => s.source !== undefined)
    expect(reads.length).toBeGreaterThan(0)
    for (const s of reads) expect(s.source, s.step).toBe(KEYS.deployer)
    expect(
      steps.some((s) => /^(submit|key address|restrict)/.test(s.step))
    ).toBe(false)
  })

  it('without --submit, refuses keylessly when the check refuses', async () => {
    const { steps, outcome } = await runWith(
      live({ codeLiveUntil: LATEST + 1_906_034 })
    )
    expect(outcome).toMatch(
      /more than 2000000 are needed.*Nothing was deployed\.$/
    )
    expect(steps).toEqual([{ step: `read ${FIRST_TAB}` }])
  })

  it('with --submit, checks the live code first and uses the identity only after every check', async () => {
    const { steps, outcome, usesKeys } = await runWith(live(), ['--submit'])
    expect(outcome).toBe(
      `contract deploy: cli. The deploy may have been sent: run again without --submit to see whether ${NEW_TAB} exists.`
    )
    expect(steps[0]!.step).toBe(`read ${FIRST_TAB}`)
    expect(
      steps.map((s) => s.step).filter((s) => s.startsWith('read'))
    ).toEqual([`read ${FIRST_TAB}`, `read ${NEW_TAB}`])
    const firstKeyUse = steps.findIndex(usesKeys)
    // The last check is the keyless read whether the contract exists.
    const lastCheck = steps
      .map((s) => s.step)
      .lastIndexOf('view schema_version')
    expect(lastCheck).toBeGreaterThan(0)
    expect(firstKeyUse).toBeGreaterThan(lastCheck)
    expect(steps.slice(0, firstKeyUse).filter(usesKeys)).toEqual([])
    expect(steps.slice(firstKeyUse).map((s) => s.step)).toEqual([
      'restrict key files',
      'key address',
      'submit contract deploy',
    ])
    expect(steps.at(-1)!.source).toBe(IDENTITY)
  })

  it('with --submit, deploys nothing when the check refuses', async () => {
    for (const read of [
      live({ wasmHash: WASM }),
      live({ codeLiveUntil: LATEST + 200_000 }),
      { ok: false, contractId: FIRST_TAB, error: 'timeout' } as LiveTabCode,
    ]) {
      const { steps, outcome } = await runWith(read, ['--submit'])
      expect(outcome).toMatch(/Nothing was deployed\.$/)
      expect(steps).toEqual([{ step: `read ${FIRST_TAB}` }])
    }
  })

  it('refuses a malformed ledger number before any key use, with or without --submit', async () => {
    for (const field of ['latestLedger', 'liveUntilLedgerSeq']) {
      for (const value of NOT_LEDGERS) {
        for (const extra of [[], ['--submit']]) {
          const { steps, outcome } = await runWith(
            fakeRpc(codeReply({ [field]: value })).fetcher,
            extra
          )
          expect(outcome).toContain(`${field} in the reply is not a ledger`)
          expect(steps).toEqual([{ step: `read ${FIRST_TAB}` }])
        }
      }
    }
  })

  it('prints the XLM balance contract, the class of the RPC setting and the network before any read', async () => {
    const { lines } = await runWith({
      ok: false,
      contractId: FIRST_TAB,
      error: 'timeout',
    })
    expect(lines).toEqual([
      '[token-tab v3 TESTNET] network: TESTNET',
      '[token-tab v3 TESTNET] RPC setting: testnet',
      `[token-tab v3 TESTNET] live XLM balance contract: ${FIRST_TAB}`,
    ])
  })

  it('refuses a record that names another XLM balance contract, before any read', async () => {
    const state = deployed({
      contracts: { tab: { id: NEW_TAB, salt: 'c'.repeat(64), tx: null } },
    })
    for (const extra of [[], ['--submit']]) {
      const { steps, outcome } = await runWith(live(), extra, { state })
      expect(outcome).toMatch(/^--live-tab is not .*Nothing was deployed\.$/)
      expect(steps).toEqual([])
    }
  })

  it('refuses a loopback RPC host with --submit, and says so in a dry run', async () => {
    for (const host of ['localhost:8000', '127.0.0.1:8000', '[::1]:8000']) {
      const rpcUrl = `http://${host}/rpc`
      const sent = await runWith(live(), ['--submit'], { rpcUrl })
      expect(sent.outcome).toBe(
        '--submit refuses a loopback RPC host: it is not the public network. Nothing was deployed.'
      )
      expect(sent.steps).toEqual([])
      const dry = await runWith(live(), [], { rpcUrl })
      expect(dry.outcome).toBe('done')
      expect(dry.lines).toContain(
        '[token-tab v3 TESTNET] RPC setting: loopback (not the public network, --submit refuses it)'
      )
      // Neither the host nor the port of the setting is shown.
      for (const { lines, outcome } of [sent, dry])
        expect([...lines, outcome].join('\n')).not.toMatch(
          /localhost|127\.0|::1|8000/
        )
    }
  })

  it('names a setting the network guard refuses, never its value', async () => {
    const good = env.NEXT_PUBLIC_SOROBAN_RPC_URL
    const cases: Array<[Record<string, string>, string[]]> = [
      [{ STELLAR_RPC_URL: 'MARKER' }, ['INVALID_URL: STELLAR_RPC_URL']],
      [
        { HORIZON_URL: 'https://MARKER.example.test' },
        ['UNTRUSTED_URL: HORIZON_URL'],
      ],
      [
        { NEXT_PUBLIC_STELLAR_RPC_URL: `${good}/MARKER` },
        [
          'CONFLICTING_URL: NEXT_PUBLIC_STELLAR_RPC_URL, NEXT_PUBLIC_SOROBAN_RPC_URL',
        ],
      ],
      [
        { NEXT_PUBLIC_STELLAR_NETWORK: 'MARKER' },
        ['NOT_TESTNET: NEXT_PUBLIC_STELLAR_NETWORK'],
      ],
      [
        { STELLAR_NETWORK: 'MARKER' },
        [
          'CONFLICTING_NETWORK: NEXT_PUBLIC_STELLAR_NETWORK, STELLAR_NETWORK',
          'NOT_TESTNET: STELLAR_NETWORK',
        ],
      ],
      [
        { NETWORK_PASSPHRASE: 'MARKER' },
        [
          'CONFLICTING_PASSPHRASE: NETWORK_PASSPHRASE, NEXT_PUBLIC_NETWORK_PASSPHRASE',
          'UNKNOWN_PASSPHRASE: NETWORK_PASSPHRASE',
        ],
      ],
      [
        { QUILLTIP_NETWORK_GUARD_OPT_IN: 'MARKER' },
        ['OPT_IN_MISMATCH: QUILLTIP_NETWORK_GUARD_OPT_IN'],
      ],
      [
        { CONVEX_DEPLOY_KEY: 'MARKER' },
        ['CONVEX_KEY_FOR_STELLAR_ONLY: CONVEX_DEPLOY_KEY'],
      ],
    ]
    for (const [settings, faults] of cases) {
      const { steps, outcome, lines } = await runWith(live(), ['--submit'], {
        settings,
      })
      expect(outcome).toBe(
        [
          'The network guard refused these settings (values are not shown). Nothing was deployed.',
          ...faults.map((fault) => `  ${fault}`),
        ].join('\n')
      )
      expect(steps).toEqual([])
      expect(lines).toEqual([])
    }
  })

  const SECRET_URL = `${env.NEXT_PUBLIC_SOROBAN_RPC_URL}/?key=MARKER`
  /** The setting as given and as a URL client can print it. */
  const URL_FORMS: Array<[string, string]> = [
    [SECRET_URL, SECRET_URL],
    [
      SECRET_URL.replace('https://soroban-testnet', 'HTTPS://SOROBAN-TESTNET'),
      SECRET_URL.replace('.org/', '.org:443/'),
    ],
  ]

  it('never shows or records the RPC URL when the code read-back fails', async () => {
    for (const [rpcUrl, quoted] of URL_FORMS) {
      const { outcome, lines, saved } = await runWith(live(), ['--submit'], {
        rpcUrl,
        deployed: asPlanned,
        ownCode: (async () => {
          throw new TypeError(`error sending request for url (${quoted})`)
        }) as typeof fetch,
      })
      expect(outcome).toBe(
        `The read-back does not match the plan:\n  code hash: expected "${LIVE}", read "unread: getNetwork: transport"`
      )
      expect(saved!.tokens.usdc!.verify.ok).toBe(false)
      expect(JSON.stringify([outcome, lines, saved])).not.toMatch(/MARKER/)
    }
  })

  it('never shows or records the RPC URL when a read of the CLI or a deploy fails', async () => {
    for (const [rpcUrl, quoted] of URL_FORMS) {
      const fail = () => {
        throw new Error(`stellar failed:\n❌ error: transport (${quoted})\n`)
      }
      const first = await runWith(live(), ['--submit'], {
        rpcUrl,
        deployed: fail,
      })
      expect(first.outcome).toContain('is deployed: schema_version: cli.')
      const later = await runWith(live(), ['--submit'], {
        rpcUrl,
        deployed: fail,
        ownCode: live({ contractId: NEW_TAB }),
      })
      expect(later.outcome).toContain('read "unread: config: cli"')
      const token = await runWith(live(), ['--submit'], {
        rpcUrl,
        tokenRead: fail,
      })
      expect(token.outcome).toBe(
        'Could not read decimals: cli. Nothing was deployed.'
      )
      const id = await runWith(live(), ['--submit'], {
        rpcUrl,
        computedId: fail,
      })
      expect(id.outcome).toBe(
        'Could not read contract id: cli. Nothing was deployed.'
      )
      const sent = await runWith(live(), ['--submit'], {
        rpcUrl,
        submitted: fail,
      })
      expect(sent.outcome).toContain('contract deploy: cli. The deploy may')
      for (const { outcome, lines, saved } of [first, later, token, id, sent])
        expect(JSON.stringify([outcome, lines, saved])).not.toMatch(/MARKER/)
    }
  })

  it('says whether a failed deploy step was sent', async () => {
    for (const [error, expected] of [
      [
        new RpcError('getNetwork', 'http 503'),
        'getNetwork: http 503. Nothing was deployed.',
      ],
      [
        new TransactionError('Transaction ab was submitted, outcome unread.'),
        'Transaction ab was submitted, outcome unread.',
      ],
    ] as Array<[Error, string]>) {
      const { outcome } = await runWith(live(), ['--submit'], {
        submitted: () => {
          throw error
        },
      })
      expect(outcome).toBe(expected)
    }
  })

  it('never prints or deploys a role that is not a public address', async () => {
    const { steps, outcome, lines } = await runWith(live(), ['--submit'], {
      state: deployed({ keys: { ...KEYS, treasury: 'MARKER' } }),
    })
    expect(outcome).toBe(
      'The record of set v3 holds no public address for treasury. Nothing was deployed.'
    )
    expect(steps).toEqual([])
    expect(lines).toEqual([])
  })

  it('says in the plan that the fee rate comes from the code, and prints no rate', async () => {
    const { lines } = await runWith(live())
    expect(lines.filter((l) => /\bfee\b/.test(l))).toEqual([
      `[token-tab v3 TESTNET] fee rate: set by the contract code ${LIVE}, not by an argument; a balance contract has no read that answers it, so it cannot be shown here`,
    ])
    expect(constructorArgs(planOf()).join(' ')).not.toMatch(/fee|bps/)
  })

  it('writes no file in a dry run, whether the contract exists or not', async () => {
    for (const exists of [false, true]) {
      const { outcome, wrote, saved, lines } = await runWith(
        live(),
        [],
        exists ? { deployed: asPlanned } : {}
      )
      expect(outcome).toBe('done')
      expect(wrote).toBe(false)
      expect(saved).toBe(null)
      expect(lines.some((l) => l.includes('BALANCE_CONTRACTS='))).toBe(exists)
    }
    // A failed read-back leaves the record as it was, too.
    const wrong = await runWith(live(), [], {
      deployed: asPlanned,
      ownCode: live({ contractId: NEW_TAB, wasmHash: WASM }),
    })
    expect(wrong.outcome).toContain('code hash: expected')
    expect(wrong.wrote).toBe(false)
  })

  it('with --submit, records the code hash the new contract itself runs', async () => {
    const { steps, outcome, saved } = await runWith(live(), ['--submit'], {
      submitted: TX,
    })
    expect(outcome).toBe('done')
    expect(steps.map((s) => s.step)).toContain(`read ${NEW_TAB}`)
    expect(saved!.tokens.usdc).toMatchObject({
      id: NEW_TAB,
      wasmHash: LIVE,
      tx: TX,
      verify: { ok: true },
    })
  })

  it('never records the named hash for a contract that runs other code or was not read', async () => {
    for (const [ownCode, wasmHash] of [
      [live({ contractId: NEW_TAB, wasmHash: WASM }), WASM],
      [{ ok: false, contractId: NEW_TAB, error: 'timeout' }, null],
    ] as Array<[LiveTabCode, string | null]>) {
      for (const run of [{ submitted: TX }, { deployed: asPlanned }]) {
        const { outcome, saved } = await runWith(live(), ['--submit'], {
          ...run,
          ownCode,
        })
        expect(outcome).toContain(`code hash: expected "${LIVE}", read`)
        expect(saved!.tokens.usdc).toMatchObject({
          id: NEW_TAB,
          wasmHash,
          verify: { ok: false },
        })
      }
    }
  })

  /** The set's record with a USDC contract at `id`. */
  const recordedAt = (id: string): TokenTabsState => ({
    version: 1,
    set: 'v3',
    network: 'TESTNET',
    tokens: {
      usdc: {
        tokenId: 'usdc',
        tokenContract: usdc.sac,
        id,
        salt: 'f'.repeat(64),
        wasmHash: LIVE,
        commit: 'd'.repeat(40),
        tx: TX,
        verify: { at: '2026-01-01T00:00:00.000Z', checks: [], ok: true },
      },
    },
  })

  it('refuses when the record holds the token at another address, before the deployed read', async () => {
    for (const extra of [[], ['--submit']]) {
      for (const deployedRead of [{}, { deployed: asPlanned }]) {
        const { steps, outcome, usesKeys, wrote, saved } = await runWith(
          live(),
          extra,
          { ...deployedRead, tabs: recordedAt(FIRST_TAB) }
        )
        expect(outcome).toBe(
          `Set v3 already has a usdc balance contract in token-tabs.json at another address (tokens.usdc.id), not ${NEW_TAB}. Nothing was deployed.`
        )
        expect(steps.at(-1)!.step).toBe('cli contract id wasm')
        expect(steps.filter(usesKeys)).toEqual([])
        // Only the earlier pass changes: it stays at its address, unread.
        expect(wrote).toBe(extra.length > 0)
        expect(saved!.tokens.usdc).toMatchObject({
          id: FIRST_TAB,
          verify: { ok: extra.length === 0 },
        })
      }
    }
  })

  it('keeps the recorded transaction only for the contract at the same address', async () => {
    const same = await runWith(live(), ['--submit'], {
      deployed: asPlanned,
      tabs: recordedAt(NEW_TAB),
    })
    expect(same.outcome).toBe('done')
    expect(same.saved!.tokens.usdc!.tx).toEqual(TX)
    const none = await runWith(live(), ['--submit'], { deployed: asPlanned })
    expect(none.saved!.tokens.usdc!.tx).toBe(null)
    const other = await runWith(live(), ['--submit'], {
      deployed: asPlanned,
      tabs: recordedAt(FIRST_TAB),
    })
    expect(other.saved!.tokens.usdc).toMatchObject({ id: FIRST_TAB, tx: TX })
  })

  it('records a failed code check before any read of other code, over an earlier passing record', async () => {
    for (const readable of [true, false]) {
      const { steps, outcome, saved, recordAtRead } = await runWith(
        live(),
        ['--submit'],
        {
          tabs: recordedAt(NEW_TAB),
          ownCode: live({ contractId: NEW_TAB, wasmHash: WASM }),
          deployed: readable
            ? asPlanned
            : () => {
                throw new Error('unknown function config')
              },
        }
      )
      expect(outcome).toContain(`code hash: expected "${LIVE}", read "${WASM}"`)
      const failedCode = {
        id: NEW_TAB,
        wasmHash: WASM,
        tx: TX,
        verify: {
          ok: false,
          checks: expect.arrayContaining([
            expect.objectContaining({ name: 'code hash', ok: false }),
          ]),
        },
      }
      expect(recordAtRead!.tokens.usdc).toMatchObject(failedCode)
      expect(saved!.tokens.usdc).toMatchObject(failedCode)
      // Every read of the interface is a check, the ones that threw too.
      const checks = saved!.tokens.usdc!.verify.checks
      expect(checks).toHaveLength(14)
      expect(checks.filter((c) => c.ok)).toHaveLength(readable ? 13 : 2)
      expect(
        steps.some((s) => /^(submit|key address|restrict)/.test(s.step))
      ).toBe(false)
    }
  })

  it('records an earlier pass as unread at once when the code and the contract are not read', async () => {
    const unreadable = {
      tabs: recordedAt(NEW_TAB),
      ownCode: {
        ok: false,
        contractId: NEW_TAB,
        error: 'getLedgerEntries: http 503',
      } as LiveTabCode,
      deployed: () => {
        throw new Error('request timed out')
      },
    }
    const sent = await runWith(live(), ['--submit'], unreadable)
    expect(sent.outcome).toBe(
      `Could not tell whether the balance contract ${NEW_TAB} is deployed: schema_version: cli. Nothing was deployed.`
    )
    const unread = {
      id: NEW_TAB,
      wasmHash: null,
      tx: TX,
      verify: {
        ok: false,
        checks: [
          {
            name: 'code hash',
            expected: `"${LIVE}"`,
            actual: '"unread"',
            ok: false,
          },
        ],
      },
    }
    // Already on disk when the contract is first read.
    expect(sent.recordAtRead!.tokens.usdc).toMatchObject(unread)
    expect(sent.saved!.tokens.usdc).toMatchObject(unread)
    expect(sent.saved!.tokens.usdc!.verify.at).not.toBe(
      '2026-01-01T00:00:00.000Z'
    )
    expect(
      balanceContractsValue({
        registry,
        first: planOf().first,
        recorded: sent.saved!.tokens,
      })
    ).toBe(`xlm:${FIRST_TAB}`)
    expect(sent.steps.filter(sent.usesKeys)).toEqual([])
    // A dry run writes nothing, here too.
    const dry = await runWith(live(), [], unreadable)
    expect(dry.outcome).toBe(sent.outcome)
    expect(dry.wrote).toBe(false)
  })

  it('leaves an earlier pass unread when a run with --submit stops early', async () => {
    const fail = (): never => {
      throw new Error('request timed out')
    }
    const noRead = { ok: false, contractId: FIRST_TAB, error: 'timeout' }
    const stops: Array<
      [string, RegExp, LiveTabCode, Parameters<typeof runWith>[2]]
    > = [
      [
        'a loopback RPC host',
        /^--submit refuses a loopback/,
        live(),
        { rpcUrl: 'http://localhost:8000/rpc' },
      ],
      [
        'a record of another XLM balance contract',
        /^--live-tab is not/,
        live(),
        {
          state: deployed({
            contracts: { tab: { id: NEW_TAB, salt: 'c'.repeat(64), tx: null } },
          }),
        },
      ],
      [
        'the live code read',
        /^Could not read the code/,
        noRead as LiveTabCode,
        {},
      ],
      [
        'the code lifetime',
        /are needed/,
        live({ codeLiveUntil: LATEST + 200_000 }),
        {},
      ],
      [
        'the token check',
        /^Could not read decimals/,
        live(),
        { tokenRead: fail },
      ],
      [
        'the address calculation',
        /^Could not read contract id/,
        live(),
        { computedId: fail },
      ],
    ]
    for (const [name, reason, read, options] of stops) {
      const tabs = recordedAt(NEW_TAB)
      const sent = await runWith(read, ['--submit'], { ...options, tabs })
      expect(sent.outcome, name).toMatch(reason)
      expect(sent.saved!.tokens.usdc, name).toMatchObject({
        id: NEW_TAB,
        wasmHash: null,
        tx: TX,
        verify: {
          ok: false,
          checks: [{ name: 'code hash', actual: '"unread"', ok: false }],
        },
      })
      expect(sent.steps.filter(sent.usesKeys), name).toEqual([])
      // A dry run changes nothing, wherever it stops.
      const dry = await runWith(read, [], { ...options, tabs })
      expect(dry.wrote, name).toBe(false)
      expect(dry.saved, name).toEqual(tabs)
    }
  })

  it('stops before any read when the earlier pass cannot be marked unread', async () => {
    const tabs = recordedAt(NEW_TAB)
    const sent = await runWith(live(), ['--submit'], { tabs, blocked: true })
    expect(sent.outcome).toBe(
      `Could not write the record ${join(sent.keys, 'v3', 'token-tabs.json')}. The run stopped.`
    )
    expect(sent.steps).toEqual([])
    expect(sent.lines).toEqual([])
    // As true as it was before the run, which checked nothing.
    expect(sent.saved).toEqual(tabs)
  })

  it('carries an earlier transaction over only when every field has its shape', async () => {
    const carried = async (tx: unknown) => {
      const tabs = recordedAt(NEW_TAB)
      tabs.tokens.usdc!.tx = tx as TxRecord
      const { saved } = await runWith(live(), ['--submit'], {
        tabs,
        deployed: asPlanned,
      })
      return saved!.tokens.usdc!
    }
    const unknown = (): never => {
      throw new Error('request timed out')
    }
    for (const tx of [
      { ...TX, ledger: 'MARKER' },
      { ...TX, ledger: 0 },
      { ...TX, hash: `${TX.hash}1` },
      { ...TX, feeCharged: 'MARKER' },
      { hash: TX.hash, ledger: TX.ledger },
      'MARKER',
      [],
    ]) {
      // In a new pass, and in a record that stays unread.
      expect(await carried(tx)).toMatchObject({
        tx: null,
        verify: { ok: true },
      })
      const stopped = await runWith(live(), ['--submit'], {
        tabs: {
          ...recordedAt(NEW_TAB),
          tokens: {
            usdc: {
              ...recordedAt(NEW_TAB).tokens.usdc!,
              tx: tx as TxRecord,
            },
          },
        },
        tokenRead: unknown,
      })
      expect(stopped.saved!.tokens.usdc).toMatchObject({
        tx: null,
        verify: { ok: false },
      })
    }
    // A field the record does not have is left out.
    const extra = await carried({ ...TX, other: 'MARKER' })
    expect(extra.tx).toEqual(TX)
  })

  it('names the file and the field of a record it refuses, never the value', async () => {
    const tabs = recordedAt(NEW_TAB)
    const file = (r: { keys: string }, name: string) => join(r.keys, name)
    for (const field of ['set', 'network'] as const) {
      const inTabs = await runWith(live(), [], {
        tabs: { ...tabs, [field]: 'MARKER' },
      })
      expect(inTabs.outcome).toBe(
        `${file(inTabs, 'v3/token-tabs.json')} is not the record of set v3 on TESTNET: its field "${field}" differs.`
      )
      const inState = await runWith(live(), [], {
        state: deployed({ [field]: 'MARKER' }),
      })
      expect(inState.outcome).toBe(
        `${file(inState, 'state.json')} is not the record of set v3 on TESTNET: its field "${field}" differs.`
      )
    }
    const text = await runWith(live(), [], { tabs, tabsText: 'MARKER' })
    expect(text.outcome).toBe(
      `${file(text, 'v3/token-tabs.json')} is not valid JSON.`
    )
  })

  it('keeps a number where a yes or no belongs as unexpected', async () => {
    for (const paused of [0, 1]) {
      const { saved } = await runWith(live(), ['--submit'], {
        deployed: (fn, args) =>
          fn === 'paused' ? paused : asPlanned(fn, args),
        ownCode: live({ contractId: NEW_TAB }),
      })
      expect(
        saved!.tokens.usdc!.verify.checks.find((c) => c.name === 'paused')
      ).toEqual({
        name: 'paused',
        expected: 'false',
        actual: '"unexpected"',
        ok: false,
      })
    }
  })

  it('changes no folder or file mode and uses no key for a contract already deployed', async () => {
    for (const ownCode of [
      live({ contractId: NEW_TAB }),
      live({ contractId: NEW_TAB, wasmHash: WASM }),
    ]) {
      const { steps, modes, usesKeys, saved } = await runWith(
        live(),
        ['--submit'],
        { tabs: recordedAt(NEW_TAB), deployed: asPlanned, ownCode }
      )
      expect(saved!.tokens.usdc!.verify.at).not.toBe('2026-01-01T00:00:00.000Z')
      expect(modes).toEqual(['755', '755', '644'])
      expect(steps.filter(usesKeys)).toEqual([])
    }
    // The folder is made when there is none, without the key step.
    const fresh = await runWith(live(), ['--submit'], { deployed: asPlanned })
    expect(fresh.outcome).toBe('done')
    expect(fresh.modes).toEqual(['700', null, null])
    expect(fresh.steps.filter(fresh.usesKeys)).toEqual([])
  })

  it('reads "Contract not found" for the address as not deployed', async () => {
    const { steps, outcome } = await runWith(live())
    expect(outcome).toBe('done')
    expect(steps.at(-1)!.step).toBe('view schema_version')
  })

  it('knows the exact error the CLI prints for a contract the network does not hold', () => {
    expect(notDeployedError(NEW_TAB)).toBe(
      `stellar contract invoke failed:\n❌ error: Contract not found: ${NEW_TAB}\n`
    )
  })

  it('refuses when the deployed read fails for any other reason, with or without --submit', async () => {
    const exact = notDeployedError(NEW_TAB)
    for (const failure of [
      // The phrase for this address, quoted inside another failure.
      new Error(
        `stellar contract invoke failed:\n❌ error: request timed out after receiving "Contract not found: ${NEW_TAB}"\n`
      ),
      new Error(`${exact}❌ error: request timed out\n`),
      new Error(`❌ error: request timed out\n${exact}`),
      new Error(exact.replace(NEW_TAB, `${NEW_TAB}A`)),
      new Error(exact.trimEnd()),
      new Error('stellar contract invoke failed:\n❌ error: request timed out'),
      new Error(
        'stellar contract invoke failed:\n❌ error: 503 Service Unavailable'
      ),
      new SyntaxError('Unexpected token < in JSON at position 0'),
      notFound(FIRST_TAB),
    ]) {
      for (const extra of [[], ['--submit']]) {
        const { steps, outcome, usesKeys } = await runWith(live(), extra, {
          deployed: () => {
            throw failure
          },
        })
        expect(outcome).toBe(
          `Could not tell whether the balance contract ${NEW_TAB} is deployed: schema_version: ${failure instanceof SyntaxError ? 'malformed' : 'cli'}. Nothing was deployed.`
        )
        expect(steps.at(-1)!.step).toBe('view schema_version')
        expect(steps.filter(usesKeys)).toEqual([])
        expect(
          steps.some((s) => /^(submit|key address|restrict)/.test(s.step))
        ).toBe(false)
      }
    }
  })

  it('refuses a deployed read that answers no version number', async () => {
    for (const version of [null, '1', true, 1.5]) {
      for (const extra of [[], ['--submit']]) {
        const { steps, outcome, usesKeys } = await runWith(live(), extra, {
          deployed: () => version,
        })
        expect(outcome, String(version)).toBe(
          `Could not tell whether the balance contract ${NEW_TAB} is deployed: schema_version did not answer with a number. Nothing was deployed.`
        )
        expect(steps.filter(usesKeys)).toEqual([])
      }
    }
  })

  it('refuses a computed address that is not a contract id, before the deployed read', async () => {
    for (const computedId of [
      '',
      'null',
      NEW_TAB.slice(0, -1),
      `${NEW_TAB} ${FIRST_TAB}`,
      `${NEW_TAB.slice(0, -1)}A`,
      KEYS.admin,
    ]) {
      for (const extra of [[], ['--submit']]) {
        const { steps, outcome, usesKeys } = await runWith(live(), extra, {
          computedId,
        })
        expect(outcome, computedId).toBe(
          'The address the balance contract will have could not be computed: the answer is not a contract id. Nothing was deployed.'
        )
        expect(steps.at(-1)!.step).toBe('cli contract id wasm')
        expect(steps.filter(usesKeys)).toEqual([])
      }
    }
  })

  it('with --submit, deploys nothing when the identity is not the recorded deployer', async () => {
    const { steps, outcome } = await runWith(live(), ['--submit'], {
      signer: KEYS.admin,
    })
    expect(outcome).toBe(
      `The identity ${IDENTITY} is ${KEYS.admin}, not the recorded deployer (keys.deployer). Nothing was deployed.`
    )
    expect(steps.some((s) => s.step.startsWith('submit'))).toBe(false)
    const unreadable = await runWith(live(), ['--submit'], { signer: 'MARKER' })
    expect(unreadable.outcome).toBe(
      `The identity ${IDENTITY} is not a public address, not the recorded deployer (keys.deployer). Nothing was deployed.`
    )
  })
})

describe('the read-back', () => {
  const plan = planOf()
  const config = {
    acceptor_keys: [plan.acceptorKeyHex],
    max_balance: '2000000000',
    min_deposit: '10000000',
    token: usdc.sac,
    treasury: KEYS.treasury,
  }

  it('passes on the planned config, in any key order', () => {
    expect(configCheck(plan, config).ok).toBe(true)
    expect(
      configCheck(plan, Object.fromEntries(Object.entries(config).reverse())).ok
    ).toBe(true)
  })

  it('keeps a field only when it has the shape the field must have', () => {
    const actual = (value: unknown) =>
      JSON.parse(configCheck(plan, value).actual) as unknown
    for (const [over, kept] of [
      [{ token: 'other' }, { token: 'unexpected' }],
      [{ treasury: `${KEYS.treasury}A` }, { treasury: 'unexpected' }],
      [{ max_balance: 2000000000 }, { max_balance: 'unexpected' }],
      [{ min_deposit: '10000000 ' }, { min_deposit: 'unexpected' }],
      [{ min_deposit: '1'.repeat(40) }, { min_deposit: 'unexpected' }],
      [
        { acceptor_keys: ['e'.repeat(64), plan.acceptorKeyHex] },
        { acceptor_keys: ['unexpected', plan.acceptorKeyHex] },
      ],
      [{ acceptor_keys: 'other' }, { acceptor_keys: 'unexpected' }],
      // A wrong value of the right shape is public, and is shown.
      [{ treasury: KEYS.admin }, { treasury: KEYS.admin }],
    ] as Array<[object, object]>)
      expect(actual({ ...config, ...over })).toEqual({ ...config, ...kept })
    const { token: _token, ...missing } = config
    for (const value of [
      { ...config, other: 1 },
      { ...missing, other: usdc.sac },
      missing,
      [],
      'other',
      7,
      null,
      undefined,
    ])
      expect(actual(value)).toBe('unexpected')
  })

  it('fails on another token, treasury, limit or acceptor key', () => {
    for (const wrong of [
      { token: xlm.sac },
      { treasury: KEYS.admin },
      { max_balance: '10000000000' },
      { min_deposit: '1' },
      { acceptor_keys: [] },
      { acceptor_keys: [plan.acceptorKeyHex, 'e'.repeat(64)] },
    ]) {
      expect(configCheck(plan, { ...config, ...wrong }).ok).toBe(false)
    }
    expect(configCheck(plan, null).ok).toBe(false)
  })

  it('checks the token contract is the registered asset', () => {
    const ok = tokenContractChecks(usdc, {
      decimals: 7,
      name: `USDC:${usdc.issuer}`,
    })
    expect(ok.every((c) => c.ok)).toBe(true)
    expect(
      tokenContractChecks(usdc, { decimals: 6, name: `USDC:${usdc.issuer}` })
        .filter((c) => !c.ok)
        .map((c) => c.name)
    ).toEqual(['usdc.decimals'])
    // The same code from another issuer is another asset.
    expect(
      tokenContractChecks(usdc, {
        decimals: 7,
        name: `USDC:${KEYS.admin}`,
      }).every((c) => c.ok)
    ).toBe(false)
    expect(
      tokenContractChecks(xlm, { decimals: 7, name: 'native' }).every(
        (c) => c.ok
      )
    ).toBe(true)
  })
})

describe('the setting it prints', () => {
  const rec = (over: Partial<TokenTabRecord> = {}): TokenTabRecord => ({
    tokenId: 'usdc',
    tokenContract: usdc.sac,
    id: NEW_TAB,
    salt: 'f'.repeat(64),
    wasmHash: WASM,
    commit: COMMIT,
    tx: null,
    verify: { at: '2026-01-01T00:00:00.000Z', checks: [], ok: true },
    ...over,
  })
  const first = { contractId: FIRST_TAB, tokenContract: xlm.sac }

  it('lists the first contract and each checked token, and the app reads it back', () => {
    const value = balanceContractsValue({
      registry,
      first,
      recorded: { usdc: rec() },
    })
    expect(value).toBe(`usdc:${NEW_TAB},xlm:${FIRST_TAB}`)
    expect(
      heldTokens(
        activeTokens({ network: 'TESTNET', balanceContracts: value })
      ).map((t) => [t.id, t.balanceContract])
    ).toEqual([
      ['usdc', NEW_TAB],
      ['xlm', FIRST_TAB],
    ])
    // It agrees with the single settings the set already has.
    expect(() =>
      activeTokens({
        network: 'TESTNET',
        balanceContracts: value,
        tabContractId: FIRST_TAB,
        tokenContractId: xlm.sac,
      })
    ).not.toThrow()
  })

  it('leaves out a contract whose read-back failed or whose token changed', () => {
    const cases: Array<Record<string, TokenTabRecord>> = [
      {},
      { usdc: rec({ verify: { at: '', checks: [], ok: false } }) },
      { usdc: rec({ tokenContract: xlm.sac }) },
    ]
    for (const recorded of cases) {
      expect(balanceContractsValue({ registry, first, recorded })).toBe(
        `xlm:${FIRST_TAB}`
      )
    }
  })
})

describe('registry and deployment values', () => {
  it('keeps the native limits equal to the main deployment values', () => {
    expect(xlm.balance.maxBalance).toBe(TAB_MAX_BALANCE)
    expect(xlm.balance.minDeposit).toBe(TAB_MIN_DEPOSIT)
    expect(xlm.minTip).toBe(CORE_MIN_TIP)
  })
})

describe('arguments', () => {
  const TAB = ['--live-tab', FIRST_TAB]
  const HASH = [...TAB, '--wasm-hash', LIVE]
  it('sends nothing unless --submit is given', () => {
    expect(
      parseArgs(['--set', 'v3', '--token', 'usdc', ...HASH, '--keys-dir', '/k'])
    ).toEqual({
      set: 'v3',
      token: 'usdc',
      liveTab: FIRST_TAB,
      wasmHash: LIVE,
      keysDir: '/k',
      submit: false,
      stateFile: undefined,
    })
    expect(
      parseArgs([
        '--submit',
        '--set=v3',
        '--token=usdc',
        `--live-tab=${FIRST_TAB}`,
        `--wasm-hash=${LIVE}`,
        '--keys-dir=/k',
      ]).submit
    ).toBe(true)
  })

  it('refuses without --wasm-hash, and names the flag', () => {
    for (const submit of [[], ['--submit']]) {
      expect(() =>
        parseArgs([
          '--set',
          'v3',
          '--token',
          'usdc',
          ...TAB,
          '--keys-dir',
          '/k',
          ...submit,
        ])
      ).toThrow(
        /^--wasm-hash is required: the hash of the code the live XLM balance contract runs\n/
      )
    }
    for (const bad of [WASM.toUpperCase(), 'e'.repeat(63), `0x${LIVE}`]) {
      expect(() =>
        parseArgs([
          '--set',
          'v3',
          '--token',
          'usdc',
          ...TAB,
          '--wasm-hash',
          bad,
          '--keys-dir',
          '/k',
        ])
      ).toThrow(/^--wasm-hash must be 64 lowercase hex digits\n/)
    }
  })

  it('refuses a value with a suffix whole, in both forms', () => {
    const good: Record<string, string> = {
      set: 'v3',
      token: 'usdc',
      'live-tab': FIRST_TAB,
      'wasm-hash': LIVE,
      'keys-dir': '/k',
      'state-file': '/s',
    }
    const argv = (over: Record<string, string>) =>
      Object.entries({ ...good, ...over }).map(([k, v]) => `--${k}=${v}`)
    expect(parseArgs(argv({})).wasmHash).toBe(LIVE)
    for (const name of Object.keys(good)) {
      for (const suffix of ['=junk', '=']) {
        expect(
          () => parseArgs(argv({ [name]: `${good[name]}${suffix}` })),
          `${name}${suffix}`
        ).toThrow(`--${name} has more than one value\n`)
      }
    }
    for (const name of ['set', 'token', 'live-tab', 'wasm-hash']) {
      for (const suffix of ['=junk', ' junk', '\n']) {
        const rest = argv({}).filter((arg) => !arg.startsWith(`--${name}=`))
        expect(
          () => parseArgs([...rest, `--${name}`, `${good[name]}${suffix}`]),
          `${name} ${JSON.stringify(suffix)}`
        ).toThrow(/Usage/)
      }
    }
    expect(() => parseArgs([...argv({}), '--submit=yes'])).toThrow(/Usage/)
  })

  it('refuses without a well-formed --live-tab, and names the flag', () => {
    const rest = ['--set', 'v3', '--token', 'usdc', '--keys-dir', '/k']
    expect(() => parseArgs([...rest, '--wasm-hash', LIVE])).toThrow(
      /^--live-tab is required: the contract id of the set's live XLM balance contract\n/
    )
    for (const bad of [
      FIRST_TAB.slice(0, -1),
      `${FIRST_TAB.slice(0, -1)}A`,
      FIRST_TAB.toLowerCase(),
      `${FIRST_TAB}=x`,
      KEYS.admin,
    ]) {
      expect(() =>
        parseArgs([...rest, '--wasm-hash', LIVE, '--live-tab', bad])
      ).toThrow(/^--live-tab must be a contract id\n/)
    }
  })

  it('refuses an unknown set, a malformed token id and stray arguments', () => {
    for (const argv of [
      ['--token', 'usdc', ...HASH, '--keys-dir', '/k'],
      ['--set', 'mainnet', '--token', 'usdc', ...HASH, '--keys-dir', '/k'],
      ['--set', 'v3', ...HASH, '--keys-dir', '/k'],
      ['--set', 'v3', '--token', 'USDC', ...HASH, '--keys-dir', '/k'],
      ['--set', 'v3', '--token', 'usdc', ...HASH],
      ['--set', 'v3', '--token', 'usdc', ...HASH, '--keys-dir', '/k', 'extra'],
      [
        '--set',
        'v3',
        '--token',
        'usdc',
        ...HASH,
        '--keys-dir',
        '/k',
        '--commit',
        'x',
      ],
      ['--set', 'v3', '--token', '--submit', ...HASH, '--keys-dir', '/k'],
    ]) {
      expect(() => parseArgs(argv), argv.join(' ')).toThrow(/Usage/)
    }
  })
})
