/**
 * The two files an upgrade run is given: the expected values, and the quiet
 * statement about the backend. Every value the tool acts on comes from the
 * first; the chain only confirms it. Both refuse a missing, an extra or a
 * malformed field, by name and never by value.
 */
import { StrKey } from '@stellar/stellar-sdk'

import { Refusal } from './errors'
import { INSTALLED_NFT } from './installed-id'

export const STEPS = [
  'upload',
  'extend',
  'upgrade',
  'account',
  'grant',
  'extend-role',
  'rollback-code',
  'revoke',
] as const
export const INSTALLED_STEPS = [
  'restore-roles',
  'pause',
  'upload',
  'extend',
  'upgrade',
  'resume',
  'rollback-code',
  'resume-rollback',
  'resume-abort',
] as const
export const ALL_STEPS = [...new Set([...STEPS, ...INSTALLED_STEPS])]
export type InstalledStep = (typeof INSTALLED_STEPS)[number]
export type StepName = (typeof ALL_STEPS)[number]
export type ResumeStep = Extract<StepName, `resume${string}`>
export const isResume = (step: StepName): step is ResumeStep =>
  step === 'resume' || step === 'resume-rollback' || step === 'resume-abort'
export const CODE_STEPS = [
  'upload',
  'extend',
  'upgrade',
  'rollback-code',
] as const
export type CodeStep = (typeof CODE_STEPS)[number]
export const WAY_BACK: StepName[] = [
  'rollback-code',
  'revoke',
  'resume-rollback',
  'resume-abort',
]
export const FORWARD = STEPS.filter((step) => !WAY_BACK.includes(step))
export type Way = 'forward' | 'back'
export const wayOf = (step: StepName): Way =>
  WAY_BACK.includes(step) ? 'back' : 'forward'

export const ORIGINAL_ROLES = ['deployer', 'admin', 'upgrader'] as const
export const INSTALLED_ROLES = [...ORIGINAL_ROLES, 'pauser'] as const
export type SignerRole = (typeof INSTALLED_ROLES)[number]
/** Who signs each step. */
export const SIGNER: Record<StepName, SignerRole> = {
  'restore-roles': 'deployer',
  pause: 'pauser',
  resume: 'admin',
  'resume-rollback': 'admin',
  'resume-abort': 'admin',
  upload: 'deployer',
  extend: 'deployer',
  upgrade: 'upgrader',
  account: 'deployer',
  grant: 'admin',
  'extend-role': 'deployer',
  'rollback-code': 'upgrader',
  revoke: 'admin',
}

type Check = (value: unknown) => boolean
type Fields = { [name: string]: Check | Fields }

const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value)
const account: Check = (value) =>
  typeof value === 'string' && StrKey.isValidEd25519PublicKey(value)
const contract: Check = (value) =>
  typeof value === 'string' && StrKey.isValidContract(value)
const address: Check = (value) => account(value) || contract(value)
const hash = matches(/^[0-9a-f]{64}$/)
const INT64_MAX = BigInt('9223372036854775807')
/** A signed 64-bit number that is not negative, as text. */
const int64: Check = (value) =>
  matches(/^(0|[1-9][0-9]{0,18})$/)(value) &&
  BigInt(value as string) <= INT64_MAX
const UINT32_MAX = 4_294_967_295
const stroopsTo =
  (most: bigint): Check =>
  (value) =>
    matches(/^[1-9][0-9]{0,18}$/)(value) && BigInt(value as string) <= most
const stroops = stroopsTo(INT64_MAX)
const text = matches(/^[\x20-\x7e]{1,200}$/)
const fullPath = matches(/^\/[\x20-\x7e]{1,1000}$/)
const count: Check = (value) =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= UINT32_MAX
const oneOf =
  (...words: unknown[]): Check =>
  (value) =>
    words.includes(value)

/** An ISO time in UTC. A date that no calendar has is refused. */
export const isTime: Check = (value) => {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(value)
  )
    return false
  const at = new Date(value)
  // `Date` turns 30 February into 2 March.
  return (
    Number.isFinite(at.getTime()) &&
    at.toISOString().slice(0, 19) === value.slice(0, 19)
  )
}

/** The one pair of codes this tool is for, and the size of the new one. */
export type CodePins = {
  oldWasmSha256: string
  newWasmSha256: string
  newWasmBytes: number
}
export const CODE_PINS: CodePins = {
  oldWasmSha256:
    '8dd9df14445554b81ba0e4c6dcb58594dd811860a09f8d0b2ca90f347a1bbf0e',
  newWasmSha256:
    'ff49613b4133a57d710ae5f3b07af0b35e6136845fdb0fd52d2c950275e96cb1',
  newWasmBytes: 37_784,
}

/** Throws unless `value` has exactly these fields, each of the right shape. */
function checkFields(file: string, value: unknown, fields: Fields, at = '') {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Refusal('BAD_FILE', `${file}: ${at || 'the file'} is no object`)
  const given = value as Record<string, unknown>
  for (const name of Object.keys(given)) {
    if (!Object.hasOwn(fields, name))
      throw new Refusal(
        'BAD_FILE',
        `${file}: a field is not known under "${at}"`
      )
  }
  for (const [name, check] of Object.entries(fields)) {
    const path = `${at}${name}`
    if (!Object.hasOwn(given, name))
      throw new Refusal('BAD_FILE', `${file}: ${path} is missing`)
    if (typeof check !== 'function')
      checkFields(file, given[name], check, `${path}.`)
    else if (!check(given[name]))
      throw new Refusal('BAD_FILE', `${file}: ${path} is malformed`)
  }
}

export type Expectation = {
  version: 1
  network: 'TESTNET' | 'LOCAL'
  /** The contract set the backend works with. */
  nftContractId: string
  coreContractId: string
  balanceContractId: string
  chainEpoch: string
  deployment: string
  /** SHA-256 of the code before and after the upgrade. */
  oldWasmSha256: string
  newWasmSha256: string
  deployer: string
  admin: string
  upgrader: string
  minter: string
  /**
   * Sequence number of each signing account before the first step. With the
   * step log it tells whether an account sent anything the log does not know.
   */
  startSequences: Record<(typeof ORIGINAL_ROLES)[number], string>
  /**
   * The full path of the step log of this run, outside the repository. Another
   * log needs another file, and with it another confirmation.
   */
  stepLog: string
  /**
   * Stroops charged in this window before this log began: '0' on a first run.
   * They count against the two ceilings like the charges of the log.
   */
  chargedBefore: Record<Way, string>
  /** Every other key of the set. The minter is none of them. */
  otherKeys: string[]
  /** Starting balance of the minter account, in stroops. */
  minterFunding: string
  /** What the contract instance stores; the upgrade changes none of it. */
  state: {
    thresholdToken: string
    threshold: string
    baseUri: string
    name: string
    symbol: string
    schemaVersion: number
    /** Tokens minted so far; more is fine, fewer is not. */
    tokenCount: number
    /** The pause flag. A paused contract mints nothing. */
    paused: boolean
  }
  /**
   * Fees in stroops: the inclusion bid, a ceiling per step, and one for all
   * forward steps. The two steps of the way back have a ceiling of their own,
   * which nothing spent on the way forward can use up.
   */
  fees: {
    inclusion: string
    forward: string
    back: string
    steps: Record<(typeof STEPS)[number], string>
  }
}

// A different file format binds the reduced authority into both the
// confirmation and the log. It has no identity or budget for a minter.
export type CodeOnlyExpectation = Omit<
  Expectation,
  'version' | 'minter' | 'minterFunding' | 'otherKeys' | 'fees' | 'state'
> & {
  version: 2
  mode: 'code-only'
  state: Expectation['state'] & { paused: true }
  fees: Omit<Expectation['fees'], 'steps'> & { steps: Record<CodeStep, string> }
}
// The two earlier formats remain readable. Neither authorizes an installed
// resume. v3 admits only the four accounts and two code paths below.
export type InstalledExpectation = Omit<
  CodeOnlyExpectation,
  'version' | 'mode' | 'fees'
> & {
  version: 3
  mode: 'installed'
  runId: string
  previous: null | { file: string; journalSha256: string }
  pauser: string
  startSequences: Record<SignerRole, string>
  // One policy for all four accounts. A different policy needs a new review.
  signerPolicy: { masterWeight: 1; otherSigners: 0; low: 0; medium: 0; high: 0 }
  storageSha256: string
  tokens: { owner: string; author: string; article: string }[]
  fees: Omit<Expectation['fees'], 'steps'> & {
    steps: Record<InstalledStep, string>
  }
}

export type UpgradeExpectation =
  | Expectation
  | CodeOnlyExpectation
  | InstalledExpectation
export function installed(e: UpgradeExpectation): InstalledExpectation {
  if (e.version !== 3)
    throw new Refusal('BAD_FILE', 'this step requires an installed collectible')
  return e
}
export const rolesFor = (e: UpgradeExpectation) =>
  e.version === 3 ? INSTALLED_ROLES : ORIGINAL_ROLES
export const accountFor = (e: UpgradeExpectation, role: SignerRole) =>
  role === 'pauser' ? installed(e).pauser : e[role]
export const sequenceFor = (e: UpgradeExpectation, role: SignerRole) =>
  role === 'pauser'
    ? installed(e).startSequences.pauser
    : e.startSequences[role]

export const stepsFor = (e: UpgradeExpectation): readonly StepName[] =>
  e.version === 3 ? INSTALLED_STEPS : e.version === 2 ? CODE_STEPS : STEPS

export function stepCeiling(e: UpgradeExpectation, step: StepName): string {
  if (!stepsFor(e).includes(step))
    throw new Refusal('BAD_FILE', 'this step is outside the expectation file')
  return (e.fees.steps as Partial<Record<StepName, string>>)[step]!
}

export function withMinter(e: UpgradeExpectation): Expectation {
  if (e.version !== 1)
    throw new Refusal('BAD_FILE', 'this step requires a minter')
  return e
}

const COMMON = {
  network: oneOf('TESTNET', 'LOCAL'),
  nftContractId: contract,
  coreContractId: contract,
  balanceContractId: contract,
  chainEpoch: text,
  deployment: text,
  oldWasmSha256: hash,
  newWasmSha256: hash,
  deployer: account,
  admin: account,
  upgrader: account,
  startSequences: { deployer: int64, admin: int64, upgrader: int64 },
  stepLog: fullPath,
  chargedBefore: { forward: int64, back: int64 },
  state: {
    thresholdToken: contract,
    threshold: stroops,
    baseUri: text,
    name: text,
    symbol: text,
    schemaVersion: count,
    tokenCount: count,
    paused: oneOf(true, false),
  },
  fees: {
    inclusion: stroopsTo(BigInt(UINT32_MAX)),
    forward: stroops,
    back: stroops,
  },
}
const EXPECTATION: Fields = {
  ...COMMON,
  version: oneOf(1),
  minter: account,
  otherKeys: (value) => Array.isArray(value) && value.every(account),
  minterFunding: stroops,
  fees: {
    ...COMMON.fees,
    steps: Object.fromEntries(STEPS.map((step) => [step, stroops])),
  },
}
const CODE_EXPECTATION: Fields = {
  ...COMMON,
  version: oneOf(2),
  mode: oneOf('code-only'),
  state: { ...COMMON.state, paused: oneOf(true) },
  fees: {
    ...COMMON.fees,
    steps: Object.fromEntries(CODE_STEPS.map((step) => [step, stroops])),
  },
}

const INSTALLED_EXPECTATION: Fields = {
  ...COMMON,
  version: oneOf(3),
  mode: oneOf('installed'),
  runId: hash,
  previous: (value) => {
    if (value !== null)
      checkFields('previous segment', value, {
        file: fullPath,
        journalSha256: hash,
      })
    return true
  },
  pauser: account,
  startSequences: { ...COMMON.startSequences, pauser: int64 },
  signerPolicy: {
    masterWeight: oneOf(1),
    otherSigners: oneOf(0),
    low: oneOf(0),
    medium: oneOf(0),
    high: oneOf(0),
  },
  storageSha256: hash,
  tokens: (value) =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 2 &&
    value.every((token) => {
      checkFields('token', token, {
        owner: address,
        author: address,
        article: hash,
      })
      return true
    }),
  state: { ...COMMON.state, paused: oneOf(true), schemaVersion: oneOf(1) },
  fees: {
    ...COMMON.fees,
    steps: Object.fromEntries(
      INSTALLED_STEPS.map((step) => [step, stroopsTo(BigInt(UINT32_MAX))])
    ),
  },
}

export function parseExpectation(value: unknown): UpgradeExpectation {
  const version =
    value && typeof value === 'object' && 'version' in value
      ? value.version
      : undefined
  checkFields(
    'expectation file',
    value,
    version === 3
      ? INSTALLED_EXPECTATION
      : version === 2
        ? CODE_EXPECTATION
        : EXPECTATION
  )
  const expect = value as UpgradeExpectation
  if (expect.oldWasmSha256 === expect.newWasmSha256)
    throw new Refusal(
      'BAD_FILE',
      'expectation file: the two codes are the same'
    )
  if (expect.version === 3) {
    if (expect.network === 'TESTNET' && expect.tokens.length !== 1)
      throw new Refusal(
        'BAD_FILE',
        'the installed testnet baseline has exactly one token'
      )
    if (expect.network === 'TESTNET' && expect.nftContractId !== INSTALLED_NFT)
      throw new Refusal(
        'BAD_FILE',
        'expected the installed testnet collectible'
      )
    if (new Set(INSTALLED_ROLES.map((role) => expect[role])).size !== 4)
      throw new Refusal('BAD_FILE', 'the four accounts must be distinct')
    if (
      expect.tokens.length !== expect.state.tokenCount ||
      new Set(expect.tokens.map((t) => t.article)).size !== expect.tokens.length
    )
      throw new Refusal(
        'BAD_FILE',
        'token inventory differs from the expected count'
      )
    if (
      !expect.previous &&
      (expect.chargedBefore.forward !== '0' ||
        expect.chargedBefore.back !== '0')
    )
      throw new Refusal(
        'BAD_FILE',
        'previous charges require the reviewed journal'
      )
    return expect
  }
  if (expect.version === 2) return expect
  const others = [
    expect.deployer,
    expect.admin,
    expect.upgrader,
    ...expect.otherKeys,
  ]
  if (others.includes(expect.minter))
    throw new Refusal('MINTER_CONFLICT', 'the minter is another key of the set')
  return expect
}

/**
 * What the backend half reads before a change of the contract: the automatic
 * mint is off and nothing it signed can still land. `worker` is `not_deployed`
 * while the backend has no such worker: the switch and the lease are then
 * `absent` and no envelope exists.
 */
export type QuietStatement = {
  version: 1
  nftContractId: string
  coreContractId: string
  balanceContractId: string
  chainEpoch: string
  deployment: string
  worker: 'deployed' | 'not_deployed'
  switch: 'absent' | 'off' | 'on'
  lease: 'absent' | 'expired' | 'held'
  openEnvelopes: number
  /** ISO time, in UTC, of the first of these reads. */
  readAt: string
}

const QUIET: Fields = {
  version: oneOf(1),
  nftContractId: contract,
  coreContractId: contract,
  balanceContractId: contract,
  chainEpoch: text,
  deployment: text,
  worker: oneOf('deployed', 'not_deployed'),
  switch: oneOf('absent', 'off', 'on'),
  lease: oneOf('absent', 'expired', 'held'),
  openEnvelopes: count,
  readAt: isTime,
}

export const QUIET_MAX_AGE_MS = 10 * 60_000
/** A statement from a clock a little ahead of this one is still accepted. */
const CLOCK_SKEW_MS = 30_000

/** The statement, when it is for this set, fresh, and says quiet. */
export function checkQuiet(
  value: unknown,
  expect: UpgradeExpectation,
  now: number
): QuietStatement {
  checkFields('quiet statement', value, QUIET)
  const quiet = value as QuietStatement
  for (const name of [
    'nftContractId',
    'coreContractId',
    'balanceContractId',
    'chainEpoch',
    'deployment',
  ] as const) {
    if (quiet[name] !== expect[name])
      throw new Refusal('QUIET', `the statement names another ${name}`)
  }
  const age = now - Date.parse(quiet.readAt)
  if (!(age >= -CLOCK_SKEW_MS && age <= QUIET_MAX_AGE_MS))
    throw new Refusal('QUIET', 'the statement is not from the last 10 minutes')
  if (quiet.switch === 'on') throw new Refusal('QUIET', 'the switch is on')
  if (quiet.lease === 'held')
    throw new Refusal('QUIET', 'a run holds the lease')
  if (quiet.openEnvelopes !== 0)
    throw new Refusal('QUIET', `${quiet.openEnvelopes} envelopes are open`)
  if (
    quiet.worker === 'not_deployed' &&
    (quiet.switch !== 'absent' || quiet.lease !== 'absent')
  )
    throw new Refusal('QUIET', 'no worker is deployed, yet it has a state')
  return quiet
}

// A separate read by the independent operator, never inferred from a dry
// run. It covers enumeration that a list of RPC keys cannot establish.
export type ResumeReview = {
  version: 2
  step: ResumeStep
  runId: string
  expectation: string
  journalSha256: string
  runningHash: string
  ledger: number
  readAt: string
  accountsReconciled: true
  rolesClean: true
  approvalsClear: true
  accountsSha256: string
  rolesSha256: string
  approvalsSha256: string
}
export function checkReview(
  value: unknown,
  expected: Pick<
    ResumeReview,
    'step' | 'runId' | 'expectation' | 'journalSha256' | 'runningHash'
  >,
  floor: number,
  now: number
) {
  checkFields('resume review', value, {
    version: oneOf(2),
    step: oneOf('resume', 'resume-rollback', 'resume-abort'),
    runId: hash,
    expectation: hash,
    journalSha256: hash,
    runningHash: hash,
    ledger: count,
    readAt: isTime,
    accountsReconciled: oneOf(true),
    rolesClean: oneOf(true),
    approvalsClear: oneOf(true),
    accountsSha256: hash,
    rolesSha256: hash,
    approvalsSha256: hash,
  })
  const review = value as ResumeReview
  const age = now - Date.parse(review.readAt)
  if (
    Object.entries(expected).some(
      ([key, v]) => review[key as keyof ResumeReview] !== v
    ) ||
    review.ledger < floor ||
    !(age >= -CLOCK_SKEW_MS && age <= QUIET_MAX_AGE_MS)
  )
    throw new Refusal(
      'LOG_ANCHOR',
      'a fresh review of this run and journal is required'
    )
  return review
}
