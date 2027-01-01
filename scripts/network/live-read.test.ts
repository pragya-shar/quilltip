import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  EXTRA_PRODUCTION_DEPLOYMENTS_ENV,
  LIVE_BACKEND_APPROVAL_ENV,
  NETWORK_GUARD_OPT_IN_ENV,
  NetworkGuardError,
} from '../../convex/lib/networkGuard'
import {
  MAINNET_PASSPHRASE,
  TESTNET_PASSPHRASE,
} from '../../lib/stellar/network'
import {
  LIVE_READ_FUNCTIONS,
  LIVE_READ_FUNCTION_NAMES,
  LIVE_READ_OTHER_TARGETS,
  envFilesWithLiveAccess,
  evaluateLiveRead,
  parseLiveReadRequest,
  pruneOtherCaches,
  resumeLabel,
  type LiveReadFacts,
} from '../lib/live-read'
import { isReconcileResume, isStellarAccountAddress } from '../lib/live-args'
import { assertScriptTestnetOnly } from '../lib/network-guard'
import { runLiveReadCli } from '../live-read'
import { LIVE_PRIVATE_OUTPUT_ENV } from '../lib/live-private-output'
import {
  formatOperatorRefusal,
  type CapturedCommand,
} from '../lib/live-operator-output'

const LIVE = 'upbeat-mockingbird-579'
const INTEGRATION = 'efficient-tern-39'
const HEAD = '3f2c9a1b7d4e5f60718293a4b5c6d7e8f9012345'
const CHECKOUT = '/work/quilltip'
const DEPLOY_KEY = `dev:${LIVE}|key-material-that-must-not-leak`
const READER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const READER_2 = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey()
const REPO = path.resolve(__dirname, '../..')

const READ_ENV: Record<string, string | undefined> = {
  [NETWORK_GUARD_OPT_IN_ENV]: 'testnet',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  CONVEX_DEPLOY_KEY: DEPLOY_KEY,
  [LIVE_BACKEND_APPROVAL_ENV]: LIVE,
}

const READ_FACTS: LiveReadFacts = {
  now: new Date('2026-12-20T09:00:00Z'),
  head: HEAD,
  dirty: false,
  checkoutRoot: CHECKOUT,
  cwdRoot: CHECKOUT,
  envFileHits: [],
}

function readCodes(
  args: string[] | null,
  env: Record<string, string | undefined> = {},
  facts: Partial<LiveReadFacts> = {}
): string[] {
  try {
    evaluateLiveRead(args, { ...READ_ENV, ...env }, { ...READ_FACTS, ...facts })
    return []
  } catch (error) {
    if (error instanceof NetworkGuardError) return error.codes
    throw error
  }
}

function readMessage(
  args: string[] | null,
  env: Record<string, string | undefined> = {}
): string {
  try {
    evaluateLiveRead(args, { ...READ_ENV, ...env }, READ_FACTS)
    return ''
  } catch (error) {
    if (error instanceof NetworkGuardError) return error.message
    throw error
  }
}

const tabRun = (json: string) => ['chain/tabReconcile:run', json]

/** The Tab contract, and a passkey writer's verified (contract) address. */
const TAB = StrKey.encodeContract(Buffer.alloc(32, 3))
const PASSKEY_WRITER = StrKey.encodeContract(Buffer.alloc(32, 9))

/** A `resume` value as a `continuing` answer of `run` gives it. */
const RESUME = {
  snapshot: {
    tabAccountId: 'k57a0z0d7f2b3c4d5e6f7g8h9j0k1m2n',
    readerAddress: READER,
    tabContractId: TAB,
    digest: '{"a":["ACTIVE","100","0","0",null,0],"v":[]}',
    pairs: [{ keyId: 1, writer: READER_2 }],
    unmarkedKeyIds: [2],
  },
  progress: {
    marksRead: 1,
    granted: [],
    start: { ledger: 100, balance: '100', gift: '0' },
    paid: [{ keyId: 1, writer: READER_2, paid: '25' }],
    pairLedger: 100,
    restarts: 0,
    grantViews: true,
  },
  invocation: 1,
  attempt: 0,
  scope: {},
}
const withResume = (resume: unknown) =>
  tabRun(JSON.stringify({ reader: READER, resume }))

describe('read-only path: a dry run that goes on with its resume value', () => {
  it('allows the resume value of a continuing answer, passed back as it came', () => {
    const decision = evaluateLiveRead(withResume(RESUME), READ_ENV, READ_FACTS)
    expect(JSON.parse(decision.request!.argsJson)).toEqual({
      reader: READER,
      resume: RESUME,
    })
    const first = { ...RESUME, progress: { ...RESUME.progress, start: null } }
    expect(readCodes(withResume(first))).toEqual([])
    const { grantViews: _, ...noViews } = RESUME.progress
    expect(readCodes(withResume({ ...RESUME, progress: noViews }))).toEqual([])
    expect(
      readCodes(
        withResume({ ...RESUME, scope: { keyId: 1, writer: READER_2 } })
      )
    ).toEqual([])
  })

  it('allows a passkey writer, whose verified address is a contract address', () => {
    const passkey = {
      ...RESUME,
      snapshot: {
        ...RESUME.snapshot,
        pairs: [{ keyId: 1, writer: PASSKEY_WRITER }],
      },
      progress: {
        ...RESUME.progress,
        paid: [{ keyId: 1, writer: PASSKEY_WRITER, paid: '25' }],
      },
      scope: { writer: PASSKEY_WRITER },
    }
    expect(readCodes(withResume(passkey))).toEqual([])
  })

  it('allows a digest as long as 10,000 vouchers make it, and amounts of 39 digits', () => {
    const row = `["${'k'.repeat(32)}","ACTIVE","${'9'.repeat(39)}","${'9'.repeat(39)}","${'9'.repeat(39)}"]`
    const digest = `{"a":["ACTIVE","1","0","0",null,0],"v":[${Array(10_000).fill(row).join(',')}]}`
    expect(
      isReconcileResume({ ...RESUME, snapshot: { ...RESUME.snapshot, digest } })
    ).toBeNull()
    expect(
      isReconcileResume({
        ...RESUME,
        snapshot: {
          ...RESUME.snapshot,
          digest: 'x'.repeat(10_000 * 200 + 1_001),
        },
      })
    ).not.toBeNull()
    const big = '9'.repeat(39)
    expect(
      isReconcileResume({
        ...RESUME,
        progress: {
          ...RESUME.progress,
          start: { ledger: 1, balance: big, gift: big },
          paid: [{ keyId: 1, writer: READER_2, paid: big }],
        },
      })
    ).toBeNull()
  })

  it('names a resume in the warning and the run log by its size and hash, and sends it whole', () => {
    const decision = evaluateLiveRead(withResume(RESUME), READ_ENV, READ_FACTS)
    const label = resumeLabel(RESUME)
    expect(label).toMatch(/^<resume, \d+ bytes, sha256 [0-9a-f]{16}>$/)
    expect(decision.request!.detail).toBe(
      `read chain/tabReconcile:run ${JSON.stringify({ reader: '<address>', resume: label })}`
    )
    expect(decision.request!.detail).not.toContain(RESUME.snapshot.digest)
    expect(decision.request!.convexArgs[2]).toBe(
      JSON.stringify({ reader: READER, resume: RESUME })
    )
    expect(resumeLabel({ ...RESUME, attempt: 1 })).not.toBe(label)
  })

  it('refuses objects that are not plain, at every level', () => {
    const bare = <T extends object>(o: T) =>
      Object.assign(Object.create(null), o) as T
    class Shaped {}
    const shaped = <T extends object>(o: T) =>
      Object.assign(new Shaped(), o) as T
    for (const wrap of [bare, shaped]) {
      expect(isReconcileResume(wrap({ ...RESUME }))).not.toBeNull()
      expect(
        isReconcileResume({ ...RESUME, snapshot: wrap({ ...RESUME.snapshot }) })
      ).not.toBeNull()
      expect(
        isReconcileResume({ ...RESUME, progress: wrap({ ...RESUME.progress }) })
      ).not.toBeNull()
      expect(isReconcileResume({ ...RESUME, scope: wrap({}) })).not.toBeNull()
    }
    expect(isReconcileResume(RESUME)).toBeNull()
  })

  const snap = (o: Record<string, unknown>) => ({
    ...RESUME,
    snapshot: { ...RESUME.snapshot, ...o },
  })
  const prog = (o: Record<string, unknown>) => ({
    ...RESUME,
    progress: { ...RESUME.progress, ...o },
  })
  it.each([
    ['not an object', 'resume'],
    ['a list', [RESUME]],
    ['null', null],
    ['an extra key', { ...RESUME, apply: true }],
    ['a missing key', { ...RESUME, scope: undefined }],
    ['an apply hidden in the snapshot', snap({ apply: true })],
    ['a reader that is not an account', snap({ readerAddress: 'GABC' })],
    ['a contract that is not a contract id', snap({ tabContractId: READER })],
    ['a document id with capitals', snap({ tabAccountId: 'K57A0Z0D7F2B3C4D' })],
    ['an empty digest', snap({ digest: '' })],
    ['a digest with a line break', snap({ digest: 'a\nb' })],
    [
      'a pair with an extra key',
      snap({ pairs: [{ keyId: 1, writer: READER_2, x: 1 }] }),
    ],
    ['a negative key id', snap({ pairs: [{ keyId: -1, writer: READER_2 }] })],
    [
      'too many pairs',
      snap({ pairs: Array(10_001).fill({ keyId: 1, writer: READER_2 }) }),
    ],
    ['a fractional count', prog({ marksRead: 1.5 })],
    [
      'an amount with a sign',
      prog({ paid: [{ keyId: 1, writer: READER_2, paid: '-1' }] }),
    ],
    [
      'an amount as a number',
      prog({ start: { ledger: 1, balance: 100, gift: '0' } }),
    ],
    ['grantViews as a string', prog({ grantViews: 'true' })],
    ['an unknown scope key', { ...RESUME, scope: { reader: READER } }],
    // Required keys at every level.
    ['a snapshot without a digest', snap({ digest: undefined })],
    ['a snapshot without unmarked keys', snap({ unmarkedKeyIds: undefined })],
    ['progress without restarts', prog({ restarts: undefined })],
    ['progress without a start', prog({ start: undefined })],
    ['a start without a gift', prog({ start: { ledger: 1, balance: '1' } })],
    ['a pair without a writer', snap({ pairs: [{ keyId: 1 }] })],
    [
      'a paid entry without its amount',
      prog({ paid: [{ keyId: 1, writer: READER_2 }] }),
    ],
    // Extra keys at every level.
    ['an extra key in progress', prog({ apply: true })],
    [
      'an extra key in a paid entry',
      prog({ paid: [{ keyId: 1, writer: READER_2, paid: '1', x: 1 }] }),
    ],
    [
      'an extra key in the start',
      prog({ start: { ledger: 1, balance: '1', gift: '0', x: 1 } }),
    ],
    // Integers: safe, whole and not negative.
    ['an unsafe count', prog({ marksRead: 2 ** 53 })],
    ['a negative pair ledger', prog({ pairLedger: -1 })],
    ['a fractional restart count', prog({ restarts: 0.5 })],
    ['a negative invocation', { ...RESUME, invocation: -1 }],
    ['an invocation as a string', { ...RESUME, invocation: '1' }],
    ['a fractional attempt', { ...RESUME, attempt: 1.5 }],
    [
      'a negative start ledger',
      prog({ start: { ledger: -1, balance: '1', gift: '0' } }),
    ],
    ['a granted key as a string', prog({ granted: ['5'] })],
    ['granted keys that are not a list', prog({ granted: 5 })],
    ['a negative unmarked key', snap({ unmarkedKeyIds: [-1] })],
    ['an unmarked key as a string', snap({ unmarkedKeyIds: ['2'] })],
    ['a fractional scope key', { ...RESUME, scope: { keyId: 1.5 } }],
    // Amounts: decimal strings of at most 39 digits, no leading zero.
    [
      'an amount of 40 digits',
      prog({ paid: [{ keyId: 1, writer: READER_2, paid: '1'.repeat(40) }] }),
    ],
    [
      'a gift of 40 digits',
      prog({ start: { ledger: 1, balance: '1', gift: '1'.repeat(40) } }),
    ],
    [
      'a balance with a leading zero',
      prog({ start: { ledger: 1, balance: '01', gift: '0' } }),
    ],
    // Addresses and the digest.
    [
      'a pair writer that is not an address',
      snap({ pairs: [{ keyId: 1, writer: 'GABC' }] }),
    ],
    [
      'a paid writer that is not an address',
      prog({ paid: [{ keyId: 1, writer: READER.toLowerCase(), paid: '1' }] }),
    ],
    [
      'a paid key that is negative',
      prog({ paid: [{ keyId: -1, writer: READER_2, paid: '1' }] }),
    ],
    [
      'a scope writer with a bad checksum',
      { ...RESUME, scope: { writer: `${READER.slice(0, 54)}XF` } },
    ],
    [
      'a contract writer with a bad checksum',
      { ...RESUME, scope: { writer: `${PASSKEY_WRITER.slice(0, 54)}XF` } },
    ],
    [
      'a muxed writer',
      {
        ...RESUME,
        scope: { writer: StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 1)) },
      },
    ],
    [
      'a contract id with a bad checksum',
      snap({ tabContractId: `${TAB.slice(0, 54)}XF` }),
    ],
    ['a digest that is not a string', snap({ digest: 5 })],
    ['a digest in a list', snap({ digest: ['a'] })],
  ])('refuses %s', (_name, resume) => {
    expect(readCodes(withResume(resume))).toEqual(['LIVE_READ_OPERATION'])
  })

  it('still refuses an apply next to a resume value', () => {
    expect(
      readCodes(
        tabRun(JSON.stringify({ reader: READER, resume: RESUME, apply: true }))
      )
    ).toEqual(['LIVE_READ_OPERATION'])
  })
})

describe('read-only path: every runbook command', () => {
  it.each([
    // Chain runbook, "Stale settlement reserves", step 2 (daily).
    [tabRun(`{"reader":"${READER}"}`), `{"reader":"${READER}"}`],
    [tabRun(`{ "reader" : "${READER_2}" }`), `{"reader":"${READER_2}"}`],
    // The chain configuration check.
    [['chain/config:getChainConfig'], '{}'],
    [['chain/config:getChainConfig', '{}'], '{}'],
    // Chain runbook, "Maintenance schedule".
    [['earningsTotalsBackfill:progress'], '{}'],
    [['earningsTotalsBackfill:progress', ' {} '], '{}'],
    // Deployment guide, "Convex".
    [['articleImageHosts:countImageHosts'], '{}'],
    [['articleImageHosts:countImageHosts', '{}'], '{}'],
    [['unpublishedRows:countUnpublishedArticleRows'], '{}'],
    [['unpublishedRows:countUnpublishedArticleRows', ' {} '], '{}'],
    // Accounts by balance contract.
    [['chain/tabPairOwners:count'], '{}'],
    [['chain/tabPairOwners:count', '{}'], '{}'],
    [['earnings:movedWalletsCount'], '{}'],
    [['earnings:movedWalletsCount', '{}'], '{}'],
    [['tipEarnings:unlistedTipsCount'], '{}'],
    [['tipEarnings:unlistedTipsCount', '{}'], '{}'],
    [['tipEarnings:sharedTipsCount'], '{}'],
    [['tipEarnings:sharedTipsCount', '{}'], '{}'],
    [['chain/tabReconcile:countAccountContracts'], '{}'],
    [['chain/tabReconcile:countAccountContracts', '{}'], '{}'],
    // Email lookup keys: the dry run, page by page.
    [
      [
        'auth:planEmailKeys',
        '{"paginationOpts":{"numItems":200,"cursor":null}}',
      ],
      '{"paginationOpts":{"numItems":200,"cursor":null}}',
    ],
    [
      [
        'auth:planEmailKeys',
        `{"paginationOpts":{"cursor":"${'c'.repeat(40)}","numItems":50}}`,
      ],
      `{"paginationOpts":{"cursor":"${'c'.repeat(40)}","numItems":50}}`,
    ],
  ])('allows %j', (args, sent) => {
    const decision = evaluateLiveRead(args, READ_ENV, READ_FACTS)
    expect(decision.request?.convexArgs).toEqual(['run', args[0], sent])
    expect(decision.deployment).toBe(LIVE)
    expect(decision.commit).toBe(HEAD)
    expect(decision.guard.liveBackendApproved).toBe(true)
    expect(decision.guard.convexDeployments).toEqual([LIVE])
  })

  it('lists these functions and no other', () => {
    expect(LIVE_READ_FUNCTION_NAMES).toEqual([
      'chain/tabReconcile:run',
      'chain/config:getChainConfig',
      'earningsTotalsBackfill:progress',
      'auth:planEmailKeys',
      'articleImageHosts:countImageHosts',
      'unpublishedRows:countUnpublishedArticleRows',
      'userFieldLimits:countUserFieldsOverLimit',
      'userFieldLimits:countUserCopiesOverLimit',
      'chain/tabPairOwners:count',
      'earnings:movedWalletsCount',
      'tipEarnings:unlistedTipsCount',
      'tipEarnings:sharedTipsCount',
      'chain/tabReconcile:countAccountContracts',
    ])
  })

  it.each([
    // The dry run: page options exactly, nothing else.
    ['auth:planEmailKeys', undefined],
    ['auth:planEmailKeys', '{}'],
    ['auth:planEmailKeys', '{"paginationOpts":{"numItems":201,"cursor":null}}'],
    ['auth:planEmailKeys', '{"paginationOpts":{"numItems":0,"cursor":null}}'],
    ['auth:planEmailKeys', '{"paginationOpts":{"numItems":10}}'],
    [
      'auth:planEmailKeys',
      '{"paginationOpts":{"numItems":10,"cursor":null,"maximumRowsRead":100000}}',
    ],
    ['auth:planEmailKeys', '{"paginationOpts":[10,null]}'],
    [
      'auth:planEmailKeys',
      '{"paginationOpts":{"numItems":10,"cursor":null},"apply":true}',
    ],
    // The step itself, and look-alike names.
    ['auth:applyEmailKey', '{"accountId":"k57a1b2c3d4e5f6g7h8j9k0m1n2p3q4r"}'],
    ['auth:planemailkeys', undefined],
    ['auth:planEmailNormalization', undefined],
  ])('refuses the near miss %s %s', (fn, json) => {
    const args = json === undefined ? [fn] : [fn, json]
    expect(readCodes(args)).toEqual(['LIVE_READ_OPERATION'])
  })

  it('checks the approval alone without an operation', () => {
    const decision = evaluateLiveRead(null, READ_ENV, READ_FACTS)
    expect(decision.request).toBeNull()
  })
})

describe('read-only path: near misses', () => {
  it.each([
    // Extra keys, and every way to ask for a write.
    tabRun(`{"reader":"${READER}","keyId":1}`),
    tabRun(`{"reader":"${READER}","writer":"${READER_2}"}`),
    tabRun(`{"reader":"${READER}","apply":true}`),
    tabRun(`{"reader":"${READER}","apply":false}`),
    tabRun(`{"reader":"${READER}","apply":"true"}`),
    tabRun(`{"reader":"${READER}","apply":true,"note":"ticket 1"}`),
    tabRun(`{"reader":"${READER}","note":"ticket 1"}`),
    tabRun(`{"reader":"${READER}","__proto__":{"apply":true}}`),
    tabRun(`{"reader":"${READER}","constructor":{}}`),
    tabRun(`{"reader":"${READER}","Apply":true}`),
    tabRun(`{"reader":"${READER}","apply ":true}`),
    ['chain/config:getChainConfig', '{"apply":true}'],
    ['earningsTotalsBackfill:progress', '{"cursor":null}'],
    ['articleImageHosts:countImageHosts', '{"cursor":null}'],
    ['unpublishedRows:countUnpublishedArticleRows', '{"table":"tips"}'],
    ['unpublishedRows:countUnpublishedArticleRows', '{"cursor":null}'],
    ['unpublishedRows:countUnpublishedArticleRows', '{"apply":true}'],
    ['unpublishedRows:unpublishedRowPage', '{"table":"tips","cursor":null}'],
    ['chain/tabReconcile:countAccountContracts', `{"reader":"${READER}"}`],
    ['chain/tabReconcile:countAccountContracts', '{"cursor":null}'],
    ['chain/tabReconcile:countAccountContracts', '{"apply":true}'],
    ['chain/tabPairOwners:count', '{"apply":true}'],
    ['chain/tabPairOwners:count', '{"cursor":null}'],
    ['chain/tabPairOwners:page', '{"cursor":null}'],
    ['earnings:movedWalletsCount', '{"cursor":null}'],
    ['tipEarnings:unlistedTipsCount', '{"apply":true}'],
    ['tipEarnings:sharedTipsCount', '{"cursor":null}'],
    ['tipEarnings:syncV2TipEarnings'],
    ['earnings:mine'],
    ['earnings:registrationRequestsCount'],
    ['chain/tabPairOwners:walletPage', '{"cursor":null}'],
    ['chain/tabReconcile:countAccountContract'],
    // Missing or malformed arguments.
    ['chain/tabReconcile:run'],
    tabRun('{}'),
    tabRun(`["${READER}"]`),
    tabRun(`"${READER}"`),
    tabRun('null'),
    tabRun('true'),
    tabRun(`{"reader":"${READER}"`),
    tabRun(`{"reader":"${READER}"} extra`),
    ['chain/tabReconcile:run', `{"reader":"${READER}"}`, '--prod'],
    ['chain/tabReconcile:run', `{"reader":"${READER}"}`, '--push'],
    [],
  ])('refuses %j', (...args) => {
    expect(readCodes(args)).toEqual(['LIVE_READ_OPERATION'])
  })

  it.each([
    READER.toLowerCase(),
    `${READER} `,
    ` ${READER}`,
    READER.slice(0, 55),
    `${READER}A`,
    // One character changed: the checksum no longer matches.
    `${READER.slice(0, 54)}XF`,
    `${READER_2.slice(0, 10)}${READER_2[10] === 'A' ? 'B' : 'A'}${READER_2.slice(11)}`,
    // Other key types.
    StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 1)),
    StrKey.encodeContract(Buffer.alloc(32, 1)),
    Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).secret(),
    // Look-alikes.
    `Ｇ${READER.slice(1)}`,
    `${READER.slice(0, 20)}​${READER.slice(20)}`,
    '',
  ])('refuses the reader %j', (reader) => {
    expect(readCodes(tabRun(JSON.stringify({ reader })))).toEqual([
      'LIVE_READ_OPERATION',
    ])
  })

  it.each([[42], [null], [[READER]], [{ address: READER }], [true]])(
    'refuses the reader value %j',
    (reader) => {
      expect(readCodes(tabRun(JSON.stringify({ reader })))).toEqual([
        'LIVE_READ_OPERATION',
      ])
    }
  )

  it.each([
    'chain/tabReconcile:Run',
    'chain/tabReconcile:run ',
    ' chain/tabReconcile:run',
    'chain/tabreconcile:run',
    'chain/tabReconcile.run',
    'chain/tabReconcile:run.js',
    './chain/tabReconcile:run',
    'chain\\tabReconcile:run',
    'chain/tabReconcile:​run',
    'tabReconcile:run',
    'chain/tabReconcile',
    // Functions the listed ones call, and their neighbours.
    'chain/tabReconcile:reconcile',
    'chain/tabReconcile:snapshot',
    'chain/tabReconcile:listStaleReserves',
    'chain/config:refreshChainConfig',
    'earningsTotalsBackfill:dryRun',
    'earningsTotalsBackfill:reset',
    'articleImageHosts:imageHostPage',
    'chain/tabClaims:recomputeCollected',
    'reconcileTips:recoverStuckPendingArticleTips',
    // Names that exist on every object.
    '__proto__',
    'constructor',
    'hasOwnProperty',
    'toString',
  ])('refuses the function %j', (fn) => {
    expect(readCodes([fn, `{"reader":"${READER}"}`])).toEqual([
      'LIVE_READ_OPERATION',
    ])
    expect(readCodes([fn])).toEqual(['LIVE_READ_OPERATION'])
  })

  it('never echoes a refused value', () => {
    const message = readMessage(tabRun('{"reader":"S-secret-like-value"}'))
    expect(message).toContain('LIVE_READ_OPERATION')
    expect(message).not.toContain('S-secret-like-value')
    expect(readMessage(tabRun('{"x-secret-name":1}'))).not.toContain(
      'x-secret-name'
    )
  })

  it('rebuilds the arguments it sends from the checked values', () => {
    const parsed = parseLiveReadRequest(
      tabRun(`{"reader":"${READER_2}","reader":"${READER}"}`)
    )
    // Duplicate keys: JSON keeps the last one, and that value is checked and
    // sent; nothing unchecked can reach the CLI.
    expect('request' in parsed && parsed.request.convexArgs).toEqual([
      'run',
      'chain/tabReconcile:run',
      `{"reader":"${READER}"}`,
    ])
    const escaped = parseLiveReadRequest(tabRun(`{"re\\u0061der":"${READER}"}`))
    expect('request' in escaped && escaped.request.argsJson).toBe(
      `{"reader":"${READER}"}`
    )
  })
})

describe('read-only path: approvals, targets and network', () => {
  it('refuses without the operational approval, as the shared guard does', () => {
    expect(
      readCodes(tabRun(`{"reader":"${READER}"}`), {
        [LIVE_BACKEND_APPROVAL_ENV]: undefined,
      })
    ).toEqual(['LIVE_BACKEND_NOT_APPROVED', 'LIVE_READ_INVALID'])
    expect(readCodes(null, { [LIVE_BACKEND_APPROVAL_ENV]: '' })).toEqual([
      'LIVE_BACKEND_NOT_APPROVED',
      'LIVE_READ_INVALID',
    ])
  })

  it.each([
    [{ [LIVE_BACKEND_APPROVAL_ENV]: INTEGRATION }],
    [
      {
        [LIVE_BACKEND_APPROVAL_ENV]: INTEGRATION,
        CONVEX_DEPLOY_KEY: `dev:${INTEGRATION}|key`,
      },
    ],
    [{ CONVEX_DEPLOY_KEY: `dev:${INTEGRATION}|key` }],
    [{ NEXT_PUBLIC_CONVEX_URL: `https://${INTEGRATION}.convex.cloud` }],
    [{ CONVEX_URL: `https://${INTEGRATION}.convex.cloud` }],
    // The live URL first, then a second target: still two targets.
    [
      {
        NEXT_PUBLIC_CONVEX_URL: `https://${LIVE}.convex.cloud`,
        CONVEX_URL: `https://${INTEGRATION}.convex.cloud`,
      },
    ],
  ])('refuses the integration deployment: %j', (env) => {
    const codes = readCodes(tabRun(`{"reader":"${READER}"}`), env)
    expect(codes.length).toBeGreaterThan(0)
    expect(
      codes.some((c) =>
        [
          'LIVE_READ_INVALID',
          'LIVE_READ_CREDENTIAL',
          'LIVE_READ_OTHER_TARGET',
          'INVALID_APPROVAL',
        ].includes(c)
      )
    ).toBe(true)
  })

  it('accepts only the exact live name as the approval', () => {
    for (const value of [
      'UPBEAT-MOCKINGBIRD-579',
      ` ${LIVE}`,
      `${LIVE} `,
      `${LIVE},${LIVE}`,
      `dev:${LIVE}`,
      'quiet-test-123',
    ]) {
      expect(readCodes(null, { [LIVE_BACKEND_APPROVAL_ENV]: value })).toContain(
        'LIVE_READ_INVALID'
      )
    }
    // The extra production list adds protection; it never opens a target.
    expect(
      readCodes(null, {
        [EXTRA_PRODUCTION_DEPLOYMENTS_ENV]: 'quiet-test-123',
        [LIVE_BACKEND_APPROVAL_ENV]: 'quiet-test-123',
        CONVEX_DEPLOY_KEY: 'dev:quiet-test-123|key',
      })
    ).toEqual(['LIVE_READ_INVALID'])
  })

  it('needs a development deploy key for the live deployment', () => {
    expect(readCodes(null, { CONVEX_DEPLOY_KEY: undefined })).toEqual([
      'UNKNOWN_CONVEX',
      'LIVE_READ_CREDENTIAL',
    ])
    expect(readCodes(null, { CONVEX_DEPLOY_KEY: `prod:${LIVE}|key` })).toEqual([
      'LIVE_READ_CREDENTIAL',
    ])
    expect(
      readCodes(null, { CONVEX_DEPLOY_KEY: `preview:${LIVE}|key` })
    ).toEqual(['LIVE_READ_CREDENTIAL'])
    expect(readCodes(null, { CONVEX_DEPLOY_KEY: 'bare-key-material' })).toEqual(
      ['CONVEX_NOT_ALLOWLISTED', 'UNKNOWN_CONVEX']
    )
    expect(
      readMessage(null, { CONVEX_DEPLOY_KEY: `prod:${LIVE}|secret-x` })
    ).not.toContain('secret-x')
  })

  it.each([...LIVE_READ_OTHER_TARGETS])(
    'refuses another CLI target variable: %s',
    (name) => {
      expect(readCodes(null, { [name]: `dev:${LIVE}` })).toContain(
        'LIVE_READ_OTHER_TARGET'
      )
    }
  )

  it.each(['NODE_OPTIONS', 'NODE_PATH', 'BUN_OPTIONS'])(
    'refuses %s',
    (name) => {
      expect(readCodes(null, { [name]: '--require /tmp/x.js' })).toEqual([
        'LIVE_READ_CHECKOUT',
      ])
    }
  )

  it.each([
    [{ NEXT_PUBLIC_STELLAR_NETWORK: 'PUBLIC' }],
    [{ NEXT_PUBLIC_STELLAR_NETWORK: 'MAINNET' }],
    [{ STELLAR_NETWORK: 'MAINNET' }],
    [{ NETWORK_PASSPHRASE: MAINNET_PASSPHRASE }],
    [
      {
        NEXT_PUBLIC_NETWORK_PASSPHRASE: ` ${MAINNET_PASSPHRASE.toLowerCase()} `,
      },
    ],
    [{ HORIZON_URL: 'https://horizon.stellar.org' }],
    [{ STELLAR_RPC_URL: 'https://mainnet.sorobanrpc.com' }],
    [
      {
        NEXT_PUBLIC_STELLAR_RPC_URL:
          'https://soroban-rpc.mainnet.stellar.gateway.fm',
      },
    ],
  ])('refuses mainnet values: %j', (env) => {
    const codes = readCodes(tabRun(`{"reader":"${READER}"}`), env)
    expect(codes.length).toBeGreaterThan(0)
    expect(
      codes.every((c) =>
        [
          'NOT_TESTNET',
          'CONFLICTING_NETWORK',
          'MAINNET_PASSPHRASE',
          'MAINNET_URL',
          'LIVE_READ_OTHER_TARGET',
        ].includes(c)
      )
    ).toBe(true)
  })

  it('accepts the testnet passphrase and endpoints', () => {
    expect(
      readCodes(tabRun(`{"reader":"${READER}"}`), {
        NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
        STELLAR_RPC_URL: 'https://soroban-testnet.stellar.org',
        HORIZON_URL: 'https://horizon-testnet.stellar.org',
        NEXT_PUBLIC_CONVEX_URL: `https://${LIVE}.convex.cloud`,
      })
    ).toEqual([])
  })

  it('needs the opt-in', () => {
    expect(readCodes(null, { [NETWORK_GUARD_OPT_IN_ENV]: undefined })).toEqual([
      'MISSING_OPT_IN',
    ])
  })

  it('refuses a dirty checkout, another folder and an approval in a file', () => {
    expect(
      readCodes(null, {}, { dirty: true, dirtyPaths: ['convex/x.ts'] })
    ).toEqual(['LIVE_READ_CHECKOUT'])
    expect(readCodes(null, {}, { dirty: null })).toEqual(['LIVE_READ_CHECKOUT'])
    expect(readCodes(null, {}, { cwdRoot: '/elsewhere' })).toEqual([
      'LIVE_READ_CHECKOUT',
    ])
    expect(readCodes(null, {}, { head: null })).toEqual(['LIVE_READ_CHECKOUT'])
    expect(
      readCodes(null, {}, { envFileHits: ['/work/quilltip/.env.local'] })
    ).toEqual(['LIVE_READ_IN_FILE'])
  })
})

describe('read-only path: no approval behaves as before', () => {
  it('leaves the shared operational guard unchanged on the live target', () => {
    const env = { ...READ_ENV, [LIVE_BACKEND_APPROVAL_ENV]: undefined }
    expect(() => assertScriptTestnetOnly('script', env)).toThrow(
      /LIVE_BACKEND_NOT_APPROVED/
    )
    // With the approval, the shared guard alone allows the live target: the
    // closed list is what limits this tool to reads.
    expect(assertScriptTestnetOnly('script', READ_ENV)).toEqual({
      network: 'TESTNET',
      convexDeployments: [LIVE],
      liveBackendApproved: true,
    })
  })
})

describe('read-only CLI', () => {
  const dirs: string[] = []
  function privateFile() {
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'quilltip-read-output-'))
    )
    dirs.push(dir)
    return path.join(dir, 'private-result.json')
  }
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true })
  })

  async function cli(
    argv: string[],
    options: {
      env?: Record<string, string | undefined>
      facts?: (call: number) => Partial<LiveReadFacts>
      buildFails?: boolean
      logFails?: boolean
      lock?: 'free' | 'busy' | 'takeover'
      capture?: CapturedCommand
    } = {}
  ) {
    const spawned: string[][] = []
    const built: string[] = []
    const locked: string[] = []
    const logged: Record<string, unknown>[] = []
    const out: string[] = []
    let calls = 0
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        out.push(args.map(String).join(' '))
      })
    }
    const code = await runLiveReadCli(
      argv,
      { ...READ_ENV, ...options.env },
      {
        facts: () => ({ ...READ_FACTS, ...options.facts?.(calls++) }),
        build: (commit) => {
          built.push(`build ${commit}`)
          if (options.buildFails) {
            throw new NetworkGuardError('live read build', [
              { code: 'LIVE_READ_BUILD', message: 'cannot build' },
            ])
          }
          return { tree: 'f'.repeat(40) }
        },
        close: () => {
          built.push('close')
        },
        spawn: (args) => {
          spawned.push(args)
          return options.capture ?? { status: 0, stdout: '', stderr: '' }
        },
        log: (entry) => {
          if (options.logFails) {
            throw new NetworkGuardError('live read log', [
              { code: 'LIVE_READ_LOG', message: 'cannot write' },
            ])
          }
          logged.push(entry)
        },
        lock: (request) => {
          locked.push(
            `lock ${request.deployment} ${request.operation}${request.takeOver ? ' take-over' : ''}`
          )
          if (options.lock === 'busy') {
            throw new NetworkGuardError('live run lock', [
              {
                code: 'LIVE_LOCK_BUSY',
                message:
                  'Another live run holds it: live-read chain/config:getChainConfig, pid 4242 on host-a (user op) since 2026-12-20T08:59:00.000Z.',
              },
            ])
          }
          const holder = {
            tool: 'live-read' as const,
            operation: request.operation,
            deployment: request.deployment,
            pid: 1,
            host: 'host-a',
            user: 'op',
            startedAt: '2026-12-20T09:00:00.000Z',
            nonce: 'n',
          }
          return {
            holder,
            replaced:
              options.lock === 'takeover' ? { ...holder, pid: 4242 } : null,
            release: () => {
              locked.push('release')
            },
          }
        },
      }
    )
    return { code, spawned, built, locked, logged, out: out.join('\n') }
  }

  it('reports the length of malformed request JSON without its text', async () => {
    const json = '{ "private-field"'
    const result = await cli(['run', 'chain/config:getChainConfig', json])
    expect(result.code).toBe(1)
    expect(result.spawned).toEqual([])
    expect(result.logged.at(-1)?.refusals).toEqual([
      {
        code: 'LIVE_READ_OPERATION',
        fields: [{ class: 'json', length: json.length }],
      },
    ])
    expect(result.out).toContain(
      JSON.stringify({ class: 'json', length: json.length })
    )
    expect(result.out + JSON.stringify(result.logged)).not.toContain(
      'private-field'
    )
  })

  it('check is a dry mode: no build, no Convex call, one log line', async () => {
    const result = await cli(['check'])
    expect(result.code).toBe(0)
    expect(result.spawned).toEqual([])
    expect(result.built).toEqual([])
    expect(result.out).toContain('Dry mode')
    expect(result.out).toContain('chain/tabReconcile:run {"reader", "resume"}')
    expect(result.logged).toEqual([
      {
        event: 'check',
        operation: 'read check',
        deployment: LIVE,
        commit: HEAD,
      },
    ])
    const one = await cli(['check', ...tabRun(`{"reader":"${READER}"}`)], {
      env: { [LIVE_PRIVATE_OUTPUT_ENV]: privateFile() },
    })
    expect(one.code).toBe(0)
    expect(one.spawned).toEqual([])
    expect(one.built).toEqual([])
  })

  it('run builds from HEAD once and runs exactly the checked command', async () => {
    const file = privateFile()
    const stdout =
      JSON.stringify({ status: 'continuing', resume: RESUME, pairsRead: 3 }) +
      '\n'
    const stderr = 'private subprocess path: ' + file + '\n' + READER_2 + '\n'
    const result = await cli(['run', ...tabRun(`{ "reader": "${READER}" }`)], {
      env: { [LIVE_PRIVATE_OUTPUT_ENV]: file },
      capture: { status: 0, stdout, stderr },
    })
    expect(result.code).toBe(0)
    expect(result.built).toEqual([`build ${HEAD}`, 'close'])
    expect(result.spawned).toEqual([
      ['run', 'chain/tabReconcile:run', `{"reader":"${READER}"}`],
    ])
    expect(result.logged.map((e) => e.event)).toEqual([
      'allowed',
      'built',
      'finished',
    ])
    expect(result.out).toContain('READ-ONLY OPERATION')
    const artifact = {
      extension: '.json',
      basenameLength: path.basename(file).length,
      bytes: Buffer.byteLength(stdout),
      sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    }
    expect(result.logged.at(-1)).toMatchObject({
      exitCode: 0,
      counts: { pairsRead: 3 },
      withheldLines: { stdout: 1, stderr: 2 },
      artifact,
    })
    expect(result.out).toContain(
      JSON.stringify({
        operation: 'read chain/tabReconcile:run',
        deployment: LIVE,
        deploymentVerification: 'locally-approved',
        exitCode: 0,
        withheldLines: { stdout: 1, stderr: 2 },
        counts: { pairsRead: 3 },
        artifact,
      })
    )
    expect(fs.readFileSync(file, 'utf8')).toBe(stdout)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    for (const value of [file, READER, READER_2, RESUME.snapshot.digest]) {
      expect(result.out).not.toContain(value)
      expect(JSON.stringify(result.logged)).not.toContain(value)
    }
    expect(JSON.stringify(result.logged)).not.toContain('key-material')
    expect(result.out).not.toContain('key-material')
  })

  it.each([
    [
      'countUserFieldsOverLimit',
      {
        counts: {
          name: 4,
          email: 'private-value',
          bio: -1,
          'private-field': 3,
        },
      },
      { 'users.name': 4 },
    ],
    [
      'countUserCopiesOverLimit',
      {
        tables: {
          authAccounts: {
            over: {
              providerAccountId: 2,
              emailVerified: 3,
              emailKey: 'private-value',
              'private-field': 3,
            },
          },
          articles: { over: { authorName: 0, authorAvatar: 0.5 } },
          'private-table': { over: { authorName: 9 } },
        },
      },
      {
        'authAccounts.providerAccountId': 2,
        'authAccounts.emailVerified': 3,
        'articles.authorName': 0,
      },
    ],
  ] as const)(
    'projects only reviewed names and counts for %s',
    async (action, response, counts) => {
      const fn = 'userFieldLimits:' + action
      const destination = privateFile()
      const result = await cli(['run', fn], {
        env: { [LIVE_PRIVATE_OUTPUT_ENV]: destination },
        capture: {
          status: 0,
          stdout: JSON.stringify(response),
          stderr: 'private-diagnostic',
        },
      })
      expect(result.code).toBe(0)
      expect(result.spawned).toEqual([['run', fn, '{}']])
      expect(result.logged.at(-1)?.counts).toEqual(counts)
      for (const [field, count] of Object.entries(counts)) {
        expect(result.out).toContain(JSON.stringify(field) + ':' + count)
      }
      expect(result.out + JSON.stringify(result.logged)).not.toContain(
        'private-'
      )
      expect(fs.existsSync(destination)).toBe(false)
    }
  )

  it.each([
    '{}',
    'unreadable',
    '{"pairs":1}',
    '{"pairs":0,"receipts":0,"mixedPairs":0,"receiptsInMixedPairs":0,"mismatchedReceipts":0,"walletsVerifiedByMultipleAccounts":0,"unsettledReceiptsInMixedPairs":0,"inconsistentSequences":-1}',
  ])('refuses incomplete operator counts %s', async (stdout) => {
    const result = await cli(['run', 'chain/tabPairOwners:count'], {
      capture: { status: 0, stdout, stderr: '' },
    })
    expect(result.code).toBe(1)
    expect(result.logged.at(-1)?.errorClass).toBe('incomplete-count')
    expect(result.logged.at(-1)?.counts).toBeUndefined()
  })

  it('only prints the eight named owner counts, never vouchers, wallet data, or cursors', async () => {
    const fn = 'chain/tabPairOwners:count'
    const destination = privateFile()
    const counts = {
      pairs: 15,
      receipts: 20,
      mixedPairs: 2,
      receiptsInMixedPairs: 6,
      mismatchedReceipts: 3,
      walletsVerifiedByMultipleAccounts: 0,
      unsettledReceiptsInMixedPairs: 1,
      inconsistentSequences: 0,
    }
    const result = await cli(['run', fn], {
      env: { [LIVE_PRIVATE_OUTPUT_ENV]: destination },
      capture: {
        status: 0,
        stdout: JSON.stringify({
          ...counts,
          rows: ['private-row'],
          address: 'private-address',
          cursor: 'private-cursor',
          extra: 123,
        }),
        stderr: 'private-diagnostic',
      },
    })
    expect(result.code).toBe(0)
    expect(result.spawned).toEqual([['run', fn, '{}']])
    expect(result.logged.at(-1)?.counts).toEqual(counts)
    expect(result.out + JSON.stringify(result.logged)).not.toContain('private-')
    expect(fs.existsSync(destination)).toBe(false)
  })

  it.each<[string, Record<string, number>]>([
    [
      'earnings:movedWalletsCount',
      {
        accounts: 9,
        accountsCollectedAboveSettled: 1,
        pairs: 12,
        wallets: 7,
        walletsOfTwoAccounts: 1,
        payouts: 4,
        payoutsWithAnotherAccount: 1,
        accountsPaidAboveOwnAtWallet: 1,
        payoutsOfNoAccount: 0,
        payoutsWithoutRecord: 0,
      },
    ],
    [
      'tipEarnings:unlistedTipsCount',
      {
        writers: 3,
        counted: 9,
        listed: 7,
        writersShort: 1,
        missing: 2,
        writersOver: 0,
        tipsWithoutRow: 2,
      },
    ],
    [
      'tipEarnings:sharedTipsCount',
      {
        paid: 12,
        withCoAuthors: 2,
        credited: 1,
        splitUnknown: 1,
        dividedOtherwise: 1,
        notCompared: 2,
        waiting: 3,
      },
    ],
  ])(
    'shows the counts of %s only when all are there, and nothing else',
    async (fn, counts) => {
      const run = (response: unknown) =>
        cli(['run', fn], {
          capture: {
            status: 0,
            stdout: JSON.stringify(response),
            stderr: 'private-diagnostic',
          },
        })
      const result = await run({
        ...counts,
        address: 'private-address',
        other: 3,
      })
      expect(result.code).toBe(0)
      expect(result.spawned).toEqual([['run', fn, '{}']])
      expect(result.logged.at(-1)?.counts).toEqual(counts)
      expect(result.out + JSON.stringify(result.logged)).not.toContain(
        'private-'
      )
      for (const name of Object.keys(counts)) {
        const part = await run({ ...counts, [name]: undefined })
        expect(part.code).toBe(1)
        expect(part.logged.at(-1)?.errorClass).toBe('incomplete-count')
        expect(part.logged.at(-1)?.counts).toBeUndefined()
      }
    }
  )

  it('shows the accounts by balance contract as three numbers and nothing else', async () => {
    const fn = 'chain/tabReconcile:countAccountContracts'
    const destination = privateFile()
    const run = (response: unknown) =>
      cli(['run', fn], {
        env: { [LIVE_PRIVATE_OUTPUT_ENV]: destination },
        capture: {
          status: 0,
          stdout: JSON.stringify(response),
          stderr: 'private-diagnostic',
        },
      })
    const counts = { tabContract: 12, otherContract: 0, truncated: 1 }
    const result = await run({
      ...counts,
      rows: ['private-row'],
      'private-field': 3,
    })
    expect(result.code).toBe(0)
    expect(result.spawned).toEqual([['run', fn, '{}']])
    expect(result.logged.at(-1)?.counts).toEqual(counts)
    expect(result.out).toContain(`"counts":${JSON.stringify(counts)}`)
    // A value that is not a count is withheld, whatever its field.
    const other = await run({
      tabContract: 'private-value',
      otherContract: -1,
      truncated: true,
    })
    expect(other.logged.at(-1)?.counts).toBeUndefined()
    for (const shown of [result, other])
      expect(shown.out + JSON.stringify(shown.logged)).not.toContain('private-')
    expect(fs.existsSync(destination)).toBe(false)
  })

  it('requires a private destination for account audits and continuations before making a call', async () => {
    for (const args of [
      ['auth:planEmailKeys', '{"paginationOpts":{"numItems":5,"cursor":null}}'],
      tabRun(`{"reader":"${READER}"}`),
    ]) {
      const result = await cli(['run', ...args])
      expect(result.code).toBe(1)
      expect(result.built).toEqual([])
      expect(result.spawned).toEqual([])
    }
  })

  it('preserves the account audit result privately and forwards the canonical JSON', async () => {
    const file = privateFile()
    const json = '{"paginationOpts":{"numItems":5,"cursor":null}}'
    const stdout = JSON.stringify({
      rows: [
        { accountId: 'private-account-id', storedId: 'private-lookup-value' },
      ],
      continueCursor: 'private-next-page',
    })
    const result = await cli(['run', 'auth:planEmailKeys', json], {
      env: { [LIVE_PRIVATE_OUTPUT_ENV]: file },
      capture: { status: 0, stdout, stderr: '' },
    })
    expect(result.code).toBe(0)
    expect(result.spawned).toEqual([['run', 'auth:planEmailKeys', json]])
    expect(fs.readFileSync(file, 'utf8')).toBe(stdout)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(result.logged.at(-1)).toMatchObject({ counts: { rows: 1 } })
    expect(result.out + JSON.stringify(result.logged)).not.toMatch(
      /private-account-id|private-lookup-value|private-next-page/
    )
  })

  it('reports only the reviewed failure class for a failed private read', async () => {
    const file = privateFile()
    const result = await cli(['run', ...tabRun(`{"reader":"${READER}"}`)], {
      env: { [LIVE_PRIVATE_OUTPUT_ENV]: file },
      capture: { status: 8, stdout: READER, stderr: 'private child failure\n' },
    })
    expect(result.code).toBe(8)
    expect(result.logged.at(-1)).toMatchObject({
      exitCode: 8,
      errorClass: 'child-exit',
      withheldLines: { stdout: 1, stderr: 1 },
    })
    expect(result.out + JSON.stringify(result.logged)).not.toContain(
      'private child failure'
    )
    expect(fs.existsSync(file)).toBe(false)
  })

  it('runs nothing when refused, and logs no argument value', async () => {
    const result = await cli([
      'run',
      ...tabRun(`{"reader":"${READER}","apply":true,"note":"n"}`),
    ])
    expect(result.code).toBe(1)
    expect(result.built).toEqual([])
    expect(result.spawned).toEqual([])
    expect(result.logged).toEqual([
      {
        event: 'refused',
        operation: 'read chain/tabReconcile:run',
        codes: ['LIVE_READ_OPERATION'],
      },
    ])
    const unknown = await cli(['run', 'chain/tabReconcile:reconcile', '{}'])
    expect(unknown.logged[0]?.operation).toBe('read <function>')
  })

  it('projects unvalidated targets and bare references in thrown errors and run records', async () => {
    const host = 'private fixture target'
    const key = 'private fixture key'
    const env = { ...READ_ENV, CONVEX_URL: host, CONVEX_DEPLOY_KEY: key }
    try {
      evaluateLiveRead(null, env, READ_FACTS)
      expect.unreachable()
    } catch (caught) {
      expect(caught).toBeInstanceOf(NetworkGuardError)
      const error = caught as NetworkGuardError
      expect(error.cause).toBeUndefined()
      expect(error.message + JSON.stringify(error)).not.toContain(host)
      expect(error.message + JSON.stringify(error)).not.toContain(key)
      expect(formatOperatorRefusal(error).refusals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            fields: expect.arrayContaining([
              { class: 'url', length: host.length },
              { class: 'credential-reference', length: key.length },
            ]),
          }),
        ])
      )
    }
    const result = await cli(['check'], { env })
    expect(result.code).toBe(1)
    expect(result.out + JSON.stringify(result.logged)).not.toContain(host)
    expect(result.out + JSON.stringify(result.logged)).not.toContain(key)
  })

  it('runs nothing when the build fails', async () => {
    const result = await cli(['run', 'chain/config:getChainConfig'], {
      buildFails: true,
    })
    expect(result.code).toBe(1)
    expect(result.spawned).toEqual([])
    expect(result.built).toEqual([`build ${HEAD}`, 'close'])
    expect(result.out).toContain('Nothing was run.')
  })

  it('runs nothing when HEAD or the checkout changes during the build', async () => {
    const moved = await cli(['run', 'chain/config:getChainConfig'], {
      facts: (call) => (call >= 1 ? { head: 'b'.repeat(40) } : {}),
    })
    expect(moved.code).toBe(1)
    expect(moved.spawned).toEqual([])
    expect(moved.built).toEqual([`build ${HEAD}`, 'close'])
    const dirty = await cli(['run', 'chain/config:getChainConfig'], {
      facts: (call) => (call >= 1 ? { dirty: true } : {}),
    })
    expect(dirty.code).toBe(1)
    expect(dirty.spawned).toEqual([])
  })

  it('runs nothing when the log cannot be written', async () => {
    const result = await cli(['run', 'chain/config:getChainConfig'], {
      logFails: true,
    })
    expect(result.code).toBe(1)
    // No build; `close` is a no-op without one.
    expect(result.built.filter((b) => b.startsWith('build'))).toEqual([])
    expect(result.spawned).toEqual([])
    expect(result.locked.at(-1)).toBe('release')
  })

  it('takes the run lock before the build and releases it after', async () => {
    const result = await cli(['run', ...tabRun(`{"reader":"${READER}"}`)], {
      env: { [LIVE_PRIVATE_OUTPUT_ENV]: privateFile() },
    })
    expect(result.code).toBe(0)
    expect(result.locked).toEqual([
      `lock ${LIVE} read chain/tabReconcile:run`,
      'release',
    ])
    // The lock label never holds the arguments.
    expect(result.locked.join(' ')).not.toContain(READER)
  })

  it('runs nothing while another live run holds the lock', async () => {
    const result = await cli(['run', 'chain/config:getChainConfig'], {
      lock: 'busy',
    })
    expect(result.code).toBe(1)
    expect(result.built).toEqual([])
    expect(result.spawned).toEqual([])
    expect(result.out).toContain('LIVE_LOCK_BUSY')
    expect(result.out).not.toContain('host-a')
    expect(result.logged.map((e) => [e.event, e.codes])).toEqual([
      ['refused', ['LIVE_LOCK_BUSY']],
    ])
  })

  it('logs a takeover, and passes --take-over-lock on', async () => {
    const result = await cli(
      ['run', '--take-over-lock', 'chain/config:getChainConfig'],
      { lock: 'takeover' }
    )
    expect(result.code).toBe(0)
    expect(result.locked[0]).toBe(
      `lock ${LIVE} read chain/config:getChainConfig take-over`
    )
    const takeover = result.logged.find((e) => e.event === 'takeover')
    expect(takeover?.replaced).toBe('<lock-holder>')
    expect(result.spawned).toHaveLength(1)
  })

  it('prints usage for anything else', async () => {
    expect((await cli([])).code).toBe(2)
    expect((await cli(['run'])).code).toBe(2)
    expect((await cli(['exec', 'chain/config:getChainConfig'])).code).toBe(2)
  })
})

describe('read-only path: helpers', () => {
  it('decodes account addresses as the Stellar SDK does', () => {
    for (let i = 0; i < 200; i++) {
      const address = Keypair.random().publicKey()
      expect(isStellarAccountAddress(address)).toBe(true)
      const index = 1 + (i % 55)
      const other = address[index] === 'A' ? 'B' : 'A'
      const changed = `${address.slice(0, index)}${other}${address.slice(index + 1)}`
      expect(isStellarAccountAddress(changed)).toBe(
        StrKey.isValidEd25519PublicKey(changed)
      )
    }
    expect(isStellarAccountAddress(READER)).toBe(true)
  })

  it('refuses a G address whose version byte is not the account version', () => {
    // A valid checksum over version byte 0x31..0x37 still starts with G.
    const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
    const encode = (bytes: number[]) => {
      let out = ''
      let buffer = 0
      let bits = 0
      for (const byte of bytes) {
        buffer = (buffer << 8) | byte
        bits += 8
        while (bits >= 5) {
          bits -= 5
          out += base32[(buffer >> bits) & 31]
        }
      }
      return out
    }
    const crc = (bytes: number[]) => {
      let c = 0
      for (const byte of bytes) {
        c ^= byte << 8
        for (let i = 0; i < 8; i++) {
          c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
        }
      }
      return c
    }
    for (const version of [0x30, 0x31, 0x37]) {
      const body = [version, ...new Array<number>(32).fill(9)]
      const sum = crc(body)
      const address = encode([...body, sum & 0xff, sum >> 8])
      expect(address[0]).toBe('G')
      expect(isStellarAccountAddress(address)).toBe(version === 0x30)
      expect(StrKey.isValidEd25519PublicKey(address)).toBe(version === 0x30)
    }
  })

  it('finds a live deploy key in .env files, by its prefix only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-read-key-'))
    const write = (name: string, text: string) =>
      fs.writeFileSync(path.join(dir, name), text)
    const real = (name: string) => path.join(fs.realpathSync(dir), name)
    try {
      write('.env.local', `X=1\nCONVEX_DEPLOY_KEY=${DEPLOY_KEY}\n`)
      write('.env.live', `export CONVEX_DEPLOY_KEY="prod:${LIVE}|abc"\n`)
      write('.env.dev', `CONVEX_DEPLOY_KEY=dev:${INTEGRATION}|abc\n`)
      write('.env.note', `# CONVEX_DEPLOY_KEY=${DEPLOY_KEY}\n`)
      write('.env.prefix', `CONVEX_DEPLOY_KEY=dev:${LIVE}-copy|abc\n`)
      // The shared guard trims and lower-cases a key, so these name live too.
      write('.env.upper', `CONVEX_DEPLOY_KEY=DEV:${LIVE.toUpperCase()}|abc\n`)
      write('.env.mixed', `CONVEX_DEPLOY_KEY=dev:Upbeat-Mockingbird-579|abc\n`)
      write('.env.spaced', `CONVEX_DEPLOY_KEY=" dev:${LIVE}|abc"\n`)
      expect(envFilesWithLiveAccess([dir])).toEqual([
        real('.env.live'),
        real('.env.local'),
        real('.env.mixed'),
        real('.env.spaced'),
        real('.env.upper'),
      ])
      // Refusal output gives a file's length without its name or key.
      const message = (() => {
        try {
          evaluateLiveRead(null, READ_ENV, {
            ...READ_FACTS,
            envFileHits: envFilesWithLiveAccess([dir]),
          })
          return ''
        } catch (error) {
          if (!(error instanceof NetworkGuardError)) throw error
          return JSON.stringify(formatOperatorRefusal(error))
        }
      })()
      expect(message).toContain(
        JSON.stringify({ class: 'file', length: real('.env.local').length })
      )
      expect(message).not.toContain(real('.env.local'))
      expect(message).not.toContain('key-material-that-must-not-leak')
      expect(message).not.toContain('abc')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('finds the operational approval in .env files only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-read-env-'))
    try {
      fs.writeFileSync(
        path.join(dir, '.env.local'),
        `X=1\nexport ${LIVE_BACKEND_APPROVAL_ENV}=${LIVE}\n`
      )
      fs.writeFileSync(
        path.join(dir, '.env'),
        `# ${LIVE_BACKEND_APPROVAL_ENV} is set per shell\n`
      )
      fs.writeFileSync(
        path.join(dir, 'notes.txt'),
        `${LIVE_BACKEND_APPROVAL_ENV}=${LIVE}\n`
      )
      expect(envFilesWithLiveAccess([dir, dir])).toEqual([
        path.join(fs.realpathSync(dir), '.env.local'),
      ])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prunes the package caches of other commits only', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-read-root-'))
    try {
      for (const name of [
        `cache-${HEAD}`,
        `cache-${'a'.repeat(40)}`,
        'run-x',
        'cache-other',
      ]) {
        fs.mkdirSync(path.join(root, name))
      }
      pruneOtherCaches(root, HEAD)
      expect(fs.readdirSync(root).sort()).toEqual(
        ['cache-other', `cache-${HEAD}`, 'run-x'].sort()
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

/** The source of `export const <name> = <type>({ … })` in a Convex module. */
function convexExport(fn: string): {
  type: string
  body: string
  args: string[]
} {
  const [module, name] = fn.split(':') as [string, string]
  const source = fs.readFileSync(
    path.join(REPO, 'convex', `${module}.ts`),
    'utf8'
  )
  const start = source.search(
    new RegExp(`^export const ${name} = (\\w+)\\(\\{`, 'm')
  )
  if (start < 0) throw new Error(`${fn} is not exported`)
  const type = /= (\w+)\(/.exec(source.slice(start))?.[1] ?? ''
  const end = source.indexOf('\n})\n', start)
  const body = source.slice(start, end < 0 ? undefined : end + 3)
  const argsBlock =
    /\n {2}args: \{([\s\S]*?)\n {2}\},?\n|\n {2}args: \{\},?\n/.exec(body)
  // A one-line block: `args: { name: validator },`.
  const oneLine = /\n {2}args: \{ ([^{}\n]+) \},?\n/.exec(body)
  const args = oneLine
    ? [...oneLine[1]!.matchAll(/(?:^|, )(\w+):/g)].map((m) => m[1] as string)
    : [...(argsBlock?.[1] ?? '').matchAll(/^ {4}(\w+):/gm)].map(
        (m) => m[1] as string
      )
  return { type, body, args }
}

/** Source with the whitespace around `.` removed, so a split chain reads as one. */
function flat(source: string): string {
  return source.replace(/\s*\.\s*(?=[A-Za-z_$])/g, '.')
}

/** What `ctx` serves in `source`: `db.get`, `runQuery`, or a helper it is passed to. */
function ctxUses(source: string): string[] {
  const uses = [
    ...[...source.matchAll(/\bctx\.db\.(\w+)/g)].map((m) => `db.${m[1]}`),
    ...[...source.matchAll(/\bctx\.(?!db\.)(\w+)/g)].map((m) => m[1]),
    ...[...source.matchAll(/(\w+)\(\s*ctx\b/g)].map((m) => m[1]),
  ]
  return [...new Set(uses)].sort() as string[]
}

/** `internal.chain.tabReconcile.reconcile` as `chain/tabReconcile:reconcile`. */
function functionPath(call: string): string {
  const parts = call.replace(/^internal\./, '').split('.')
  const name = parts.pop() as string
  return `${parts.join('/')}:${name}`
}

/** The one mutation a listed action may run; its dry-run return is checked. */
const DRY_RUN_MUTATIONS: Readonly<Record<string, string>> = {
  'chain/tabReconcile:run': 'internal.chain.tabReconcile.reconcile',
}

describe('read-only path: the listed functions in the Convex source', () => {
  it.each(LIVE_READ_FUNCTION_NAMES.map((fn) => [fn]))(
    '%s has the recorded type and accepts the listed arguments',
    (fn) => {
      const entry = LIVE_READ_FUNCTIONS[fn]!
      const source = convexExport(fn)
      expect(source.type).toBe(entry.type)
      for (const name of Object.keys(entry.args)) {
        expect(source.args).toContain(name)
      }
      if (entry.type === 'query' || entry.type === 'internalQuery') {
        expect(entry.calls).toBeUndefined()
        return
      }
      // An action: only the recorded calls, and nothing that writes or
      // schedules outside them.
      expect(entry.calls?.length).toBeGreaterThan(0)
      const calls = [...source.body.matchAll(/internal\.[\w.]+/g)].map(
        (m) => m[0]
      )
      expect(new Set(calls)).toEqual(new Set(entry.calls))
      expect(source.body).not.toMatch(
        /runAction|scheduler|fetch\(|ctx\.storage/
      )
      // The handler hands `ctx` to no helper, and uses it only to run
      // queries, plus its one dry-run mutation where it has one.
      const body = flat(source.body)
      expect(body).not.toMatch(/\w\(\s*ctx\b/)
      const dryRun = DRY_RUN_MUTATIONS[fn]
      expect(
        [
          ...new Set([...body.matchAll(/\bctx\.(\w+)/g)].map((m) => m[1])),
        ].sort()
      ).toEqual(dryRun ? ['runMutation', 'runQuery'] : ['runQuery'])
      // Each call runs the recorded function by the right method, and the
      // function it runs is a query, except that dry-run mutation.
      for (const call of entry.calls ?? []) {
        const sites = [
          ...body.matchAll(
            new RegExp(
              `ctx\\.(\\w+)\\(\\s*${call.replace(/\./g, '\\.')}\\b`,
              'g'
            )
          ),
        ].map((m) => m[1])
        expect(sites.length).toBeGreaterThan(0)
        const callee = convexExport(functionPath(call))
        if (call === dryRun) {
          expect(callee.type).toBe('internalMutation')
          expect(new Set(sites)).toEqual(new Set(['runMutation']))
        } else {
          expect(['query', 'internalQuery']).toContain(callee.type)
          expect(new Set(sites)).toEqual(new Set(['runQuery']))
        }
      }
    }
  )

  it('tabReconcile:run passes apply only when it is true, and reconcile writes nothing before its dry-run return', () => {
    const run = convexExport('chain/tabReconcile:run')
    // `resume` continues a read that answered `continuing`; the live path
    // accepts `reader` only, so it never reaches the action from there.
    expect(run.args).toEqual([
      'reader',
      'keyId',
      'writer',
      'apply',
      'note',
      'tabContractId',
      'resume',
    ])
    expect(run.body).toContain('apply: args.apply === true')
    expect(run.body.match(/ctx\.runMutation\(/g)).toHaveLength(1)
    expect(run.body).toMatch(
      /ctx\.runMutation\(internal\.chain\.tabReconcile\.reconcile,/
    )
    const reconcile = convexExport('chain/tabReconcile:reconcile')
    expect(reconcile.type).toBe('internalMutation')
    const dryReturn = reconcile.body.indexOf('if (!args.apply) {')
    expect(dryReturn).toBeGreaterThan(0)
    const firstWrite = reconcile.body.search(
      /ctx\.db\.(insert|patch|replace|delete)|applyPairSettlement|releasePairReserve|pruneBalanceDebits|recordReserveRelease|ctx\.scheduler/
    )
    expect(firstWrite).toBeGreaterThan(dryReturn)
    // Before the dry-run return `ctx` serves reads only: `ctx.db.get`,
    // `ctx.db.query`, and `accountVouchers` and `unmarkedKeys`, which only
    // query. A new helper that takes `ctx` there fails this check until it
    // is reviewed.
    const before = flat(reconcile.body.slice(0, dryReturn))
    expect(ctxUses(before)).toEqual([
      'accountVouchers',
      'db.get',
      'db.query',
      'unmarkedKeys',
    ])
    const source = flat(
      fs.readFileSync(path.join(REPO, 'convex/chain/tabReconcile.ts'), 'utf8')
    )
    // Each helper's body, from the brace after its signature to its end.
    for (const name of ['accountVouchers', 'unmarkedKeys']) {
      const helper = new RegExp(
        `async function ${name}\\([^{]*\\{([\\s\\S]*?)\\n\\}`
      ).exec(source)?.[1]
      expect(helper, name).toBeDefined()
      expect(ctxUses(helper ?? ''), name).toEqual(['db.query'])
    }
    // The chain read is a simulation: the module calls no other RPC method
    // and holds no signing key.
    expect([
      ...new Set([...source.matchAll(/\brpc\.(\w+)\(/g)].map((m) => m[1])),
    ]).toEqual(['simulateTransaction'])
    expect(source).not.toMatch(/sendTransaction|Keypair|_SECRET/)
  })

  it('every use of ctx in the checked code is one of the allowed forms', () => {
    // A form-by-form search misses `const { db } = ctx`, `ctx['db']`, an
    // alias, or `helper(x, ctx)`. Here every allowed form is removed first;
    // any `ctx` left is a use nobody has reviewed.
    const leftover = (source: string, allowed: readonly RegExp[]) =>
      allowed
        .reduce((text, pattern) => text.replace(pattern, ''), flat(source))
        .match(/\bctx\b/g) ?? []
    const signature = /handler: async \(ctx\b/g
    for (const fn of LIVE_READ_FUNCTION_NAMES) {
      const entry = LIVE_READ_FUNCTIONS[fn]!
      if (entry.type === 'query' || entry.type === 'internalQuery') continue
      const dryRun = DRY_RUN_MUTATIONS[fn]
      const calls = (entry.calls ?? []).filter((call) => call !== dryRun)
      const allowed = [
        signature,
        ...calls.map(
          (call) =>
            new RegExp(
              `\\bctx\\.runQuery\\(\\s*${call.replace(/\./g, '\\.')}\\b`,
              'g'
            )
        ),
        ...(dryRun
          ? [
              new RegExp(
                `\\bctx\\.runMutation\\(\\s*${dryRun.replace(/\./g, '\\.')}\\b`,
                'g'
              ),
            ]
          : []),
      ]
      expect(leftover(convexExport(fn).body, allowed), fn).toEqual([])
    }
    const reconcile = convexExport('chain/tabReconcile:reconcile')
    const before = reconcile.body.slice(
      0,
      reconcile.body.indexOf('if (!args.apply) {')
    )
    expect(
      leftover(before, [
        signature,
        /\bctx\.db\.get\(/g,
        /\bctx\.db\.query\(/g,
        /\baccountVouchers\(ctx,/g,
        /\bunmarkedKeys\(ctx,/g,
      ])
    ).toEqual([])
    const source = fs.readFileSync(
      path.join(REPO, 'convex/chain/tabReconcile.ts'),
      'utf8'
    )
    for (const name of ['accountVouchers', 'unmarkedKeys']) {
      const helper = new RegExp(
        `async function ${name}\\([^{]*\\{([\\s\\S]*?)\\n\\}`
      ).exec(source)?.[1]
      expect(helper, name).toBeDefined()
      expect(leftover(helper ?? '', [/\bctx\.db\.query\(/g]), name).toEqual([])
    }
  })

  it('no read-only entry is a mutation, and each records why it writes nothing', () => {
    for (const fn of LIVE_READ_FUNCTION_NAMES) {
      const entry = LIVE_READ_FUNCTIONS[fn]!
      expect(['query', 'internalQuery', 'action', 'internalAction']).toContain(
        entry.type
      )
      expect(entry.readOnly.length).toBeGreaterThan(20)
    }
  })
})
