/**
 * The in-place upgrade tool of the collectible contract, on a ledger in
 * memory. `upgrade-v2/rehearsal/rehearsal.test.ts` runs the same steps on a
 * local network.
 */
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { syncBuiltinESMExports } from 'module'
import { tmpdir } from 'os'
import { join } from 'path'

import {
  Account,
  Address,
  Keypair,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NetworkGuardError } from '../lib/network-guard'
import { main } from './upgrade-v2-testnet'
import {
  Chain,
  accountKey,
  codeKey,
  instanceKey,
  isCounter,
  roleKeys,
  sha256,
} from './upgrade-v2/chain'
import { resolveDeployNetwork } from './deploy-v2/network'
import { accessOf, checkEnvelope } from './upgrade-v2/envelope'
import { ReadFailed } from './upgrade-v2/errors'
import {
  CODE_PINS,
  CODE_STEPS,
  type CodeOnlyExpectation,
  STEPS,
  checkQuiet,
  parseExpectation,
  type Expectation,
  type StepName,
} from './upgrade-v2/expect'
import {
  EXPECT,
  FakeLedger,
  KEYS,
  NEW_WASM,
  NFT,
  OLD_WASM,
  START,
  quietAt,
  signerFor,
  wasmWith,
  type Fault,
} from './upgrade-v2/fake-ledger'
import { readJson } from './upgrade-v2/files'
import type { LogLine, Sending } from './upgrade-v2/log'
import { report } from './upgrade-v2/report'
import { runStep, type RunOptions, type StepSigner } from './upgrade-v2/run'
import {
  EXTENDED,
  EXTEND_TO,
  ROLLBACK_MIN,
  STEP,
  checkInterface,
} from './upgrade-v2/steps'
import { args } from './upgrade-v2/chain'

// A single scenario can serialize and verify several complete upgrade and
// rollback logs. Give those operations room under parallel CI load. Expiry
// and signing deadlines are still exercised on the ledger's own clock.
vi.setConfig({ testTimeout: 30_000 })

const ENV = {
  QUILLTIP_NETWORK_GUARD_OPT_IN: 'testnet',
  STELLAR_NETWORK: 'TESTNET',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
}
const FORWARD: StepName[] = [
  'upload',
  'extend',
  'upgrade',
  'account',
  'grant',
  'extend-role',
]
const BACK: StepName[] = ['rollback-code', 'revoke']
const newCode = codeKey(EXPECT.newWasmSha256)
const oldCode = codeKey(EXPECT.oldWasmSha256)
const minterRole = roleKeys.has(NFT, EXPECT.minter, 'attester')

let dir: string
let logPath: string
let ledger: FakeLedger
/** What the file of this run has besides its log. */
let run: Partial<Expectation>

beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'nft-upgrade-'))
  logPath = join(dir, 'steps.jsonl')
  ledger = new FakeLedger()
  run = {}
})
afterEach(() => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  rmSync(dir, { recursive: true, force: true })
})

const signers: RunOptions['signers'] = async (role) => signerFor(KEYS[role])
/** The file of this test: it names the log of this test. */
const fileOf = (change: Partial<Expectation> = {}): Expectation => ({
  ...EXPECT,
  ...run,
  stepLog: logPath,
  ...change,
})
/** Another network and no log: everything from the start. */
function fresh() {
  ledger = new FakeLedger()
  rmSync(logPath, { force: true })
}
/** A new run on the same network: a new file, with a log of its own. */
function newRun(change: Partial<Expectation> = {}) {
  const start = (who: Keypair) => {
    const data = ledger.entries.get(accountKey(who.publicKey()))?.data
    return data?.type === 'account' ? String(data.account.seqNum) : '0'
  }
  run = {
    startSequences: {
      deployer: start(KEYS.deployer),
      admin: start(KEYS.admin),
      upgrader: start(KEYS.upgrader),
    },
    ...change,
  }
  logPath = join(dir, `steps-${ledger.sent.length}.jsonl`)
}
const options = (
  step: StepName,
  change: Partial<RunOptions> = {}
): RunOptions => ({
  env: ENV,
  expect: fileOf(),
  step,
  wasm: NEW_WASM,
  quiet: () => quietAt(ledger.now),
  deps: ledger.deps,
  ...change,
})
const dry = (step: StepName, change: Partial<RunOptions> = {}) =>
  runStep(options(step, change))
/** A dry run, then the send with the value it printed. */
async function send(step: StepName, change: Partial<RunOptions> = {}) {
  const confirm = (await dry(step, change)).plan?.confirm
  return runStep(options(step, { submit: true, confirm, signers, ...change }))
}
async function sendAll(steps: StepName[], change: Partial<RunOptions> = {}) {
  for (const step of steps)
    expect((await send(step, change)).status, step).toBe('sent')
}
const refuses = (code: string) =>
  expect.objectContaining({ name: 'Refusal', code }) as Error
const logLines = () =>
  readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as LogLine)
const events = () => logLines().map((line) => line.event)
/** Stroops charged in the log for these steps. */
const spent = (steps: StepName[]) =>
  logLines().reduce(
    (sum, line) =>
      line.event === 'outcome' &&
      line.status !== 'absent' &&
      steps.includes(line.step)
        ? sum + BigInt(line.feeCharged)
        : sum,
    BigInt(0)
  )
const sending = () =>
  logLines().filter((line): line is Sending => line.event === 'sending')
const withFees = (fees: Partial<Expectation['fees']>): Expectation =>
  fileOf({ fees: { ...EXPECT.fees, ...fees } })
const hashesOf = ({ oldWasmSha256, newWasmSha256 }: typeof CODE_PINS) => ({
  oldWasmSha256,
  newWasmSha256,
})
/** The steps that must have run before `step`. */
const before = (step: StepName): StepName[] =>
  BACK.includes(step) ? FORWARD : FORWARD.slice(0, FORWARD.indexOf(step))

describe('the steps, in order', () => {
  it('go forward, back and forward again, one envelope each', async () => {
    await sendAll(FORWARD)
    expect(ledger.wasmHash).toBe(EXPECT.newWasmSha256)
    expect(ledger.remaining(newCode)).toBeGreaterThan(EXTENDED)
    expect(ledger.remaining(minterRole)).toBeGreaterThan(EXTENDED)

    await sendAll(BACK)
    expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
    expect(ledger.entries.has(minterRole)).toBe(false)

    await sendAll(['upgrade', 'grant', 'extend-role'])
    expect(ledger.wasmHash).toBe(EXPECT.newWasmSha256)
    expect(ledger.sent).toHaveLength(11)
    expect(new Set(events())).toEqual(
      new Set(['open', 'sending', 'outcome', 'proof'])
    )
  })

  it.each(STEPS)('%s: the second run sends nothing', async (step) => {
    await sendAll([...before(step), step])
    const sends = ledger.sent.length
    // With a dry run before it: a step that is not skipped would be sent.
    const again = await send(step)
    expect(ledger.sent).toHaveLength(sends)
    expect(again.status).toBe('done')
    expect(again.proof.length).toBeGreaterThan(0)
  })

  it.each(STEPS)('%s: a run without submit sends nothing', async (step) => {
    await sendAll(before(step))
    const sends = ledger.sent.length
    const { confirm, ...planned } = (await dry(step, { signers })).plan!
    expect(confirm).toMatch(/^[0-9a-f]{12}$/)
    expect(planned.signer).toMatch(/^G/)
    expect(
      (await dry(step, { signers, confirm })).status,
      'a confirmation value alone sends nothing'
    ).toBe('planned')
    expect(ledger.sent).toHaveLength(sends)
  })

  it.each(STEPS)('%s: signs as its own role only', async (step) => {
    await sendAll(before(step))
    const role = { deployer: 0, upgrader: 0, admin: 0 }
    await send(step, {
      signers: async (name, address) => {
        if (name === 'pauser') throw new Error('legacy steps have no pauser')
        role[name]++
        expect(address).toBe(EXPECT[name])
        return signerFor(KEYS[name])
      },
    })
    const wanted = {
      upgrade: 'upgrader',
      'rollback-code': 'upgrader',
      grant: 'admin',
      revoke: 'admin',
    }[step as string]
    expect(role).toEqual({
      deployer: wanted ? 0 : 1,
      upgrader: wanted === 'upgrader' ? 1 : 0,
      admin: wanted === 'admin' ? 1 : 0,
    })
  })
})

describe('the network and the files', () => {
  it('refuses mainnet before any request', async () => {
    await expect(
      dry('upload', { env: { ...ENV, STELLAR_NETWORK: 'PUBLIC' } })
    ).rejects.toBeInstanceOf(NetworkGuardError)
    expect(ledger.requests).toEqual([])
  })

  it('refuses a server of another network, before and just before a send', async () => {
    ledger.passphrase = 'Public Global Stellar Network ; September 2015'
    await expect(dry('upload')).rejects.toBeInstanceOf(NetworkGuardError)
    expect(ledger.requests).toEqual(['getNetwork'])

    ledger = new FakeLedger()
    const { confirm } = (await dry('upload')).plan!
    const submitted = runStep(
      options('upload', {
        submit: true,
        confirm,
        signers: async () => ({
          ...signerFor(KEYS.deployer),
          sign: async (txHash) => {
            ledger.passphrase = 'another'
            return KEYS.deployer.sign(txHash)
          },
        }),
      })
    )
    await expect(submitted).rejects.toBeInstanceOf(NetworkGuardError)
    expect(ledger.sent).toHaveLength(0)
  })

  it('refuses a file of another network', async () => {
    await expect(
      dry('upload', { expect: { ...fileOf(), network: 'LOCAL' } })
    ).rejects.toEqual(refuses('NETWORK_MISMATCH'))
    expect(ledger.requests).toEqual([])
  })

  it('refuses another Wasm, and one without the two functions', async () => {
    await expect(
      dry('upload', { wasm: wasmWith(['upgrade', 'mint_eligible'], 'x') })
    ).rejects.toEqual(refuses('WRONG_WASM'))
    expect(ledger.requests).toEqual([])
    await expect(dry('upload', { wasm: undefined })).rejects.toEqual(
      refuses('NO_WASM')
    )
    checkInterface(NEW_WASM)
    for (const wasm of [OLD_WASM, wasmWith(['mint_eligible']), Buffer.of(0)])
      expect(() => checkInterface(wasm)).toThrow('WRONG_WASM')
  })

  it('refuses a missing, extra or malformed field, and names no value', () => {
    expect(parseExpectation(EXPECT)).toEqual(EXPECT)
    const { admin: _, ...missing } = EXPECT
    for (const name of ['stepLog', 'chargedBefore'] as const) {
      const { [name]: __, ...rest } = EXPECT
      expect(() => parseExpectation(rest)).toThrow(`${name} is missing`)
    }
    const bad: [unknown, string][] = [
      [missing, 'admin is missing'],
      [{ ...EXPECT, secret: 'SHOWN' }, 'a field is not known'],
      [{ ...EXPECT, admin: 'SHOWN' }, 'admin is malformed'],
      [{ ...EXPECT, minterFunding: '0' }, 'minterFunding is malformed'],
      [{ ...EXPECT, state: { ...EXPECT.state, threshold: 5 } }, 'state.thresh'],
      [withFees({ steps: { upload: '1' } as never }), 'fees.steps.extend'],
      [{ ...EXPECT, newWasmSha256: EXPECT.oldWasmSha256 }, 'the same'],
      [[], 'no object'],
    ]
    for (const [value, message] of bad) {
      expect(() => parseExpectation(value)).toThrow(message)
      expect(() => parseExpectation(value)).not.toThrow('SHOWN')
    }
  })

  it.each(['deployer', 'admin', 'upgrader'] as const)(
    'refuses a minter that is the %s',
    (role) => {
      expect(() =>
        parseExpectation({ ...EXPECT, minter: EXPECT[role] })
      ).toThrow('MINTER_CONFLICT')
    }
  )

  it('refuses a minter that is any other key of the set', () => {
    expect(() =>
      parseExpectation({ ...EXPECT, minter: EXPECT.otherKeys[0] })
    ).toThrow('MINTER_CONFLICT')
  })
})

describe('the step log', () => {
  it('stays outside the repository', async () => {
    await expect(
      dry('upload', { expect: fileOf({ stepLog: join(__dirname, 'x.jsonl') }) })
    ).rejects.toEqual(refuses('LOG'))
  })

  it('belongs to one file: every other one is refused, whatever it changes', async () => {
    await send('upload')
    const others: Partial<Expectation>[] = [
      { deployment: 'backend-2' },
      { startSequences: { ...EXPECT.startSequences, admin: '8' } },
      { chargedBefore: { forward: '1', back: '0' } },
      { chargedBefore: { forward: '0', back: '1' } },
      { state: { ...EXPECT.state, tokenCount: 0 } },
      { fees: { ...EXPECT.fees, forward: '2999999999' } },
    ]
    for (const other of others)
      for (const step of ['extend', 'rollback-code'] as const)
        await expect(dry(step, { expect: fileOf(other) })).rejects.toEqual(
          refuses('LOG_ANCHOR')
        )
    expect((await dry('extend')).status).toBe('planned')
    const [header] = logLines()
    expect(header).toMatchObject({
      event: 'open',
      expectation: sha256(Buffer.from(JSON.stringify(fileOf()))),
    })
  })

  it('is at its real path, named in full', async () => {
    const link = join(dir, 'link')
    const real = join(dir, 'real')
    mkdirSync(real)
    symlinkSync(real, link)
    for (const stepLog of [
      join(link, 'steps.jsonl'),
      `${dir}/real/../steps.jsonl`,
      join(dir, 'none', 'steps.jsonl'),
    ])
      await expect(
        dry('upload', { expect: fileOf({ stepLog }) })
      ).rejects.toEqual(refuses('LOG'))
    const stepLog = join(real, 'steps.jsonl')
    expect((await dry('upload', { expect: fileOf({ stepLog }) })).status).toBe(
      'planned'
    )
  })

  it('refuses a line that does not parse or has no known shape', async () => {
    for (const text of ['{"event":', '{"event":"sending","at":"x"}\n']) {
      writeFileSync(logPath, text)
      await expect(dry('upload')).rejects.toEqual(refuses('LOG'))
    }
  })

  it('begins in a file that is there and empty', async () => {
    writeFileSync(logPath, '')
    expect((await send('upload')).status).toBe('sent')
    expect(events()).toEqual(['open', 'sending', 'outcome', 'proof'])
  })

  it('lets one run send at a time, and never removes the lock of another', async () => {
    const lock = `${logPath}.lock`
    const { confirm } = (await dry('upload')).plan!
    const submit = () =>
      runStep(options('upload', { submit: true, confirm, signers }))
    // The second process is gone. What it did is not known here.
    for (const pid of [String(process.ppid), '999999999']) {
      writeFileSync(lock, pid)
      await expect(submit()).rejects.toThrow('steps.jsonl.lock; delete')
      expect(readFileSync(lock, 'utf8')).toBe(pid)
    }
    expect(ledger.sent).toHaveLength(0)
    rmSync(lock)
    expect((await submit()).status).toBe('sent')
    expect(existsSync(lock)).toBe(false)
  })

  it('frees its lock when the log turns out bad under it', async () => {
    await send('upload')
    let reads = 0
    const original = fs.readFileSync
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((
      ...given: Parameters<typeof original>
    ) => {
      // The second read of the log is the one under the lock.
      if (typeof given[0] === 'number' && ++reads === 2)
        return Buffer.from('{"event":')
      return original(...given)
    }) as typeof fs.readFileSync)
    syncBuiltinESMExports()
    await expect(
      runStep(options('extend', { submit: true, confirm: 'x', signers }))
    ).rejects.toEqual(refuses('LOG'))
    spy.mockRestore()
    syncBuiltinESMExports()
    expect(reads).toBe(2)
    expect(existsSync(`${logPath}.lock`)).toBe(false)
  })

  it('leaves a lock that another run took meanwhile', async () => {
    const lock = `${logPath}.lock`
    const { confirm } = (await dry('upload')).plan!
    await runStep(
      options('upload', {
        submit: true,
        confirm,
        signers: async (role) => {
          writeFileSync(lock, String(process.pid))
          return signerFor(KEYS[role])
        },
      })
    )
    expect(readFileSync(lock, 'utf8')).toBe(String(process.pid))
  })

  it('does not write through a link that appeared meanwhile', async () => {
    const other = join(dir, 'other.txt')
    writeFileSync(other, 'mine')
    const { confirm } = (await dry('upload')).plan!
    await expect(
      runStep(
        options('upload', {
          submit: true,
          confirm,
          signers: async (role) => {
            symlinkSync(other, logPath)
            return signerFor(KEYS[role])
          },
        })
      )
    ).rejects.toThrow('ELOOP')
    expect(readFileSync(other, 'utf8')).toBe('mine')
    expect(ledger.sent).toHaveLength(0)
  })

  it('flushes every line before the run goes on', async () => {
    const flushed: number[] = []
    const flush = vi
      .spyOn(fs, 'fsyncSync')
      .mockImplementation(() => void flushed.push(ledger.sent.length))
    syncBuiltinESMExports()
    await send('upload')
    flush.mockRestore()
    syncBuiltinESMExports()
    // The first line and the envelope, before the send; two lines after it.
    expect(flushed).toEqual([0, 0, 1, 1])
  })

  describe('refuses', () => {
    beforeEach(async () => {
      await send('upload')
    })
    const rewrite = (edit: (text: string) => string) =>
      writeFileSync(logPath, edit(readFileSync(logPath, 'utf8')))
    const line = (event: string, change: object = {}) =>
      `${JSON.stringify({ ...logLines().find((l) => l.event === event), ...change })}\n`
    const cases: [string, () => void][] = [
      ['a last line without its end', () => rewrite((t) => t.trimEnd())],
      [
        'a time that is no text',
        () => rewrite((t) => t + line('proof', { at: START })),
      ],
      ['a second outcome', () => rewrite((t) => t + line('outcome'))],
      [
        'an outcome without a send',
        () => rewrite((t) => t + line('outcome', { hash: 'ab'.repeat(32) })),
      ],
      [
        'the outcome of another step',
        () =>
          rewrite((t) =>
            t.replace(line('outcome'), line('outcome', { step: 'extend' }))
          ),
      ],
      [
        'a charge above the bid',
        () =>
          rewrite((t) =>
            t.replace(
              line('outcome'),
              line('outcome', { feeCharged: '9999999999' })
            )
          ),
      ],
      ['an envelope twice', () => rewrite((t) => t + line('sending'))],
      [
        'an envelope again after it never landed',
        () =>
          rewrite(
            (t) =>
              t.replace(
                line('outcome'),
                line('outcome', {
                  status: 'absent',
                  ledger: undefined,
                  feeCharged: undefined,
                })
              ) + line('sending')
          ),
      ],
      [
        'the outcome of another envelope',
        () =>
          rewrite((t) =>
            t.replace(
              line('outcome'),
              line('outcome', { hash: 'ab'.repeat(32) })
            )
          ),
      ],
      ['an empty line', () => rewrite((t) => `${t}\n`)],
      [
        'a field twice',
        () => rewrite((t) => t.replace('"event":"open"', '$&,"event":"open"')),
      ],
      ['no header', () => rewrite((t) => t.slice(t.indexOf('\n') + 1))],
      ['a second header', () => rewrite((t) => t + line('open'))],
      ...(['open', 'sending', 'outcome', 'proof'] as const).map(
        (event): [string, () => void] => [
          `a field that a line of ${event} does not have`,
          () =>
            rewrite((t) => t.replace(line(event), line(event, { more: 1 }))),
        ]
      ),
      [
        'a header of another contract under the same file',
        () =>
          rewrite((t) =>
            t.replace(line('open'), line('open', { contract: 'another' }))
          ),
      ],
      ...(
        [
          ['a charge', { status: 'absent', ledger: undefined }],
          ['a ledger', { status: 'absent', feeCharged: undefined }],
        ] as const
      ).map(([what, change]): [string, () => void] => [
        `an absent envelope with ${what}`,
        () =>
          rewrite((t) =>
            t.replace(line('outcome'), line('outcome', { ...change }))
          ),
      ]),
      ...(
        [
          ['no charge', { feeCharged: undefined }],
          ['no ledger', { ledger: undefined }],
          ['ledger 0', { ledger: 0 }],
        ] as const
      ).map(([what, change]): [string, () => void] => [
        `an envelope that landed with ${what}`,
        () =>
          rewrite((t) =>
            t.replace(line('outcome'), line('outcome', { ...change }))
          ),
      ]),
      ...(
        [
          ['no result', { result: undefined }],
          ['another result', { result: 'maybe' }],
          ['no lines', { lines: undefined }],
          ['an empty list of lines', { lines: [] }],
          ['a line that is no text', { lines: ['a', 1] }],
          ['text for lines', { lines: 'a' }],
        ] as const
      ).map(([what, change]): [string, () => void] => [
        `a proof with ${what}`,
        () =>
          rewrite((t) =>
            t.replace(line('proof'), line('proof', { ...change }))
          ),
      ]),
      ...(
        [
          ['a sequence number one too high', { sequence: '9' }],
          ['a sequence number one too low', { sequence: '7' }],
          ['another signer', { signer: EXPECT.admin }],
          ['a time bound before the send', { closedAt: 2e9, maxTime: 2e9 }],
        ] as const
      ).map(([what, change]): [string, () => void] => [
        `a send with ${what}`,
        () =>
          rewrite((t) =>
            t.replace(line('sending'), line('sending', { ...change }))
          ),
      ]),
      [
        'a send while another is open',
        () =>
          rewrite(
            (t) =>
              t.replace(line('outcome'), '') +
              line('sending', { hash: 'ab'.repeat(32) })
          ),
      ],
      [
        'an envelope that was sent and not sent',
        () =>
          rewrite(
            (t) =>
              t +
              `${JSON.stringify({ at: logLines()[0]!.at, event: 'unsent', step: 'upload', hash: sending()[0]!.hash, reason: 'QUIET' })}\n`
          ),
      ],
      [
        'a symbolic link',
        () => {
          const real = join(dir, 'real.jsonl')
          writeFileSync(real, readFileSync(logPath))
          rmSync(logPath)
          symlinkSync(real, logPath)
        },
      ],
      [
        'a symbolic link to nothing',
        () => {
          rmSync(logPath)
          symlinkSync(join(dir, 'none'), logPath)
        },
      ],
    ]
    it.each(cases)('%s', async (_name, change) => {
      change()
      for (const step of ['extend', 'revoke'] as const)
        await expect(dry(step)).rejects.toThrow(/^(LOG|BAD_FILE): /)
    })

    it('a sequence number that does not follow the sends before it', async () => {
      await send('extend')
      const good = readFileSync(logPath, 'utf8')
      const last = sending().at(-1)!
      expect(last.sequence).toBe('9')
      for (const sequence of ['8', '10']) {
        const bad = JSON.stringify({ ...last, sequence })
        writeFileSync(logPath, good.replace(JSON.stringify(last), bad))
        await expect(dry('upgrade')).rejects.toThrow(
          'a sequence number does not follow'
        )
      }
      // Two lines that landed in one ledger, or in the wrong order.
      const ledgers = logLines().flatMap((l) =>
        l.event === 'outcome' && l.status !== 'absent' ? [l.ledger] : []
      )
      writeFileSync(
        logPath,
        good.replace(`"ledger":${ledgers[1]}`, `"ledger":${ledgers[0]}`)
      )
      await expect(dry('upgrade')).rejects.toThrow('the ledgers go back')
      writeFileSync(logPath, good)
      expect((await dry('upgrade')).status).toBe('planned')
    })
  })

  it('takes the envelope that was not sent when it is built again', async () => {
    const { confirm } = (await dry('upload')).plan!
    const submit = { submit: true, confirm, signers }
    const cut: RunOptions['signers'] = async () => ({
      ...signerFor(KEYS.deployer),
      sign: async (txHash) => {
        ledger.down.add('getNetwork')
        return KEYS.deployer.sign(txHash)
      },
    })
    await expect(
      runStep(options('upload', { ...submit, signers: cut }))
    ).rejects.toThrow()
    ledger.down.clear()
    expect(events()).toEqual(['open', 'unsent'])
    expect((await runStep(options('upload', submit))).status).toBe('sent')
    const hashes = logLines().flatMap((l) => ('hash' in l ? [l.hash] : []))
    expect(new Set(hashes).size).toBe(1)
    expect((await dry('extend')).status).toBe('planned')
  })

  it('is not written by a dry run', async () => {
    await dry('upload')
    expect(() => readFileSync(logPath)).toThrow('ENOENT')
  })
})

describe('an envelope without an outcome', () => {
  /** Sends and loses the process before the outcome is read. */
  async function lose(step: StepName, next: FakeLedger['next']) {
    ledger.next = next
    const { confirm } = (await dry(step)).plan!
    const { deps } = ledger
    ledger.deps = {
      ...deps,
      sleep: async () => {
        throw new Error('the process ended')
      },
    }
    ledger.onRequest = (method) => {
      if (method === 'getTransaction' && ledger.sent.length === sends + 1)
        ledger.down.add('getTransaction')
    }
    const sends = ledger.sent.length
    await expect(
      runStep(options(step, { submit: true, confirm, signers }))
    ).rejects.toThrow('the process ended')
    ledger.deps = deps
    ledger.onRequest = () => {}
    ledger.down.clear()
    expect(sending()).toHaveLength(sends + 1)
    expect(events().at(-1)).toBe('sending')
  }

  it('is found when it landed, and not sent again', async () => {
    await lose('upload', 'land')
    const again = await runStep(
      options('upload', { submit: true, confirm: 'unused', signers })
    )
    expect(again.status).toBe('done')
    expect(ledger.sent).toHaveLength(1)
    expect(events()).toEqual(['open', 'sending', 'outcome', 'proof'])
  })

  it('stops every step while it can still land', async () => {
    await lose('upload', 'drop')
    for (const step of ['upload', 'extend'] as const)
      await expect(dry(step)).rejects.toEqual(refuses('ENVELOPE_OPEN'))
    expect(ledger.sent).toHaveLength(1)
    // Its time is over: proven absent, so the step may build a new one.
    ledger.now += 121_000
    expect((await send('upload')).status).toBe('sent')
    expect(ledger.sent).toHaveLength(2)
    expect(
      logLines().flatMap((line) =>
        line.event === 'outcome' ? [line.status, Object.keys(line).length] : []
      )
    ).toEqual(['absent', 5, 'success', 7])
  })

  it('is not called absent by a server without the history', async () => {
    await lose('upload', 'drop')
    ledger.now += 2 * 86_400_000
    await expect(dry('upload')).rejects.toBeInstanceOf(ReadFailed)
  })

  it('is looked up when the send has no answer', async () => {
    ledger.next = 'land-unanswered'
    expect((await send('upload')).status).toBe('sent')
    expect(ledger.sent).toHaveLength(1)
  })

  it('is reported when it fails or never lands', async () => {
    ledger.next = 'fail'
    await expect(
      send('upload', {}).finally(() => (ledger.next = 'drop'))
    ).rejects.toEqual(refuses('TX_FAILED'))
    await expect(send('upload')).rejects.toEqual(refuses('TX_ABSENT'))
    expect(ledger.sent).toHaveLength(2)
  })

  it('keeps the read from before the send for a later proof', async () => {
    await sendAll(['upload', 'extend'])
    const before = ledger.sent.length
    ledger.next = 'land'
    const { confirm } = (await dry('upgrade')).plan!
    // The proof cannot read, after the transaction landed.
    ledger.onRequest = (method) => {
      if (method === 'getLedgerEntries' && ledger.sent.length > before)
        ledger.down.add(method)
    }
    await expect(
      runStep(options('upgrade', { submit: true, confirm, signers }))
    ).rejects.toBeInstanceOf(ReadFailed)
    ledger.onRequest = () => {}
    ledger.down.clear()
    expect(sending().at(-1)!.before).toMatchObject({ tokens: 1 })

    const again = await dry('upgrade')
    expect(again.proof.join()).toContain('7 stored values are byte-equal')
    // The comparison is with that read: another value now is found.
    ledger.setInstance(EXPECT.newWasmSha256, { Paused: args.symbol('x') })
    await expect(dry('upgrade')).rejects.toEqual(refuses('PROOF'))
  })
})

describe('the upload', () => {
  it('sends for an absent entry and skips a live one', async () => {
    expect((await dry('upload')).plan!.restores).toEqual([])
    ledger.setCode(NEW_WASM, 5)
    expect((await dry('upload')).status).toBe('done')
  })

  it('sends for an archived entry, which the transaction restores', async () => {
    ledger.setCode(NEW_WASM, -1)
    expect((await dry('upload')).plan!.restores).toEqual(['new code'])
    expect((await send('upload')).status).toBe('sent')
    expect(ledger.remaining(newCode)).toBeGreaterThan(0)
  })

  it('stops when the entry cannot be read', async () => {
    ledger.down.add('getLedgerEntries')
    await expect(dry('upload')).rejects.toBeInstanceOf(ReadFailed)
  })

  it('does not trust an entry whose bytes are other bytes', async () => {
    ledger.setCode(OLD_WASM, 5, EXPECT.newWasmSha256)
    await expect(dry('upload')).rejects.toEqual(refuses('PROOF'))
  })
})

describe('what a step needs before it', () => {
  it('extend: a live new code entry', async () => {
    await expect(dry('extend')).rejects.toEqual(refuses('CODE_MISSING'))
    ledger.setCode(NEW_WASM, -1)
    await expect(dry('extend')).rejects.toEqual(refuses('CODE_ARCHIVED'))
  })

  it('extend: over 2,000,000 ledgers count as extended', async () => {
    ledger.setCode(NEW_WASM, EXTENDED)
    expect((await dry('extend')).status).toBe('planned')
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    expect((await dry('extend')).status).toBe('done')
  })

  it('upgrade: an extended new code entry', async () => {
    await expect(dry('upgrade')).rejects.toEqual(refuses('CODE_SHORT'))
    ledger.setCode(NEW_WASM, EXTENDED)
    await expect(dry('upgrade')).rejects.toEqual(refuses('CODE_SHORT'))
  })

  it('upgrade: the old code, and a live instance', async () => {
    ledger.setInstance('cd'.repeat(32))
    await expect(dry('upgrade')).rejects.toEqual(refuses('UNKNOWN_CODE'))
    ledger.setRemaining(instanceKey(NFT), -1)
    await expect(dry('upgrade')).rejects.toEqual(refuses('CONTRACT_MISSING'))
  })

  it.each([
    ['admin', { Admin: args.address(EXPECT.deployer) }],
    ['Core id', { Core: args.address(EXPECT.balanceContractId) }],
    ['threshold', { Threshold: args.u32(1) }],
    ['threshold token', { ThresholdToken: args.address(NFT) }],
    ['schema version', { SchemaVersion: args.u32(2) }],
    ['token count', { TokenIdCounter: args.u32(0) }],
    ['token count', { TokenIdCounter: xdr.ScVal.scvString('4294967296') }],
    ['token count', { TokenIdCounter: nativeToScVal(1, { type: 'u64' }) }],
  ])('upgrade: the expected %s', async (name, change) => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    ledger.setInstance(EXPECT.oldWasmSha256, change)
    await expect(dry('upgrade')).rejects.toThrow(
      `STATE_DIFFERS: not as expected: ${name}`
    )
  })

  it('upgrade: an upgrader that its list of holders names too', async () => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    const role = roleKeys.has(NFT, EXPECT.upgrader, 'upgrader')
    const count = roleKeys.count(NFT, 'upgrader')
    const refused = () =>
      expect(dry('upgrade')).rejects.toThrow('not as expected: upgrader')
    // The index is not below the count.
    ledger.set(role, args.u32(1), 100)
    ledger.members.set(1, args.address(EXPECT.upgrader))
    await refused()
    // Another one is at the index.
    ledger.set(count, args.u32(2), 100)
    expect((await dry('upgrade')).status).toBe('planned')
    ledger.members.set(1, args.address(EXPECT.admin))
    await refused()
    expect((await report(options('upgrade'))).blockers).toContain(
      'the upgrader: STATE_DIFFERS: not as expected: upgrader'
    )
  })

  it('upgrade: the expected upgrader', async () => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    ledger.setAccount(KEYS.other.publicKey(), BigInt(70_000_000_000))
    const other = { ...fileOf(), upgrader: KEYS.other.publicKey() }
    await expect(dry('upgrade', { expect: other })).rejects.toThrow(
      'not as expected: upgrader'
    )
  })

  const NAMES_MINTER = ['account', 'grant', 'extend-role'] as const
  it.each(NAMES_MINTER)('%s: the new code', async (step) => {
    ledger.setAccount(EXPECT.minter, BigInt(EXPECT.minterFunding))
    ledger.setRole('attester', EXPECT.minter)
    await expect(dry(step)).rejects.toEqual(refuses('CODE_NOT_NEW'))
    ledger.setInstance(EXPECT.newWasmSha256, { Threshold: args.u32(1) })
    await expect(dry(step)).rejects.toEqual(refuses('STATE_DIFFERS'))
    ledger.setInstance(EXPECT.newWasmSha256)
    expect((await dry(step)).status).toBe(
      step === 'extend-role' ? 'planned' : 'done'
    )
  })

  const funding = BigInt(EXPECT.minterFunding)
  it.each(NAMES_MINTER)('%s: the minter account as planned', async (step) => {
    ledger.setInstance(EXPECT.newWasmSha256)
    ledger.setRole('attester', EXPECT.minter)
    const conflicts = async () =>
      expect(dry(step)).rejects.toEqual(refuses('MINTER_CONFLICT'))
    for (const balance of [
      BigInt(5),
      funding - BigInt(1),
      funding + BigInt(1),
    ]) {
      ledger.setAccount(EXPECT.minter, balance)
      await conflicts()
    }
    ledger.setAccount(EXPECT.minter, funding, BigInt(1), [EXPECT.admin])
    await conflicts()
    ledger.setAccount(EXPECT.minter, funding)
    expect((await dry(step)).proof).toBeDefined()
    ledger.baseReserve = Number(funding) / 2 + 1
    await conflicts()
    ledger.baseReserve = Number(funding) / 2
    expect((await dry(step)).proof).toBeDefined()
    ledger.setRole('pauser', EXPECT.minter)
    await conflicts()
  })

  it('grant and extend-role: the minter account exists', async () => {
    ledger.setInstance(EXPECT.newWasmSha256)
    ledger.setRole('attester', EXPECT.minter)
    for (const step of ['grant', 'extend-role'] as const)
      await expect(dry(step)).rejects.toThrow(
        'MINTER_CONFLICT: the minter account does not exist'
      )
    expect((await dry('account')).status).toBe('planned')
  })

  it('grant: no other attester', async () => {
    await sendAll(['upload', 'extend', 'upgrade', 'account'])
    ledger.setRole('attester', KEYS.other.publicKey())
    await expect(dry('grant')).rejects.toEqual(refuses('OTHER_ATTESTER'))
    // Not beside the minter either.
    ledger.setRole('attester', EXPECT.minter)
    ledger.set(roleKeys.count(NFT, 'attester'), args.u32(2), 100)
    await expect(dry('grant')).rejects.toEqual(refuses('OTHER_ATTESTER'))
  })

  const admins = roleKeys.admin(NFT, 'attester')
  it.each([100, -1])(
    'grant, and revoke under the old code: no role above attester, with %i ledgers left',
    async (remaining) => {
      const above = () => ledger.set(admins, args.symbol('lead'), remaining)
      await sendAll(['upload', 'extend', 'upgrade', 'account'])
      above()
      await expect(dry('grant')).rejects.toEqual(refuses('ROLE_ADMIN_SET'))
      ledger.entries.delete(admins)
      await send('grant')
      above()
      // The new code does not ask for that role.
      expect((await dry('revoke')).status).toBe('planned')
      await send('rollback-code')
      await expect(dry('revoke')).rejects.toEqual(refuses('ROLE_ADMIN_SET'))
      ledger.entries.delete(admins)
      expect((await send('revoke')).status).toBe('sent')
    }
  )

  it.each([0, 1])(
    'revoke: the minter alone, not at index %i of two',
    async (index) => {
      await sendAll(FORWARD)
      ledger.set(roleKeys.count(NFT, 'attester'), args.u32(2), 100)
      ledger.set(minterRole, args.u32(index), 100)
      ledger.members.set(1, args.address(EXPECT.minter))
      const asked = ledger.requests.length
      await expect(dry('revoke')).rejects.toThrow(
        `OTHER_ATTESTER: 2 accounts hold attester, and the minter has the index ${index}`
      )
      // Refused from what it read: no call was built.
      expect(ledger.requests.slice(asked)).not.toContain('getTransaction')
      const found = await report(options('revoke'))
      expect(found.ok).toBe(false)
      expect(found.steps.revoke?.why).toContain('OTHER_ATTESTER')
      expect((await dry('rollback-code')).status).toBe('planned')
      ledger.set(roleKeys.count(NFT, 'attester'), args.u32(1), 100)
      ledger.set(minterRole, args.u32(1), 100)
      await expect(dry('revoke')).rejects.toEqual(refuses('OTHER_ATTESTER'))
    }
  )

  it('extend-role: a live entry', async () => {
    ledger.setInstance(EXPECT.newWasmSha256)
    ledger.setAccount(EXPECT.minter, funding)
    await expect(dry('extend-role')).rejects.toEqual(refuses('ROLE_MISSING'))
    ledger.setRole('attester', EXPECT.minter, -1)
    await expect(dry('extend-role')).rejects.toEqual(refuses('ROLE_ARCHIVED'))
  })

  it('rollback-code: an old code entry with 30 days left', async () => {
    await sendAll(['upload', 'extend', 'upgrade'])
    ledger.setRemaining(oldCode, ROLLBACK_MIN - 1)
    await expect(dry('rollback-code')).rejects.toEqual(refuses('CODE_SHORT'))
    ledger.setRemaining(oldCode, ROLLBACK_MIN)
    expect((await dry('rollback-code')).status).toBe('planned')
  })
})

describe('the restore set', () => {
  it('names the role entry that the upgrade restores', async () => {
    await sendAll(['upload', 'extend'])
    expect((await dry('upgrade')).plan!.restores).toEqual([
      `HasRole ${EXPECT.upgrader} upgrader`,
    ])
  })

  it.each([
    ['upload', accountKey(EXPECT.admin)],
    ['upload', oldCode],
    ['upgrade', newCode],
    ['grant', instanceKey(NFT)],
    ['grant', roleKeys.existing(EXPECT.coreContractId)],
    ['extend', newCode],
    ['extend-role', minterRole],
  ] as [StepName, string][])(
    '%s: refuses a key it may not restore',
    async (step, key) => {
      await sendAll(before(step))
      ledger.extraRestores = [key]
      await expect(dry(step)).rejects.toEqual(refuses('RESTORE'))
    }
  )

  it('refuses a simulation that asks for a separate restore', async () => {
    ledger.preamble = true
    await expect(dry('upload')).rejects.toEqual(refuses('RESTORE'))
  })

  it('is part of the confirmation: another set needs another dry run', async () => {
    await sendAll(['upload', 'extend'])
    const { confirm } = (await dry('upgrade')).plan!
    ledger.setRemaining(roleKeys.has(NFT, EXPECT.upgrader, 'upgrader'), 100)
    await expect(
      runStep(options('upgrade', { submit: true, confirm, signers }))
    ).rejects.toEqual(refuses('CONFIRM'))
    expect(ledger.sent).toHaveLength(2)
  })
})

describe('the fee ceilings', () => {
  it('refuses a fee above the ceiling of the step', async () => {
    const { bidEstimate: bid } = (await dry('upload')).plan!
    const steps = (upload: bigint) =>
      withFees({ steps: { ...EXPECT.fees.steps, upload: String(upload) } })
    await expect(
      dry('upload', { expect: steps(BigInt(bid) - BigInt(1)) })
    ).rejects.toEqual(refuses('CEILING'))
    expect((await dry('upload', { expect: steps(BigInt(bid)) })).status).toBe(
      'planned'
    )
  })

  it.each([
    ['extend-role', 'forward', before('extend-role')],
    ['revoke', 'back', [...FORWARD, 'rollback-code']],
  ] as ['extend-role' | 'revoke', 'forward' | 'back', StepName[]][])(
    '%s: counts what the way %s was charged, in the log and before it',
    async (step, way, earlier) => {
      // A first run says what the steps cost.
      await sendAll(earlier)
      const { bidEstimate } = (await dry(step)).plan!
      const own = way === 'back' ? BACK : FORWARD
      const all = spent(own) + BigInt(1234) + BigInt(bidEstimate)
      for (const short of [1, 0]) {
        fresh()
        run = {
          chargedBefore: { forward: '0', back: '0', [way]: '1234' },
          fees: {
            ...EXPECT.fees,
            ...(way === 'forward' ? { back: '1' } : {}),
            [way]: String(all - BigInt(short)),
          },
        }
        await sendAll(earlier)
        if (short)
          await expect(dry(step)).rejects.toThrow(
            `CEILING: with ${all - BigInt(bidEstimate)} stroops charged, a fee of ${bidEstimate} can pass the ${all - BigInt(1)} for the way ${way}`
          )
        else expect((await dry(step)).status).toBe('planned')
      }
    }
  )

  it('a way forward that used up its ceiling leaves the way back open', async () => {
    await sendAll(FORWARD)
    // The last bid is 100 above its charge.
    const fees = {
      ...EXPECT.fees,
      forward: String(spent(FORWARD) + BigInt(100)),
    }
    fresh()
    run = { fees }
    await sendAll(FORWARD)
    ledger.setRemaining(minterRole, 5)
    await expect(dry('extend-role')).rejects.toEqual(refuses('CEILING'))
    await sendAll(BACK)
  })

  it('leave each signer, each with a key of its own, what its step of the way back may cost', async () => {
    const reserve = BigInt(10_000_000)
    const kept = BigInt(EXPECT.fees.steps.revoke)
    for (const [step, who] of [
      ['grant', EXPECT.admin],
      ['upgrade', EXPECT.upgrader],
    ] as const) {
      fresh()
      await sendAll(before(step))
      const { bidEstimate } = (await dry(step)).plan!
      const least = reserve + kept + BigInt(bidEstimate)
      ledger.setAccount(who, least - BigInt(1))
      await expect(dry(step)).rejects.toThrow(
        `FUNDS: the ${step === 'grant' ? 'admin' : 'upgrader'} can spend ${least - reserve - BigInt(1)} stroops; after a fee of ${bidEstimate} it must have ${kept} left`
      )
      ledger.setAccount(who, least)
      expect((await send(step)).status).toBe('sent')
      // The way back itself may use what was kept for it.
      ledger.setAccount(who, reserve + BigInt(1), BigInt(8))
      const back = step === 'grant' ? 'revoke' : 'rollback-code'
      expect((await dry(back)).status).toBe('planned')
    }
    // The deployer undoes nothing: it needs the fee alone.
    fresh()
    ledger.setAccount(EXPECT.deployer, reserve + BigInt(40_001_000))
    expect((await dry('upload')).status).toBe('planned')
    ledger.setAccount(EXPECT.deployer, reserve + BigInt(40_000_999))
    await expect(dry('upload')).rejects.toEqual(refuses('FUNDS'))
  })

  it('shows the ceiling as the approval and the fee of now as an estimate', async () => {
    const { plan } = await dry('upload')
    expect(plan).toMatchObject({
      approvedUpTo: EXPECT.fees.steps.upload,
      bidEstimate: String(40_000_000 + 1000),
    })
    // A higher fee below the ceiling needs no other approval. The envelope
    // that is signed has the fee of the moment.
    ledger.surcharge = 7
    let fee = ''
    const sent = await runStep(
      options('upload', {
        submit: true,
        confirm: plan!.confirm,
        signers: async () => ({
          address: EXPECT.deployer,
          sign: async (txHash, envelopeXdr) => {
            fee = TransactionBuilder.fromXDR(envelopeXdr, ledger.passphrase).fee
            return KEYS.deployer.sign(txHash)
          },
        }),
      })
    )
    expect(fee).toBe(String(40_000_000 + 1000 + 7))
    expect(sent.bid).toBe(fee)
  })
})

describe('the confirmation and the signature', () => {
  const submit = (change: Partial<RunOptions>) =>
    runStep(options('upload', { submit: true, signers, ...change }))

  it('sends nothing without the value of the dry run', async () => {
    for (const confirm of [undefined, '', '000000000000'])
      await expect(submit({ confirm })).rejects.toEqual(refuses('CONFIRM'))
    expect(ledger.sent).toHaveLength(0)
  })

  it('has another value for another call or ceiling', async () => {
    const values = [
      await dry('upload'),
      await dry('upload', {
        expect: withFees({
          steps: { ...EXPECT.fees.steps, upload: '100000001' },
        }),
      }),
      await (ledger.setInstance(EXPECT.newWasmSha256), dry('account')),
      await dry('account', {
        expect: { ...fileOf(), minterFunding: '1000000001' },
      }),
    ].map((result) => result.plan!.confirm)
    expect(new Set(values).size).toBe(4)
  })

  const wrong: [string, RunOptions['signers']][] = [
    ['no signer', undefined],
    ['a signer for another address', async () => signerFor(KEYS.admin)],
    [
      'a signature by another key',
      async () => ({
        ...signerFor(KEYS.admin),
        address: EXPECT.deployer,
      }),
    ],
    [
      'a signature of another hash',
      async () => ({
        address: EXPECT.deployer,
        sign: async () => KEYS.deployer.sign(Buffer.alloc(32)),
      }),
    ],
    [
      'a signature with an extra byte',
      async () => ({
        address: EXPECT.deployer,
        sign: async (txHash) =>
          Buffer.concat([KEYS.deployer.sign(txHash), Buffer.of(0)]),
      }),
    ],
  ]
  it.each(wrong)('refuses %s', async (_name, given) => {
    const { confirm } = (await dry('upload')).plan!
    await expect(submit({ confirm, signers: given })).rejects.toEqual(
      refuses('SIGNER')
    )
    expect(ledger.sent).toHaveLength(0)
    expect(() => readFileSync(logPath)).toThrow('ENOENT')
  })

  it('does not ask a signer for another address to sign', async () => {
    const { confirm } = (await dry('upload')).plan!
    let asked = 0
    const other: StepSigner = {
      address: EXPECT.admin,
      sign: async (txHash) => {
        asked++
        return KEYS.admin.sign(txHash)
      },
    }
    await expect(
      submit({ confirm, signers: async () => other })
    ).rejects.toEqual(refuses('SIGNER'))
    expect(asked).toBe(0)
  })

  it('hands the signer the envelope whose hash it verifies', async () => {
    const { confirm } = (await dry('upload')).plan!
    const seen: string[] = []
    const signer: StepSigner = {
      address: EXPECT.deployer,
      sign: async (txHash, envelopeXdr) => {
        const { TransactionBuilder } = await import('@stellar/stellar-sdk')
        const tx = TransactionBuilder.fromXDR(envelopeXdr, ledger.passphrase)
        seen.push(Buffer.from(tx.hash()).toString('hex'))
        expect(Buffer.from(tx.hash())).toEqual(txHash)
        expect(tx.signatures).toHaveLength(0)
        return KEYS.deployer.sign(tx.hash())
      },
    }
    const { hash } = await submit({ confirm, signers: async () => signer })
    expect(seen).toEqual([hash])
  })

  it('refuses a signer account that does not exist', async () => {
    const expectation = { ...fileOf(), deployer: Keypair.random().publicKey() }
    await expect(dry('upload', { expect: expectation })).rejects.toEqual(
      refuses('SIGNER')
    )
  })
})

describe('the quiet statement', () => {
  it('accepts no worker, a worker that is off, and an expired lease', () => {
    for (const change of [
      {},
      { worker: 'deployed', switch: 'off', lease: 'absent' },
      { worker: 'deployed', switch: 'off', lease: 'expired' },
      { worker: 'deployed', switch: 'absent', lease: 'absent' },
    ] as const)
      expect(() =>
        checkQuiet(quietAt(START, change), EXPECT, START)
      ).not.toThrow()
  })

  it.each([
    ['another collectible', { nftContractId: EXPECT.coreContractId }],
    ['another Core', { coreContractId: NFT }],
    ['another balance contract', { balanceContractId: NFT }],
    ['another epoch', { chainEpoch: 'epoch-2' }],
    ['another deployment', { deployment: 'backend-2' }],
    ['the switch on', { worker: 'deployed', switch: 'on' }],
    ['a held lease', { worker: 'deployed', switch: 'off', lease: 'held' }],
    ['an open envelope', { openEnvelopes: 1 }],
    ['a switch without a worker', { switch: 'off' }],
    ['a lease without a worker', { lease: 'expired' }],
  ] as const)('refuses %s', (_name, change) => {
    expect(() => checkQuiet(quietAt(START, change), EXPECT, START)).toThrow(
      'QUIET'
    )
  })

  it.each(Object.keys(quietAt(START)))('refuses one without %s', (name) => {
    const quiet: Record<string, unknown> = { ...quietAt(START) }
    delete quiet[name]
    expect(() => checkQuiet(quiet, EXPECT, START)).toThrow(`${name} is missing`)
  })

  it('refuses a date that no calendar has', () => {
    const march = Date.parse('2030-03-02T00:00:00Z')
    for (const readAt of ['2030-02-30T00:00:00Z', '2030-03-01T24:00:00Z'])
      expect(() =>
        checkQuiet(quietAt(march, { readAt }), EXPECT, march)
      ).toThrow('readAt is malformed')
  })

  it('refuses one older than 10 minutes, or from later than now', () => {
    const at = (ms: number) => () =>
      checkQuiet(quietAt(START), EXPECT, START + ms)
    expect(at(600_000)).not.toThrow()
    expect(at(600_001)).toThrow('QUIET')
    expect(at(-30_000)).not.toThrow()
    expect(at(-30_001)).toThrow('QUIET')
  })

  it.each(STEPS)(
    '%s: needs one only for a change of the contract',
    async (step) => {
      await sendAll(before(step))
      const sends = ledger.sent.length
      const { confirm } = (await dry(step)).plan!
      let asked = 0
      const run = runStep(
        options(step, {
          submit: true,
          confirm,
          quiet: undefined,
          signers: async (role) => {
            asked++
            return signerFor(KEYS[role])
          },
        })
      )
      if (['upgrade', 'grant', 'rollback-code', 'revoke'].includes(step)) {
        await expect(run).rejects.toEqual(refuses('QUIET'))
        expect(asked, 'refused before the signature').toBe(0)
        expect(ledger.sent).toHaveLength(sends)
      } else {
        expect((await run).status).toBe('sent')
      }
    }
  )

  it('is checked again after the signature', async () => {
    await sendAll(['upload', 'extend'])
    const { confirm } = (await dry('upgrade')).plan!
    for (const change of [
      { worker: 'deployed', switch: 'on' },
      { readAt: new Date(ledger.now - 600_001).toISOString() },
      { chainEpoch: 'epoch-2' },
    ] as const) {
      let source = quietAt(ledger.now)
      let reads = 0
      const run = runStep(
        options('upgrade', {
          submit: true,
          confirm,
          quiet: () => (reads++, source),
          signers: async () => ({
            address: EXPECT.upgrader,
            sign: async (txHash) => {
              source = quietAt(ledger.now, change)
              return KEYS.upgrader.sign(txHash)
            },
          }),
        })
      )
      await expect(run).rejects.toEqual(refuses('QUIET'))
      expect(reads).toBe(2)
      expect(logLines().at(-1)).toMatchObject({
        event: 'unsent',
        reason: 'QUIET',
      })
    }
    expect(ledger.sent).toHaveLength(2)
  })
})

describe('the proofs', () => {
  /** Changes the ledger right after the transaction landed. */
  async function tamper(step: StepName, change: () => void) {
    const { confirm } = (await dry(step)).plan!
    const sends = ledger.sent.length
    let once = false
    ledger.onRequest = (method) => {
      if (method !== 'getTransaction' || ledger.sent.length === sends || once)
        return
      once = true
      change()
    }
    return runStep(options(step, { submit: true, confirm, signers }))
  }

  it('upload: the entry is live', async () => {
    await expect(
      tamper('upload', () => ledger.setRemaining(newCode, -1))
    ).rejects.toEqual(refuses('PROOF'))
  })

  it('extend: the entry lives the whole extension from the ledger of the transaction', async () => {
    await send('upload')
    await expect(
      tamper('extend', () => ledger.setRemaining(newCode, EXTEND_TO - 1))
    ).rejects.toThrow(`does not live ${EXTEND_TO} ledgers from ledger`)
    // It stays unproven for a later run too.
    ledger.sequence += 5
    await expect(dry('extend')).rejects.toEqual(refuses('PROOF'))
    ledger.setRemaining(newCode, EXTEND_TO - 5)
    expect((await dry('extend')).status).toBe('done')
    // Long after the send, the rest of its life is no proof any more.
    ledger.sequence += EXTEND_TO - EXTENDED
    await expect(dry('extend')).rejects.toThrow(`has not over ${EXTENDED}`)
  })

  describe('upgrade', () => {
    beforeEach(() => sendAll(['upload', 'extend']))
    const cases: [string, () => void][] = [
      [
        'the code is the new one',
        () => ledger.setInstance(EXPECT.oldWasmSha256),
      ],
      [
        'every stored value is the same',
        () => ledger.setInstance(EXPECT.newWasmSha256, { Paused: args.u32(1) }),
      ],
      [
        'the token count is the same',
        () =>
          ledger.setInstance(EXPECT.newWasmSha256, {
            TokenIdCounter: args.u32(2),
          }),
      ],
      ['token 0 has its owner', () => (ledger.token.owner = EXPECT.admin)],
      [
        'token 0 has its article',
        () => (ledger.token.article = 'cd'.repeat(32)),
      ],
    ]
    it.each(cases)('%s', async (_name, change) => {
      await expect(tamper('upgrade', change)).rejects.toEqual(refuses('PROOF'))
    })
  })

  it('upgrade: a later run allows a new token and a transfer, no other change', async () => {
    await sendAll(['upload', 'extend', 'upgrade'])
    ledger.setInstance(EXPECT.newWasmSha256, { TokenIdCounter: args.u32(2) })
    ledger.token.owner = EXPECT.admin
    const { proof } = await dry('upgrade')
    expect(proof.join()).toContain('tokens went from 1 to 2 since the send')
    expect(proof.join()).toContain('another owner')
    ledger.token.article = 'cd'.repeat(32)
    await expect(dry('upgrade')).rejects.toEqual(refuses('PROOF'))
  })

  it('upgrade: a later run refuses another counter that counts the same', async () => {
    await sendAll(['upload', 'extend', 'upgrade'])
    ledger.setInstance(EXPECT.newWasmSha256, {
      TokenIdCounter: nativeToScVal(1, { type: 'u64' }),
    })
    await expect(dry('upgrade')).rejects.toThrow('the stored state differs')
  })

  it.each([
    ['absent', 'a counter of 0', 0],
    ['0', 'no counter', undefined],
  ])(
    'upgrade: a later run refuses a counter that was %s, and is %s',
    async (_before, _after, count) => {
      /** The stored values with this counter, or without one. */
      const setCounter = (code: string, value: number | undefined) => {
        ledger.setInstance(code, { TokenIdCounter: args.u32(value ?? 0) })
        const entry = ledger.entries.get(instanceKey(NFT))!
        if (
          entry.data.type !== 'contractData' ||
          entry.data.contractData.val.type !== 'scvContractInstance'
        )
          throw new Error('not reached')
        const { executable, storage } = entry.data.contractData.val.instance
        if (value !== undefined) return
        const others = storage!.filter(
          ({ key }) => !isCounter(key.toXDR('base64'))
        )
        expect(others).toHaveLength(storage!.length - 1)
        ledger.set(
          instanceKey(NFT),
          xdr.ScVal.scvContractInstance(
            new xdr.ScContractInstance({ executable, storage: others })
          ),
          entry.until! - ledger.sequence
        )
      }
      const was = count === undefined ? 0 : undefined
      run = { state: { ...EXPECT.state, tokenCount: 0 } }
      setCounter(EXPECT.oldWasmSha256, was)
      await sendAll(['upload', 'extend', 'upgrade'])
      setCounter(EXPECT.newWasmSha256, was)
      expect((await dry('upgrade')).proof.join()).toContain('are byte-equal')
      setCounter(EXPECT.newWasmSha256, count)
      await expect(dry('upgrade')).rejects.toThrow('the stored state differs')
    }
  )

  it('upgrade: without a read in the log, the file is compared and said so', async () => {
    ledger.setInstance(EXPECT.newWasmSha256)
    expect((await dry('upgrade')).proof.join()).toContain(
      'compared with the expectation file only'
    )
    ledger.setInstance(EXPECT.newWasmSha256, { Threshold: args.u32(1) })
    await expect(dry('upgrade')).rejects.toEqual(refuses('PROOF'))
  })

  it('account: the account is there, with the funding', async () => {
    ledger.setInstance(EXPECT.newWasmSha256)
    await expect(
      tamper('account', () => ledger.setAccount(EXPECT.minter, BigInt(5)))
    ).rejects.toEqual(refuses('MINTER_CONFLICT'))
    expect(logLines().at(-1)).toMatchObject({
      event: 'proof',
      result: 'failed',
      lines: [expect.stringContaining('MINTER_CONFLICT')],
    })
    fresh()
    ledger.setInstance(EXPECT.newWasmSha256)
    await expect(
      tamper('account', () => ledger.entries.delete(accountKey(EXPECT.minter)))
    ).rejects.toEqual(refuses('PROOF'))
  })

  describe('grant and its counterpart', () => {
    beforeEach(() => sendAll(['upload', 'extend', 'upgrade', 'account']))
    it('grant: the minter holds the role', async () => {
      await expect(
        tamper('grant', () => ledger.entries.delete(minterRole))
      ).rejects.toEqual(refuses('PROOF'))
    })
    it('grant: there is one attester', async () => {
      const count = roleKeys.count(NFT, 'attester')
      await expect(
        tamper('grant', () => ledger.set(count, args.u32(2), 100))
      ).rejects.toThrow('the number of attesters')
    })
    it('grant: the attester is the minter', async () => {
      const first = roleKeys.member(NFT, 'attester')
      await expect(
        tamper('grant', () =>
          ledger.set(first, args.address(EXPECT.admin), 100)
        )
      ).rejects.toThrow('PROOF: the attester differs')
    })
    it('extend-role: over 2,000,000 ledgers are left', async () => {
      await send('grant')
      await expect(
        tamper('extend-role', () =>
          ledger.setRemaining(minterRole, EXTEND_TO - 1)
        )
      ).rejects.toEqual(refuses('PROOF'))
    })
    it('revoke: the minter does not hold the role', async () => {
      await send('grant')
      await expect(
        tamper('revoke', () => ledger.set(minterRole, args.u32(0), 100))
      ).rejects.toThrow('has_role(minter, attester) differs')
    })
    it('revoke: nobody else holds the role', async () => {
      await send('grant')
      await expect(
        tamper('revoke', () =>
          ledger.setRole('attester', KEYS.other.publicKey())
        )
      ).rejects.toThrow('the number of attesters')
    })
  })

  it('wait for a server that is behind the transaction', async () => {
    await sendAll(['upload'])
    const { confirm } = (await dry('extend')).plan!
    let stale = 3
    ledger.onRequest = (method) => {
      if (ledger.sent.length < 2 || method !== 'getLedgerEntries') return
      if (stale === 3) ledger.sequence -= 1
      if (--stale === 0) ledger.sequence += 1
    }
    const sent = await runStep(
      options('extend', { submit: true, confirm, signers })
    )
    expect(sent.status).toBe('sent')
    expect(stale).toBeLessThanOrEqual(0)
  })
})

describe('the order of the steps', () => {
  /** The step lands, and no read answers after it. */
  async function landUnproven(step: StepName) {
    const sends = ledger.sent.length
    ledger.onRequest = (method) => {
      if (method === 'getLedgerEntries' && ledger.sent.length > sends)
        ledger.down.add(method)
    }
    await expect(send(step)).rejects.toBeInstanceOf(ReadFailed)
    ledger.onRequest = () => {}
    ledger.down.clear()
    expect(events().at(-1)).toBe('outcome')
  }

  it('a step that landed without a proof stops every step but its own and the way back', async () => {
    await landUnproven('upload')
    for (const step of FORWARD.slice(1))
      await expect(dry(step)).rejects.toThrow('UNPROVEN: step upload landed')
    for (const step of BACK) expect((await dry(step)).status).toBe('done')
    // A dry run proves it too, but writes nothing down.
    expect((await dry('upload')).status).toBe('done')
    await expect(dry('extend')).rejects.toEqual(refuses('UNPROVEN'))
    expect((await send('upload')).status).toBe('done')
    expect((await send('extend')).status).toBe('sent')
    expect(ledger.sent).toHaveLength(2)
  })

  it('never sends a step again that landed without a proof', async () => {
    await send('upload')
    // The extension falls short: the proof cannot pass, and the step is due.
    const key = newCode
    ledger.onRequest = (method) => {
      if (method === 'getLedgerEntries' && ledger.sent.length === 2)
        ledger.setRemaining(key, EXTENDED - 1)
    }
    await expect(send('extend')).rejects.toEqual(refuses('PROOF'))
    ledger.onRequest = () => {}
    for (const submit of [false, true])
      await expect(
        runStep(options('extend', { submit, confirm: 'x', signers }))
      ).rejects.toEqual(refuses('PROOF'))
    expect(logLines().slice(-2)).toEqual(
      Array(2).fill(
        expect.objectContaining({ event: 'proof', result: 'failed' })
      )
    )
    const found = await report(options('extend'))
    expect(found).toMatchObject({ ok: false, unproven: ['extend'] })
    expect(found.blockers.join('\n')).toContain(
      'the next step is extend: UNPROVEN: step extend landed and is not proven; its rerun proves it'
    )
    expect(ledger.sent).toHaveLength(2)
    // The way back, or a new run. It knows what this one was charged.
    for (const step of BACK) expect((await dry(step)).status).toBe('done')
    newRun({
      chargedBefore: {
        forward: String(spent(['upload', 'extend'])),
        back: '0',
      },
    })
    expect((await send('extend')).status).toBe('sent')
  })

  it('does not prove a step while its signer sent something else', async () => {
    await landUnproven('upload')
    const sequence = BigInt(EXPECT.startSequences.deployer) + BigInt(1)
    for (const [now, code] of [
      [sequence + BigInt(1), 'UNKNOWN_SEND'],
      [sequence - BigInt(1), 'SEQUENCE'],
    ] as const) {
      ledger.setAccount(EXPECT.deployer, BigInt(70_000_000_000), now)
      await expect(dry('upload')).rejects.toEqual(refuses(code))
    }
    ledger.setAccount(EXPECT.deployer, BigInt(70_000_000_000), sequence)
    expect((await dry('upload')).status).toBe('done')
  })

  it('sends a step again that failed: it changed nothing', async () => {
    ledger.next = 'fail'
    await expect(send('upload')).rejects.toEqual(refuses('TX_FAILED'))
    expect((await send('upload')).status).toBe('sent')
  })

  it('proves a step from its last success, and not from a later failure', async () => {
    await sendAll(['upload', 'extend'])
    const until = ledger.sequence + EXTEND_TO
    ledger.setRemaining(newCode, EXTENDED)
    ledger.next = 'fail'
    await expect(send('extend')).rejects.toEqual(refuses('TX_FAILED'))
    ledger.setRemaining(newCode, until - ledger.sequence)
    expect((await dry('extend')).status).toBe('done')
  })

  it('goes back from an upgrade whose proof fails', async () => {
    await sendAll(['upload', 'extend'])
    const article = ledger.token.article
    const { confirm } = (await dry('upgrade')).plan!
    ledger.onRequest = () => {
      if (ledger.sent.length < 3) return
      ledger.token.article = 'cd'.repeat(32)
      ledger.onRequest = () => {}
    }
    await expect(
      runStep(options('upgrade', { submit: true, confirm, signers }))
    ).rejects.toEqual(refuses('PROOF'))
    await expect(dry('upgrade')).rejects.toEqual(refuses('PROOF'))
    await expect(dry('account')).rejects.toEqual(refuses('UNPROVEN'))

    const back = await send('rollback-code')
    expect(back.status).toBe('sent')
    expect(sending().at(-1)).toMatchObject({
      step: 'rollback-code',
      passed: ['upgrade'],
    })
    expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
    expect((await send('revoke')).proof).toEqual([
      'nothing to revoke',
      'passed, not proven: upgrade',
    ])
    // Nothing proves that upgrade any more: the way forward of this run is
    // over, and a new run with a file of its own goes on.
    ledger.token.article = article
    await expect(send('upgrade')).rejects.toEqual(refuses('PROOF'))
    for (const step of ['upload', 'account'] as const)
      await expect(dry(step)).rejects.toEqual(refuses('UNPROVEN'))
    expect(ledger.sent).toHaveLength(4)
    newRun()
    expect((await send('upgrade')).status).toBe('sent')
  })

  it('goes back when the new code changed the state or cannot read a token', async () => {
    await sendAll(FORWARD)
    ledger.setInstance(EXPECT.newWasmSha256, { Threshold: args.u32(1) })
    ledger.unreadable = EXPECT.newWasmSha256
    for (const step of ['account', 'grant', 'extend-role'] as const)
      await expect(dry(step)).rejects.toEqual(refuses('STATE_DIFFERS'))
    expect((await send('rollback-code')).status).toBe('sent')
    expect((await send('revoke')).status).toBe('sent')
    expect(ledger.entries.has(minterRole)).toBe(false)
  })

  it('revokes whatever became of the minter account', async () => {
    await sendAll(FORWARD)
    ledger.setAccount(EXPECT.minter, BigInt(5), BigInt(99))
    await expect(dry('grant')).rejects.toEqual(refuses('MINTER_CONFLICT'))
    expect((await send('revoke')).status).toBe('sent')
    expect(ledger.entries.has(minterRole)).toBe(false)
  })

  it('a way back with nothing to undo sends nothing and says so', async () => {
    expect((await send('rollback-code')).proof).toEqual([
      'nothing to roll back',
    ])
    expect((await send('revoke')).proof).toEqual(['nothing to revoke'])
    expect(ledger.sent).toHaveLength(0)
    ledger.setInstance('cd'.repeat(32))
    for (const step of BACK)
      await expect(dry(step)).rejects.toEqual(refuses('UNKNOWN_CODE'))
    ledger.setInstance(EXPECT.newWasmSha256)
    ledger.setRole('attester', KEYS.other.publicKey())
    await expect(dry('revoke')).rejects.toEqual(refuses('OTHER_ATTESTER'))
  })
})

describe('the log against the chain', () => {
  it.each(['missing', 'shortened'])(
    'refuses a log that is %s after a send, with nothing sent',
    async (how) => {
      ledger.next = 'fail'
      await expect(send('upload')).rejects.toEqual(refuses('TX_FAILED'))
      if (how === 'missing') rmSync(logPath)
      else
        writeFileSync(
          logPath,
          readFileSync(logPath, 'utf8').split('\n').slice(0, 1).join('\n') +
            '\n'
        )
      for (const step of STEPS)
        await expect(dry(step)).rejects.toEqual(refuses('UNKNOWN_SEND'))
      expect(ledger.sent).toHaveLength(1)
    }
  )

  it.each(['deployer', 'admin', 'upgrader'] as const)(
    'refuses when the %s sent something else, or the start is too high',
    async (role) => {
      ledger.setAccount(EXPECT[role], BigInt(70_000_000_000), BigInt(8))
      await expect(dry('upload')).rejects.toThrow(
        `UNKNOWN_SEND: the ${role} sent 1 `
      )
      ledger.setAccount(EXPECT[role], BigInt(70_000_000_000), BigInt(6))
      await expect(dry('upload')).rejects.toEqual(refuses('SEQUENCE'))
    }
  )

  it('counts a failed envelope and not one that never landed', async () => {
    ledger.next = 'fail'
    await expect(send('upload')).rejects.toEqual(refuses('TX_FAILED'))
    ledger.next = 'drop'
    await expect(send('upload')).rejects.toEqual(refuses('TX_ABSENT'))
    expect((await send('upload')).status).toBe('sent')
    expect(sending().map((line) => line.sequence)).toEqual(['8', '9', '9'])
    expect(ledger.refused).toEqual([])
  })

  it('refuses a line with a date that no calendar has', async () => {
    await send('upload')
    const text = readFileSync(logPath, 'utf8')
    writeFileSync(logPath, text.replaceAll('2030-01-01T', '2030-02-30T'))
    await expect(dry('upload')).rejects.toEqual(refuses('LOG'))
  })
})

describe('a late signature', () => {
  const late =
    (seconds: number): RunOptions['signers'] =>
    async () => ({
      ...signerFor(KEYS.deployer),
      sign: async (txHash) => {
        ledger.now += seconds * 1000
        return KEYS.deployer.sign(txHash)
      },
    })

  it.each([111, 121])('after %i seconds is not sent', async (seconds) => {
    const { confirm } = (await dry('upload')).plan!
    await expect(
      runStep(
        options('upload', { submit: true, confirm, signers: late(seconds) })
      )
    ).rejects.toEqual(refuses('TOO_LATE'))
    expect(ledger.sent).toHaveLength(0)
    expect(events()).toEqual(['open', 'unsent'])
    // The same dry run serves the next envelope, at once.
    const next = await runStep(
      options('upload', { submit: true, confirm, signers })
    )
    expect(next.status).toBe('sent')
    expect(sending()[0]!.hash).not.toBe(
      logLines().flatMap((l) => (l.event === 'unsent' ? [l.hash] : []))[0]
    )
  })

  it('does not begin after a signer that took too long to answer', async () => {
    let asked = 0
    const slow =
      (seconds: number): RunOptions['signers'] =>
      async () => {
        ledger.now += seconds * 1000
        return {
          ...signerFor(KEYS.deployer),
          sign: async (txHash) => (asked++, KEYS.deployer.sign(txHash)),
        }
      }
    await expect(send('upload', { signers: slow(76) })).rejects.toEqual(
      refuses('TOO_LATE')
    )
    expect(asked).toBe(0)
    expect(existsSync(logPath)).toBe(false)
    expect((await send('upload', { signers: slow(75) })).status).toBe('sent')
    expect(asked).toBe(1)
  })

  it('with 10 seconds left is sent', async () => {
    expect((await send('upload', { signers: late(110) })).status).toBe('sent')
  })

  it('is seen by either clock', async () => {
    const { confirm } = (await dry('upload')).plan!
    const { now } = ledger.deps
    let ahead = 0
    for (const step of ['ledger', 'local'])
      await expect(
        runStep(
          options('upload', {
            submit: true,
            confirm,
            deps: {
              ...ledger.deps,
              now: () => (step === 'ledger' ? START : now() + ahead),
            },
            signers: async () => ({
              ...signerFor(KEYS.deployer),
              sign: async (txHash) => {
                if (step === 'ledger') ledger.now += 121_000
                else ahead = 121_000
                return KEYS.deployer.sign(txHash)
              },
            }),
          })
        )
      ).rejects.toEqual(refuses('TOO_LATE'))
    expect(ledger.sent).toHaveLength(0)
  })
})

describe('the answers of the server', () => {
  type Reply = Record<string, unknown>
  /** Changes the answers to one method. */
  const overlay = (method: string, edit: (reply: Reply) => unknown) => ({
    ...ledger.deps,
    fetcher: (async (url, init) => {
      const response = await ledger.deps.fetcher(url, init)
      if (JSON.parse(String(init.body)).method !== method) return response
      const body = (await response.json()) as { result: Reply }
      return Response.json({ ...body, result: edit(body.result) })
    }) as typeof ledger.deps.fetcher,
  })
  const firstEntry = (change: Reply) => (reply: Reply) => ({
    ...reply,
    entries: (reply.entries as Reply[]).map((entry) => ({
      ...entry,
      ...change,
    })),
  })
  const firstResult = (change: Reply) => (reply: Reply) => ({
    ...reply,
    results: [{ ...(reply.results as Reply[])[0], ...change }],
  })
  const cases: [string, string, (reply: Reply) => unknown][] = [
    ['entries null', 'getLedgerEntries', (r) => ({ ...r, entries: null })],
    ['entries missing', 'getLedgerEntries', ({ entries: _, ...rest }) => rest],
    ['an object', 'getLedgerEntries', (r) => ({ ...r, entries: {} })],
    [
      'a ledger as text',
      'getLedgerEntries',
      (r) => ({ ...r, latestLedger: '9' }),
    ],
    ['a list', 'getLedgerEntries', () => []],
    ['a key nobody asked for', 'getLedgerEntries', firstEntry({ key: 'AAAA' })],
    [
      'an entry without data',
      'getLedgerEntries',
      firstEntry({ xdr: undefined }),
    ],
    [
      'an entry twice',
      'getLedgerEntries',
      (r) => ({
        ...r,
        entries: [...(r.entries as Reply[]), ...(r.entries as Reply[])],
      }),
    ],
    [
      'another lifetime type',
      'getLedgerEntries',
      firstEntry({ liveUntilLedgerSeq: '9' }),
    ],
    [
      'no lifetime',
      'getLedgerEntries',
      firstEntry({ liveUntilLedgerSeq: undefined }),
    ],
    ['no results', 'simulateTransaction', ({ results: _, ...rest }) => rest],
    ['empty results', 'simulateTransaction', (r) => ({ ...r, results: [] })],
    ['null results', 'simulateTransaction', (r) => ({ ...r, results: null })],
    [
      'two results',
      'simulateTransaction',
      (r) => ({ ...r, results: [r.results, r.results].flat() }),
    ],
    [
      'a fee as a number',
      'simulateTransaction',
      (r) => ({ ...r, minResourceFee: Number(r.minResourceFee) }),
    ],
    [
      'a result without a value',
      'simulateTransaction',
      firstResult({ xdr: undefined }),
    ],
    ['auth that is no list', 'simulateTransaction', firstResult({ auth: {} })],
    [
      'an error that is no text',
      'simulateTransaction',
      (r) => ({ ...r, error: {} }),
    ],
    ['no fee', 'simulateTransaction', (r) => ({ ...r, minResourceFee: 5 })],
    [
      'no footprint',
      'simulateTransaction',
      (r) => ({ ...r, transactionData: null }),
    ],
    [
      'no simulation ledger',
      'simulateTransaction',
      ({ latestLedger: _, ...r }) => r,
    ],
    [
      'another answer type',
      'simulateTransaction',
      firstResult({ xdr: args.symbol('x').toXDR('base64') }),
    ],
    ['another status', 'getTransaction', (r) => ({ ...r, status: 'PENDING' })],
    [
      'no close time',
      'getTransaction',
      (r) => ({ ...r, latestLedgerCloseTime: null }),
    ],
    [
      'no history',
      'getTransaction',
      (r) => ({ ...r, oldestLedgerCloseTime: '' }),
    ],
    [
      'a history from the time 0',
      'getTransaction',
      (r) => ({ ...r, oldestLedgerCloseTime: '0' }),
    ],
  ]
  it.each(cases)('%s from %s is a failed read', async (_name, method, edit) => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    await expect(
      dry('upgrade', { deps: overlay(method, edit) })
    ).rejects.toBeInstanceOf(ReadFailed)
  })

  it.each(['extra-entry', 'close-time-zero', 'unknown-status'] as Fault[])(
    'a server with %s is a failed read',
    async (fault) => {
      expect((await dry('upload')).status).toBe('planned')
      ledger.fault = fault
      await expect(dry('upload')).rejects.toThrow('malformed')
    }
  )

  it.each([null, [{ xdr: 'AAAAAQ==' }], {}])(
    'an extension with the results %j is a failed read',
    async (results) => {
      ledger.setCode(NEW_WASM, 50_000)
      expect((await dry('extend')).status).toBe('planned')
      const deps = overlay('simulateTransaction', (r) => ({ ...r, results }))
      await expect(dry('extend', { deps })).rejects.toThrow('malformed')
    }
  )

  it('another address of token 0 than before the upgrade stops the proof', async () => {
    await sendAll(['upload', 'extend', 'upgrade'])
    const text = (value: string) => nativeToScVal(value).toXDR('base64')
    const deps = overlay('simulateTransaction', (reply) => {
      const [result] = reply.results as Reply[]
      return result?.xdr === text(`${EXPECT.state.baseUri}0`)
        ? firstResult({ xdr: text('https://example.com/0') })(reply)
        : reply
    })
    await expect(dry('upgrade', { deps })).rejects.toThrow(
      'PROOF: token 0 differs'
    )
    expect((await dry('upgrade')).status).toBe('done')
  })

  it('no read is older than the last transaction of the log', async () => {
    await send('upload')
    const landed = ledger.sequence
    const deps = overlay('getLedgerEntries', (reply) => ({
      ...reply,
      latestLedger: landed - 1,
    }))
    await expect(dry('extend', { deps })).rejects.toThrow(
      `the server is behind ledger ${landed}`
    )
  })

  it('an entry of another key under the one that was asked for is a failed read', async () => {
    const chain = new Chain(
      resolveDeployNetwork(ENV),
      ledger.deps.fetcher,
      ledger.deps.sleep
    )
    ledger.setAccount(EXPECT.minter, BigInt(5))
    for (const [asked, given] of [
      [newCode, oldCode],
      [accountKey(EXPECT.minter), accountKey(EXPECT.admin)],
      [minterRole, roleKeys.has(NFT, EXPECT.upgrader, 'upgrader')],
    ] as const) {
      ledger.entries.set(asked, ledger.entries.get(given)!)
      await expect(chain.entry(asked)).rejects.toThrow('malformed')
    }
  })

  it('a fee that is not the one of the transaction data is a failed read', async () => {
    const deps = overlay('simulateTransaction', (reply) => ({
      ...reply,
      minResourceFee: String(Number(reply.minResourceFee) - 1),
    }))
    await expect(dry('upload', { deps })).rejects.toThrow('malformed')
  })

  describe('a receipt', () => {
    const receipt =
      (change: (reply: Reply) => Reply) =>
      (reply: Reply): Reply =>
        reply.status === 'NOT_FOUND' ? reply : { ...reply, ...change(reply) }
    const charged = (fee: string) => ({
      resultXdr: new xdr.TransactionResult({
        feeCharged: BigInt(fee),
        result: xdr.TransactionResultResult.txSuccess([]),
        ext: xdr.TransactionResultExt.v0(),
      }).toXDR('base64'),
    })
    const bad: [string, (reply: Reply) => Reply][] = [
      ['ledger 0', () => ({ ledger: 0 })],
      ['half a ledger', () => ({ ledger: 1.5 })],
      ['a ledger as text', () => ({ ledger: '5' })],
      [
        'a ledger that has not closed',
        ({ latestLedger }) => ({ ledger: Number(latestLedger) + 1 }),
      ],
      ['a charge above the bid', () => charged('40001001')],
      ['a negative charge', () => charged('-1')],
      ['no result', () => ({ resultXdr: undefined })],
      ['no envelope', () => ({ envelopeXdr: undefined })],
      [
        'the envelope of another transaction',
        () => {
          const tx = new TransactionBuilder(new Account(EXPECT.admin, '1'), {
            fee: '100',
            networkPassphrase: ledger.passphrase,
            timebounds: { minTime: 0, maxTime: 0 },
          })
            .addOperation(
              STEP.account.plan({ expect: EXPECT } as never).operation
            )
            .build()
          return { envelopeXdr: tx.toXDR() }
        },
      ],
    ]
    it.each(bad)('with %s says nothing', async (_name, change) => {
      const { confirm } = (await dry('upload')).plan!
      const deps = overlay('getTransaction', receipt(change))
      const submit = { submit: true, confirm, signers }
      // It is asked again until it gives up; the envelope stays open.
      await expect(
        runStep(options('upload', { ...submit, deps }))
      ).rejects.toEqual(refuses('ENVELOPE_OPEN'))
      expect(events().at(-1)).toBe('sending')
      expect((await dry('upload')).status).toBe('done')
    })

    it('may charge the whole bid, or nothing', async () => {
      for (const fee of ['40001000', '0']) {
        ledger = new FakeLedger()
        rmSync(logPath, { force: true })
        const deps = overlay(
          'getTransaction',
          receipt(() => charged(fee))
        )
        expect((await send('upload', { deps })).feeCharged).toBe(fee)
      }
    })

    it.each(['other-status', 'unknown-status', 'close-time-zero'] as Fault[])(
      'with %s says nothing',
      async (fault) => {
        const { confirm } = (await dry('upload')).plan!
        ledger.onRequest = () => {
          if (ledger.sent.length > 0) ledger.fault = fault
        }
        await expect(
          runStep(options('upload', { submit: true, confirm, signers }))
        ).rejects.toEqual(refuses('ENVELOPE_OPEN'))
        expect(events().at(-1)).toBe('sending')
      }
    )
  })

  it('a ledger header that is none is a failed read', async () => {
    ledger.setInstance(EXPECT.newWasmSha256)
    const edits: ((reply: Reply) => unknown)[] = [
      ({ headerXdr: _, ...rest }) => rest,
      (reply) => ({ ...reply, headerXdr: 'AAAA' }),
      (reply) => ({ ...reply, sequence: 1 }),
      () => null,
    ]
    for (const edit of edits)
      await expect(
        dry('account', { deps: overlay('getLatestLedger', edit) })
      ).rejects.toBeInstanceOf(ReadFailed)
    ledger.baseReserve = 0
    await expect(dry('account')).rejects.toBeInstanceOf(ReadFailed)
  })

  it('charges an account what the receipt says', async () => {
    const held = async () => {
      const chain = new Chain(
        resolveDeployNetwork(ENV),
        ledger.deps.fetcher,
        ledger.deps.sleep
      )
      return (await chain.account(EXPECT.deployer))!.balance
    }
    const start = await held()
    const { feeCharged } = await send('upload')
    expect(start - (await held())).toBe(BigInt(feeCharged!))
  })

  it.each(['simulateTransaction', 'getLedgerEntries'])(
    'a proof waits for a %s at its ledger, and then gives up',
    async (method) => {
      ledger.setInstance(EXPECT.newWasmSha256)
      ledger.setAccount(EXPECT.minter, BigInt(EXPECT.minterFunding))
      const step = method === 'getLedgerEntries' ? 'extend-role' : 'grant'
      if (step === 'extend-role') ledger.setRole('attester', EXPECT.minter)
      const { confirm } = (await dry(step)).plan!
      let behind = Infinity
      const deps = overlay(method, (reply) =>
        ledger.sent.length > 0 && behind-- > 0
          ? { ...reply, latestLedger: ledger.sequence - 1 }
          : reply
      )
      const submit = { submit: true, confirm, signers, deps }
      await expect(runStep(options(step, submit))).rejects.toThrow(
        `${method}: the server is behind ledger ${ledger.sequence + 1}`
      )
      expect(events().at(-1)).toBe('outcome')
      await expect(dry('account')).rejects.toEqual(refuses('UNPROVEN'))
      behind = 3
      expect((await runStep(options(step, submit))).status).toBe('done')
      expect(behind).toBeLessThanOrEqual(0)
      expect(events().at(-1)).toBe('proof')
      expect(ledger.sent).toHaveLength(1)
    }
  )

  it('absence needs the history from before the send to past the time bound', async () => {
    const at = (oldest: number, latest: number, status = 'NOT_FOUND') =>
      new Chain(
        resolveDeployNetwork(ENV),
        overlay('getTransaction', (reply) => ({
          ...reply,
          status,
          oldestLedgerCloseTime: String(oldest),
          latestLedgerCloseTime: String(latest),
        })).fetcher,
        ledger.deps.sleep
      ).lookup('a'.repeat(64), { closedAt: 1000, maxTime: 1120, bid: '1' })
    expect(await at(1000, 1121)).toEqual({ status: 'absent' })
    expect(await at(1000, 1120)).toEqual({ status: 'pending' })
    for (const oldest of [1001, 1121, 1122])
      await expect(at(oldest, 1122)).rejects.toThrow('no longer holds the time')
    await expect(at(1123, 1122)).rejects.toThrow('malformed')
  })
})

describe('the two codes', () => {
  it('are the one pair this tool is for', async () => {
    const { pins: _, ...deps } = ledger.deps
    await expect(dry('upload', { deps })).rejects.toEqual(refuses('WRONG_WASM'))
    expect(CODE_PINS).toEqual({
      oldWasmSha256:
        '8dd9df14445554b81ba0e4c6dcb58594dd811860a09f8d0b2ca90f347a1bbf0e',
      newWasmSha256:
        'ff49613b4133a57d710ae5f3b07af0b35e6136845fdb0fd52d2c950275e96cb1',
      newWasmBytes: 37_784,
    })
    for (const name of ['oldWasmSha256', 'newWasmSha256'] as const)
      await expect(
        dry('upload', {
          deps,
          wasm: undefined,
          expect: {
            ...EXPECT,
            ...hashesOf(CODE_PINS),
            [name]: 'ab'.repeat(32),
          },
        })
      ).rejects.toThrow('a code this tool is not for')
    expect(ledger.requests).toEqual([])
  })

  it('plan with the deployed code and the pinned one', async () => {
    const { pins: _, ...deps } = ledger.deps
    const expectation = { ...fileOf(), ...hashesOf(CODE_PINS) }
    ledger.setInstance(CODE_PINS.oldWasmSha256)
    const found = await dry('rollback-code', {
      deps,
      wasm: undefined,
      expect: expectation,
    })
    expect(found.proof).toEqual(['nothing to roll back'])
    await expect(
      dry('upload', { deps, wasm: undefined, expect: expectation })
    ).rejects.toEqual(refuses('NO_WASM'))
  })

  it('the new one has its size too', async () => {
    const pins = { ...ledger.deps.pins!, newWasmBytes: NEW_WASM.length + 1 }
    await expect(
      dry('upload', { deps: { ...ledger.deps, pins } })
    ).rejects.toEqual(refuses('WRONG_WASM'))
    // The same size and the same interface, and one other letter.
    const wasm = wasmWith(['upgrade', 'mint_eligible'], 'few')
    expect(wasm).toHaveLength(NEW_WASM.length)
    await expect(dry('upload', { wasm })).rejects.toThrow(
      'WRONG_WASM: the file has not the expected hash'
    )
  })
})

describe('what a confirmation value binds', () => {
  const planned = async (
    step: StepName,
    change: Partial<RunOptions> = {}
  ): Promise<string> => (await dry(step, change)).plan!.confirm

  it('the whole file and the statement', async () => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    const later = { ...fileOf(), chainEpoch: 'epoch-2' }
    const values = [
      await planned('upgrade'),
      await planned('upgrade', { quiet: undefined }),
      await planned('upgrade', {
        expect: later,
        quiet: () => quietAt(ledger.now, { chainEpoch: 'epoch-2' }),
      }),
      await planned('upgrade', { expect: withFees({ forward: '2999999999' }) }),
      await planned('upgrade', { expect: withFees({ back: '199999999' }) }),
      // Nothing else of the confirmation knows these.
      await planned('upgrade', {
        expect: fileOf({ state: { ...EXPECT.state, tokenCount: 0 } }),
      }),
      await planned('upgrade', {
        expect: fileOf({ chargedBefore: { forward: '1', back: '0' } }),
      }),
      await planned('upgrade', {
        expect: fileOf({ stepLog: join(dir, 'other.jsonl') }),
      }),
    ]
    expect(new Set(values).size).toBe(8)
  })

  it('the call itself, whatever file it came from', async () => {
    ledger.setInstance(EXPECT.newWasmSha256)
    const confirm = await planned('account')
    const other = { ...fileOf(), minterFunding: '1000000001' }
    const plan = STEP.account.plan({ expect: other } as never)
    vi.spyOn(STEP.account, 'plan').mockReturnValue(plan)
    expect(await planned('account')).not.toBe(confirm)
  })

  it('holds for a new envelope, and ends with the next send of the account', async () => {
    const confirm = await planned('upload')
    ledger.now += 60_000
    expect(await planned('upload')).toBe(confirm)
    ledger.next = 'fail'
    const submit = { submit: true, confirm, signers }
    await expect(runStep(options('upload', submit))).rejects.toEqual(
      refuses('TX_FAILED')
    )
    expect(sending()[0]!.maxTime).toBe(Math.floor(ledger.now / 1000) + 120)
    await expect(runStep(options('upload', submit))).rejects.toEqual(
      refuses('CONFIRM')
    )
    expect(ledger.sent).toHaveLength(1)
  })
})

describe('the envelope of a step', () => {
  const role = roleKeys.has(NFT, EXPECT.upgrader, 'upgrader')
  const stranger = roleKeys.has(NFT, EXPECT.deployer, 'upgrader')
  const without = (key: string) => (keys: string[]) =>
    keys.filter((held) => held !== key)

  it.each(['extend', 'extend-role'] as const)(
    '%s: names exactly the planned entry, and writes nothing',
    async (step) => {
      await sendAll(before(step))
      const key = step === 'extend' ? newCode : minterRole
      const plan = { readOnly: [key], readWrite: [] as string[] }
      for (const found of [
        { readOnly: [], readWrite: [] },
        { readOnly: [oldCode], readWrite: [] },
        { ...plan, readOnly: [key, oldCode] },
        { ...plan, readOnly: [key, key] },
        { readOnly: [], readWrite: [key] },
        { ...plan, readWrite: [oldCode] },
        // The account of the signer is no key of an extension either.
        { ...plan, readOnly: [key, accountKey(EXPECT.deployer)] },
      ]) {
        ledger.footprint = () => found
        await expect(dry(step)).rejects.toEqual(refuses('FOOTPRINT'))
      }
      ledger.footprint = () => plan
      const { plan: shown } = await dry(step)
      expect(shown!.call[0]).toBe('extend')
      expect(shown!.call.at(-1)).toBe('2073600')
      expect(EXTEND_TO).toBe(2_073_600)
    }
  )

  it('an extension of an entry that is gone is not signed', async () => {
    await send('upload')
    const { confirm } = (await dry('extend')).plan!
    let asked = 0
    // Gone between the read of the state and the simulation: the server then
    // proposes an empty footprint and reports no error.
    ledger.onRequest = (method) => {
      if (method === 'simulateTransaction') ledger.entries.delete(newCode)
    }
    await expect(
      runStep(
        options('extend', {
          submit: true,
          confirm,
          signers: async () => (asked++, signerFor(KEYS.deployer)),
        })
      )
    ).rejects.toThrow('FOOTPRINT: new code is missing')
    expect(asked).toBe(0)
  })

  it.each(['upload', 'upgrade', 'grant', 'rollback-code', 'revoke'] as const)(
    '%s: needs each of its keys with its own permission, and takes no other',
    async (step) => {
      await sendAll(before(step))
      ledger.setRemaining(role, 100)
      const access = accessOf(step, EXPECT, ledger.wasmHash)!
      const faults = async (
        change: FakeLedger['footprint'],
        fault: string
      ): Promise<void> => {
        ledger.footprint = change
        await expect(dry(step)).rejects.toThrow(
          new RegExp(`^FOOTPRINT: .*${fault}`)
        )
      }
      expect(access.writes.length).toBeGreaterThan(0)
      for (const key of [...access.reads, ...access.writes])
        await faults(
          ({ readOnly, readWrite }) => ({
            readOnly: without(key)(readOnly),
            readWrite: without(key)(readWrite),
          }),
          'is missing'
        )
      for (const key of [
        stranger,
        ...['minter', 'admin', 'upgrader', 'deployer'].map((who) =>
          accountKey(EXPECT[who as 'minter'])
        ),
      ])
        for (const where of ['readOnly', 'readWrite'] as const)
          await faults(
            (found) => ({ ...found, [where]: [...found[where], key] }),
            'is not a key of this step'
          )
      for (const key of access.reads)
        await faults(
          ({ readOnly, readWrite }) => ({
            readOnly: without(key)(readOnly),
            readWrite: [...readWrite, key],
          }),
          'may only be read'
        )
      for (const key of access.writes)
        await faults(
          ({ readOnly, readWrite }) => ({
            readOnly: [...readOnly, key],
            readWrite: without(key)(readWrite),
          }),
          'must be written'
        )
      expect(ledger.sent).toHaveLength(before(step).length)
    }
  )

  it('restores what is archived, all of it and nothing else', async () => {
    await sendAll(['upload', 'extend'])
    for (const key of [
      stranger,
      roleKeys.has(NFT, EXPECT.upgrader, 'pauser'),
      roleKeys.has(EXPECT.coreContractId, EXPECT.upgrader, 'upgrader'),
      roleKeys.count(NFT, 'upgrader'),
      roleKeys.existing(NFT),
      // A key of the step, and live.
      newCode,
    ]) {
      ledger.extraRestores = [key]
      await expect(dry('upgrade')).rejects.toThrow('RESTORE: the call would')
    }
    // The archived key itself, named a second time.
    ledger.extraRestores = [role]
    await expect(dry('upgrade')).rejects.toThrow('RESTORE: the call would')
    ledger.extraRestores = []
    ledger.lostRestores = [role]
    await expect(dry('upgrade')).rejects.toThrow(
      `RESTORE: the call does not restore what is archived: HasRole ${EXPECT.upgrader}`
    )
    ledger.lostRestores = []
    await sendAll(['upgrade', 'account'])
    const existing = roleKeys.existing(NFT)
    ledger.extraRestores = [existing]
    await expect(dry('grant')).rejects.toEqual(refuses('RESTORE'))
    ledger.extraRestores = []
    ledger.setRemaining(existing, -1)
    expect((await dry('grant')).plan!.restores).toEqual(['ExistingRoles'])
    // It is written and archived: without its restore the call would fail.
    ledger.lostRestores = [existing]
    await expect(dry('grant')).rejects.toThrow('does not restore')
  })

  it('goes back although the code that runs is archived', async () => {
    await sendAll(['upload', 'extend', 'upgrade'])
    ledger.setRemaining(newCode, -1)
    const { plan } = await send('rollback-code')
    expect(plan!.restores).toEqual(['new code'])
    expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
  })

  type Auth = FakeLedger['auth']
  const changed =
    (change: (root: xdr.InvokeContractArgs) => xdr.InvokeContractArgs): Auth =>
    (entry) => {
      const root = entry.rootInvocation.function
      if (root.type !== 'sorobanAuthorizedFunctionTypeContractFn') return []
      return [
        new xdr.SorobanAuthorizationEntry({
          credentials: entry.credentials,
          rootInvocation: new xdr.SorobanAuthorizedInvocation({
            function:
              xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                change(root.contractFn)
              ),
            subInvocations: [],
          }),
        }),
      ]
    }
  const auths: [string, Auth][] = [
    ['none', () => []],
    ['two entries', (entry) => [entry, entry]],
    [
      'a nested call',
      (entry) => [
        new xdr.SorobanAuthorizationEntry({
          credentials: entry.credentials,
          rootInvocation: new xdr.SorobanAuthorizedInvocation({
            function: entry.rootInvocation.function,
            subInvocations: [entry.rootInvocation],
          }),
        }),
      ],
    ],
    [
      'another function',
      changed(
        ({ contractAddress, args: given }) =>
          new xdr.InvokeContractArgs({
            contractAddress,
            functionName: 'pause',
            args: given,
          })
      ),
    ],
    [
      'other arguments',
      changed(
        ({ contractAddress, functionName, args: given }) =>
          new xdr.InvokeContractArgs({
            contractAddress,
            functionName,
            args: given.slice(1),
          })
      ),
    ],
    [
      'another contract',
      changed(
        ({ functionName, args: given }) =>
          new xdr.InvokeContractArgs({
            contractAddress: new Address(EXPECT.coreContractId).toScAddress(),
            functionName,
            args: given,
          })
      ),
    ],
    [
      'the credentials of an address',
      (entry) => [
        new xdr.SorobanAuthorizationEntry({
          credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
            new xdr.SorobanAddressCredentials({
              address: new Address(EXPECT.admin).toScAddress(),
              nonce: BigInt(1),
              signatureExpirationLedger: 1,
              signature: xdr.ScVal.scvVoid(),
            })
          ),
          rootInvocation: entry.rootInvocation,
        }),
      ],
    ],
  ]
  it.each(auths)('refuses the authorization: %s', async (_name, auth) => {
    for (const step of [
      'upgrade',
      'grant',
      'rollback-code',
      'revoke',
    ] as const) {
      ledger = new FakeLedger()
      rmSync(logPath, { force: true })
      await sendAll(before(step))
      ledger.auth = auth
      await expect(dry(step)).rejects.toEqual(refuses('AUTHORIZATION'))
    }
  })

  it('is the one planned call and nothing else', async () => {
    await sendAll(['upload', 'extend'])
    const { plan } = STEP.upgrade
    const context = {
      chain: undefined as never,
      expect: EXPECT,
      tokensAtUpgrade: 0,
    }
    const planned = plan(context).operation
    const other = STEP['rollback-code'].plan(context).operation
    const access = accessOf('upgrade', EXPECT, EXPECT.oldWasmSha256)
    const tx = (...operations: xdr.Operation[]) => {
      const builder = new TransactionBuilder(
        new Account(EXPECT.upgrader, '1'),
        {
          fee: '100',
          networkPassphrase: ledger.passphrase,
          timebounds: { minTime: 0, maxTime: 0 },
        }
      )
      for (const operation of operations) builder.addOperation(operation)
      return builder.build()
    }
    const from = new xdr.Operation({
      sourceAccount: xdr.MuxedAccount.keyTypeEd25519(KEYS.admin.rawPublicKey()),
      body: planned.body,
    })
    for (const wrong of [[other], [planned, planned], [from]])
      expect(() =>
        checkEnvelope(tx(...wrong), planned, access, [], (key) => key)
      ).toThrow('CALL')
    const create = STEP.account.plan(context).operation
    expect(() =>
      checkEnvelope(tx(create), planned, access, [], (key) => key)
    ).toThrow('CALL')
    expect(() =>
      checkEnvelope(tx(create), create, undefined, [], (key) => key)
    ).not.toThrow()
    const withFootprint = TransactionBuilder.cloneFrom(tx(create))
      .setSorobanData(new SorobanDataBuilder().build())
      .build()
    expect(() =>
      checkEnvelope(withFootprint, create, undefined, [], (key) => key)
    ).toThrow('FOOTPRINT: this operation has no footprint')
  })
})

describe('the minter account', () => {
  const base = BigInt(5_000_000)
  const needed = BigInt(EXPECT.minterFunding) + BigInt(EXPECT.fees.forward)
  const ready = () => ledger.setInstance(EXPECT.newWasmSha256)
  const deployer = (
    balance: bigint,
    signers_: string[] = [],
    ext?: xdr.AccountEntryExt
  ) => ledger.setAccount(EXPECT.deployer, balance, BigInt(7), signers_, ext)
  const sponsoring = (selling: bigint, numSponsoring: number) =>
    xdr.AccountEntryExt.v1(
      new xdr.AccountEntryExtensionV1({
        liabilities: new xdr.Liabilities({ buying: BigInt(9), selling }),
        ext: xdr.AccountEntryExtensionV1Ext.v2(
          new xdr.AccountEntryExtensionV2({
            numSponsored: 1,
            numSponsoring,
            signerSponsoringIDs: [],
            ext: xdr.AccountEntryExtensionV2Ext.v0(),
          })
        ),
      })
    )

  it('is funded from what the deployer may spend beside the forward ceiling', async () => {
    ready()
    const least: [bigint, string[], xdr.AccountEntryExt?][] = [
      [BigInt(2) * base, []],
      [BigInt(3) * base, [EXPECT.admin]],
      [BigInt(4) * base + BigInt(77), [], sponsoring(BigInt(77), 3)],
    ]
    for (const [reserve, held, ext] of least) {
      deployer(needed + reserve - BigInt(1), held, ext)
      await expect(dry('account')).rejects.toThrow(
        `FUNDS: the deployer can spend ${needed - BigInt(1)} stroops`
      )
      deployer(needed + reserve, held, ext)
      expect((await dry('account')).status).toBe('planned')
    }
  })

  it('needs no charge twice: what was spent no longer counts', async () => {
    const funding = BigInt(EXPECT.minterFunding)
    const charged = BigInt(1_000_000)
    run = { chargedBefore: { forward: String(charged), back: '0' } }
    const least = needed - charged + BigInt(2) * base
    deployer(least)
    expect((await report(options('upload'))).ok).toBe(true)
    await sendAll(['upload', 'extend', 'upgrade'])
    const rest =
      needed - charged - spent(['upload', 'extend', 'upgrade']) - funding
    const found = await report(options('account'))
    expect(found.blockers).toEqual([])
    expect(found.budgets.forward).toMatchObject({
      charged: String(needed - funding - rest),
      left: String(rest),
    })
    expect(found.balances[0]!.needed).toBe(String(funding + rest))
    const held = funding + rest + BigInt(2) * base
    ledger.setAccount(EXPECT.deployer, held - BigInt(1), BigInt(9))
    expect((await report(options('account'))).ok).toBe(false)
    await expect(dry('account')).rejects.toThrow(
      `the funding and the rest of the forward ceiling are ${funding + rest}`
    )
    ledger.setAccount(EXPECT.deployer, held, BigInt(9))
    expect((await report(options('account'))).ok).toBe(true)
    expect((await send('account')).status).toBe('sent')
  })

  it('gets at least what the network lets an account hold', async () => {
    ready()
    const at = (minterFunding: string) =>
      dry('account', { expect: { ...fileOf(), minterFunding } })
    await expect(at('9999999')).rejects.toThrow('the least balance of 10000000')
    expect((await at('10000000')).status).toBe('planned')
    // The network says what it is, not this tool.
    ledger.baseReserve = 5_000_001
    await expect(at('10000000')).rejects.toEqual(refuses('FUNDS'))
  })
})

describe('the limits of the files', () => {
  const file = (text: string) => {
    const path = join(dir, 'given.json')
    writeFileSync(path, text)
    return path
  }

  it('refuse a field that is there twice, at any depth', () => {
    for (const text of [
      '{"a":1,"a":1}',
      '{"a":1,"b":[{"c":{"d":1,"e":2,"d":3}}]}',
      '{"a":1,"\\u0061":2}',
      '{"a" : {} , "b":"x" , "a" : 1}',
    ])
      expect(() => readJson(file(text), 'the file')).toThrow(
        'BAD_FILE: the file names a field twice'
      )
    for (const text of [
      '{"a":{"b":1},"b":{"b":1,"c":"a"}}',
      '[{"a":"a\\": {"},{"a":"}"}]',
      '{"a":"b","b":"a:","c":":"}',
    ])
      expect(readJson(file(text), 'the file')).toEqual(JSON.parse(text))
    expect(() => readJson(file('{'), 'the file')).toThrow('not a readable JSON')
    expect(() => readJson(dir, 'the file')).toThrow('is not a file')
  })

  it('refuse a number that the network cannot hold', () => {
    const state = (change: object) => ({
      ...EXPECT,
      state: { ...EXPECT.state, ...change },
    })
    const good = [
      { ...EXPECT, minterFunding: '9223372036854775807' },
      withFees({ inclusion: '4294967295' }),
      fileOf({
        startSequences: {
          ...EXPECT.startSequences,
          admin: '9223372036854775807',
        },
      }),
      state({ tokenCount: 4_294_967_295, schemaVersion: 0 }),
      state({ name: 'x'.repeat(200) }),
      state({ paused: true }),
    ]
    for (const value of good) expect(parseExpectation(value)).toBe(value)
    const bad: [unknown, string][] = [
      [{ ...EXPECT, minterFunding: '9223372036854775808' }, 'minterFunding'],
      ...['9223372036854775808', '-1', ''].map((admin): [unknown, string] => [
        fileOf({ startSequences: { ...EXPECT.startSequences, admin } }),
        'startSequences.admin',
      ]),
      ...['9223372036854775808', '-1', ''].map((back): [unknown, string] => [
        fileOf({ chargedBefore: { forward: '0', back } }),
        'chargedBefore.back',
      ]),
      [fileOf({ stepLog: 'steps.jsonl' }), 'stepLog'],
      [withFees({ forward: '9223372036854775808' }), 'fees.forward'],
      [withFees({ back: '0' }), 'fees.back'],
      [withFees({ inclusion: '4294967296' }), 'fees.inclusion'],
      [state({ tokenCount: 4_294_967_296 }), 'state.tokenCount'],
      [state({ tokenCount: -1 }), 'state.tokenCount'],
      [state({ tokenCount: 1.5 }), 'state.tokenCount'],
      [state({ schemaVersion: -1 }), 'state.schemaVersion'],
      [state({ name: 'x'.repeat(201) }), 'state.name'],
      [state({ paused: 0 }), 'state.paused'],
    ]
    for (const [value, name] of bad)
      expect(() => parseExpectation(value)).toThrow(`${name} is malformed`)
  })
})

describe('the collectibles on the way back', () => {
  const grow = (count: number) =>
    ledger.setInstance(EXPECT.newWasmSha256, {
      TokenIdCounter: args.u32(count),
    })

  const compared = (some: number, all: number) =>
    `collectibles created since the upgrade: compared ${some} of ${all} with the read from before the rollback`

  it('are counted before the rollback, and compared after it', async () => {
    await sendAll(FORWARD)
    grow(4)
    expect((await dry('rollback-code')).plan!.notes).toEqual([
      '4 collectibles exist; 3 of them were created since the upgrade',
      'the proof compares 3 of the new ones with a read from before the send, and says nothing about the others',
    ])
    const { proof } = await send('rollback-code')
    expect(proof).toContain(compared(3, 3))
    for (const tokenId of [1, 2, 3])
      expect(proof.join('\n')).toContain(`token ${tokenId}: owner G`)
    // A later run proves the same again, from the read in the log.
    expect((await dry('rollback-code')).proof).toContain(compared(3, 3))
  })

  it.each([
    [20, [1, 10, 11, 20]],
    [21, [1, 10, 12, 21]],
    [50, [1, 10, 41, 50]],
  ])('of %i new ones both ends are compared', async (created, some) => {
    await sendAll(FORWARD)
    grow(1 + created)
    const { plan, proof } = await send('rollback-code')
    expect(plan!.notes[1]).toContain('compares 20 of the new ones')
    const ids = proof.flatMap((line) => /^token (\d+): /.exec(line)?.[1] ?? [])
    expect(ids).toHaveLength(20)
    expect([ids[0], ids[9], ids[10], ids[19]].map(Number)).toEqual(some)
    expect(proof).toContain(compared(20, created))
  })

  /** The rollback lands, and token 2 reads otherwise from then on. */
  async function changed(change: {
    owner?: string
    article?: string
    back?: number
  }) {
    await sendAll(FORWARD)
    grow(3)
    const sends = ledger.sent.length
    ledger.onRequest = () => {
      if (ledger.sent.length > sends) ledger.later.set(2, change)
    }
    const sent = send('rollback-code')
    await sent.catch(() => undefined)
    ledger.onRequest = () => {}
    return sent
  }

  it('must each have the owner, the article and the mapping from before', async () => {
    for (const [change, what] of [
      [{ owner: EXPECT.admin }, 'the owner of token 2 differs'],
      [{ article: 'cd'.repeat(32) }, 'token 2 differs'],
      [{ back: 1 }, 'the article of token 2 differs'],
    ] as const) {
      fresh()
      await expect(changed(change)).rejects.toThrow(`PROOF: ${what}`)
      expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
    }
    // Right after the rollback, and wrong before it.
    fresh()
    await sendAll(FORWARD)
    grow(3)
    ledger.later.set(2, { back: 1 })
    const sends = ledger.sent.length
    ledger.onRequest = () => {
      if (ledger.sent.length > sends) ledger.later.clear()
    }
    await expect(send('rollback-code')).rejects.toThrow(
      'PROOF: token 2 differs'
    )
    ledger.onRequest = () => {}
    fresh()
    // A later run cannot tell a new owner from a wrong one, and says so.
    await expect(changed({ owner: EXPECT.admin })).rejects.toThrow('PROOF')
    expect((await dry('rollback-code')).proof).toContain(
      'token 2 has another owner than before the send'
    )
  })

  it('that the new code cannot read are read after it, and not counted as compared', async () => {
    await sendAll(FORWARD)
    grow(3)
    ledger.unreadable = EXPECT.newWasmSha256
    const { proof } = await send('rollback-code')
    expect(proof).toContain(compared(0, 2))
    expect(proof.join('\n')).toContain('token 2: owner G')
  })

  it('a counter of another type stops the proof, and not the way back', async () => {
    await sendAll(FORWARD)
    ledger.setInstance(EXPECT.newWasmSha256, {
      TokenIdCounter: args.symbol('x'),
    })
    expect((await dry('rollback-code')).plan!.notes).toEqual([
      'the token counter is not a number of 32 bits',
    ])
    await expect(send('rollback-code')).rejects.toThrow(
      'the type of the token counter differs'
    )
    expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
    expect((await send('revoke')).status).toBe('sent')
  })

  it('counts from the last upgrade of the log, or from the file', async () => {
    ledger.setInstance(EXPECT.newWasmSha256, { TokenIdCounter: args.u32(3) })
    expect((await dry('rollback-code')).plan!.notes[0]).toContain('2 of them')
    ledger.setInstance(EXPECT.oldWasmSha256, { TokenIdCounter: args.u32(3) })
    await sendAll(['upload', 'extend', 'upgrade'])
    expect((await dry('rollback-code')).plan!.notes[0]).toContain('0 of them')
    expect((await send('rollback-code')).proof).toContain(
      'no collectible was created since the upgrade'
    )
    ledger.setInstance(EXPECT.oldWasmSha256, { TokenIdCounter: args.u32(5) })
    await send('upgrade')
    expect((await dry('rollback-code')).plan!.notes[0]).toContain('0 of them')
  })
})

describe('the time to sign', () => {
  it('is shown as a time in UTC and the seconds that are left', async () => {
    expect((await dry('upload')).plan).toMatchObject({
      ledgerClosedAt: '2030-01-01T00:00:00.000Z',
      secondsLeft: 120,
    })
    // Every second since the envelope was built is gone.
    ledger.onRequest = (method) => {
      if (method === 'simulateTransaction') ledger.now += 20_000
    }
    expect((await dry('upload')).plan!.secondsLeft).toBe(100)
  })

  it.each([
    [75, 1, 'sent'],
    [76, 0, 'TOO_LATE'],
  ] as const)(
    'after %i seconds of reads the signer is asked %i times',
    async (seconds, times, result) => {
      await sendAll(['upload', 'extend'])
      const { confirm } = (await dry('upgrade')).plan!
      let asked = 0
      let closeTimes = 0
      ledger.onRequest = (method) => {
        // The first one sets the time bound of the envelope.
        if (method === 'getTransaction' && ++closeTimes === 2)
          ledger.now += seconds * 1000
      }
      const run = runStep(
        options('upgrade', {
          submit: true,
          confirm,
          signers: async () => ({
            ...signerFor(KEYS.upgrader),
            sign: async (txHash) => (asked++, KEYS.upgrader.sign(txHash)),
          }),
        })
      )
      if (result === 'sent') expect((await run).status).toBe('sent')
      else await expect(run).rejects.toEqual(refuses(result))
      expect(asked).toBe(times)
      expect(ledger.sent).toHaveLength(2 + times)
    }
  )
})

describe('the report', () => {
  const get = (change: object = {}) =>
    report({
      env: ENV,
      expect: fileOf(),
      wasm: NEW_WASM,
      deps: ledger.deps,
      ...change,
    })
  const states = (found: Awaited<ReturnType<typeof get>>) =>
    Object.fromEntries(STEPS.map((step) => [step, found.steps[step]?.state]))
  const call = (found: Awaited<ReturnType<typeof get>>, step: StepName) =>
    found.simulated.find((line) => line.step === step)!

  it('is ok before the first step: what waits is shown as waiting', async () => {
    const found = await get()
    expect(found.blockers).toEqual([])
    expect(found).toMatchObject({
      ok: true,
      code: 'old',
      differences: [],
      paused: false,
      unproven: [],
    })
    expect(states(found)).toEqual({
      upload: 'due',
      extend: 'waits',
      upgrade: 'waits',
      account: 'waits',
      grant: 'waits',
      'extend-role': 'waits',
      'rollback-code': 'done',
      revoke: 'done',
    })
    expect(found.steps.extend.why).toContain('CODE_MISSING')
    expect(found.lifetimes[7]?.entry).toBe(`HasRole ${EXPECT.minter} attester`)
    expect(found.sequences).toEqual(
      ['deployer', 'admin', 'upgrader'].map((role) => ({
        role,
        expected: '7',
        chain: '7',
      }))
    )
    expect(ledger.sent).toHaveLength(0)
  })

  it('shows each call beside the keys it may have', async () => {
    const found = await get()
    const role = `HasRole ${EXPECT.upgrader} upgrader`
    expect(call(found, 'upload')).toEqual({
      step: 'upload',
      call: ['upload', EXPECT.newWasmSha256],
      bid: '40001000',
      restores: [],
      footprint: { readOnly: [], readWrite: ['new code'] },
      allowed: { reads: [], writes: ['new code'] },
    })
    // The new code is not there yet, so the old one stands in for it.
    expect(call(found, 'extend')).toMatchObject({
      estimate: 'the rent of the old code, not of the new one',
      call: ['extend', `code ${EXPECT.oldWasmSha256}`, '2073600'],
      bid: '2001000',
      footprint: { readOnly: ['old code'], readWrite: [] },
    })
    expect(call(found, 'upgrade')).toEqual({
      step: 'upgrade',
      call: ['upgrade', EXPECT.oldWasmSha256, EXPECT.upgrader],
      bid: '201000',
      restores: [role],
      footprint: { readOnly: ['old code'], readWrite: [role, 'instance'] },
      allowed: { reads: ['old code', role], writes: ['instance'] },
    })
    expect(call(found, 'account')).toEqual({
      step: 'account',
      call: ['create account', EXPECT.minter, EXPECT.minterFunding],
      bid: '1000',
    })
    expect(call(found, 'grant').footprint!.readOnly).toEqual([
      'instance',
      'old code',
      'RoleAdmin attester',
    ])
    expect(
      found.simulated.flatMap(({ step, skipped }) =>
        skipped ? [[step, skipped]] : []
      )
    ).toEqual([
      ['extend-role', 'the entry does not exist yet'],
      ['rollback-code', 'nothing to roll back'],
      ['revoke', 'nothing to revoke'],
    ])
  })

  it('needs few requests, and asks nothing twice', async () => {
    await get()
    const counts: Record<string, number> = {}
    for (const method of ledger.requests)
      counts[method] = (counts[method] ?? 0) + 1
    expect(counts).toEqual({
      getNetwork: 1,
      getLedgerEntries: 2,
      getTransaction: 1,
      simulateTransaction: 9,
      getLatestLedger: 1,
    })
  })

  it('is ok after each step, in both directions', async () => {
    const seen: string[] = []
    for (const step of [...FORWARD, ...BACK, 'upgrade', 'grant'] as const) {
      await send(step)
      const found = await get()
      // Between the two steps of the way back, the second one is still due.
      expect(found.blockers, step).toEqual(
        step === 'rollback-code'
          ? ['the minter holds the role while the old code runs']
          : []
      )
      expect(found.ok).toBe(step !== 'rollback-code')
      for (const line of found.simulated)
        if (!line.skipped) seen.push(`${found.code} ${line.step}`)
    }
    expect([...new Set(seen)].sort()).toEqual([
      'new account',
      'new extend-role',
      'new grant',
      'new revoke',
      'new rollback-code',
      'old account',
      'old extend',
      'old grant',
      'old revoke',
      'old upgrade',
    ])
  })

  const blocks = async (what: string, change: object = {}) => {
    const found = await get(change)
    expect(found.ok).toBe(false)
    expect(found.blockers.join('\n')).toContain(what)
    return found
  }

  it('is not ok when an account sent more than the log holds', async () => {
    const zero = { deployer: '0', admin: '7', upgrader: '7' }
    const found = await blocks('the deployer has the sequence number 7', {
      expect: { ...fileOf(), startSequences: zero },
    })
    expect(found.sequences[0]).toEqual({
      role: 'deployer',
      expected: '0',
      chain: '7',
    })
  })

  it('is not ok while a step is not proven', async () => {
    const { confirm } = (await dry('upload')).plan!
    ledger.onRequest = () => {
      if (ledger.sent.length > 0) ledger.setRemaining(newCode, -1)
    }
    await expect(
      runStep(options('upload', { submit: true, confirm, signers }))
    ).rejects.toEqual(refuses('PROOF'))
    ledger.onRequest = () => {}
    const found = await blocks('upload landed and is not proven')
    expect(found.blockers).toContain('upload landed and is not proven')
    expect(found.unproven).toEqual(['upload'])
  })

  it('is not ok when a step of the way back is refused', async () => {
    await sendAll(FORWARD)
    expect((await get()).ok).toBe(true)
    ledger.setCode(OLD_WASM, ROLLBACK_MIN - 1)
    const found = await blocks('rollback-code: CODE_SHORT')
    expect(found.blockers).toHaveLength(1)
    expect(found.next).toBe(null)
  })

  it('is not ok without a live instance, or without its live code', async () => {
    ledger.setRemaining(instanceKey(NFT), -1)
    await blocks('the contract instance is archived')
    ledger.entries.delete(instanceKey(NFT))
    expect(await blocks('the contract instance does not exist')).toMatchObject({
      code: 'none',
    })
    for (const [code, wasm] of [
      [EXPECT.oldWasmSha256, OLD_WASM],
      [EXPECT.newWasmSha256, NEW_WASM],
    ] as const) {
      ledger = new FakeLedger()
      ledger.setInstance(code)
      ledger.setCode(wasm, -1)
      await blocks('the running code is archived or absent')
      ledger.entries.delete(codeKey(code))
      await blocks('the running code is archived or absent')
    }
  })

  it('is not ok when the upgrader is another one, or was not checked', async () => {
    for (const code of [EXPECT.oldWasmSha256, EXPECT.newWasmSha256]) {
      ledger = new FakeLedger()
      ledger.setInstance(code)
      ledger.setCode(NEW_WASM, EXTENDED + 1)
      expect((await get()).ok).toBe(true)
      ledger.failing = 'has_role'
      await blocks('the upgrader: SIMULATION')
      ledger.failing = undefined
      ledger.entries.delete(roleKeys.has(NFT, EXPECT.upgrader, 'upgrader'))
      await blocks('the upgrader: STATE_DIFFERS')
    }
  })

  it('is not ok when a step is refused and no earlier step explains it', async () => {
    ledger.setInstance(EXPECT.newWasmSha256)
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    expect(states(await get())).toMatchObject({
      upgrade: 'done',
      account: 'due',
      grant: 'waits',
      'extend-role': 'waits',
    })
    ledger.setAccount(EXPECT.minter, BigInt(5))
    expect(states(await blocks('account: MINTER_CONFLICT'))).toMatchObject({
      account: 'refused',
      grant: 'refused',
    })
    ledger.setAccount(EXPECT.minter, BigInt(EXPECT.minterFunding))
    ledger.setRole('attester', KEYS.other.publicKey())
    await blocks('grant: OTHER_ATTESTER')
    ledger.setRole('attester', EXPECT.minter, -1)
    await blocks('extend-role: ROLE_ARCHIVED')
  })

  it('is not ok when a call has another key, restore or authorization', async () => {
    ledger.footprint = ({ readOnly, readWrite }) => ({
      readOnly: [...readOnly, roleKeys.count(NFT, 'pauser')],
      readWrite,
    })
    const found = await blocks(
      'the call of upgrade: FOOTPRINT: RoleAccountsCount pauser is not a key'
    )
    // The difference is on the page, beside the keys that are allowed.
    expect(call(found, 'upgrade').footprint!.readOnly).toContain(
      'RoleAccountsCount pauser'
    )
    expect(call(found, 'upgrade').refused).toContain('FOOTPRINT')
    ledger = new FakeLedger()
    ledger.auth = () => []
    await blocks('the call of grant: AUTHORIZATION')
    ledger = new FakeLedger()
    ledger.extraRestores = [oldCode]
    await blocks('the next step is upload: RESTORE')
  })

  it('compares the pause flag with the file', async () => {
    ledger.setInstance(EXPECT.oldWasmSha256, {
      Paused: xdr.ScVal.scvBool(false),
    })
    expect((await get()).ok).toBe(true)
    ledger.setInstance(EXPECT.oldWasmSha256, {
      Paused: xdr.ScVal.scvBool(true),
    })
    const found = await blocks('not as expected: pause flag')
    expect(found).toMatchObject({ paused: true, differences: ['pause flag'] })
    const paused = { ...fileOf(), state: { ...EXPECT.state, paused: true } }
    expect((await get({ expect: paused })).ok).toBe(true)
  })

  it('is not ok when an account cannot pay for its steps', async () => {
    const reserve = BigInt(10_000_000)
    const needed = BigInt(EXPECT.minterFunding) + BigInt(EXPECT.fees.forward)
    ledger.setAccount(EXPECT.deployer, needed + reserve)
    expect((await get()).balances).toEqual([
      {
        role: 'deployer',
        stroops: String(needed + reserve),
        spendable: String(needed),
        wayBack: '0',
        needed: String(needed),
      },
      expect.objectContaining({
        role: 'admin',
        wayBack: '5000000',
        needed: '10000000',
      }),
      expect.objectContaining({
        role: 'upgrader',
        wayBack: '5000000',
        needed: '10000000',
      }),
    ])
    ledger.setAccount(EXPECT.deployer, needed + reserve - BigInt(1))
    await blocks('the deployer can spend')
    ledger = new FakeLedger()
    ledger.setAccount(EXPECT.admin, BigInt(19_999_999))
    await blocks('the admin can spend 9999999 stroops of 10000000')
    ledger = new FakeLedger()
    await blocks('the least balance', {
      expect: { ...fileOf(), minterFunding: '9999999' },
    })
    // The funding is spent once: later only the forward ceiling counts.
    ledger.setInstance(EXPECT.newWasmSha256)
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    ledger.setAccount(EXPECT.minter, BigInt(EXPECT.minterFunding))
    ledger.setAccount(EXPECT.deployer, BigInt(EXPECT.fees.forward) + reserve)
    expect((await get()).blockers).toEqual([])
    ledger.setAccount(EXPECT.deployer, BigInt(EXPECT.fees.forward))
    await blocks('the deployer can spend')
  })

  it('is ok only when the dry run of the next step would plan', async () => {
    const steps = (change: Partial<Record<StepName, string>>) =>
      withFees({ steps: { ...EXPECT.fees.steps, ...change } })
    // The report and the dry run, side by side.
    const both = async (code: string, change: object, wasm = true) => {
      const given = { ...change, ...(wasm ? {} : { wasm: undefined }) }
      const found = await get(given)
      expect(found.next).toBe('upload')
      expect(found.ok).toBe(false)
      expect(found.blockers).toContainEqual(
        expect.stringMatching(new RegExp(`^the next step is upload: ${code}: `))
      )
      // Once, and not again as the call of that step.
      expect(found.blockers.join()).not.toContain('the call of upload')
      await expect(dry('upload', given)).rejects.toEqual(refuses(code))
    }
    await both('NO_WASM', {}, false)
    await both('CEILING', { expect: steps({ upload: '40000999' }) })
    await both('CEILING', { expect: withFees({ forward: '40000999' }) })
    const tight = withFees({ forward: '1000000000' })
    await both('CEILING', {
      expect: { ...tight, chargedBefore: { forward: '959999001', back: '0' } },
    })
    const fits = {
      ...tight,
      chargedBefore: { forward: '959999000', back: '7' },
    }
    expect((await get({ expect: fits })).budgets).toEqual({
      forward: {
        ceiling: '1000000000',
        chargedBefore: '959999000',
        charged: '959999000',
        left: '40001000',
      },
      back: {
        ceiling: '200000000',
        chargedBefore: '7',
        charged: '7',
        left: '199999993',
      },
    })
    expect((await get({ expect: fits })).ok).toBe(true)
    expect((await dry('upload', { expect: fits })).status).toBe('planned')
  })

  it('is not ok when a later call is above its ceiling, unless it is an estimate', async () => {
    const steps = (change: Partial<Record<StepName, string>>) => ({
      expect: withFees({ steps: { ...EXPECT.fees.steps, ...change } }),
    })
    await blocks('the call of grant: CEILING', steps({ grant: '200999' }))
    await blocks('the call of account: CEILING', steps({ account: '999' }))
    const found = await get(steps({ extend: '5' }))
    expect(found).toMatchObject({ ok: true, blockers: [] })
    expect(call(found, 'extend').refused).toBeUndefined()
    // What is wrong with an estimate is shown, and counts for nothing.
    ledger.footprint = ({ readOnly, readWrite }) => ({
      readOnly: readWrite.length === 0 ? [...readOnly, newCode] : readOnly,
      readWrite,
    })
    const shown = await get()
    expect(call(shown, 'extend').refused).toContain('FOOTPRINT')
    expect(shown).toMatchObject({ ok: true, blockers: [] })
    ledger.footprint = (asIs) => asIs
    // With the new code there it is the real call, and counts.
    ledger.setCode(NEW_WASM, 50_000)
    const real = await blocks('the next step is extend: CEILING', {
      ...steps({ extend: '5' }),
    })
    expect(call(real, 'extend').estimate).toBeUndefined()
    // No Wasm file is needed once the code is there.
    expect((await get({ wasm: undefined })).ok).toBe(true)
  })

  it('names the steps that need a quiet statement, and goes on', async () => {
    const found = await get()
    expect(found.notes.join()).toContain(
      'need a quiet statement, which this report does not check: upgrade, grant, rollback-code, revoke'
    )
    await sendAll(['upload', 'extend'])
    expect(await get()).toMatchObject({ next: 'upgrade', ok: true })
    await sendAll(['upgrade', 'account', 'grant', 'extend-role'])
    expect(await get()).toMatchObject({ next: null, ok: true })
  })

  it.each(['deployer', 'admin', 'upgrader'] as const)(
    'is not ok when the key of the %s cannot sign alone',
    async (role) => {
      const own = (thresholds: number[]) =>
        ledger.setAccount(
          EXPECT[role],
          BigInt(70_000_000_000),
          BigInt(7),
          [],
          undefined,
          thresholds
        )
      for (const bad of [
        [0, 0, 0, 0],
        [1, 0, 2, 0],
        [1, 2, 0, 0],
      ]) {
        own(bad)
        await blocks(`SIGNER: the key of the ${role} cannot sign alone`)
      }
      if (role === 'deployer')
        await expect(dry('upload')).rejects.toEqual(refuses('SIGNER'))
      for (const good of [
        [1, 0, 0, 2],
        [2, 1, 2, 3],
      ]) {
        own(good)
        expect((await get()).ok).toBe(true)
      }
    }
  )

  it.each([100, -1])(
    'is not ok in any phase while a role administers attester, with %i ledgers left',
    async (remaining) => {
      expect((await get()).attesterAdmin).toBe(null)
      const key = roleKeys.admin(NFT, 'attester')
      ledger.set(key, args.symbol('lead'), remaining)
      const what = 'ROLE_ADMIN_SET: the role lead administers attester'
      expect((await blocks(what)).attesterAdmin).toBe('lead')
      ledger.setCode(NEW_WASM, EXTENDED + 1)
      ledger.setInstance(EXPECT.newWasmSha256)
      await blocks(what)
    }
  )

  it('is not ok when the minter account is there and not as planned, in every phase', async () => {
    const funding = BigInt(EXPECT.minterFunding)
    ledger.setAccount(EXPECT.minter, funding - BigInt(1))
    const found = await blocks('the minter account: MINTER_CONFLICT')
    expect(found.steps.account?.state).toBe('waits')
    ledger.setAccount(EXPECT.minter, funding, BigInt(1), [EXPECT.admin])
    await blocks('other keys can sign')
    ledger.setAccount(EXPECT.minter, BigInt(9_999_999))
    await blocks('the minter account is below the least balance', {
      expect: fileOf({ minterFunding: '9999999' }),
    })
    ledger.setAccount(EXPECT.minter, funding)
    expect((await get()).ok).toBe(true)
  })

  it('leaves the minter alone once its role is proven, until the role is taken back', async () => {
    const paid = () => ledger.setAccount(EXPECT.minter, BigInt(99_000_000))
    const minter = async () =>
      (await get()).blockers.filter((line) =>
        line.startsWith('the minter account')
      )
    await sendAll(before('extend-role'))
    // The extension falls short: its proof fails.
    ledger.onRequest = () => {
      if (ledger.sent.length === 6) ledger.setRemaining(minterRole, EXTENDED)
    }
    await expect(send('extend-role')).rejects.toEqual(refuses('PROOF'))
    ledger.onRequest = () => {}
    paid()
    expect(await minter()).toHaveLength(1)
    ledger.setRemaining(minterRole, EXTEND_TO)
    expect((await send('extend-role')).status).toBe('done')
    expect(await minter()).toEqual([])
    await send('rollback-code')
    expect(await minter()).toEqual([])
    // A revoke that failed has taken nothing back.
    ledger.next = 'fail'
    await expect(send('revoke')).rejects.toEqual(refuses('TX_FAILED'))
    expect(await minter()).toEqual([])
    await send('revoke')
    expect(await minter()).toHaveLength(1)
  })

  it('says from which ledgers its reads are, and when the last one closed', async () => {
    const start = ledger.sequence
    ledger.onRequest = (method) => {
      if (method === 'simulateTransaction') ledger.sequence++
    }
    expect(await get()).toMatchObject({
      readAt: { lowest: start, highest: start + 9 },
      ledgerClosedAt: '2030-01-01T00:00:00.000Z',
    })
    ledger.onRequest = (method) => {
      if (method === 'getLatestLedger') ledger.sequence += 50
    }
    const { readAt } = await get()
    expect(readAt.highest - readAt.lowest).toBe(50)
    // The time of the ledger, and not of the clock here.
    const deps = { ...ledger.deps, now: () => ledger.now + 5_000 }
    expect((await get({ deps })).ledgerClosedAt).toBe(
      '2030-01-01T00:00:00.000Z'
    )
  })

  it('shows how long the entries of the first collectible live', async () => {
    const lives = async () =>
      (await get()).lifetimes.flatMap(({ entry, remaining }) =>
        /^(Owner|TokenArticle|MintedArticle) /.test(entry)
          ? [[entry, remaining]]
          : []
      )
    expect(await lives()).toEqual([
      ['Owner 0', 300_000],
      ['TokenArticle 0', 200_000],
      [`MintedArticle ${'ab'.repeat(32)}`, 100_000],
    ])
    for (const key of [...ledger.entries.keys()])
      if (/Owner|TokenArticle|MintedArticle/.test(atob(key)))
        ledger.entries.delete(key)
    const none = fileOf({ state: { ...EXPECT.state, tokenCount: 0 } })
    ledger.setInstance(EXPECT.oldWasmSha256, { TokenIdCounter: args.u32(0) })
    const { lifetimes } = await get({ expect: none })
    expect(lifetimes.some(({ entry }) => entry.endsWith(' 0'))).toBe(false)
  })

  it('shows how long every entry lives', async () => {
    ledger.setRemaining(instanceKey(NFT), 12)
    ledger.setRemaining(oldCode, 17_280)
    const found = await get()
    const of = (entry: string) =>
      found.lifetimes.find((line) => line.entry === entry)
    expect(of('instance')!.remaining).toBe(12)
    expect(of('old code')).toEqual({
      entry: 'old code',
      liveUntil: ledger.sequence + 17_280,
      remaining: 17_280,
      archives: '2030-01-02T00:00:00.000Z',
      restoredBy: [],
    })
    expect(of('new code')).toEqual({
      entry: 'new code',
      liveUntil: null,
      remaining: null,
      archives: 'no entry',
      restoredBy: ['upload'],
    })
    expect(of(`HasRole ${EXPECT.upgrader} upgrader`)).toMatchObject({
      liveUntil: ledger.sequence - 1,
      archives: 'archived',
      restoredBy: ['upgrade', 'rollback-code'],
    })
    expect(of(`HasRole ${EXPECT.minter} attester`)).toMatchObject({
      archives: 'no entry',
      restoredBy: ['grant', 'revoke'],
    })
    // No step touches the entries of the pauser.
    const pauser = found.lifetimes.filter(({ entry }) =>
      entry.includes('pauser')
    )
    expect(pauser.map(({ entry }) => entry.split(' ')[0]).sort()).toEqual([
      'HasRole',
      'RoleAccounts',
      'RoleAccountsCount',
    ])
    for (const line of pauser)
      expect(line).toMatchObject({
        liveUntil: ledger.sequence - 1,
        restoredBy: [],
      })
  })

  it('is not ok when the chain is not as the file says', async () => {
    ledger.setInstance('cd'.repeat(32))
    expect(await blocks('an unknown code')).toMatchObject({ code: 'unknown' })
    ledger.setInstance(EXPECT.oldWasmSha256, { Threshold: args.u32(1) })
    const found = await blocks('not as expected: threshold')
    expect(found.differences).toEqual(['threshold'])
    ledger.setInstance(EXPECT.oldWasmSha256, {
      TokenIdCounter: args.symbol('x'),
    })
    const none = fileOf({ state: { ...EXPECT.state, tokenCount: 0 } })
    await blocks('not as expected: token count', { expect: none })
    // On a line of its own, and not only as the reason of a step.
    expect(found.blockers).toContain('not as expected: threshold')
  })

  it('stops at a failed read', async () => {
    for (const method of ['getLedgerEntries', 'getLatestLedger']) {
      ledger = new FakeLedger()
      ledger.down.add(method)
      await expect(get()).rejects.toBeInstanceOf(ReadFailed)
    }
  })
})

describe('the command line', () => {
  const printed: string[] = []
  const files = () => ({
    '--expect': join(dir, 'expect.json'),
    '--wasm': join(dir, 'new.wasm'),
    '--quiet': join(dir, 'quiet.json'),
  })
  const command = (...argv: string[]) => {
    const paths = files()
    writeFileSync(paths['--expect'], JSON.stringify(fileOf()))
    writeFileSync(paths['--wasm'], NEW_WASM)
    writeFileSync(paths['--quiet'], JSON.stringify(quietAt(ledger.now)))
    printed.length = 0
    const given = [
      ['--expect', paths['--expect']],
      ['--wasm', paths['--wasm']],
    ].filter(([name]) => !argv.includes(name!))
    return main([...given.flat(), ...argv], ENV, ledger.deps, (text) =>
      printed.push(text)
    )
  }
  const refused = async (what: string, ...argv: string[]) => {
    expect(await command(...argv)).toBe(1)
    expect(printed[0]).toContain(what)
  }
  const made = (count: number, most = 30) =>
    `requests to the server: ${count} of at most ${most}`

  it('prints the report, or the dry run of one step', async () => {
    expect(await command()).toBe(0)
    expect(JSON.parse(printed[0]!)).toMatchObject({ ok: true })
    expect(await command('--step', 'upload')).toBe(0)
    expect(JSON.parse(printed[0]!).plan.confirm).toBe(
      (await dry('upload')).plan!.confirm
    )
    expect(ledger.sent).toHaveLength(0)
  })

  it('exits with 3 when anything stands in the way', async () => {
    expect(
      await main(['--expect', files()['--expect']], ENV, ledger.deps, () => {})
    ).toBe(1)
    await command()
    expect(
      await main(['--expect', files()['--expect']], ENV, ledger.deps, () => {})
    ).toBe(3)
    ledger.setInstance('cd'.repeat(32))
    expect(await command()).toBe(3)
  })

  it('has no way to send', async () => {
    await refused('never sends', '--step', 'upload', '--submit', 'x')
    await refused('never sends', '--submit')
    expect(ledger.requests).toEqual([])
    expect(printed.at(-1)).toBe(made(0))
  })

  it('refuses an unknown option or step, and an unreadable file', async () => {
    await refused('Unknown option', '--confirm', 'x')
    // The expectation file names the log, and nothing else does.
    await refused('Unknown option', '--log', logPath)
    await refused('Unknown step', '--step', 'x')
    await refused('with a value', '--step')
    for (const most of ['0', '-1', '1.5', 'x', '10000'])
      await refused('a number from 1 to 9999', '--max-requests', most)
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    const none = join(dir, 'none')
    await refused(
      'the quiet statement cannot be read',
      ...['--step', 'upgrade', '--quiet', none]
    )
  })

  it('counts every request, and prints the count last', async () => {
    await command()
    expect(printed.at(-1)).toBe(made(14))
    expect(ledger.requests).toHaveLength(14)
    expect(await command('--max-requests', '14')).toBe(0)
    expect(printed.at(-1)).toBe(made(14, 14))
    ledger.requests.length = 0
    await refused('REQUEST_LIMIT: ', '--max-requests', '13')
    expect(printed.at(-1)).toBe(made(13, 13))
    expect(ledger.requests).toHaveLength(13)
    await refused('REQUEST_LIMIT: ', '--step', 'upload', '--max-requests', '1')
    expect(printed.at(-1)).toBe(made(1, 1))
  })

  it('stops at 30 when no number is given, and counts each try', async () => {
    ledger = new FakeLedger()
    await send('upload')
    // The server is often behind the log: a read is tried three times.
    const { fetcher } = ledger.deps
    ledger.requests.length = 0
    ledger.deps = {
      ...ledger.deps,
      fetcher: async (url, init) => {
        const body = await (await fetcher(url, init)).json()
        if (ledger.requests.length % 3 !== 0) body.result.latestLedger = 5
        return Response.json(body)
      },
    }
    await refused('REQUEST_LIMIT: the run needs more than the 30 requests')
    expect(ledger.requests).toHaveLength(30)
    expect(printed.at(-1)).toBe(made(30))
  })

  it.each(['--expect', '--quiet', '--wasm'] as const)(
    'refuses a symbolic link in the path of %s',
    async (option) => {
      ledger.setCode(NEW_WASM, EXTENDED + 1)
      const argv = ['--step', 'upgrade']
      const all = () => ({ ...files() })
      const run_ = (paths: Record<string, string>) =>
        command(...argv, ...Object.entries(paths).flat())
      expect(await run_(all())).toBe(0)
      const link = join(dir, 'link')
      symlinkSync(files()[option], link)
      expect(await run_({ ...all(), [option]: link })).toBe(1)
      expect(printed[0]).toContain('is a symbolic link')
      // The folder is a link, and the file in it is none.
      const folder = join(realpathSync(tmpdir()), `${Date.now()}-link`)
      symlinkSync(dir, folder)
      try {
        const path = join(folder, files()[option].split('/').at(-1)!)
        expect(await run_({ ...all(), [option]: path })).toBe(1)
        expect(printed[0]).toContain('a part of its path is a symbolic link')
      } finally {
        rmSync(folder)
      }
    }
  )
})

describe('paused code-only upgrade', () => {
  const pause = (hash = EXPECT.oldWasmSha256) =>
    ledger.setInstance(hash, { Paused: xdr.ScVal.scvBool(true) })
  beforeEach(() => pause())
  function file(): CodeOnlyExpectation {
    const {
      minter: _m,
      minterFunding: _funding,
      otherKeys: _keys,
      ...base
    } = fileOf()
    const { upload, extend, upgrade, 'rollback-code': back } = base.fees.steps
    return {
      ...base,
      version: 2,
      mode: 'code-only',
      state: { ...base.state, paused: true },
      fees: {
        ...base.fees,
        steps: { upload, extend, upgrade, 'rollback-code': back },
      },
    }
  }
  function outsideSend(role: 'deployer' | 'admin' | 'upgrader') {
    const address = EXPECT[role]
    const data = ledger.entries.get(accountKey(address))?.data
    if (data?.type !== 'account') throw new Error('missing test account')
    ledger.setAccount(
      address,
      data.account.balance,
      data.account.seqNum + BigInt(1)
    )
  }
  it.each(['admin', 'deployer'] as const)(
    'an outside %s send blocks forward steps but not the paused rollback',
    async (role) => {
      const config = { expect: file() }
      await sendAll(['upload', 'extend', 'upgrade'], config)
      outsideSend(role)
      if (role === 'admin') ledger.setRole('attester', KEYS.other.publicKey())
      await expect(dry('upgrade', config)).rejects.toEqual(
        refuses('UNKNOWN_SEND')
      )
      const read = await report(options('rollback-code', config))
      expect(read.blockers).toContainEqual(
        expect.stringContaining(`the ${role} has the sequence number`)
      )
      if (role === 'admin')
        expect(read.blockers).toContain(
          'code-only: OTHER_ATTESTER: an account holds attester'
        )
      expect((await send('rollback-code', config)).status).toBe('sent')
      expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
      expect((await dry('rollback-code', config)).status).toBe('done')
      expect(ledger.sent).toHaveLength(4)
    }
  )
  it('requires a new file and log after an outside upgrader send and keeps the charges', async () => {
    const config = { expect: file() }
    await sendAll(['upload', 'extend', 'upgrade'], config)
    const original = logPath
    const before = readFileSync(original)
    const forward = String(spent(['upload', 'extend', 'upgrade']))
    outsideSend('upgrader')
    await expect(dry('rollback-code', config)).rejects.toEqual(
      refuses('UNKNOWN_SEND')
    )
    // The fixture accounts for the extra send. Carry both prior totals forward.
    newRun({ chargedBefore: { forward, back: '1500' } })
    const recovery = { expect: file() }
    const done = await send('rollback-code', recovery)
    expect(done.status).toBe('sent')
    expect(readFileSync(original)).toEqual(before)
    const read = await report(options('rollback-code', recovery))
    expect(read.budgets.forward.charged).toEqual(forward)
    expect(read.budgets.back.charged).toEqual(
      String(BigInt(1500) + BigInt(done.feeCharged!))
    )
    expect(ledger.sent).toHaveLength(4)
  })
  it.each([
    ['upgrade', 'OTHER_ATTESTER'],
    ['rollback-code', 'UNKNOWN_SEND'],
  ] as const)(
    'drops the %s signature when approval changes the role or signer sequence',
    async (step, code) => {
      const config = { expect: file() }
      await sendAll(['upload', 'extend'], config)
      if (step === 'rollback-code') await send('upgrade', config)
      const count = ledger.sent.length
      await expect(
        send(step, {
          ...config,
          signers: async () => ({
            ...signerFor(KEYS.upgrader),
            sign: async (hash) => {
              if (step === 'upgrade')
                ledger.setRole('attester', KEYS.other.publicKey())
              else outsideSend('upgrader')
              return KEYS.upgrader.sign(hash)
            },
          }),
        })
      ).rejects.toEqual(refuses(code))
      expect(events().at(-1)).toBe('unsent')
      expect(ledger.sent).toHaveLength(count)
    }
  )
  // A bad forward result must still permit recovery. Exercise the checks
  // before and after the signature by submitting on the fake ledger.
  const forwardOnly = [
    {
      problem: 'schema drift',
      code: 'STATE_DIFFERS',
      change: () =>
        ledger.setInstance(EXPECT.newWasmSha256, {
          Paused: xdr.ScVal.scvBool(true),
          SchemaVersion: args.u32(2),
        }),
    },
    {
      problem: 'an attester granted after the upgrade',
      code: 'OTHER_ATTESTER',
      change: () => ledger.setRole('attester', KEYS.other.publicKey()),
    },
    {
      problem: 'a second upgrader',
      code: 'STATE_DIFFERS',
      change: () => {
        ledger.set(roleKeys.count(NFT, 'upgrader'), args.u32(2), 100)
        ledger.members.set(1, args.address(KEYS.other.publicKey()))
      },
    },
    {
      problem: 'an attester role admin',
      code: 'ROLE_ADMIN_SET',
      change: () =>
        ledger.set(roleKeys.admin(NFT, 'attester'), args.symbol('lead'), 100),
    },
  ]
  it.each(forwardOnly)(
    'stops forward steps but rolls back after $problem',
    async ({ change, code }) => {
      const config = { expect: file() }
      await sendAll(['upload', 'extend', 'upgrade'], config)
      change()
      await expect(dry('upgrade', config)).rejects.toEqual(refuses(code))
      const result = await send('rollback-code', config)
      expect(result.status).toBe('sent')
      expect(result.proof.join(' ')).toContain('stored values are byte-equal')
      expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
      expect((await dry('rollback-code', config)).status).toBe('done')
      expect(ledger.sent).toHaveLength(4)
    }
  )
  it('still requires the paused pinned candidate, live rollback code and the named upgrader', async () => {
    const config = { expect: file() }
    const rollback = () => dry('rollback-code', config)
    await sendAll(['upload', 'extend', 'upgrade'], config)
    pause('0'.repeat(64))
    await expect(rollback()).rejects.toEqual(refuses('UNKNOWN_CODE'))
    ledger.setInstance(EXPECT.newWasmSha256)
    await expect(rollback()).rejects.toEqual(refuses('STATE_DIFFERS'))
    pause(EXPECT.newWasmSha256)
    ledger.setRemaining(oldCode, ROLLBACK_MIN - 1)
    await expect(rollback()).rejects.toEqual(refuses('CODE_SHORT'))
    ledger.setRemaining(oldCode, ROLLBACK_MIN)
    ledger.entries.delete(roleKeys.has(NFT, EXPECT.upgrader, 'upgrader'))
    await expect(rollback()).rejects.toThrow('not as expected: upgrader')
    expect(ledger.sent).toHaveLength(3)
  })
  it('rechecks the pause after the rollback signature', async () => {
    const config = { expect: file() }
    await sendAll(['upload', 'extend', 'upgrade'], config)
    await expect(
      send('rollback-code', {
        ...config,
        signers: async () => ({
          ...signerFor(KEYS.upgrader),
          sign: async (hash) => {
            ledger.setInstance(EXPECT.newWasmSha256)
            return KEYS.upgrader.sign(hash)
          },
        }),
      })
    ).rejects.toEqual(refuses('STATE_DIFFERS'))
    expect(events().at(-1)).toBe('unsent')
    expect(ledger.sent).toHaveLength(3)
  })
  it('recovers from a failed upgrade proof but drops a stale rollback signature', async () => {
    const config = { expect: file() }
    const schema = (version: number) =>
      ledger.setInstance(EXPECT.newWasmSha256, {
        Paused: xdr.ScVal.scvBool(true),
        SchemaVersion: args.u32(version),
      })
    await sendAll(['upload', 'extend'], config)
    ledger.onRequest = (method) => {
      if (method === 'getTransaction' && ledger.sent.length === 3) schema(2)
    }
    await expect(send('upgrade', config)).rejects.toThrow(
      'PROOF: the stored state differs'
    )
    ledger.onRequest = () => {}
    await expect(
      send('rollback-code', {
        ...config,
        signers: async () => ({
          ...signerFor(KEYS.upgrader),
          sign: async (hash) => {
            schema(3)
            return KEYS.upgrader.sign(hash)
          },
        }),
      })
    ).rejects.toEqual(refuses('STATE_DIFFERS'))
    expect(events().at(-1)).toBe('unsent')
    expect(ledger.sent).toHaveLength(3)
    expect((await send('rollback-code', config)).status).toBe('sent')
    expect(ledger.wasmHash).toBe(EXPECT.oldWasmSha256)
    expect(ledger.sent).toHaveLength(4)
  })
  it('refuses a changed counter even on a later proof of an unproven upgrade', async () => {
    const config = { expect: file() }
    await sendAll(['upload', 'extend'], config)
    ledger.onRequest = (method) => {
      if (method === 'getTransaction' && ledger.sent.length === 3)
        ledger.setInstance(EXPECT.newWasmSha256, {
          Paused: xdr.ScVal.scvBool(true),
          TokenIdCounter: args.u32(2),
        })
    }
    await expect(send('upgrade', config)).rejects.toThrow(
      'PROOF: the stored state differs'
    )
    ledger.onRequest = () => {}
    await expect(dry('upgrade', config)).rejects.toThrow(
      'PROOF: the stored state differs'
    )
    expect(ledger.sent).toHaveLength(3)
  })
  it('rejects a well-formed proof for an excluded step in a matching log', async () => {
    const config = { expect: file() }
    await send('upload', config)
    const proof = logLines().at(-1)!
    expect(proof.event).toBe('proof')
    fs.appendFileSync(
      logPath,
      JSON.stringify({ ...proof, step: 'grant' }) + '\n'
    )
    await expect(dry('extend', config)).rejects.toThrow(
      'a step is outside the expectation file'
    )
    expect(ledger.sent).toHaveLength(1)
  })
  it('drops the upload if the code becomes live while the signer is open', async () => {
    const sign = vi.fn(async (hash: Buffer) => KEYS.deployer.sign(hash))
    await expect(
      send('upload', {
        expect: file(),
        signers: async () => {
          ledger.setCode(NEW_WASM, EXTENDED + 1)
          return { ...signerFor(KEYS.deployer), sign }
        },
      })
    ).rejects.toEqual(refuses('STATE_DIFFERS'))
    expect(sign).not.toHaveBeenCalled()
    expect(ledger.sent).toHaveLength(0)
  })
  it('checks the signer sequence after a signature even when code and storage match', async () => {
    await expect(
      send('upload', {
        expect: file(),
        signers: async () => ({
          ...signerFor(KEYS.deployer),
          sign: async (hash) => {
            ledger.setAccount(EXPECT.deployer, BigInt(70000000000), BigInt(8))
            return KEYS.deployer.sign(hash)
          },
        }),
      })
    ).rejects.toEqual(refuses('UNKNOWN_SEND'))
    expect(events().at(-1)).toBe('unsent')
    expect(ledger.sent).toHaveLength(0)
  })

  it('reports, simulates, signs, proves and rolls back without any minter read', async () => {
    const entries = vi.spyOn(Chain.prototype, 'entries')
    const signer = vi.fn(signers!)
    const value = file()
    const forbidden = vi.fn(() => {
      throw new Error('unexpected minter lookup')
    })
    // Fail even on a property read that never makes an RPC request.
    for (const name of ['minter', 'minterFunding', 'otherKeys'])
      Object.defineProperty(value, name, { get: forbidden, enumerable: false })
    const change = { expect: value, signers: signer }
    const get = () => report(options('upload', change))
    const first = await get()
    expect(first.blockers).toEqual([])
    expect(first.next).toBe('upload')
    expect(Object.keys(first.steps)).toEqual(CODE_STEPS)
    expect(first.simulated.map((row) => row.step)).toEqual(CODE_STEPS)
    expect(first.balances.find((row) => row.role === 'admin')?.needed).toBe('0')
    expect(signer).not.toHaveBeenCalled()
    await sendAll(['upload', 'extend', 'upgrade'], change)
    expect(await get()).toMatchObject({
      ok: true,
      code: 'new',
      next: null,
      paused: true,
    })
    expect((await send('rollback-code', change)).status).toBe('sent')
    expect(await get()).toMatchObject({ ok: true, code: 'old', paused: true })
    expect(sending().map((line) => line.step)).toEqual(CODE_STEPS)
    expect(signer.mock.calls.map(([role]) => role)).toEqual([
      'deployer',
      'deployer',
      'upgrader',
      'upgrader',
    ])
    expect(forbidden).not.toHaveBeenCalled()
    const reads = entries.mock.calls.flatMap(([keys]) => keys)
    expect(reads).not.toContain(accountKey(EXPECT.minter))
    expect(reads).not.toContain(minterRole)
  })
  it.each(['account', 'grant', 'extend-role', 'revoke'] as const)(
    'excludes %s before any request or signature',
    async (step) => {
      const signer = vi.fn(signers!)
      for (const submit of [false, true])
        await expect(
          dry(step, { expect: file(), signers: signer, submit })
        ).rejects.toMatchObject(refuses('BAD_FILE'))
      expect(ledger.requests).toEqual([])
      expect(signer).not.toHaveBeenCalled()
    }
  )
  it('rejects mixed formats, a missing budget, and any opt-out of the pause', () => {
    const f = file()
    for (const wrong of [
      { ...f, mode: 'full' },
      { ...f, version: 1 },
      { ...f, minter: EXPECT.minter },
      { ...f, minterFunding: '1' },
      { ...f, otherKeys: [] },
      { ...f, state: EXPECT.state },
      { ...f, fees: EXPECT.fees },
      {
        ...f,
        fees: { ...f.fees, steps: { ...f.fees.steps, upgrade: undefined } },
      },
    ])
      expect(() => parseExpectation(wrong)).toThrow('BAD_FILE')
  })
  it.each(CODE_STEPS)('requires the actual pause even for %s', async (step) => {
    ledger.setInstance(
      step === 'rollback-code' ? EXPECT.newWasmSha256 : EXPECT.oldWasmSha256
    )
    await expect(dry(step, { expect: file() })).rejects.toMatchObject(
      refuses('STATE_DIFFERS')
    )
  })
  it('keeps the network, code pins, uploaded bytes and instance bindings', async () => {
    const f = file()
    for (const name of ['newWasmSha256', 'oldWasmSha256'] as const)
      await expect(
        dry('upload', { expect: { ...f, [name]: '0'.repeat(64) } })
      ).rejects.toMatchObject(refuses('WRONG_WASM'))
    await expect(
      dry('upload', { expect: f, wasm: new Uint8Array(NEW_WASM.length) })
    ).rejects.toMatchObject(refuses('WRONG_WASM'))
    await expect(
      dry('upload', { expect: { ...f, network: 'LOCAL' } })
    ).rejects.toMatchObject(refuses('NETWORK_MISMATCH'))
    expect(ledger.requests).toEqual([])
    await expect(
      dry('upload', { expect: { ...f, nftContractId: f.coreContractId } })
    ).rejects.toMatchObject(refuses('CONTRACT_MISSING'))
    await expect(
      dry('upload', { expect: { ...f, coreContractId: f.nftContractId } })
    ).rejects.toMatchObject(refuses('STATE_DIFFERS'))
    pause('0'.repeat(64))
    await expect(dry('upload', { expect: f })).rejects.toMatchObject(
      refuses('UNKNOWN_CODE')
    )
    ledger.passphrase = 'another'
    await expect(dry('upload', { expect: f })).rejects.toBeInstanceOf(
      NetworkGuardError
    )
  })
  it('requires rollback lifetime, a stable count, and no active attester', async () => {
    ledger.setRemaining(oldCode, ROLLBACK_MIN - 1)
    await expect(dry('upload', { expect: file() })).rejects.toMatchObject(
      refuses('CODE_SHORT')
    )
    ledger.setRemaining(oldCode, ROLLBACK_MIN + 100)
    const f = file()
    await expect(
      dry('upload', { expect: { ...f, state: { ...f.state, tokenCount: 0 } } })
    ).rejects.toMatchObject(refuses('STATE_DIFFERS'))
    ledger.setRole('attester', EXPECT.minter, 1000)
    await expect(dry('upload', { expect: f })).rejects.toMatchObject(
      refuses('OTHER_ATTESTER')
    )
  })
  it.each(CODE_STEPS)(
    'simulates %s before signing and enforces its own ceiling',
    async (step) => {
      const f = file()
      f.fees.steps[step] = '1'
      await sendAll(CODE_STEPS.slice(0, CODE_STEPS.indexOf(step)), {
        expect: f,
      })
      const signer = vi.fn(signers!)
      ledger.failing = step === 'rollback-code' ? 'upgrade' : step
      await expect(
        dry(step, { expect: f, submit: true, signers: signer })
      ).rejects.toMatchObject(refuses('SIMULATION'))
      ledger.failing = undefined
      await expect(
        dry(step, { expect: f, submit: true, signers: signer })
      ).rejects.toMatchObject(refuses('CEILING'))
      expect(signer).not.toHaveBeenCalled()
      expect(ledger.sent).toHaveLength(CODE_STEPS.indexOf(step))
    }
  )
  it('binds even extra instance storage to the dry run', async () => {
    const f = file()
    const { plan } = await dry('upload', { expect: f })
    ledger.setInstance(f.oldWasmSha256, {
      Paused: xdr.ScVal.scvBool(true),
      Extra: args.u32(1),
    })
    const signer = vi.fn(signers!)
    await expect(
      dry('upload', {
        expect: f,
        submit: true,
        confirm: plan!.confirm,
        signers: signer,
      })
    ).rejects.toMatchObject(refuses('CONFIRM'))
    expect(signer).not.toHaveBeenCalled()
    expect(ledger.sent).toHaveLength(0)
  })
  it('reads the code-only file through the dry-run CLI and excludes account setup', async () => {
    const path = join(dir, 'code-only.json')
    const wasm = join(dir, 'new.wasm')
    writeFileSync(path, JSON.stringify(file()))
    writeFileSync(wasm, NEW_WASM)
    const printed: string[] = []
    const cli = (...args: string[]) =>
      main(
        ['--expect', path, '--wasm', wasm, ...args],
        ENV,
        ledger.deps,
        (line) => printed.push(line)
      )
    expect(await cli()).toBe(0)
    expect(Object.keys(JSON.parse(printed[0]!).steps)).toEqual(CODE_STEPS)
    expect(await cli('--step', 'upload')).toBe(0)
    expect(await cli('--step', 'grant')).toBe(1)
    expect(printed.join(' ')).toContain('outside the expectation file')
    expect(ledger.sent).toHaveLength(0)
  })
  it('requires a confirmed simulation, quiet backend and unchanged state through signing', async () => {
    const change = { expect: file() }
    await sendAll(['upload', 'extend'], change)
    await expect(
      dry('upgrade', { ...change, submit: true, signers })
    ).rejects.toMatchObject(refuses('CONFIRM'))
    await expect(
      send('upgrade', {
        ...change,
        quiet: () => ({ ...quietAt(ledger.now), openEnvelopes: 1 }),
      })
    ).rejects.toMatchObject(refuses('QUIET'))
    const sign = vi.fn(async (hash: Buffer) => KEYS.upgrader.sign(hash))
    await expect(
      send('upgrade', {
        ...change,
        signers: async () => {
          ledger.setInstance(EXPECT.oldWasmSha256)
          return { ...signerFor(KEYS.upgrader), sign }
        },
      })
    ).rejects.toMatchObject(refuses('STATE_DIFFERS'))
    expect(sign).not.toHaveBeenCalled()
    pause()
    await expect(
      send('upgrade', {
        ...change,
        signers: async () => ({
          ...signerFor(KEYS.upgrader),
          sign: async (hash) => {
            pause(EXPECT.newWasmSha256)
            return KEYS.upgrader.sign(hash)
          },
        }),
      })
    ).rejects.toMatchObject(refuses('STATE_DIFFERS'))
    expect(events().at(-1)).toBe('unsent')
    expect(ledger.sent).toHaveLength(2)
  })
})
