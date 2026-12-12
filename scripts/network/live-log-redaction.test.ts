import { StrKey } from '@stellar/stellar-sdk'
import { expect, test } from 'vitest'
import { parseLiveReadRequest } from '../lib/live-read'
import {
  describeLiveWindowArgs,
  functionArgsRefusal,
  logSafeArgs,
  parseLiveWindowRequest,
  type ArgCheck,
} from '../lib/live-window'

const MARKER = 'PRIVATEFIXTUREMARKER'
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7))
const READER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 4))
const ROOT = '/fixture-checkout'

function windowRequest(args: string[]) {
  return parseLiveWindowRequest(args, ROOT, () => false)
}

test.each([
  ['OPS_USER_IDS', 'privatefixturemarker', 'env-set OPS_USER_IDS'],
  [
    'INTERNAL_ACCOUNT_EMAIL_DOMAINS',
    'privatefixturemarker.test',
    'env-set INTERNAL_ACCOUNT_EMAIL_DOMAINS',
  ],
  [
    'STELLAR_RPC_URL',
    'https://soroban-testnet.stellar.org/privatefixturemarker',
    'env-set STELLAR_RPC_URL',
  ],
  ['SETTLEMENT_ENABLED', 'false', 'env-set SETTLEMENT_ENABLED=false'],
  ['INDEXER_START_LEDGER', '8200', 'env-set INDEXER_START_LEDGER=8200'],
  ['CHAIN_EPOCH', 'testnet-fixture', 'env-set CHAIN_EPOCH=testnet-fixture'],
  ['CORE_CONTRACT_ID', CONTRACT, 'env-set CORE_CONTRACT_ID=' + CONTRACT],
])('shows only the approved log form for %s', (name, value, expected) => {
  const result = windowRequest(['env-set', name, value])
  expect('request' in result && result.request.detail).toBe(expected)
  expect('request' in result && result.request.convexArgs).toEqual([
    'env',
    'set',
    name,
    value,
  ])
})

test.each([
  'CORE_CONTRACT_ID',
  'TAB_CONTRACT_ID',
  'NFT_CONTRACT_ID',
  'TOKEN_CONTRACT_ID',
])('requires the complete Stellar contract StrKey for %s', (name) => {
  const changed = CONTRACT.slice(0, -1) + (CONTRACT.endsWith('A') ? 'B' : 'A')
  expect('request' in windowRequest(['env-set', name, CONTRACT])).toBe(true)
  for (const value of [changed, READER, CONTRACT.toLowerCase()]) {
    const result = windowRequest(['env-set', name, value])
    expect('refusals' in result && result.refusals[0]?.message).toMatch(
      /valid checksum/
    )
    expect(JSON.stringify(result)).not.toContain(value)
  }
})

test.each(['constructor', '__proto__', 'toString', MARKER])(
  'refuses and masks an unlisted name for either setting operation',
  (name) => {
    for (const operation of ['env-set', 'env-remove']) {
      const args =
        operation === 'env-set' ? [operation, name, 'true'] : [operation, name]
      const result = windowRequest(args)
      expect('refusals' in result && result.refusals[0]?.message).toContain(
        '"<variable>"'
      )
      expect(JSON.stringify(result)).not.toContain(name)
      expect(describeLiveWindowArgs(args)).toBe(operation + ' <variable>')
    }
    expect(functionArgsRefusal(name, {})).toBe('that function is not allowed')
  }
)

test.each([
  [
    'chain/tabReconcile:run',
    { reader: READER, note: MARKER, apply: true },
    { reader: '<address>', apply: true, note: '<note>' },
  ],
  [
    'earningsTotalsBackfill:dryRun',
    { cursor: MARKER, limit: 12 },
    { cursor: '<cursor>', limit: 12 },
  ],
  [
    'earningsTotalsBackfill:retryFailed',
    { id: 'privatefixturemarker' },
    { id: '<id>' },
  ],
  [
    'chain/indexer:ingestBackfill',
    { events: [{ payload: MARKER }] },
    { events: '<events>' },
  ],
  [
    'chain/indexer:replayFrom',
    { fromLedger: 123456, gapBackfilled: true },
    { fromLedger: 123456, gapBackfilled: true },
  ],
  [
    'practiceStore:closeStuckGrant',
    { txHash: 'a'.repeat(64), note: MARKER },
    { txHash: '<hash>', note: '<note>' },
  ],
])(
  'redacts open window arguments for %s while forwarding the checked input',
  (fn, values, shown) => {
    const input = JSON.stringify(values)
    const result = windowRequest(['convex-run', fn, input])
    expect('request' in result && result.request.detail).toBe(
      'convex-run ' + fn + ' ' + JSON.stringify(shown)
    )
    expect('request' in result && result.request.convexArgs).toEqual([
      'run',
      fn,
      input,
    ])
  }
)

test('read-only requests use the same log projection', () => {
  const args = JSON.stringify({
    paginationOpts: { numItems: 5, cursor: MARKER },
  })
  const result = parseLiveReadRequest(['auth:planEmailKeys', args])
  expect('request' in result && result.request.detail).toBe(
    'read auth:planEmailKeys {"paginationOpts":"<page>"}'
  )
  expect('request' in result && result.request.convexArgs).toEqual([
    'run',
    'auth:planEmailKeys',
    args,
  ])
  for (const result of [
    windowRequest([
      'convex-run',
      'chain/config:getChainConfig',
      JSON.stringify({ [MARKER]: true }),
    ]),
    parseLiveReadRequest([
      'chain/config:getChainConfig',
      JSON.stringify({ [MARKER]: true }),
    ]),
  ]) {
    expect('refusals' in result && result.refusals[0]?.message).toContain(
      '<name>'
    )
    expect(JSON.stringify(result)).not.toContain(MARKER)
  }
})

test('a variable name is shown only for the operation that lists it', () => {
  expect(describeLiveWindowArgs(['env-set', 'SETTLEMENT_ENABLED'])).toBe(
    'env-set SETTLEMENT_ENABLED'
  )
  expect(describeLiveWindowArgs(['env-remove', 'SETTLEMENT_ENABLED'])).toBe(
    'env-remove <variable>'
  )
})

test('a malformed log form hides the argument value', () => {
  const malformed = Object.assign(() => null, {
    logForm: 'unrecognized',
  }) as unknown as ArgCheck
  expect(logSafeArgs({ sample: malformed }, { sample: MARKER })).toBe(
    '{"sample":"<hidden>"}'
  )
})

test.each(['export', 'import'])(
  'the archive detail for %s exposes only the extension and basename length',
  (operation) => {
    const basename = MARKER + '.zip'
    const file = '/privatefixturefolder/' + basename
    const result = parseLiveWindowRequest(
      [operation, file],
      ROOT,
      () => operation === 'import'
    )
    expect('request' in result && result.request.detail).toBe(
      `${operation} <archive .zip length=${basename.length}>`
    )
    expect('request' in result && result.request.convexArgs).toEqual(
      operation === 'export'
        ? ['export', '--include-file-storage', '--path', file]
        : ['import', '--replace-all', '-y', file]
    )
    expect('request' in result && result.request.file).toBe(file)
  }
)
