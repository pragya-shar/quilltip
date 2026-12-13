/**
 * The eight steps: what each one reads, calls and proves. `run.ts` drives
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
  isText,
  roleEntryName,
  roleKeys,
  type Chain,
  type ContractInstance,
} from './chain'
import { Refusal } from './errors'
import type { Expectation, StepName } from './expect'

/** Code and role entries are extended to this many ledgers: 120 days. */
export const EXTEND_TO = 2_073_600
/** An extended entry proves more than this many ledgers left. */
export const EXTENDED = 2_000_000
/** The old code lives at least this long (30 days) when a rollback starts. */
export const ROLLBACK_MIN = 518_400

export const ATTESTER = 'attester'
export const UPGRADER = 'upgrader'
export const PAUSER = 'pauser'

export type SignerRole = 'deployer' | 'upgrader' | 'admin'

export type StepContext = {
  chain: Chain
  expect: Expectation
  wasm?: Uint8Array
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
  signer: SignerRole
  /** Needs the backend quiet: it changes the contract or its attester. */
  quiet: boolean
  /** False for an operation that simulation does not cover. */
  soroban: boolean
  fee: (expect: Expectation) => string
  state: (c: StepContext) => Promise<'done' | 'due'>
  plan: (c: StepContext) => Planned
  mayRestore: (c: StepContext, key: string) => boolean
  /** A step of the way back: what it says when there is nothing to undo. */
  nothing?: string
  /** Read just before the envelope is signed, and kept with it. */
  before?: (c: StepContext) => Promise<unknown>
  /**
   * `sent`: this run sent the transaction. `before`: what was read before the
   * send, from this run or from the log.
   */
  prove: (
    c: StepContext,
    given: { sent: boolean; before: unknown }
  ) => Promise<Proof>
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const differs = (what: string) => new Refusal('PROOF', `${what} differs`)
const asNumber = (value: unknown) => Number(value ?? 0)

async function requireInstance(c: StepContext): Promise<ContractInstance> {
  const instance = await c.chain.instance(c.expect.nftContractId)
  if (!instance || instance.entry.remaining < 0)
    throw new Refusal('CONTRACT_MISSING', 'the contract instance is not live')
  return instance
}

const tokenCount = (instance: ContractInstance) =>
  asNumber(instance.named.get('TokenIdCounter'))

/** Names of the stored values that are not the expected ones. */
export function stateDifferences(
  instance: ContractInstance,
  { state, admin, coreContractId }: Expectation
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
    ['token count', tokenCount(instance) >= state.tokenCount],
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
  first: string | null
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
  const first =
    count > 0
      ? await view(c, 'get_role_member', isText, args.symbol(role), args.u32(0))
      : null
  return { index, count, first }
}

async function requireUpgrader(c: StepContext) {
  const held = await roleHolders(c, UPGRADER, c.expect.upgrader)
  if (held.index === null)
    throw new Refusal('STATE_DIFFERS', 'not as expected: upgrader')
}

type Token = { owner: string; article: string; uri: string }

async function firstToken(c: StepContext): Promise<Token> {
  return {
    owner: await view(c, 'owner_of', isText, args.u32(0)),
    article: Buffer.from(
      await view(c, 'article_of_token', isBytes, args.u32(0))
    ).toString('hex'),
    uri: await view(c, 'token_uri', isText, args.u32(0)),
  }
}

/** What an upgrade must leave as it is. */
type Kept = { storage: [string, string][]; tokens: number; token?: Token }

async function readKept(
  c: StepContext,
  unreadable?: (error: unknown) => undefined
): Promise<Kept> {
  const instance = await requireInstance(c)
  const tokens = tokenCount(instance)
  const token = tokens > 0 ? await firstToken(c).catch(unreadable) : undefined
  return { storage: instance.storage, tokens, ...(token ? { token } : {}) }
}

const COUNTER = args.symbol('TokenIdCounter')
const COUNTER_KEY = xdr.ScVal.scvVec([COUNTER]).toXDR('base64')

/** Runs the wanted code, and every stored value is what it was before. */
async function proveCode(
  c: StepContext,
  wanted: string,
  given: { sent: boolean; before: unknown }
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
      map.filter(([key]) => key !== COUNTER_KEY)
    const grew = tokenCount(instance) > before.tokens
    if (
      given.sent ||
      !grew ||
      !same(rest(instance.storage), rest(before.storage))
    )
      throw differs('the stored state')
    lines.push(
      `stored values equal; tokens went from ${before.tokens} to ${tokenCount(instance)} since the send`
    )
  }
  if (tokenCount(instance) > 0) {
    const token = await firstToken(c)
    const old = before?.token
    if (old && (token.article !== old.article || token.uri !== old.uri))
      throw differs('token 0')
    if (old && token.owner !== old.owner) {
      if (given.sent) throw differs('the owner of token 0')
      lines.push('token 0 has another owner than before the send')
    }
    lines.push(`token 0 reads: owner ${token.owner}, article ${token.article}`)
  }
  return { lines }
}

/** A code or data entry that was extended. */
function proveExtended(entry: { remaining: number } | undefined, what: string) {
  if (!entry || entry.remaining <= EXTENDED)
    throw new Refusal('PROOF', `${what} has not over ${EXTENDED} ledgers left`)
  return { lines: [`${what} has ${entry.remaining} ledgers left`] }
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

export const upgradePlan = (c: StepContext, wasmHash: string) =>
  invokePlan(c, 'upgrade', wasmHash, c.expect.upgrader)
export const grantPlan = (c: StepContext) =>
  invokePlan(c, 'grant_role', c.expect.minter, ATTESTER, c.expect.admin)

const roleEntry = (c: StepContext, key: string) =>
  roleEntryName(key, c.expect.nftContractId) !== undefined
const nothing = () => false

/** The inputs of an exported function as `name: type`. */
function inputsOf(spec: sdkContract.Spec, fn: string): string {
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
  const held = await roleHolders(c, ATTESTER, c.expect.minter)
  if (held.count > 1 || (held.count === 1 && held.first !== c.expect.minter))
    throw new Refusal('OTHER_ATTESTER', 'another account holds attester')
  return held
}

const hasAttester = (c: StepContext) =>
  roleKeys.has(c.expect.nftContractId, c.expect.minter, ATTESTER)

/**
 * Whether the minter account is there. One that is there must be as planned:
 * signed for by its own key only, with no other role, and with its funding to
 * the stroop.
 */
async function minterExists(c: StepContext): Promise<boolean> {
  const conflict = (what: string) => new Refusal('MINTER_CONFLICT', what)
  for (const role of [PAUSER, UPGRADER])
    if ((await roleHolders(c, role, c.expect.minter)).index !== null)
      throw conflict(`the minter already holds ${role}`)
  const account = await c.chain.account(c.expect.minter)
  if (!account) return false
  if (!account.onlyMasterSigns)
    throw conflict('other keys can sign for the minter')
  if (account.balance !== BigInt(c.expect.minterFunding))
    throw conflict('the minter account has not its planned balance')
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
  signer: 'deployer',
  quiet: false,
  soroban: true,
  fee: (e) => e.fees.steps.upload,
  // An archived entry is due too: the same upload restores it.
  state: async (c) => {
    const code = await c.chain.code(c.expect.newWasmSha256)
    return code && code.remaining >= 0 ? 'done' : 'due'
  },
  plan: (c) => {
    if (!c.wasm) throw new Refusal('NO_WASM', 'this step needs the Wasm file')
    return {
      operation: Operation.uploadContractWasm({ wasm: Buffer.from(c.wasm) }),
      call: ['upload', c.expect.newWasmSha256],
    }
  },
  mayRestore: (c, key) => key === codeKey(c.expect.newWasmSha256),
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
  signer: 'deployer',
  quiet: false,
  soroban: true,
  fee: (e) => e.fees.steps.extend,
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
  mayRestore: nothing,
  prove: async (c) =>
    proveExtended(
      await c.chain.code(c.expect.newWasmSha256),
      'the new code entry'
    ),
}

const upgrade: Step = {
  name: 'upgrade',
  signer: 'upgrader',
  quiet: true,
  soroban: true,
  fee: (e) => e.fees.steps.upgrade,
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
  mayRestore: roleEntry,
  before: (c) => readKept(c),
  prove: (c, given) => proveCode(c, c.expect.newWasmSha256, given),
}

const account: Step = {
  name: 'account',
  signer: 'deployer',
  quiet: false,
  soroban: false,
  fee: (e) => e.fees.steps.account,
  state: async (c) => {
    await requireExpected(c, c.expect.newWasmSha256)
    return (await minterExists(c)) ? 'done' : 'due'
  },
  plan: (c) => {
    const units = c.expect.minterFunding.padStart(8, '0')
    return {
      operation: Operation.createAccount({
        destination: c.expect.minter,
        startingBalance: `${units.slice(0, -7)}.${units.slice(-7)}`,
      }),
      call: ['create account', c.expect.minter, c.expect.minterFunding],
    }
  },
  mayRestore: nothing,
  prove: async (c) => {
    if (!(await minterExists(c)))
      throw new Refusal('PROOF', 'the minter account does not exist')
    return {
      lines: [`the minter account holds ${c.expect.minterFunding} stroops`],
    }
  },
}

const grant: Step = {
  name: 'grant',
  signer: 'admin',
  quiet: true,
  soroban: true,
  fee: (e) => e.fees.steps.grant,
  state: async (c) => {
    await requireReadyForRole(c)
    return (await attesterState(c)).index === null ? 'due' : 'done'
  },
  plan: grantPlan,
  mayRestore: roleEntry,
  prove: async (c) => {
    const held = await roleHolders(c, ATTESTER, c.expect.minter)
    if (held.index !== 0) throw differs('has_role(minter, attester)')
    if (held.count !== 1) throw differs('the number of attesters')
    if (held.first !== c.expect.minter) throw differs('the attester')
    return { lines: ['the minter is the one attester'] }
  },
}

const extendRole: Step = {
  name: 'extend-role',
  signer: 'deployer',
  quiet: false,
  soroban: true,
  fee: (e) => e.fees.steps['extend-role'],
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
    extendPlan(hasAttester(c), `HasRole ${c.expect.minter} ${ATTESTER}`),
  mayRestore: nothing,
  prove: async (c) =>
    proveExtended(
      await c.chain.entry(hasAttester(c)),
      'HasRole(minter, attester)'
    ),
}

/**
 * The way back asks for no more than it needs: the stored values and the
 * minter account may be the very thing that is wrong.
 */
const rollbackCode: Step = {
  name: 'rollback-code',
  nothing: 'nothing to roll back',
  signer: 'upgrader',
  quiet: true,
  soroban: true,
  fee: (e) => e.fees.steps['rollback-code'],
  state: async (c) => {
    const { oldWasmSha256 } = c.expect
    const instance = await requireKnownCode(c)
    if (instance.wasmHash === oldWasmSha256) return 'done'
    const code = await c.chain.code(oldWasmSha256)
    if (!code || code.remaining < ROLLBACK_MIN)
      throw new Refusal(
        'CODE_SHORT',
        `the old code entry has under ${ROLLBACK_MIN} ledgers left`
      )
    return 'due'
  },
  plan: (c) => upgradePlan(c, c.expect.oldWasmSha256),
  mayRestore: roleEntry,
  // A new code that cannot read token 0 is a reason to go back.
  before: (c) =>
    readKept(c, (error) => {
      if (error instanceof Refusal) return undefined
      throw error
    }),
  prove: (c, given) => proveCode(c, c.expect.oldWasmSha256, given),
}

const revoke: Step = {
  name: 'revoke',
  nothing: 'nothing to revoke',
  signer: 'admin',
  quiet: true,
  soroban: true,
  fee: (e) => e.fees.steps.revoke,
  state: async (c) => {
    await requireKnownCode(c)
    const held = await roleHolders(c, ATTESTER, c.expect.minter)
    if (held.index !== null) return 'due'
    if (held.count > 0)
      throw new Refusal('OTHER_ATTESTER', 'another account holds attester')
    return 'done'
  },
  plan: (c) =>
    invokePlan(c, 'revoke_role', c.expect.minter, ATTESTER, c.expect.admin),
  mayRestore: roleEntry,
  prove: async (c) => {
    const held = await roleHolders(c, ATTESTER, c.expect.minter)
    if (held.index !== null) throw differs('has_role(minter, attester)')
    if (held.count !== 0) throw differs('the number of attesters')
    return { lines: ['nobody holds attester'] }
  },
}

export const STEP: Record<StepName, Step> = {
  upload,
  extend,
  upgrade,
  account,
  grant,
  'extend-role': extendRole,
  'rollback-code': rollbackCode,
  revoke,
}
