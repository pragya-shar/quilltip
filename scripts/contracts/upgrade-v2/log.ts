/**
 * The step log: one JSON line per event, appended and flushed before the tool
 * goes on. It records what was signed, so that a run that stopped can find out
 * what became of it. It never decides whether a step is done: the chain does.
 *
 * One expectation file has one log. The first line holds the digest of that
 * file, and every later line must agree with the file and with the lines
 * before it. The v3 hash chain detects damage, not a rewrite or the loss of
 * a complete tail. Compare with the independent journal digest and ledger.
 */
import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeSync,
} from 'fs'
import { isAbsolute, relative, resolve } from 'path'

import { digest, sha256 } from './chain'
import { Refusal } from './errors'
import { inRealFolder, readInput, readJson, repeatsAField } from './files'
import {
  SIGNER,
  ALL_STEPS,
  INSTALLED_ROLES,
  accountFor,
  sequenceFor,
  parseExpectation,
  type InstalledExpectation,
  isTime,
  wayOf,
  stepsFor,
  type UpgradeExpectation as Expectation,
  type StepName,
  type Way,
} from './expect'

export type StartAcknowledgements = { coordinator: string; tester: string }
type StartOperation = StepName | 'begin-recovery'

/** The coordinator and tester reply independently. Only scope is checked here. */
function matchesStart(
  expect: InstalledExpectation,
  operation: StartOperation,
  journal: string,
  ack?: StartAcknowledgements
) {
  const scope = [
    'start',
    operation,
    expect.runId,
    digest(expect),
    journal,
  ].join(' ')
  return (
    ack?.coordinator === 'coordinator ' + scope &&
    ack.tester === 'tester ' + scope
  )
}

export type LogEvent =
  | {
      event: 'open'
      version?: 3
      runId?: string
      /** Digest of the expectation file, as a confirmation value binds it. */
      expectation: string
      network: string
      contract: string
      oldWasmSha256: string
      newWasmSha256: string
    }
  | ({ event: 'start'; operation: StartOperation } & StartAcknowledgements)
  | {
      event: 'sending'
      step: StepName
      hash: string
      signer: string
      /** Sequence number of the envelope. */
      sequence: string
      /** Close time of the latest ledger, read just before the send. */
      closedAt: number
      /** Ledger close time after which the envelope can no longer land. */
      maxTime: number
      /** The most the envelope can be charged, in stroops. */
      bid: string
      restores: string[]
      /** On the way back: steps that landed and were not proven. */
      passed?: StepName[]
      /** What the proof compares with, read just before. */
      before?: unknown
    }
  | {
      event: 'outcome'
      step: StepName
      hash: string
      status: 'success' | 'failed'
      ledger: number
      /** Stroops charged. */
      feeCharged: string
    }
  /** It never landed, and no longer can. It was charged nothing. */
  | { event: 'outcome'; step: StepName; hash: string; status: 'absent' }
  /** Signed, but never handed to the network. */
  | { event: 'unsent'; step: StepName; hash: string; reason: string }
  | {
      event: 'proof'
      step: StepName
      result: 'passed' | 'failed'
      lines: string[]
    }

export type LogLine = LogEvent & { at: string }
// The header binds the expectation, including the digest of the prior segment.
// Keep the checksum out of LogLine and the two legacy wire formats.
function installedRecords(lines: LogLine[]): string[] {
  let previous = 'Quilltip installed journal v3'
  return lines.map((line) => {
    previous = digest([previous, line])
    return JSON.stringify({ ...line, recordSha256: previous }) + '\n'
  })
}
export type Sending = Extract<LogLine, { event: 'sending' }>
type Outcome = Extract<LogLine, { event: 'outcome' }>
type Included = Extract<Outcome, { feeCharged: string }>
type Header = Extract<LogEvent, { event: 'open' }>

const isIncluded = (line: LogLine): line is Included =>
  line.event === 'outcome' && line.status !== 'absent'

type Check = (value: unknown) => boolean
const isText: Check = (value) => typeof value === 'string' && value !== ''
const isHash: Check = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const isAmount: Check = (value) =>
  typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value)
const isPositive: Check = (value) =>
  Number.isSafeInteger(value) && (value as number) > 0
const isStep: Check = (value) => ALL_STEPS.includes(value as StepName)
const isListOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(check)
const is =
  (...words: string[]): Check =>
  (value) =>
    words.includes(value as string)

const SENT = { step: isStep, hash: isHash }
type Shape = Record<string, Check>
/** The fields of each line beside `at` and `event`. A `?` may be missing. */
const SHAPES: Record<string, Shape> = {
  open: {
    'version?': (value) => value === 3,
    'runId?': isHash,
    expectation: isHash,
    network: isText,
    contract: isText,
    oldWasmSha256: isHash,
    newWasmSha256: isHash,
  },
  start: {
    operation: (value) => value === 'begin-recovery' || isStep(value),
    coordinator: isText,
    tester: isText,
  },
  sending: {
    ...SENT,
    signer: isText,
    sequence: isAmount,
    closedAt: isPositive,
    maxTime: isPositive,
    bid: isAmount,
    restores: isListOf(isText),
    'passed?': isListOf(isStep),
    'before?': () => true,
  },
  unsent: { ...SENT, reason: isText },
  proof: {
    step: isStep,
    result: is('passed', 'failed'),
    lines: (value) => isListOf(isText)(value) && (value as []).length > 0,
  },
}
const INCLUDED: Shape = {
  ...SENT,
  status: is('success', 'failed'),
  ledger: isPositive,
  feeCharged: isAmount,
}
const ABSENT: Shape = { ...SENT, status: is('absent') }

function wellFormed(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const { at, event, ...line } = value as Record<string, unknown>
  const shapes = new Map(Object.entries(SHAPES))
  const fields =
    event === 'outcome'
      ? line.status === 'absent'
        ? ABSENT
        : INCLUDED
      : shapes.get(event as string)
  return (
    isTime(at) &&
    fields !== undefined &&
    Object.keys(line).every(
      (name) => Object.hasOwn(fields, name) || Object.hasOwn(fields, `${name}?`)
    ) &&
    Object.entries(fields).every(([name, check]) => {
      const bare = name.replace('?', '')
      return Object.hasOwn(line, bare) ? check(line[bare]) : bare !== name
    })
  )
}

/**
 * What in the lines contradicts the file or an earlier line. The charges, the
 * open envelopes and the sequence numbers are counted from these lines.
 */
function contradiction(
  lines: LogLine[],
  expect: Expectation
): string | undefined {
  const sent = new Set<string>()
  const used = new Map<string, number>()
  let open: Sending | undefined
  let ledger = 0
  let operation: StartOperation | undefined
  if (expect.version === 3) {
    const first = lines[1]
    if (
      first?.event !== 'start' ||
      first.operation !== (expect.previous ? 'begin-recovery' : 'restore-roles')
    )
      return 'missing initial start acknowledgements'
  }
  const records = expect.version === 3 ? installedRecords(lines) : []
  for (const [index, line] of lines.entries()) {
    if ('step' in line && !stepsFor(expect).includes(line.step))
      return 'a step is outside the expectation file'
    if ((line.event === 'open') !== (index === 0))
      return 'its one header is not its first line'
    if (line.event === 'start') {
      // The first invocation creates its header after both people acknowledge
      // an empty file. Later acknowledgements bind every preceding byte.
      const before = index === 1 ? '' : records.slice(0, index).join('')
      if (
        expect.version !== 3 ||
        (line.operation === 'begin-recovery'
          ? !expect.previous || index !== 1
          : !stepsFor(expect).includes(line.operation)) ||
        !matchesStart(expect, line.operation, sha256(Buffer.from(before)), line)
      )
        return 'the start acknowledgements differ'
      operation = line.operation
    }
    if (
      expect.version === 3 &&
      (line.event === 'sending' || line.event === 'unsent')
    ) {
      if (operation !== line.step)
        return 'missing start before a signer request'
      operation = undefined
    }
    // One that was not sent can be built again, the same to the byte.
    if (line.event === 'unsent' && sent.has(line.hash))
      return 'an envelope was sent and not sent'
    if (line.event === 'sending') {
      if (sent.has(line.hash)) return 'an envelope was sent twice'
      sent.add(line.hash)
      const role = SIGNER[line.step]
      const signer = accountFor(expect, role)
      const before = used.get(signer) ?? 0
      if (open) return 'an envelope was sent while another was open'
      if (line.signer !== signer) return 'a step has another signer'
      if (
        BigInt(line.sequence) !==
        BigInt(sequenceFor(expect, role)) + BigInt(before + 1)
      )
        return 'a sequence number does not follow the ones before it'
      if (line.closedAt >= line.maxTime) return 'a time bound is in the past'
      open = line
    }
    if (line.event === 'outcome') {
      if (open?.hash !== line.hash || open.step !== line.step)
        return 'an outcome is not the one outcome of a send'
      if (isIncluded(line)) {
        if (BigInt(line.feeCharged) > BigInt(open.bid))
          return 'a charge is above its bid'
        if (line.ledger <= ledger) return 'the ledgers go back'
        ledger = line.ledger
        used.set(open.signer, (used.get(open.signer) ?? 0) + 1)
      }
      open = undefined
    }
  }
  return undefined
}

/** The path of the log, outside the repository: it names keys and transactions. */
function checkedPath(path: string): string {
  if (resolve(path) !== path || !inRealFolder(path))
    throw new Refusal(
      'LOG',
      'the folder of the step log does not exist, or its path is not the real path'
    )
  let top = ''
  try {
    top = realpathSync(
      execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: __dirname,
        encoding: 'utf8',
      }).trim()
    )
  } catch {
    throw new Refusal('LOG', 'the repository root is not known')
  }
  const rel = relative(top, path)
  if (!rel.startsWith('..') && !isAbsolute(rel))
    throw new Refusal('LOG', 'keep the step log outside the repository')
  return path
}

// Reconciliation can move the anchors and log path, never the approved
// accounts, state, contracts, code or fee ceilings.
function scope({
  runId: _id,
  previous: _prior,
  startSequences: _start,
  chargedBefore: _charges,
  stepLog: _path,
  ...fixed
}: InstalledExpectation) {
  return fixed
}

export class StepLog {
  private readonly path: string
  private readonly header: Header
  private locked = false
  private saved = ''
  private readonly previous?: StepLog
  /** The process, and which run of it. */
  private readonly owner = `${process.pid} ${randomUUID()}`
  lines: LogLine[]

  constructor(
    private readonly expect: Expectation,
    private readonly now: () => number,
    ancestors: string[] = []
  ) {
    this.path = checkedPath(expect.stepLog)
    if (expect.version === 3 && expect.previous) {
      if (ancestors.includes(this.path) || ancestors.length >= 16)
        throw new Refusal(
          'LOG_ANCHOR',
          'the recovery history is circular or too long'
        )
      const prior = parseExpectation(
        readJson(expect.previous.file, 'prior expectation')
      )
      if (
        prior.version !== 3 ||
        digest(scope(prior)) !== digest(scope(expect)) ||
        prior.runId === expect.runId
      )
        throw new Refusal('LOG_ANCHOR', 'the prior run or its scope differs')
      const log = new StepLog(prior, now, [...ancestors, this.path])
      if (
        !log.lines.length ||
        log.journalSha256() !== expect.previous.journalSha256 ||
        log.open() ||
        existsSync(prior.stepLog + '.lock')
      )
        throw new Refusal(
          'LOG_ANCHOR',
          'the prior journal is missing, changed, active or unresolved'
        )
      for (const way of ['forward', 'back'] as const)
        if (log.charged(way) !== BigInt(expect.chargedBefore[way]))
          throw new Refusal('LOG_ANCHOR', 'carry over every prior charge')
      for (const role of INSTALLED_ROLES)
        if (
          BigInt(expect.startSequences[role]) <
          BigInt(prior.startSequences[role]) + BigInt(log.consumed(prior[role]))
        )
          throw new Refusal('LOG_ANCHOR', 'a sequence went backwards')
      this.previous = log
    }
    this.header = {
      ...(expect.version === 3
        ? { version: 3 as const, runId: expect.runId }
        : {}),
      event: 'open',
      expectation: digest(expect),
      network: expect.network,
      contract: expect.nftContractId,
      oldWasmSha256: expect.oldWasmSha256,
      newWasmSha256: expect.newWasmSha256,
    }
    this.lines = this.read()
  }

  journalSha256(): string {
    return sha256(Buffer.from(this.saved))
  }

  /** Called under lock before a v3 submit, including a proof-only retry. */
  recordStart(operation: StartOperation, ack?: StartAcknowledgements) {
    const before = this.journalSha256()
    const pair = ack && { coordinator: ack.coordinator, tester: ack.tester }
    if (
      !this.locked ||
      this.expect.version !== 3 ||
      !pair ||
      !matchesStart(this.expect, operation, before, pair)
    )
      throw new Refusal(
        'LOG_ANCHOR',
        'need both start acknowledgements for this run'
      )
    if (!this.lines.length) {
      if (
        this.previous
          ? operation !== 'begin-recovery'
          : operation !== 'restore-roles'
      )
        throw new Refusal('LOG_ANCHOR', 'missing installed journal')
      this.append(this.header)
    } else if (operation === 'begin-recovery')
      throw new Refusal('LOG_ANCHOR', 'expected a new recovery segment')
    this.append({
      event: 'start',
      operation,
      ...pair,
    })
    return { before, after: this.journalSha256() }
  }

  // A resume can never create its missing journal. The only new segment
  // after the initial restore must be opened explicitly after reconciliation.
  beginRecovery(ack: StartAcknowledgements): void {
    if (!this.locked || !this.previous || this.lines.length)
      throw new Refusal('LOG_ANCHOR', 'expected a new, locked recovery segment')
    this.recordStart('begin-recovery', ack)
  }

  assertCurrent(): void {
    if (this.expect.version !== 3) return
    this.previous?.assertCurrent()
    if (this.previous && existsSync(this.previous.path + '.lock'))
      throw new Refusal('LOG_ANCHOR', 'the prior segment is in use')
    if (
      this.locked &&
      (!existsSync(this.path + '.lock') ||
        readInput(this.path + '.lock', 'journal lock').toString() !==
          this.owner)
    )
      throw new Refusal('LOG_ANCHOR', 'the run lost its journal lock')
    const exists = lstatSync(this.path, { throwIfNoEntry: false })
    if (
      exists
        ? readInput(this.path, 'journal').toString() !== this.saved
        : this.saved !== ''
    )
      throw new Refusal('LOG_ANCHOR', 'the reviewed journal has changed')
  }

  // A dry lookup can settle a line in memory only. Never use that as the
  // independently reviewed record for a resume.
  requireReviewedHistory(): void {
    this.assertCurrent()
    if (
      !this.lines.length ||
      this.open() ||
      this.unproven().length ||
      installedRecords(this.lines).join('') !== this.saved
    )
      throw new Refusal(
        'LOG_ANCHOR',
        'resume needs a complete, persisted and proven journal'
      )
  }

  private read(): LogLine[] {
    this.saved = ''
    if (!lstatSync(this.path, { throwIfNoEntry: false })) return []
    const raw = readInput(this.path, 'the step log').toString('utf8')
    this.saved = raw
    if (raw === '') {
      if (this.expect.version === 3)
        throw new Refusal('LOG_ANCHOR', 'empty installed journal')
      return []
    }
    let lines: LogLine[]
    try {
      if (!raw.endsWith('\n')) throw new Error('cut line')
      lines = raw
        .slice(0, -1)
        .split('\n')
        .map((line) => {
          const value = JSON.parse(line) as LogLine & { recordSha256?: string }
          if (repeatsAField(line)) throw new Error('a field twice')
          if (this.expect.version === 3) delete value.recordSha256
          return value
        })
    } catch {
      throw new Refusal('LOG', 'the step log has a line that does not parse')
    }
    if (!lines.every(wellFormed))
      throw new Refusal('LOG', 'the step log has a line of no known shape')
    if (this.expect.version === 3 && installedRecords(lines).join('') !== raw)
      throw new Refusal('LOG_ANCHOR', 'installed journal hash chain differs')
    const first = lines[0]!
    if (first.event === 'open' && first.expectation !== this.header.expectation)
      throw new Refusal(
        'LOG_ANCHOR',
        'the step log belongs to another expectation file; a new file needs a new log'
      )
    const { at: _, ...header } = first
    const wrong =
      first.event === 'open' && digest(header) !== digest(this.header)
        ? 'its header does not agree with the expectation file'
        : contradiction(lines, this.expect)
    if (wrong)
      throw new Refusal('LOG', `the step log is not coherent: ${wrong}`)
    return lines
  }

  /**
   * One sending run at a time. A lock that is there is never removed, not even
   * one whose process is gone: only a person can tell what that run did.
   */
  lock(): void {
    const path = `${this.path}.lock`
    let fd: number
    try {
      fd = openSync(path, 'wx', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      throw new Refusal(
        'LOG',
        `another run holds ${path}; delete that file only when its process is gone`
      )
    }
    this.locked = true
    writeSync(fd, this.owner)
    closeSync(fd)
    this.lines = this.read()
  }

  /** Frees the lock that this run took, and no other. */
  unlock(): void {
    if (!this.locked) return
    this.locked = false
    const path = `${this.path}.lock`
    if (existsSync(path) && readFileSync(path, 'utf8') === this.owner)
      rmSync(path)
  }

  /** Writes one event. A run without the lock keeps it in memory only. */
  append(event: LogEvent): void {
    if (this.lines.length === 0 && event.event !== 'open') {
      if (
        this.expect.version === 3 &&
        (this.previous || !('step' in event) || event.step !== 'restore-roles')
      )
        throw new Refusal('LOG_ANCHOR', 'missing installed journal')
      this.append(this.header)
    }
    if (this.locked) this.assertCurrent()
    const line = { at: new Date(this.now()).toISOString(), ...event } as LogLine
    this.lines.push(line)
    if (!this.locked) return
    const { O_APPEND, O_CREAT, O_NOFOLLOW, O_WRONLY } = constants
    const create =
      this.expect.version === 3
        ? event.event === 'open'
          ? O_CREAT | constants.O_EXCL
          : 0
        : O_CREAT
    const flags = O_APPEND | create | O_NOFOLLOW | O_WRONLY
    const fd = openSync(this.path, flags, 0o600)
    try {
      const raw =
        this.expect.version === 3
          ? installedRecords(this.lines).at(-1)!
          : JSON.stringify(line) + '\n'
      if (writeSync(fd, raw) !== Buffer.byteLength(raw))
        throw new Refusal('LOG', 'short journal write')
      this.saved += raw
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }

  /** The envelope that was about to be sent and has no outcome yet. */
  open(): Sending | undefined {
    const last = this.lines.findLast(
      (line) => line.event === 'sending' || line.event === 'outcome'
    )
    return last?.event === 'sending' ? last : undefined
  }

  /** A recorded dispatch counts even if its outcome was failed or absent. */
  dispatched(step: StepName): boolean {
    return (
      this.lines.some(
        (line) => line.event === 'sending' && line.step === step
      ) || Boolean(this.previous?.dispatched(step))
    )
  }

  private included(): Included[] {
    return this.lines.filter(isIncluded)
  }

  /** Stroops charged for one way in this window: before this log, and in it. */
  charged(way: Way): bigint {
    return this.included()
      .filter((line) => wayOf(line.step) === way)
      .reduce(
        (sum, line) => sum + BigInt(line.feeCharged),
        BigInt(this.expect.chargedBefore[way])
      )
  }

  /** What is left of the ceiling of one way. */
  left(way: Way): bigint {
    return BigInt(this.expect.fees[way]) - this.charged(way)
  }

  /** The ledger of the last envelope that landed, or 0. */
  latestLedger(): number {
    return this.included().at(-1)?.ledger ?? this.previous?.latestLedger() ?? 0
  }

  /** Envelopes of this account in a ledger: each used a sequence number. */
  consumed(signer: string): number {
    const hashes = this.included().map((line) => line.hash)
    return this.lines.filter(
      (line) =>
        line.event === 'sending' &&
        line.signer === signer &&
        hashes.includes(line.hash)
    ).length
  }

  /** Steps that landed and have no passed proof since. */
  unproven(): StepName[] {
    const open = new Set<StepName>(this.previous?.unproven())
    for (const line of this.lines) {
      if (isIncluded(line) && line.status === 'success') open.add(line.step)
      if (line.event === 'proof' && line.result === 'passed')
        open.delete(line.step)
    }
    return [...open]
  }

  /** Whether `step` has a passed proof, and `undo` has not landed after it. */
  provenSince(step: StepName, undo: StepName): boolean {
    let proven = false
    for (const line of this.lines) {
      if (line.event === 'proof' && line.result === 'passed')
        proven ||= line.step === step
      if (isIncluded(line) && line.status === 'success' && line.step === undo)
        proven = false
    }
    return proven
  }

  /** The step's last success: where it landed, and what was read before it. */
  landed(step: StepName): { ledger: number; before?: unknown } | undefined {
    const last = this.included()
      .filter((line) => line.step === step && line.status === 'success')
      .at(-1)
    if (!last) return this.previous?.landed(step)
    const sent = this.lines.find(
      (line) => line.event === 'sending' && line.hash === last.hash
    ) as Sending
    return { ledger: last.ledger, before: sent.before }
  }
}
