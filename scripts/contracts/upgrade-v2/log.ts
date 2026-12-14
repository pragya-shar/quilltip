/**
 * The step log: one JSON line per event, appended and flushed before the tool
 * goes on. It records what was signed, so that a run that stopped can find out
 * what became of it. It never decides whether a step is done: the chain does.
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
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path'

import { Refusal } from './errors'
import { readInput } from './files'
import { STEPS, WAY_BACK, isTime, type StepName } from './expect'

export type LogEvent =
  | {
      event: 'open'
      network: string
      contract: string
      oldWasmSha256: string
      newWasmSha256: string
    }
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
      status: 'success' | 'failed' | 'absent'
      ledger?: number
      /** Stroops charged; '0' when the envelope never landed. */
      feeCharged: string
    }
  /** Signed, but never handed to the network. */
  | { event: 'unsent'; step: StepName; hash: string; reason: string }
  | { event: 'proof'; step: StepName; lines: string[] }

export type LogLine = LogEvent & { at: string }
export type Sending = Extract<LogLine, { event: 'sending' }>
type Outcome = Extract<LogLine, { event: 'outcome' }>
type Header = Omit<Extract<LogEvent, { event: 'open' }>, 'event'>

const UNDOES: Partial<Record<StepName, StepName[]>> = {
  'rollback-code': ['upgrade'],
  revoke: ['grant', 'extend-role'],
}

const HASH = /^[0-9a-f]{64}$/

function wellFormed(line: LogLine): boolean {
  if (!isTime(line?.at)) return false
  if (line.event === 'open') return true
  if (!STEPS.includes(line.step)) return false
  if (line.event === 'proof') return true
  if (!HASH.test(line.hash)) return false
  if (line.event === 'unsent') return true
  if (line.event === 'sending')
    return (
      typeof line.signer === 'string' &&
      /^\d{1,19}$/.test(line.sequence) &&
      Number.isSafeInteger(line.closedAt) &&
      Number.isSafeInteger(line.maxTime) &&
      line.closedAt < line.maxTime &&
      /^\d{1,19}$/.test(line.bid)
    )
  return (
    line.event === 'outcome' &&
    ['success', 'failed', 'absent'].includes(line.status) &&
    (line.status === 'absent' || Number.isSafeInteger(line.ledger)) &&
    /^\d{1,19}$/.test(line.feeCharged)
  )
}

/**
 * Whether each outcome is the one outcome of an envelope that was sent before
 * it, and not dearer than its bid. The charges and the open envelopes are
 * counted from these lines.
 */
function paired(lines: LogLine[]): boolean {
  const sent = new Map<string, { step: StepName; bid: string; open: boolean }>()
  for (const line of lines) {
    if (line.event === 'sending') {
      if (sent.has(line.hash)) return false
      sent.set(line.hash, { ...line, open: true })
    } else if (line.event === 'outcome') {
      const envelope = sent.get(line.hash)
      if (
        !envelope?.open ||
        envelope.step !== line.step ||
        BigInt(line.feeCharged) > BigInt(envelope.bid)
      )
        return false
      envelope.open = false
    }
  }
  return true
}

/** Refuses a log inside the repository: it names keys and transactions. */
function outsideRepo(path: string): string {
  const full = resolve(path)
  if (!existsSync(dirname(full)))
    throw new Refusal('LOG', 'the folder of the step log does not exist')
  const real = join(realpathSync(dirname(full)), basename(full))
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
  const rel = relative(top, real)
  if (!rel.startsWith('..') && !isAbsolute(rel))
    throw new Refusal('LOG', 'keep the step log outside the repository')
  return real
}

export class StepLog {
  private readonly path: string
  private locked = false
  /** The process, and which run of it. */
  private readonly owner = `${process.pid} ${randomUUID()}`
  lines: LogLine[]

  constructor(
    path: string,
    private readonly header: Header,
    private readonly now: () => number
  ) {
    this.path = outsideRepo(path)
    this.lines = this.read()
  }

  private read(): LogLine[] {
    if (!lstatSync(this.path, { throwIfNoEntry: false })) return []
    const raw = readInput(this.path, 'the step log').toString('utf8')
    let lines: LogLine[]
    try {
      if (raw !== '' && !raw.endsWith('\n')) throw new Error('cut line')
      lines = raw
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as LogLine)
    } catch {
      throw new Refusal('LOG', 'the step log has a line that does not parse')
    }
    if (!lines.every(wellFormed))
      throw new Refusal('LOG', 'the step log has a line of no known shape')
    if (!paired(lines))
      throw new Refusal(
        'LOG',
        'the step log has an outcome that is not the one outcome of a send'
      )
    const first = lines[0]
    if (!first) return []
    for (const name of Object.keys(this.header) as (keyof Header)[]) {
      if (first.event !== 'open' || first[name] !== this.header[name])
        throw new Refusal('LOG', `the step log is for another ${name}`)
    }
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
    if (this.lines.length === 0 && event.event !== 'open')
      this.append({ event: 'open', ...this.header })
    const line = { at: new Date(this.now()).toISOString(), ...event } as LogLine
    this.lines.push(line)
    if (!this.locked) return
    const { O_APPEND, O_CREAT, O_NOFOLLOW, O_WRONLY } = constants
    const flags = O_APPEND | O_CREAT | O_NOFOLLOW | O_WRONLY
    const fd = openSync(this.path, flags, 0o600)
    try {
      writeSync(fd, `${JSON.stringify(line)}\n`)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }

  private outcomes(): Map<string, Outcome> {
    return new Map(
      this.lines
        .filter((line): line is Outcome => line.event === 'outcome')
        .map((line) => [line.hash, line])
    )
  }

  /** Envelopes that were about to be sent and whose outcome is not known. */
  open(): Sending[] {
    const known = this.outcomes()
    return this.lines.filter(
      (line): line is Sending =>
        line.event === 'sending' && !known.has(line.hash)
    )
  }

  /** Stroops charged so far for the steps forward, or for the way back. */
  charged(way: 'forward' | 'back'): bigint {
    return [...this.outcomes().values()]
      .filter((line) => WAY_BACK.includes(line.step) === (way === 'back'))
      .reduce((sum, line) => sum + BigInt(line.feeCharged), BigInt(0))
  }

  /** The ledger of the last envelope that landed, or 0. */
  latestLedger(): number {
    return Math.max(
      0,
      ...[...this.outcomes().values()].map((line) => line.ledger ?? 0)
    )
  }

  /** Envelopes of this account in a ledger: each used a sequence number. */
  consumed(signer: string): number {
    const known = this.outcomes()
    return this.lines.filter((line) => {
      if (line.event !== 'sending' || line.signer !== signer) return false
      const status = known.get(line.hash)?.status
      return status === 'success' || status === 'failed'
    }).length
  }

  /**
   * Steps that landed and were not proven since. A proven way back also
   * settles the steps that it undoes.
   */
  unproven(): StepName[] {
    const open = new Set<StepName>()
    for (const line of this.lines) {
      if (line.event === 'outcome' && line.status === 'success')
        open.add(line.step)
      if (line.event !== 'proof') continue
      for (const step of [line.step, ...(UNDOES[line.step] ?? [])])
        open.delete(step)
    }
    return [...open]
  }

  /** The step's last success: where it landed, and what was read before it. */
  landed(step: StepName): { ledger?: number; before?: unknown } | undefined {
    const last = [...this.outcomes().values()]
      .filter((line) => line.step === step && line.status === 'success')
      .at(-1)
    if (!last) return undefined
    const sent = this.lines.find(
      (line) => line.event === 'sending' && line.hash === last.hash
    ) as Sending
    return { ledger: last.ledger, before: sent.before }
  }
}
