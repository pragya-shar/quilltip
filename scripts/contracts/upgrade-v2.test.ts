/**
 * The in-place upgrade tool of the collectible contract, on a ledger in
 * memory. `upgrade-v2/rehearsal/rehearsal.test.ts` runs the same steps on a
 * local network.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { Keypair } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { NetworkGuardError } from '../lib/network-guard'
import { main } from './upgrade-v2-testnet'
import {
  Chain,
  accountKey,
  codeKey,
  instanceKey,
  roleKeys,
} from './upgrade-v2/chain'
import { resolveDeployNetwork } from './deploy-v2/network'
import { ReadFailed } from './upgrade-v2/errors'
import {
  CODE_PINS,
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
} from './upgrade-v2/fake-ledger'
import type { LogLine, Sending } from './upgrade-v2/log'
import {
  report,
  runStep,
  type RunOptions,
  type StepSigner,
} from './upgrade-v2/run'
import { EXTENDED, ROLLBACK_MIN, checkInterface } from './upgrade-v2/steps'
import { args } from './upgrade-v2/chain'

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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nft-upgrade-'))
  logPath = join(dir, 'steps.jsonl')
  ledger = new FakeLedger()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const signers: RunOptions['signers'] = async (role) => signerFor(KEYS[role])
const options = (
  step: StepName,
  change: Partial<RunOptions> = {}
): RunOptions => ({
  env: ENV,
  expect: EXPECT,
  step,
  logPath,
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
async function sendAll(steps: StepName[]) {
  for (const step of steps) expect((await send(step)).status, step).toBe('sent')
}
const refuses = (code: string) =>
  expect.objectContaining({ name: 'Refusal', code }) as Error
const logLines = () =>
  readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as LogLine)
const events = () => logLines().map((line) => line.event)
const sending = () =>
  logLines().filter((line): line is Sending => line.event === 'sending')
const withFees = (fees: Partial<Expectation['fees']>): Expectation => ({
  ...EXPECT,
  fees: { ...EXPECT.fees, ...fees },
})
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
      dry('upload', { expect: { ...EXPECT, network: 'LOCAL' } })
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
      dry('upload', { logPath: join(__dirname, 'steps.jsonl') })
    ).rejects.toEqual(refuses('LOG'))
  })

  it('belongs to one contract and one pair of codes', async () => {
    await send('upload')
    const oldWasmSha256 = 'ab'.repeat(32)
    const pins = { ...ledger.deps.pins!, oldWasmSha256 }
    await expect(
      dry('extend', {
        expect: { ...EXPECT, oldWasmSha256 },
        deps: { ...ledger.deps, pins },
      })
    ).rejects.toEqual(refuses('LOG'))
  })

  it('refuses a line that does not parse or has no known shape', async () => {
    for (const text of ['{"event":', '{"event":"sending","at":"x"}\n']) {
      writeFileSync(logPath, text)
      await expect(dry('upload')).rejects.toEqual(refuses('LOG'))
    }
  })

  it('lets one run send at a time, and takes over from a process that is gone', async () => {
    writeFileSync(`${logPath}.lock`, String(process.ppid))
    await expect(
      runStep(options('upload', { submit: true, confirm: 'x', signers }))
    ).rejects.toEqual(refuses('LOG'))
    writeFileSync(`${logPath}.lock`, '999999999')
    expect((await send('upload')).status).toBe('sent')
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
        line.event === 'outcome' ? [line.status, line.feeCharged] : []
      )
    ).toEqual(['absent', '0', 'success', expect.any(String)])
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
  ])('upgrade: the expected %s', async (name, change) => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    ledger.setInstance(EXPECT.oldWasmSha256, change)
    await expect(dry('upgrade')).rejects.toThrow(
      `STATE_DIFFERS: not as expected: ${name}`
    )
  })

  it('upgrade: the expected upgrader', async () => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    ledger.setAccount(KEYS.other.publicKey(), BigInt(70_000_000_000))
    const other = { ...EXPECT, upgrader: KEYS.other.publicKey() }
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
  })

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
    const { bid } = (await dry('upload')).plan!
    const steps = (upload: bigint) =>
      withFees({ steps: { ...EXPECT.fees.steps, upload: String(upload) } })
    await expect(
      dry('upload', { expect: steps(BigInt(bid) - BigInt(1)) })
    ).rejects.toEqual(refuses('CEILING'))
    expect((await dry('upload', { expect: steps(BigInt(bid)) })).status).toBe(
      'planned'
    )
  })

  it('counts what the run was charged before', async () => {
    const { feeCharged } = await send('upload')
    const { bid } = (await dry('extend')).plan!
    const run = BigInt(feeCharged!) + BigInt(bid)
    await expect(
      dry('extend', { expect: withFees({ run: String(run - BigInt(1)) }) })
    ).rejects.toEqual(refuses('CEILING'))
    expect(
      (await dry('extend', { expect: withFees({ run: String(run) }) })).status
    ).toBe('planned')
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
        expect: { ...EXPECT, minterFunding: '1000000001' },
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
    const expectation = { ...EXPECT, deployer: Keypair.random().publicKey() }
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

  it('extend: over 2,000,000 ledgers are left', async () => {
    await send('upload')
    await expect(
      tamper('extend', () => ledger.setRemaining(newCode, EXTENDED))
    ).rejects.toEqual(refuses('PROOF'))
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
    expect(events().at(-1)).toBe('outcome')
    ledger.entries.delete(accountKey(EXPECT.minter))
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
        tamper('extend-role', () => ledger.setRemaining(minterRole, EXTENDED))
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
    expect((await send('revoke')).proof).toEqual(['nothing to revoke'])
    // The proven way back settles the upgrade: forward is open again.
    ledger.token.article = article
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
  ]
  it.each(cases)('%s from %s is a failed read', async (_name, method, edit) => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    await expect(
      dry('upgrade', { deps: overlay(method, edit) })
    ).rejects.toBeInstanceOf(ReadFailed)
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
      ).lookup('a'.repeat(64), { closedAt: 1000, maxTime: 1120 })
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
        'cfda5295519879e3d5271634100574d9db44d3be74bcd1e9f5e01474b6999f3f',
      newWasmBytes: 33_903,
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
    const expectation = { ...EXPECT, ...hashesOf(CODE_PINS) }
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
  })
})

describe('what a confirmation value binds', () => {
  const planned = async (
    step: StepName,
    change: Partial<RunOptions> = {}
  ): Promise<string> => (await dry(step, change)).plan!.confirm

  it('the whole file and the statement', async () => {
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    const later = { ...EXPECT, chainEpoch: 'epoch-2' }
    const values = [
      await planned('upgrade'),
      await planned('upgrade', { quiet: undefined }),
      await planned('upgrade', {
        expect: later,
        quiet: () => quietAt(ledger.now, { chainEpoch: 'epoch-2' }),
      }),
      await planned('upgrade', { expect: withFees({ run: '2999999999' }) }),
    ]
    expect(new Set(values).size).toBe(4)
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

describe('the report', () => {
  const get = (change: object = {}) =>
    report({
      env: ENV,
      expect: EXPECT,
      logPath,
      wasm: NEW_WASM,
      deps: ledger.deps,
      ...change,
    })

  it('shows every step, the two calls with their restores, and sends nothing', async () => {
    const found = await get()
    expect(found).toMatchObject({ ok: true, code: 'old', differences: [] })
    expect(found.steps).toEqual({
      upload: 'due',
      extend: expect.stringContaining('CODE_MISSING'),
      upgrade: expect.stringContaining('CODE_SHORT'),
      account: expect.stringContaining('CODE_NOT_NEW'),
      grant: expect.stringContaining('CODE_NOT_NEW'),
      'extend-role': expect.stringContaining('CODE_NOT_NEW'),
      'rollback-code': 'done',
      revoke: 'done',
    })
    expect(
      found.simulated.map(({ call, restores }) => [call[0], restores])
    ).toEqual([
      ['upload', []],
      ['upgrade', [`HasRole ${EXPECT.upgrader} upgrader`]],
      ['grant_role', []],
    ])
    expect(found.unproven).toEqual([])
    expect(found.sequences).toEqual(
      ['deployer', 'admin', 'upgrader'].map((role) => ({
        role,
        expected: '7',
        chain: '7',
      }))
    )
    expect(ledger.sent).toHaveLength(0)
  })

  it('is not ok when an account sent more than the log holds', async () => {
    const zero = { deployer: '0', admin: '7', upgrader: '7' }
    const found = await get({ expect: { ...EXPECT, startSequences: zero } })
    expect(found.ok).toBe(false)
    expect(found.sequences[0]).toEqual({
      role: 'deployer',
      expected: '0',
      chain: '7',
    })
  })

  it('shows lifetimes and balances without refusing', async () => {
    ledger.setRemaining(instanceKey(NFT), 12)
    ledger.setRemaining(oldCode, 17_280)
    ledger.setAccount(EXPECT.deployer, BigInt(5))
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
    expect(found.balances[0]).toEqual({
      role: 'deployer',
      stroops: '5',
      coversRun: false,
    })
    expect(found.balances[1]!.coversRun).toBe(true)
    expect(found.ok).toBe(true)
  })

  it('is not ok when the chain is not as the file says', async () => {
    ledger.setInstance('cd'.repeat(32))
    expect(await get()).toMatchObject({ ok: false, code: 'unknown' })
    ledger.setInstance(EXPECT.oldWasmSha256, { Threshold: args.u32(1) })
    expect(await get()).toMatchObject({ ok: false, differences: ['threshold'] })
    ledger.setInstance(EXPECT.oldWasmSha256)
    ledger.setAccount(KEYS.other.publicKey(), BigInt(70_000_000_000))
    const other = { ...EXPECT, upgrader: KEYS.other.publicKey() }
    expect(await get({ expect: other })).toMatchObject({
      ok: false,
      differences: ['upgrader'],
    })
  })

  it('stops at a failed read', async () => {
    ledger.down.add('getLedgerEntries')
    await expect(get()).rejects.toBeInstanceOf(ReadFailed)
  })
})

describe('the command line', () => {
  const printed: string[] = []
  const command = (...argv: string[]) => {
    const expectFile = join(dir, 'expect.json')
    const wasmFile = join(dir, 'new.wasm')
    writeFileSync(expectFile, JSON.stringify(EXPECT))
    writeFileSync(wasmFile, NEW_WASM)
    printed.length = 0
    return main(
      ['--expect', expectFile, '--log', logPath, '--wasm', wasmFile, ...argv],
      ENV,
      ledger.deps,
      (text) => printed.push(text)
    )
  }

  it('prints the report, or the dry run of one step', async () => {
    expect(await command()).toBe(0)
    expect(JSON.parse(printed[0]!)).toMatchObject({ ok: true })
    expect(await command('--step', 'upload')).toBe(0)
    expect(JSON.parse(printed[0]!).plan.confirm).toBe(
      (await dry('upload')).plan!.confirm
    )
    expect(ledger.sent).toHaveLength(0)
  })

  it('exits with 3 when the chain differs from the file', async () => {
    ledger.setInstance('cd'.repeat(32))
    expect(await command()).toBe(3)
  })

  it('has no way to send', async () => {
    await expect(command('--step', 'upload', '--submit', 'x')).rejects.toThrow(
      'never sends'
    )
    await expect(command('--submit')).rejects.toThrow('never sends')
    expect(ledger.requests).toEqual([])
  })

  it('refuses an unknown option or step, and an unreadable file', async () => {
    await expect(command('--confirm', 'x')).rejects.toThrow('Unknown option')
    await expect(command('--step', 'x')).rejects.toThrow('Unknown step')
    await expect(command('--step')).rejects.toThrow('with a value')
    ledger.setCode(NEW_WASM, EXTENDED + 1)
    await expect(
      command('--step', 'upgrade', '--quiet', join(dir, 'none'))
    ).rejects.toThrow('not a readable JSON file')
  })
})
