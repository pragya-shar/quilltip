/**
 * The upgrade steps: what each one reads, calls and proves. `run.ts` drives
 * them and holds every guard that is the same for all.
 *
 * A step's `state` says whether it is already done, from the chain alone, and
 * refuses when it may not run. `prove` reads the result back.
 */
import {
  Operation,
  SorobanDataBuilder,
  contract as sdkContract,
  xdr,
} from '@stellar/stellar-sdk'

import {
  args,
  codeKey,
  isCount,
  isCounter,
  isText,
  roleKeys,
  type Chain,
  type ContractInstance,
} from './chain'
import { ATTESTER, PAUSER, UPGRADER, restoreKeys } from './envelope'
import { Refusal } from './errors'
import {
  installed,
  withMinter,
  type ResumeStep,
  type UpgradeExpectation as Expectation,
  type StepName,
  type Way,
} from './expect'

/** Code and role entries are extended to this many ledgers: 120 days. */
export const EXTEND_TO = 2_073_600
/** An extended entry proves more than this many ledgers left. */
export const EXTENDED = 2_000_000
/** The old code lives at least this long (30 days) when a rollback starts. */
export const ROLLBACK_MIN = 518_400

export type StepContext = {
  chain: Chain
  expect: Expectation
  wasm?: Uint8Array
  /** How many collectibles there were when the new code came in. */
  tokensAtUpgrade: number
}

export type Planned = {
  operation: xdr.Operation
  /** Footprint of an operation that is not a contract call. */
  footprint?: xdr.SorobanTransactionData
  /** The call in words, with its arguments: printed and confirmed. */
  call: string[]
}

export type Proof = { lines: string[] }

export type Step = {
  name: StepName
  /** Needs the backend quiet: it changes the contract or its attester. */
  quiet: boolean
  /** False for an operation that simulation does not cover. */
  soroban: boolean
  state: (c: StepContext) => Promise<'done' | 'due'>
  plan: (c: StepContext) => Planned
  /** A step of the way back: what it says when there is nothing to undo. */
  nothing?: string
  /** What else a person needs to know before they approve the step. */
  notes?: (c: StepContext) => Promise<string[]>
  /** Read just before the envelope is signed, and kept with it. */
  before?: (c: StepContext) => Promise<unknown>
  /**
   * `sent`: this run sent the transaction. `before` and `ledger`: what was
   * read before the send and where it landed, from this run or from the log.
   */
  prove: (c: StepContext, given: Given) => Promise<Proof>
}

export type Given = { sent: boolean; before?: unknown; ledger?: number }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const differs = (what: string) => new Refusal('PROOF', `${what} differs`)

async function requireInstance(c: StepContext): Promise<ContractInstance> {
  const instance = await c.chain.instance(c.expect.nftContractId)
  if (!instance || instance.entry.remaining < 0)
    throw new Refusal('CONTRACT_MISSING', 'the contract instance is not live')
  return instance
}

/** The contract writes the flag when it is first paused. */
export const isPaused = (instance: ContractInstance): unknown =>
  instance.named.get('Paused') ?? false

/** Names of the stored values that are not the expected ones. */
export function stateDifferences(
  instance: ContractInstance,
  { state, admin, coreContractId, version }: Expectation,
  paused = state.paused
): string[] {
  const stored = instance.named
  const metadata = stored.get('Metadata') as
    | { base_uri?: string; name?: string; symbol?: string }
    | undefined
  const checks: [string, boolean][] = [
    ['admin', stored.get('Admin') === admin],
    ['Core id', stored.get('Core') === coreContractId],
    ['threshold token', stored.get('ThresholdToken') === state.thresholdToken],
    ['threshold', String(stored.get('Threshold')) === state.threshold],
    ['base URI', metadata?.base_uri === state.baseUri],
    ['name', metadata?.name === state.name],
    ['symbol', metadata?.symbol === state.symbol],
    ['schema version', stored.get('SchemaVersion') === state.schemaVersion],
    [
      'token count',
      instance.tokens !== null &&
        (version !== 1
          ? instance.tokens === state.tokenCount
          : instance.tokens >= state.tokenCount),
    ],
    ['pause flag', isPaused(instance) === paused],
  ]
  return checks.filter(([, ok]) => !ok).map(([name]) => name)
}

/** The contract, running the old or the new code. */
async function requireKnownCode(c: StepContext): Promise<ContractInstance> {
  const instance = await requireInstance(c)
  const { oldWasmSha256, newWasmSha256 } = c.expect
  if (![oldWasmSha256, newWasmSha256].includes(instance.wasmHash))
    throw new Refusal(
      'UNKNOWN_CODE',
      'the contract runs a code of neither hash'
    )
  return instance
}

/** The contract, running this code, with the expected stored values. */
async function requireExpected(
  c: StepContext,
  wasmHash: string
): Promise<ContractInstance> {
  const instance = await requireKnownCode(c)
  if (instance.wasmHash !== wasmHash)
    throw new Refusal('CODE_NOT_NEW', 'the contract still runs the old code')
  const wrong = stateDifferences(instance, c.expect)
  if (wrong.length > 0)
    throw new Refusal('STATE_DIFFERS', `not as expected: ${wrong.join(', ')}`)
  return instance
}

const view = <T>(
  c: StepContext,
  fn: string,
  returns: (value: unknown) => value is T,
  ...given: xdr.ScVal[]
) =>
  c.chain.view(c.expect.nftContractId, c.expect.deployer, fn, returns, ...given)

const isIndex = (value: unknown): value is number | null =>
  value === null || isCount(value)
const isBytes = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array && value.length === 32

export type RoleHolders = {
  /** Index of the expected holder, or null. */
  index: number | null
  count: number
  /** Who is at that index, or at index 0 when the holder has none. */
  member: string | null
}

export async function roleHolders(
  c: StepContext,
  role: string,
  holder: string
): Promise<RoleHolders> {
  const index = await view(
    c,
    'has_role',
    isIndex,
    args.address(holder),
    args.symbol(role)
  )
  const count = await view(
    c,
    'get_role_member_count',
    isCount,
    args.symbol(role)
  )
  const at = index ?? 0
  const member =
    at < count
      ? await view(
          c,
          'get_role_member',
          isText,
          args.symbol(role),
          args.u32(at)
        )
      : null
  return { index, count, member }
}

/** The role names the upgrader, and its list of holders says the same. */
export async function requireUpgrader(c: StepContext, way: Way = 'forward') {
  const held = await roleHolders(c, UPGRADER, c.expect.upgrader)
  if (
    held.index === null ||
    held.member !== c.expect.upgrader ||
    (c.expect.version !== 1 && way === 'forward' && held.count !== 1)
  )
    throw new Refusal('STATE_DIFFERS', 'not as expected: upgrader')
}

async function requireRollbackCode(c: StepContext) {
  const code = await c.chain.code(c.expect.oldWasmSha256)
  if (!code || code.remaining < ROLLBACK_MIN)
    throw new Refusal(
      'CODE_SHORT',
      `the old code entry has under ${ROLLBACK_MIN} ledgers left`
    )
}

/** A forward check can be the reason to roll back. During recovery guard
 * the pause and the named upgrader, then compare against the actual storage
 * at simulation so a further change during approval still stops the send. */
export async function requireCodeWindow(c: StepContext, way: Way) {
  const instance = await requireKnownCode(c)
  if (way === 'back') {
    if (isPaused(instance) !== true)
      throw new Refusal('STATE_DIFFERS', 'not as expected: pause flag')
  } else {
    const wrong = stateDifferences(instance, c.expect)
    if (wrong.length > 0)
      throw new Refusal('STATE_DIFFERS', `not as expected: ${wrong.join(', ')}`)
    await requireNoRoleAdmin(c)
    if (
      (await view(
        c,
        'get_role_member_count',
        isCount,
        args.symbol(ATTESTER)
      )) !== 0
    )
      throw new Refusal('OTHER_ATTESTER', 'an account holds attester')
  }
  await requireRollbackCode(c)
  await requireUpgrader(c, way)
  return { hash: instance.wasmHash, storage: instance.storage }
}

/** Who a collectible belongs to, and both directions of its article. */
type Token = { owner: string; article: string; back: number | null }

async function readToken(c: StepContext, id: number): Promise<Token> {
  const owner = await view(c, 'owner_of', isText, args.u32(id))
  const article = Buffer.from(
    await view(c, 'article_of_token', isBytes, args.u32(id))
  ).toString('hex')
  const back = await view(c, 'token_of_article', isIndex, args.bytes(article))
  return { owner, article, back }
}

/** A read that the contract refuses is no read; every other error is one. */
function orRefused(error: unknown): undefined {
  if (error instanceof Refusal) return undefined
  throw error
}

/** What an upgrade must leave as it is. */
type Kept = {
  storage: [string, string][]
  tokens: number | null
  token?: Token & { uri: string }
}

async function firstToken(c: StepContext) {
  return {
    ...(await readToken(c, 0)),
    uri: await view(c, 'token_uri', isText, args.u32(0)),
  }
}

async function readKept(
  c: StepContext,
  unreadable?: (error: unknown) => undefined
): Promise<Kept> {
  const { storage, tokens } = await requireInstance(c)
  const token = tokens ? await firstToken(c).catch(unreadable) : undefined
  return { storage, tokens, ...(token ? { token } : {}) }
}

/** Runs the wanted code, and every stored value is what it was before. */
async function proveCode(
  c: StepContext,
  wanted: string,
  given: Given
): Promise<Proof> {
  const instance = await requireInstance(c)
  if (instance.wasmHash !== wanted) throw differs('the running code')
  const lines = [`runs ${wanted}`]
  const before = given.before as Kept | undefined
  if (!before) {
    const wrong = stateDifferences(instance, c.expect)
    if (wrong.length > 0) throw differs(wrong.join(', '))
    lines.push(
      'the log has no read from before the send: stored values compared with the expectation file only'
    )
  } else if (same(instance.storage, before.storage)) {
    lines.push(`all ${before.storage.length} stored values are byte-equal`)
  } else {
    // A collectible minted after the send moves the counter, and nothing else.
    const rest = (map: [string, string][]) =>
      map.filter(([key]) => !isCounter(key))
    const grew =
      before.tokens !== null && (instance.tokens ?? -1) > before.tokens
    if (
      c.expect.version !== 1 ||
      given.sent ||
      !grew ||
      !same(rest(instance.storage), rest(before.storage))
    )
      throw differs('the stored state')
    lines.push(
      `stored values equal; tokens went from ${before.tokens} to ${instance.tokens} since the send`
    )
  }
  if (instance.tokens === null) throw differs('the type of the token counter')
  if (instance.tokens > 0) {
    const token = await firstToken(c)
    const old = before?.token
    if (old && token.uri !== old.uri) throw differs('token 0')
    lines.push(...sameToken(0, token, old, given))
    lines.push(`token 0 reads: owner ${token.owner}, article ${token.article}`)
  }
  return { lines }
}

/**
 * A collectible names its article and the article names it, as before the
 * send. Only a later run accepts another owner: it can have been given away.
 */
function sameToken(
  id: number,
  now: Token,
  old: Token | undefined,
  { sent }: Given
): string[] {
  if (now.back !== id) throw differs(`the article of token ${id}`)
  if (!old) return []
  if (now.article !== old.article || now.back !== old.back)
    throw differs(`token ${id}`)
  if (now.owner === old.owner) return []
  if (sent) throw differs(`the owner of token ${id}`)
  return [`token ${id} has another owner than before the send`]
}

/** A rollback reads this many new collectibles at the start and at the end. */
const READ_TOKENS = 10

const range = (from: number, length: number) =>
  Array.from({ length }, (_, index) => from + index)

/**
 * How many collectibles were created since the upgrade, and which of them a
 * rollback reads before and after it: all of a few, or both ends of many.
 */
function newTokens(first: number, tokens: number | null) {
  const created = Math.max(0, (tokens ?? 0) - first)
  const ids =
    created <= 2 * READ_TOKENS
      ? range(first, created)
      : [
          ...range(first, READ_TOKENS),
          ...range(first + created - READ_TOKENS, READ_TOKENS),
        ]
  return { created, ids }
}

/** `null`: the code before the rollback could not read this one. */
type Created = { created: number; tokens: [id: number, read: Token | null][] }

async function readCreated(c: StepContext): Promise<Created> {
  const { tokens } = await requireInstance(c)
  const { created, ids } = newTokens(c.tokensAtUpgrade, tokens)
  const read: Created['tokens'] = []
  for (const id of ids)
    read.push([id, (await readToken(c, id).catch(orRefused)) ?? null])
  return { created, tokens: read }
}

/**
 * The collectibles that the new code created, under the old one: each that is
 * read has its owner and its article as before the rollback.
 */
async function proveCreated(c: StepContext, given: Given): Promise<string[]> {
  const before = given.before as { since?: Created } | undefined
  const now = newTokens(c.tokensAtUpgrade, (await requireInstance(c)).tokens)
  const { created, tokens } = before?.since ?? {
    created: now.created,
    tokens: now.ids.map((id): [number, null] => [id, null]),
  }
  if (created === 0) return ['no collectible was created since the upgrade']
  const lines: string[] = []
  let compared = 0
  for (const [id, old] of tokens) {
    const token = await readToken(c, id)
    lines.push(
      ...sameToken(id, token, old ?? undefined, given),
      `token ${id}: owner ${token.owner}, article ${token.article}`
    )
    if (old) compared++
  }
  return [
    `collectibles created since the upgrade: compared ${compared} of ${created} with the read from before the rollback`,
    ...lines,
  ]
}

/**
 * A code or data entry that was extended. Where the extension landed, the
 * entry lives for the whole extension from that ledger on.
 */
function proveExtended(
  entry: { remaining: number; liveUntil?: number } | undefined,
  what: string,
  { ledger }: Given
) {
  if (!entry || entry.remaining <= EXTENDED)
    throw new Refusal('PROOF', `${what} has not over ${EXTENDED} ledgers left`)
  if (ledger !== undefined && (entry.liveUntil ?? 0) < ledger + EXTEND_TO)
    throw new Refusal(
      'PROOF',
      `${what} does not live ${EXTEND_TO} ledgers from ledger ${ledger}`
    )
  return {
    lines: [
      `${what} lives until ledger ${entry.liveUntil}, ${entry.remaining} ledgers left`,
    ],
  }
}

function extendPlan(key: string, what: string): Planned {
  return {
    operation: Operation.extendFootprintTtl({ extendTo: EXTEND_TO }),
    footprint: new SorobanDataBuilder()
      .setReadOnly([xdr.LedgerKey.fromXDR(key, 'base64')])
      .build(),
    call: ['extend', what, String(EXTEND_TO)],
  }
}

function invokePlan(c: StepContext, fn: string, ...given: string[]): Planned {
  const toArg = (value: string) =>
    /^[0-9a-f]{64}$/.test(value)
      ? args.bytes(value)
      : value === ATTESTER
        ? args.symbol(value)
        : args.address(value)
  return {
    operation: Operation.invokeContractFunction({
      contract: c.expect.nftContractId,
      function: fn,
      args: given.map(toArg),
    }),
    call: [fn, ...given],
  }
}

const upgradePlan = (c: StepContext, wasmHash: string) =>
  invokePlan(c, 'upgrade', wasmHash, c.expect.upgrader)
/** The inputs of an exported function as `name: type`. */
export function inputsOf(spec: sdkContract.Spec, fn: string): string {
  try {
    return spec
      .getFunc(fn)
      .inputs.map(
        (input) =>
          `${input.name}: ${input.type.type.replace('scSpecType', '')}${
            input.type.type === 'scSpecTypeBytesN' ? input.type.bytesN.n : ''
          }`
      )
      .join(', ')
  } catch {
    return 'none'
  }
}

const NEEDED = {
  upgrade: 'new_wasm_hash: BytesN32, operator: Address',
  mint_eligible:
    'attester: Address, article_id: BytesN32, token: Address, tab_total: I128',
}

/** The new code can mint for the attester, and can itself be upgraded. */
export function checkInterface(wasm: Uint8Array): void {
  let spec: sdkContract.Spec
  try {
    spec = sdkContract.Spec.fromWasm(Buffer.from(wasm))
  } catch {
    throw new Refusal('WRONG_WASM', 'the file has no contract interface')
  }
  for (const [fn, inputs] of Object.entries(NEEDED)) {
    if (inputsOf(spec, fn) !== inputs)
      throw new Refusal('WRONG_WASM', `the file has not the expected ${fn}`)
  }
}

async function attesterState(c: StepContext): Promise<RoleHolders> {
  const { minter } = withMinter(c.expect)
  const held = await roleHolders(c, ATTESTER, minter)
  if (held.count > 1 || (held.count === 1 && held.member !== minter))
    throw new Refusal('OTHER_ATTESTER', 'another account holds attester')
  return held
}

/**
 * The tool supports the one state in which nobody but the admin hands out the
 * attester role. Any entry counts, whether it is live or archived.
 */
async function requireNoRoleAdmin(c: StepContext): Promise<void> {
  if (await c.chain.entry(roleKeys.admin(c.expect.nftContractId, ATTESTER)))
    throw new Refusal('ROLE_ADMIN_SET', 'another role administers attester')
}

const hasAttester = (c: StepContext) =>
  roleKeys.has(c.expect.nftContractId, withMinter(c.expect).minter, ATTESTER)

/**
 * Whether the minter account is there. One that is there must be as planned:
 * signed for by its own key only, with no other role, and with its funding to
 * the stroop, which the network must let it hold.
 */
export async function minterExists(c: StepContext): Promise<boolean> {
  const { minter, minterFunding } = withMinter(c.expect)
  const conflict = (what: string) => new Refusal('MINTER_CONFLICT', what)
  for (const role of [PAUSER, UPGRADER])
    if ((await roleHolders(c, role, minter)).index !== null)
      throw conflict(`the minter already holds ${role}`)
  const account = await c.chain.account(minter)
  if (!account) return false
  if (!account.onlyMasterSigns)
    throw conflict('other keys can sign for the minter')
  if (account.balance !== BigInt(minterFunding))
    throw conflict('the minter account has not its planned balance')
  if (account.balance < BigInt(2) * (await c.chain.baseReserve()))
    throw conflict('the minter account is below the least balance')
  return true
}

/** The new code runs, and the minter account is as the account step left it. */
async function requireReadyForRole(c: StepContext): Promise<void> {
  await requireExpected(c, c.expect.newWasmSha256)
  if (!(await minterExists(c)))
    throw new Refusal(
      'MINTER_CONFLICT',
      'the minter account does not exist; run the account step first'
    )
}

const upload: Step = {
  name: 'upload',
  quiet: false,
  soroban: true,
  // An archived entry is due too: the same upload restores it.
  state: async (c) => {
    const code = await c.chain.code(c.expect.newWasmSha256)
    if (c.expect.version === 3 && (!code || code.remaining < 0))
      throw new Refusal(
        'CODE_MISSING',
        'the installed target must already be live'
      )
    return code && code.remaining >= 0 ? 'done' : 'due'
  },
  plan: (c) => {
    if (!c.wasm) throw new Refusal('NO_WASM', 'this step needs the Wasm file')
    return {
      operation: Operation.uploadContractWasm({ wasm: Buffer.from(c.wasm) }),
      call: ['upload', c.expect.newWasmSha256],
    }
  },
  prove: async (c) => {
    const code = await c.chain.code(c.expect.newWasmSha256)
    if (!code || code.remaining < 0)
      throw new Refusal('PROOF', 'the new code entry is not live')
    return {
      lines: [
        `code entry ${c.expect.newWasmSha256}: ${code.bytes} bytes hash to it, ${code.remaining} ledgers left`,
      ],
    }
  },
}

const extend: Step = {
  name: 'extend',
  quiet: false,
  soroban: true,
  state: async (c) => {
    const code = await c.chain.code(c.expect.newWasmSha256)
    if (!code) throw new Refusal('CODE_MISSING', 'run the upload step first')
    if (code.remaining < 0)
      throw new Refusal('CODE_ARCHIVED', 'run the upload step again')
    return code.remaining > EXTENDED ? 'done' : 'due'
  },
  plan: (c) =>
    extendPlan(
      codeKey(c.expect.newWasmSha256),
      `code ${c.expect.newWasmSha256}`
    ),
  prove: async (c, given) =>
    proveExtended(
      await c.chain.code(c.expect.newWasmSha256),
      'the new code entry',
      given
    ),
}

const upgrade: Step = {
  name: 'upgrade',
  quiet: true,
  soroban: true,
  state: async (c) => {
    const { oldWasmSha256, newWasmSha256 } = c.expect
    const instance = await requireInstance(c)
    if (instance.wasmHash === newWasmSha256) return 'done'
    await requireExpected(c, oldWasmSha256)
    await requireUpgrader(c)
    const code = await c.chain.code(newWasmSha256)
    if (!code || code.remaining <= EXTENDED)
      throw new Refusal('CODE_SHORT', 'upload and extend the new code first')
    return 'due'
  },
  plan: (c) => upgradePlan(c, c.expect.newWasmSha256),
  before: (c) => readKept(c),
  prove: (c, given) => proveCode(c, c.expect.newWasmSha256, given),
}

const account: Step = {
  name: 'account',
  quiet: false,
  soroban: false,
  state: async (c) => {
    await requireExpected(c, c.expect.newWasmSha256)
    return (await minterExists(c)) ? 'done' : 'due'
  },
  plan: (c) => {
    const { minter, minterFunding } = withMinter(c.expect)
    const units = minterFunding.padStart(8, '0')
    return {
      operation: Operation.createAccount({
        destination: minter,
        startingBalance: `${units.slice(0, -7)}.${units.slice(-7)}`,
      }),
      call: ['create account', minter, minterFunding],
    }
  },
  prove: async (c) => {
    if (!(await minterExists(c)))
      throw new Refusal('PROOF', 'the minter account does not exist')
    return {
      lines: [
        `the minter account holds ${withMinter(c.expect).minterFunding} stroops`,
      ],
    }
  },
}

const grant: Step = {
  name: 'grant',
  quiet: true,
  soroban: true,
  state: async (c) => {
    await requireReadyForRole(c)
    if ((await attesterState(c)).index !== null) return 'done'
    await requireNoRoleAdmin(c)
    return 'due'
  },
  plan: (c) =>
    invokePlan(
      c,
      'grant_role',
      withMinter(c.expect).minter,
      ATTESTER,
      c.expect.admin
    ),
  prove: async (c) => {
    const { minter } = withMinter(c.expect)
    const held = await roleHolders(c, ATTESTER, minter)
    if (held.index !== 0) throw differs('has_role(minter, attester)')
    if (held.count !== 1) throw differs('the number of attesters')
    if (held.member !== minter) throw differs('the attester')
    return { lines: ['the minter is the one attester'] }
  },
}

const extendRole: Step = {
  name: 'extend-role',
  quiet: false,
  soroban: true,
  state: async (c) => {
    await requireReadyForRole(c)
    const entry = await c.chain.entry(hasAttester(c))
    if (!entry) throw new Refusal('ROLE_MISSING', 'run the grant step first')
    if (entry.remaining < 0)
      throw new Refusal(
        'ROLE_ARCHIVED',
        'the role entry is archived: revoke it, then grant it again; each restores what it needs in its own transaction'
      )
    return entry.remaining > EXTENDED ? 'done' : 'due'
  },
  plan: (c) =>
    extendPlan(
      hasAttester(c),
      `HasRole ${withMinter(c.expect).minter} ${ATTESTER}`
    ),
  prove: async (c, given) =>
    proveExtended(
      await c.chain.entry(hasAttester(c)),
      'HasRole(minter, attester)',
      given
    ),
}

/**
 * The way back asks for no more than it needs: the stored values and the
 * minter account may be the very thing that is wrong.
 */
const rollbackCode: Step = {
  name: 'rollback-code',
  nothing: 'nothing to roll back',
  quiet: true,
  soroban: true,
  state: async (c) => {
    const { oldWasmSha256 } = c.expect
    const instance = await requireKnownCode(c)
    if (instance.wasmHash === oldWasmSha256) return 'done'
    await requireRollbackCode(c)
    return 'due'
  },
  plan: (c) => upgradePlan(c, c.expect.oldWasmSha256),
  // A new code that cannot read a collectible is a reason to go back.
  before: async (c) => ({
    ...(await readKept(c, orRefused)),
    since: await readCreated(c),
  }),
  notes: async (c) => {
    const { tokens } = await requireInstance(c)
    if (tokens === null) return ['the token counter is not a number of 32 bits']
    const { created, ids } = newTokens(c.tokensAtUpgrade, tokens)
    return [
      `${tokens} collectibles exist; ${created} of them were created since the upgrade`,
      `the proof compares ${ids.length} of the new ones with a read from before the send, and says nothing about the others`,
    ]
  },
  prove: async (c, given) => {
    const { lines } = await proveCode(c, c.expect.oldWasmSha256, given)
    return { lines: [...lines, ...(await proveCreated(c, given))] }
  },
}

const revoke: Step = {
  name: 'revoke',
  nothing: 'nothing to revoke',
  quiet: true,
  soroban: true,
  // Its one call is for the state that `grant` leaves: one holder, the minter.
  state: async (c) => {
    const { wasmHash } = await requireKnownCode(c)
    const { index, count } = await roleHolders(
      c,
      ATTESTER,
      withMinter(c.expect).minter
    )
    if (index === null && count === 0) return 'done'
    if (index !== 0 || count !== 1)
      throw new Refusal(
        'OTHER_ATTESTER',
        `${count} accounts hold attester, and the minter ${index === null ? 'is none of them' : `has the index ${index}`}; this tool sends nothing in this state`
      )
    if (wasmHash === c.expect.oldWasmSha256) await requireNoRoleAdmin(c)
    return 'due'
  },
  plan: (c) =>
    invokePlan(
      c,
      'revoke_role',
      withMinter(c.expect).minter,
      ATTESTER,
      c.expect.admin
    ),
  prove: async (c) => {
    const held = await roleHolders(c, ATTESTER, withMinter(c.expect).minter)
    if (held.index !== null) throw differs('has_role(minter, attester)')
    if (held.count !== 0) throw differs('the number of attesters')
    return { lines: ['nobody holds attester'] }
  },
}

const restoreRoles: Step = {
  name: 'restore-roles',
  quiet: true,
  soroban: true,
  state: async (c) => {
    const { found } = await c.chain.entries(restoreKeys(installed(c.expect)))
    if (found.every((e) => e && e.remaining >= 0)) return 'done'
    if (found.every((e) => e && e.remaining < 0)) return 'due'
    throw new Refusal('RESTORE', 'expected all six archived role entries')
  },
  plan: (c) => ({
    operation: Operation.restoreFootprint({}),
    footprint: new SorobanDataBuilder()
      .setReadWrite(
        restoreKeys(installed(c.expect)).map((key) =>
          xdr.LedgerKey.fromXDR(key, 'base64')
        )
      )
      .build(),
    call: [
      'restoreFootprint',
      c.expect.nftContractId,
      'six pauser and upgrader entries',
    ],
  }),
  prove: async (c) => {
    if ((await restoreRoles.state(c)) !== 'done')
      throw differs('restored roles')
    return { lines: ['all six role entries are live'] }
  },
}

function pauseStep(name: 'pause' | ResumeStep): Step {
  const pause = name === 'pause'
  return {
    name,
    quiet: true,
    soroban: true,
    state: async (c) =>
      isPaused(await requireKnownCode(c)) === pause ? 'done' : 'due',
    plan: (c) =>
      invokePlan(
        c,
        pause ? 'pause' : 'unpause',
        pause ? installed(c.expect).pauser : c.expect.admin
      ),
    prove: async (c) => {
      if (isPaused(await requireKnownCode(c)) !== pause)
        throw differs('pause flag')
      return { lines: [pause ? 'paused' : 'resumed'] }
    },
  }
}

export const STEP: Record<StepName, Step> = {
  'restore-roles': restoreRoles,
  pause: pauseStep('pause'),
  resume: pauseStep('resume'),
  'resume-rollback': pauseStep('resume-rollback'),
  'resume-abort': pauseStep('resume-abort'),
  upload,
  extend,
  upgrade,
  account,
  grant,
  'extend-role': extendRole,
  'rollback-code': rollbackCode,
  revoke,
}
