import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { StrKey } from '@stellar/stellar-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  LOCAL_PASSPHRASE,
  MAINNET_PASSPHRASE,
  StellarNetworkConfigError,
  TESTNET_PASSPHRASE,
} from '../../lib/stellar/network'
import {
  ALLOWED_CONVEX_DEPLOYMENTS,
  EXTRA_PRODUCTION_DEPLOYMENTS_ENV,
  LIVE_BACKEND_APPROVAL_ENV,
  LIVE_CONVEX_DEPLOYMENTS,
  LIVE_WINDOW_APPROVAL_ENV,
  NETWORK_GUARD_OPT_IN_ENV,
  NetworkGuardError,
  assertBackendNetwork,
  assertBackendTestnet,
  assertClientNetwork,
  assertNonProductionBackend,
  assertTestnetOnly,
  collectNetworkGuardRefusals,
  convexDeploymentNameFromUrl,
  parseConvexDeploymentRef,
  type NetworkGuardInput,
} from '../../lib/stellar/network-guard'
import { runNetworkGuardCli } from '../check-network-guard'
import { checkConvexDev } from '../convex-dev'
import { runLiveWindowCli } from '../live-window'
import {
  LIVE_WINDOW_FUNCTIONS,
  LIVE_WINDOW_FUNCTION_SHAPES,
  LIVE_WINDOW_LOG_ENV,
  LIVE_WINDOW_RESTORE_ENV,
  LIVE_WINDOW_MAX_HOURS,
  LIVE_WINDOW_OPERATIONS,
  appendLiveWindowLog,
  checkoutChanges,
  describeLiveWindowArgs,
  envFilesAssigningApproval,
  evaluateLiveWindow,
  formatLiveWindowLogLine,
  isAllowedUntrackedPath,
  LIVE_WINDOW_ENV_SET,
  liveWindowLogPath,
  envSetDetail,
  functionArgsRefusal,
  integer,
  liveWindowWarning,
  logSafeArgs,
  oneOf,
  UNKNOWN_FORM_PLACEHOLDER,
  type ArgCheck,
  type EnvCheck,
  parseLiveWindowApproval,
  parseLiveWindowRequest,
  readLiveWindowFacts,
  sha256File,
  stageRestoreCopy,
  type LiveWindowFacts,
  type LiveWindowLogEntry,
} from '../lib/live-window'
import { LIVE_READ_FUNCTIONS } from '../lib/live-read'
import {
  assertScriptConvexDeployAllowed,
  assertScriptStellarTestnetOnly,
  assertScriptTestnetOnly,
  resolveScriptStellarNetwork,
} from '../lib/network-guard'
import {
  buildStellarCliCommand,
  runStellarCli,
  stellarCliNetworkArgs,
} from '../lib/stellar-cli'

// Git repositories in the window tests: 5.8 s at load 19 timed out at the
// 5 s default (2026-11-28).
vi.setConfig({ testTimeout: 30_000 })

const LIVE = 'upbeat-mockingbird-579'
const ALLOWED = 'efficient-tern-39'
const OTHER = 'quiet-test-123'

const SAFE: NetworkGuardInput = {
  operation: 'test operation',
  kind: 'operational',
  optIn: 'testnet',
  stellarNetworks: ['TESTNET'],
  networkPassphrase: TESTNET_PASSPHRASE,
  stellarUrls: [
    'https://horizon-testnet.stellar.org',
    'https://soroban-testnet.stellar.org',
  ],
  convexUrls: [`https://${ALLOWED}.convex.cloud`],
  convexDeployment: `dev:${ALLOWED}`,
}

const LIVE_TARGET: Partial<NetworkGuardInput> = {
  convexUrls: [`https://${LIVE}.convex.cloud`],
  convexDeployment: undefined,
}

function codesFor(overrides: Partial<NetworkGuardInput>) {
  return collectNetworkGuardRefusals({ ...SAFE, ...overrides }).map(
    (r) => r.code
  )
}

function guardError(fn: () => unknown): NetworkGuardError {
  try {
    fn()
  } catch (error) {
    if (error instanceof NetworkGuardError) return error
    throw error
  }
  throw new Error('expected NetworkGuardError')
}

describe('guard defaults', () => {
  it('passes for TESTNET, an allowlisted deployment, and the opt-in', () => {
    expect(collectNetworkGuardRefusals(SAFE)).toEqual([])
    expect(assertTestnetOnly(SAFE)).toEqual({
      network: 'TESTNET',
      convexDeployments: [ALLOWED],
      liveBackendApproved: false,
    })
  })

  it('allowlists the integration deployment and lists the live one', () => {
    expect(ALLOWED_CONVEX_DEPLOYMENTS).toContain(ALLOWED)
    expect(LIVE_CONVEX_DEPLOYMENTS).toContain(LIVE)
    expect(ALLOWED_CONVEX_DEPLOYMENTS).not.toContain(LIVE)
  })

  it('refuses without the explicit opt-in', () => {
    expect(codesFor({ optIn: undefined })).toEqual(['MISSING_OPT_IN'])
    expect(codesFor({ optIn: '1' })).toEqual(['OPT_IN_MISMATCH'])
    expect(codesFor({ optIn: 'TESTNET ' })).toEqual(['OPT_IN_MISMATCH'])
  })

  it('treats a missing kind as deploy, the stricter kind', () => {
    expect(
      codesFor({ ...LIVE_TARGET, kind: undefined, liveBackendApproval: LIVE })
    ).toEqual(['APPROVAL_NOT_FOR_DEPLOY', 'LIVE_BACKEND_DEPLOY'])
  })
})

describe('control 1: mainnet is always refused', () => {
  it('refuses when no Stellar network is set', () => {
    expect(codesFor({ stellarNetworks: [] })).toEqual(['MISSING_NETWORK'])
    expect(codesFor({ stellarNetworks: [undefined, ''] })).toEqual([
      'MISSING_NETWORK',
    ])
  })

  it('refuses a network other than TESTNET', () => {
    expect(codesFor({ stellarNetworks: ['MAINNET'] })).toEqual(['NOT_TESTNET'])
    expect(codesFor({ stellarNetworks: ['PUBLIC'] })).toEqual(['NOT_TESTNET'])
    expect(codesFor({ stellarNetworks: ['testnet'] })).toEqual(['NOT_TESTNET'])
  })

  it('refuses conflicting network values', () => {
    expect(codesFor({ stellarNetworks: ['TESTNET', 'MAINNET'] })).toEqual([
      'CONFLICTING_NETWORK',
      'NOT_TESTNET',
    ])
  })

  it('refuses the mainnet passphrase and unknown passphrases', () => {
    expect(codesFor({ networkPassphrase: MAINNET_PASSPHRASE })).toEqual([
      'MAINNET_PASSPHRASE',
    ])
    expect(
      codesFor({ networkPassphrase: 'Test SDF Future Network ; October 2022' })
    ).toEqual(['UNKNOWN_PASSPHRASE'])
  })

  it('refuses mainnet Horizon and RPC URLs', () => {
    expect(codesFor({ stellarUrls: ['https://horizon.stellar.org'] })).toEqual([
      'MAINNET_URL',
    ])
    expect(
      codesFor({ stellarUrls: ['https://mainnet.sorobanrpc.com'] })
    ).toEqual(['MAINNET_URL'])
    expect(
      codesFor({ stellarUrls: ['https://rpc-mainnet.provider.example'] })
    ).toEqual(['MAINNET_URL'])
  })

  it('refuses unknown endpoints and accepts local ones', () => {
    expect(codesFor({ stellarUrls: ['https://rpc.example.org'] })).toEqual([
      'UNTRUSTED_URL',
    ])
    expect(codesFor({ stellarUrls: ['not a url'] })).toEqual(['INVALID_URL'])
    expect(
      codesFor({ stellarUrls: ['http://localhost:8000/soroban/rpc'] })
    ).toEqual([])
  })

  it('has no override: the live backend approval does not unlock mainnet', () => {
    expect(
      codesFor({
        ...LIVE_TARGET,
        liveBackendApproval: LIVE,
        stellarNetworks: ['MAINNET'],
        networkPassphrase: MAINNET_PASSPHRASE,
        stellarUrls: ['https://horizon.stellar.org'],
      })
    ).toEqual(['NOT_TESTNET', 'MAINNET_PASSPHRASE', 'MAINNET_URL'])
  })

  it('has no override: an allowlisted backend does not unlock mainnet', () => {
    expect(codesFor({ stellarNetworks: ['MAINNET'] })).toEqual(['NOT_TESTNET'])
  })
})

describe('control 2: Convex backend allowlist', () => {
  it('refuses a missing Convex target', () => {
    expect(codesFor({ convexUrls: [], convexDeployment: undefined })).toEqual([
      'UNKNOWN_CONVEX',
    ])
  })

  it('refuses deployments that are not on the allowlist', () => {
    expect(
      codesFor({
        convexUrls: [`https://${OTHER}.convex.cloud`],
        convexDeployment: `dev:${OTHER}`,
      })
    ).toEqual(['CONVEX_NOT_ALLOWLISTED', 'CONVEX_NOT_ALLOWLISTED'])
    expect(codesFor({ convexUrls: ['https://api.example.org'] })).toEqual([
      'CONVEX_NOT_ALLOWLISTED',
    ])
  })

  it('accepts extra non-production deployments from the env allowlist', () => {
    expect(
      codesFor({
        convexUrls: [`https://${OTHER}.convex.cloud`],
        convexDeployment: `dev:${OTHER}`,
        extraAllowedDeployments: ` ${OTHER.toUpperCase()} `,
      })
    ).toEqual([])
  })

  it('refuses a live deployment in the env allowlist', () => {
    expect(codesFor({ extraAllowedDeployments: `${OTHER},${LIVE}` })).toEqual([
      'LIVE_IN_ALLOWLIST',
    ])
    expect(codesFor({ ...LIVE_TARGET, extraAllowedDeployments: LIVE })).toEqual(
      ['LIVE_IN_ALLOWLIST', 'LIVE_BACKEND_NOT_APPROVED']
    )
  })

  it('accepts local backends', () => {
    expect(
      codesFor({
        convexUrls: ['http://127.0.0.1:3210'],
        convexDeployment: 'anonymous:anonymous-agent',
      })
    ).toEqual([])
    expect(
      codesFor({
        kind: 'deploy',
        convexUrls: [],
        convexDeployment: 'local:local-team-quilltip',
      })
    ).toEqual([])
  })

  it('refuses production-type deployments and deploy keys', () => {
    expect(codesFor({ convexDeployment: `prod:${ALLOWED}` })).toEqual([
      'PROD_CONVEX_TYPE',
    ])
    expect(codesFor({ convexDeployKey: `prod:${ALLOWED}|secret` })).toEqual([
      'PROD_CONVEX_TYPE',
    ])
  })

  it('never prints deploy key secrets', () => {
    const error = guardError(() =>
      assertTestnetOnly({ ...SAFE, convexDeployKey: 'prod:x|super-secret' })
    )
    expect(error.message).not.toContain('super-secret')
  })

  it('treats extra production names as live', () => {
    expect(
      codesFor({
        convexUrls: [`https://${OTHER}.convex.cloud`],
        convexDeployment: undefined,
        extraAllowedDeployments: OTHER,
        extraProductionDeployments: OTHER,
      })
    ).toEqual(['LIVE_IN_ALLOWLIST', 'LIVE_BACKEND_NOT_APPROVED'])
  })
})

describe('control 2: live backend approval', () => {
  it('refuses the live backend by default for operational runs', () => {
    expect(codesFor(LIVE_TARGET)).toEqual(['LIVE_BACKEND_NOT_APPROVED'])
    expect(
      codesFor({ convexUrls: [], convexDeployment: `dev:${LIVE}` })
    ).toEqual(['LIVE_BACKEND_NOT_APPROVED'])
  })

  it('allows an operational run that names the live deployment', () => {
    expect(codesFor({ ...LIVE_TARGET, liveBackendApproval: LIVE })).toEqual([])
    expect(
      assertTestnetOnly({ ...SAFE, ...LIVE_TARGET, liveBackendApproval: LIVE })
    ).toEqual({
      network: 'TESTNET',
      convexDeployments: [LIVE],
      liveBackendApproved: true,
    })
  })

  it('refuses an approval value that is not a live deployment', () => {
    expect(codesFor({ ...LIVE_TARGET, liveBackendApproval: 'yes' })).toEqual([
      'INVALID_APPROVAL',
      'LIVE_BACKEND_NOT_APPROVED',
    ])
    expect(codesFor({ liveBackendApproval: ALLOWED })).toEqual([
      'INVALID_APPROVAL',
    ])
  })

  it('refuses deploy-kind work on the live backend, approved or not', () => {
    expect(codesFor({ ...LIVE_TARGET, kind: 'deploy' })).toEqual([
      'LIVE_BACKEND_DEPLOY',
    ])
    expect(
      codesFor({ ...LIVE_TARGET, kind: 'deploy', liveBackendApproval: LIVE })
    ).toEqual(['APPROVAL_NOT_FOR_DEPLOY', 'LIVE_BACKEND_DEPLOY'])
    expect(
      codesFor({
        kind: 'deploy',
        convexUrls: [],
        convexDeployment: `dev:${LIVE}`,
        convexDeployKey: `dev:${LIVE}|secret`,
      })
    ).toEqual(['LIVE_BACKEND_DEPLOY', 'LIVE_BACKEND_DEPLOY'])
  })

  it('refuses the approval variable on any deploy-kind run', () => {
    expect(codesFor({ kind: 'deploy', liveBackendApproval: LIVE })).toEqual([
      'APPROVAL_NOT_FOR_DEPLOY',
    ])
  })

  it('reports every refusal in one error', () => {
    const error = guardError(() =>
      assertTestnetOnly({
        operation: 'combined',
        kind: 'deploy',
        stellarNetworks: ['MAINNET'],
        networkPassphrase: MAINNET_PASSPHRASE,
        stellarUrls: ['https://horizon.stellar.org'],
        convexUrls: [`https://${LIVE}.convex.cloud`],
      })
    )
    expect(error.codes).toEqual([
      'MISSING_OPT_IN',
      'NOT_TESTNET',
      'MAINNET_PASSPHRASE',
      'MAINNET_URL',
      'LIVE_BACKEND_DEPLOY',
    ])
    expect(error.message).toContain('Network guard refused "combined"')
  })
})

describe('Convex helpers', () => {
  it('reads deployment names from Convex URLs', () => {
    expect(convexDeploymentNameFromUrl(`https://${LIVE}.convex.cloud`)).toBe(
      LIVE
    )
    expect(
      convexDeploymentNameFromUrl('https://name-1.eu-west-1.convex.cloud')
    ).toBe('name-1')
    expect(convexDeploymentNameFromUrl('http://127.0.0.1:3210')).toBeNull()
    expect(convexDeploymentNameFromUrl('nope')).toBeNull()
  })

  it('parses deployment references', () => {
    expect(parseConvexDeploymentRef('dev:a-b-1')).toEqual({
      type: 'dev',
      name: 'a-b-1',
    })
    expect(parseConvexDeploymentRef('a-b-1')).toEqual({
      type: null,
      name: 'a-b-1',
    })
  })
})

describe('backend guards', () => {
  it('allows TESTNET and an unset network', () => {
    expect(assertBackendTestnet({ STELLAR_NETWORK: 'TESTNET' })).toBe('TESTNET')
    expect(assertBackendTestnet({})).toBe('TESTNET')
  })

  it('allows a custom testnet Horizon provider', () => {
    expect(
      assertBackendTestnet({ HORIZON_URL: 'https://horizon.example.org' })
    ).toBe('TESTNET')
  })

  it('refuses MAINNET and mainnet Horizon on the backend', () => {
    expect(
      guardError(() => assertBackendTestnet({ STELLAR_NETWORK: 'MAINNET' }))
        .codes
    ).toEqual(['NOT_TESTNET'])
    expect(
      guardError(() =>
        assertBackendTestnet({ HORIZON_URL: 'https://horizon.stellar.org' })
      ).codes
    ).toEqual(['MAINNET_URL'])
  })

  it('refuses maintenance functions on the live deployment', () => {
    expect(
      guardError(() =>
        assertNonProductionBackend('seed', {
          CONVEX_CLOUD_URL: `https://${LIVE}.convex.cloud`,
        })
      ).codes
    ).toEqual(['LIVE_BACKEND_DEPLOY'])
  })

  it('refuses maintenance functions on unknown or unlisted deployments', () => {
    expect(
      guardError(() => assertNonProductionBackend('seed', {})).codes
    ).toEqual(['UNKNOWN_CONVEX'])
    expect(
      guardError(() =>
        assertNonProductionBackend('seed', {
          CONVEX_CLOUD_URL: `https://${OTHER}.convex.cloud`,
        })
      ).codes
    ).toEqual(['CONVEX_NOT_ALLOWLISTED'])
  })

  it('allows maintenance functions on an allowlisted deployment', () => {
    expect(() =>
      assertNonProductionBackend('seed', {
        CONVEX_CLOUD_URL: `https://${ALLOWED}.convex.cloud`,
      })
    ).not.toThrow()
  })
})

const SCRIPT_ENV = {
  [NETWORK_GUARD_OPT_IN_ENV]: 'testnet',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  NEXT_PUBLIC_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
  NEXT_PUBLIC_HORIZON_URL: 'https://horizon-testnet.stellar.org',
  NEXT_PUBLIC_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
  NEXT_PUBLIC_CONVEX_URL: `https://${ALLOWED}.convex.cloud`,
  CONVEX_DEPLOYMENT: `dev:${ALLOWED}`,
}

const LIVE_SCRIPT_ENV = {
  ...SCRIPT_ENV,
  NEXT_PUBLIC_CONVEX_URL: `https://${LIVE}.convex.cloud`,
  CONVEX_DEPLOYMENT: `dev:${LIVE}`,
}

describe('script guard', () => {
  it('passes for a testnet script environment', () => {
    expect(assertScriptTestnetOnly('script', SCRIPT_ENV).network).toBe(
      'TESTNET'
    )
  })

  it('refuses when NEXT_PUBLIC and backend networks disagree', () => {
    expect(
      guardError(() =>
        assertScriptTestnetOnly('script', {
          ...SCRIPT_ENV,
          STELLAR_NETWORK: 'MAINNET',
        })
      ).codes
    ).toEqual(['CONFLICTING_NETWORK', 'NOT_TESTNET'])
  })

  it('refuses a live Convex URL from any env var', () => {
    for (const key of [
      'NEXT_PUBLIC_CONVEX_URL',
      'CONVEX_URL',
      'CONVEX_SELF_HOSTED_URL',
    ]) {
      expect(
        guardError(() =>
          assertScriptTestnetOnly('script', {
            ...SCRIPT_ENV,
            [key]: `https://${LIVE}.convex.cloud`,
          })
        ).codes
      ).toContain('LIVE_BACKEND_NOT_APPROVED')
    }
  })

  it('lets an approved operational script target the live backend', () => {
    expect(
      assertScriptTestnetOnly('operational run', {
        ...LIVE_SCRIPT_ENV,
        [LIVE_BACKEND_APPROVAL_ENV]: LIVE,
      }).liveBackendApproved
    ).toBe(true)
  })

  it('never lets deploy tooling target the live backend', () => {
    expect(
      guardError(() =>
        assertScriptConvexDeployAllowed('push', {
          ...LIVE_SCRIPT_ENV,
          [LIVE_BACKEND_APPROVAL_ENV]: LIVE,
        })
      ).codes
    ).toEqual([
      'APPROVAL_NOT_FOR_DEPLOY',
      'LIVE_BACKEND_DEPLOY',
      'LIVE_BACKEND_DEPLOY',
    ])
  })

  it('requires a Convex target for deploy tooling', () => {
    expect(
      guardError(() =>
        assertScriptConvexDeployAllowed('push', {
          [NETWORK_GUARD_OPT_IN_ENV]: 'testnet',
        })
      ).codes
    ).toEqual(['UNKNOWN_CONVEX'])
    expect(
      assertScriptConvexDeployAllowed('push', {
        [NETWORK_GUARD_OPT_IN_ENV]: 'testnet',
        CONVEX_DEPLOYMENT: `dev:${ALLOWED}`,
      }).convexDeployments
    ).toEqual([ALLOWED])
  })
})

describe('guard CLI', () => {
  afterEach(() => vi.restoreAllMocks())

  it('exits 0 when the guard passes', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(runNetworkGuardCli([], SCRIPT_ENV)).toBe(0)
    expect(runNetworkGuardCli(['--convex'], SCRIPT_ENV)).toBe(0)
  })

  it('warns when an approved operational run targets the live backend', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      runNetworkGuardCli([], {
        ...LIVE_SCRIPT_ENV,
        [LIVE_BACKEND_APPROVAL_ENV]: LIVE,
      })
    ).toBe(0)
    expect(String(warn.mock.calls[0]?.[0])).toContain('live backend')
  })

  it('exits 1 for a live deploy even with the approval', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(
      runNetworkGuardCli(['--convex'], {
        ...LIVE_SCRIPT_ENV,
        [LIVE_BACKEND_APPROVAL_ENV]: LIVE,
      })
    ).toBe(1)
    expect(String(errors.mock.calls[0]?.[0])).toContain('LIVE_BACKEND_DEPLOY')
  })
})

// ---------------------------------------------------------------------------
// v2 chain variables: RPC URL and network passphrase
// ---------------------------------------------------------------------------

const TESTNET_RPC = 'https://soroban-testnet.stellar.org'

const V2_SCRIPT_ENV = {
  [NETWORK_GUARD_OPT_IN_ENV]: 'testnet',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  STELLAR_NETWORK: 'TESTNET',
  CONVEX_DEPLOYMENT: `dev:${ALLOWED}`,
  NEXT_PUBLIC_CONVEX_URL: `https://${ALLOWED}.convex.cloud`,
}

const RPC_VARIABLES = [
  'STELLAR_RPC_URL',
  'NEXT_PUBLIC_STELLAR_RPC_URL',
  'NEXT_PUBLIC_SOROBAN_RPC_URL',
] as const

const PASSPHRASE_VARIABLES = [
  'NETWORK_PASSPHRASE',
  'NEXT_PUBLIC_NETWORK_PASSPHRASE',
] as const

const MAINNET_RPC_FORMS = [
  'https://mainnet.sorobanrpc.com',
  'HTTPS://MAINNET.SOROBANRPC.COM/',
  'https://Mainnet.SorobanRpc.com:443/rpc?x=1',
  'https://mainnet.sorobanrpc.com.',
  'https://user:secret@soroban-rpc.mainnet.stellar.gateway.fm',
  'https://soroban-testnet.stellar.org@mainnet.sorobanrpc.com',
  'https://horizon.stellar.org',
  'https://HORIZON.stellar.ORG./',
  'https://rpc-mainnet.example.org',
  'https://ｍａｉｎｎｅｔ.sorobanrpc.com',
]

const MAINNET_PASSPHRASE_FORMS = [
  MAINNET_PASSPHRASE,
  MAINNET_PASSPHRASE.toUpperCase(),
  MAINNET_PASSPHRASE.toLowerCase(),
  `  ${MAINNET_PASSPHRASE}\n`,
  MAINNET_PASSPHRASE.replace(/ /g, '  '),
  'Ｐｕｂｌｉｃ Global Stellar Network ; September 2015',
]

const UNKNOWN_PASSPHRASES = [
  'Test SDF Future Network ; October 2022',
  'Local Sandbox Stellar Network ; September 2022',
  `${TESTNET_PASSPHRASE}.`,
  TESTNET_PASSPHRASE.toLowerCase(),
  'anything else',
]

describe('v2 RPC URL variables', () => {
  it.each(RPC_VARIABLES)('accepts the testnet RPC in %s', (name) => {
    expect(
      assertScriptTestnetOnly('rpc', { ...V2_SCRIPT_ENV, [name]: TESTNET_RPC })
        .network
    ).toBe('TESTNET')
  })

  for (const name of RPC_VARIABLES) {
    it.each(MAINNET_RPC_FORMS)(`refuses mainnet host in ${name}: %s`, (url) => {
      expect(
        guardError(() =>
          assertScriptTestnetOnly('rpc', { ...V2_SCRIPT_ENV, [name]: url })
        ).codes
      ).toEqual(['MAINNET_URL'])
    })

    it.each([
      'https://rpc.example.org',
      'https://soroban-testnet.stellar.org.evil.example',
      'https://soroban-testnet.stellar.org.',
      'https://testnet.sorobanrpc.com',
    ])(`refuses RPC host outside the allowlist in ${name}: %s`, (url) => {
      expect(
        guardError(() =>
          assertScriptTestnetOnly('rpc', { ...V2_SCRIPT_ENV, [name]: url })
        ).codes
      ).toEqual(['UNTRUSTED_URL'])
    })

    it.each(['not a url', 'ftp://soroban-testnet.stellar.org'])(
      `refuses an invalid RPC URL in ${name}: %s`,
      (url) => {
        expect(
          guardError(() =>
            assertScriptTestnetOnly('rpc', { ...V2_SCRIPT_ENV, [name]: url })
          ).codes
        ).toEqual(['INVALID_URL'])
      }
    )
  }

  it('resolves the RPC URL from STELLAR_RPC_URL first, then the client names', () => {
    const custom = 'http://127.0.0.1:8000/soroban/rpc'
    expect(
      resolveScriptStellarNetwork('rpc', {
        ...V2_SCRIPT_ENV,
        STELLAR_RPC_URL: custom,
        NEXT_PUBLIC_STELLAR_RPC_URL: TESTNET_RPC,
      }).rpcUrl
    ).toBe(custom)
    expect(
      resolveScriptStellarNetwork('rpc', {
        ...V2_SCRIPT_ENV,
        NEXT_PUBLIC_SOROBAN_RPC_URL: TESTNET_RPC,
      }).rpcUrl
    ).toBe(TESTNET_RPC)
    expect(resolveScriptStellarNetwork('rpc', V2_SCRIPT_ENV).rpcUrl).toBe(
      TESTNET_RPC
    )
  })

  it('refuses different values in the current and earlier client RPC names', () => {
    expect(() =>
      resolveScriptStellarNetwork('rpc', {
        ...V2_SCRIPT_ENV,
        NEXT_PUBLIC_STELLAR_RPC_URL: TESTNET_RPC,
        NEXT_PUBLIC_SOROBAN_RPC_URL: 'http://localhost:8000/soroban/rpc',
      })
    ).toThrow(StellarNetworkConfigError)
  })
})

describe('v2 network passphrase variables', () => {
  it.each(PASSPHRASE_VARIABLES)(
    'accepts the testnet passphrase in %s',
    (name) => {
      expect(
        resolveScriptStellarNetwork('passphrase', {
          ...V2_SCRIPT_ENV,
          [name]: TESTNET_PASSPHRASE,
        }).passphrase
      ).toBe(TESTNET_PASSPHRASE)
    }
  )

  for (const name of PASSPHRASE_VARIABLES) {
    it.each(MAINNET_PASSPHRASE_FORMS)(
      `refuses the mainnet passphrase in ${name}: %j`,
      (passphrase) => {
        expect(
          guardError(() =>
            assertScriptTestnetOnly('passphrase', {
              ...V2_SCRIPT_ENV,
              [name]: passphrase,
            })
          ).codes
        ).toEqual(['MAINNET_PASSPHRASE'])
      }
    )

    it.each([...UNKNOWN_PASSPHRASES, LOCAL_PASSPHRASE])(
      `refuses an unknown passphrase in ${name} on TESTNET: %j`,
      (passphrase) => {
        expect(
          guardError(() =>
            assertScriptTestnetOnly('passphrase', {
              ...V2_SCRIPT_ENV,
              [name]: passphrase,
            })
          ).codes
        ).toEqual(['UNKNOWN_PASSPHRASE'])
      }
    )
  }

  it('refuses passphrase variables that disagree', () => {
    expect(
      guardError(() =>
        assertScriptTestnetOnly('passphrase', {
          ...V2_SCRIPT_ENV,
          NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
          NEXT_PUBLIC_NETWORK_PASSPHRASE: MAINNET_PASSPHRASE,
        })
      ).codes
    ).toEqual(['CONFLICTING_PASSPHRASE', 'MAINNET_PASSPHRASE'])
  })
})

describe('backend checks read the v2 variables', () => {
  it('accepts the testnet passphrase and RPC, and a custom testnet RPC provider', () => {
    expect(
      assertBackendTestnet({
        STELLAR_NETWORK: 'TESTNET',
        NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
        STELLAR_RPC_URL: TESTNET_RPC,
      })
    ).toBe('TESTNET')
    expect(
      assertBackendTestnet({ STELLAR_RPC_URL: 'https://rpc.example.org' })
    ).toBe('TESTNET')
  })

  it.each(MAINNET_PASSPHRASE_FORMS)(
    'refuses NETWORK_PASSPHRASE %j on the backend',
    (passphrase) => {
      expect(
        guardError(() =>
          assertBackendTestnet({ NETWORK_PASSPHRASE: passphrase })
        ).codes
      ).toEqual(['MAINNET_PASSPHRASE'])
    }
  )

  it.each(UNKNOWN_PASSPHRASES)(
    'refuses an unknown NETWORK_PASSPHRASE %j on the backend',
    (passphrase) => {
      expect(
        guardError(() =>
          assertBackendTestnet({ NETWORK_PASSPHRASE: passphrase })
        ).codes
      ).toEqual(['UNKNOWN_PASSPHRASE'])
    }
  )

  it.each(MAINNET_RPC_FORMS)(
    'refuses STELLAR_RPC_URL %s on the backend',
    (url) => {
      expect(
        guardError(() => assertBackendTestnet({ STELLAR_RPC_URL: url })).codes
      ).toEqual(['MAINNET_URL'])
    }
  )

  it('applies the same checks to maintenance functions', () => {
    const base = { CONVEX_CLOUD_URL: `https://${ALLOWED}.convex.cloud` }
    expect(
      guardError(() =>
        assertNonProductionBackend('seed', {
          ...base,
          NETWORK_PASSPHRASE: MAINNET_PASSPHRASE,
        })
      ).codes
    ).toEqual(['MAINNET_PASSPHRASE'])
    expect(
      guardError(() =>
        assertNonProductionBackend('seed', {
          ...base,
          STELLAR_RPC_URL: 'https://mainnet.sorobanrpc.com',
        })
      ).codes
    ).toEqual(['MAINNET_URL'])
  })
})

// ---------------------------------------------------------------------------
// LOCAL mode
// ---------------------------------------------------------------------------

const LOCAL_RPC = 'http://localhost:8000/soroban/rpc'
const LOCAL_CONVEX = 'http://127.0.0.1:3210'

const LOCAL_ENV = {
  [NETWORK_GUARD_OPT_IN_ENV]: 'local',
  NEXT_PUBLIC_STELLAR_NETWORK: 'LOCAL',
  STELLAR_NETWORK: 'LOCAL',
  NETWORK_PASSPHRASE: LOCAL_PASSPHRASE,
  STELLAR_RPC_URL: LOCAL_RPC,
  CONVEX_DEPLOYMENT: 'anonymous:anonymous-quilltip',
  NEXT_PUBLIC_CONVEX_URL: LOCAL_CONVEX,
}

const LOCAL_INPUT: NetworkGuardInput = {
  operation: 'local test',
  kind: 'operational',
  optIn: 'local',
  stellarNetworks: ['LOCAL'],
  networkPassphrases: [LOCAL_PASSPHRASE],
  stellarUrls: [LOCAL_RPC],
  convexUrls: [LOCAL_CONVEX],
}

function localCodes(overrides: Partial<NetworkGuardInput>) {
  return collectNetworkGuardRefusals({ ...LOCAL_INPUT, ...overrides }).map(
    (r) => r.code
  )
}

describe('LOCAL mode', () => {
  it('passes with the local opt-in, standalone passphrase, local RPC, and local backend', () => {
    expect(assertTestnetOnly(LOCAL_INPUT)).toEqual({
      network: 'LOCAL',
      convexDeployments: [],
      liveBackendApproved: false,
    })
    expect(assertScriptTestnetOnly('local', LOCAL_ENV).network).toBe('LOCAL')
    expect(
      localCodes({ stellarUrls: ['http://127.0.0.1:8000/soroban/rpc'] })
    ).toEqual([])
    expect(
      localCodes({ convexUrls: [], convexDeployment: 'local:local-quilltip' })
    ).toEqual([])
  })

  it('requires QUILLTIP_NETWORK_GUARD_OPT_IN=local', () => {
    expect(localCodes({ optIn: undefined })).toEqual(['MISSING_OPT_IN'])
    expect(localCodes({ optIn: 'testnet' })).toEqual(['OPT_IN_MISMATCH'])
    expect(localCodes({ optIn: 'LOCAL' })).toEqual(['OPT_IN_MISMATCH'])
  })

  it('does not accept the local opt-in for TESTNET', () => {
    expect(codesFor({ optIn: 'local' })).toEqual(['OPT_IN_MISMATCH'])
  })

  it('refuses a Convex cloud target, allowlisted or not', () => {
    expect(
      localCodes({ convexUrls: [`https://${ALLOWED}.convex.cloud`] })
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
    expect(localCodes({ convexDeployment: `dev:${ALLOWED}` })).toEqual([
      'LOCAL_CLOUD_CONVEX',
    ])
    expect(
      localCodes({ convexDeployKey: `preview:${ALLOWED}|opaque` })
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
    expect(
      localCodes({ convexUrls: [LOCAL_CONVEX, 'https://backend.example.org'] })
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
    expect(
      guardError(() =>
        assertScriptTestnetOnly('local', {
          ...LOCAL_ENV,
          NEXT_PUBLIC_CONVEX_URL: `https://${ALLOWED}.convex.cloud`,
        })
      ).codes
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
  })

  it('refuses the live backend in LOCAL mode', () => {
    expect(
      localCodes({ convexUrls: [`https://${LIVE}.convex.cloud`] })
    ).toEqual(['LOCAL_CLOUD_CONVEX', 'LIVE_BACKEND_NOT_APPROVED'])
  })

  it('refuses LOCAL with no Convex target', () => {
    expect(localCodes({ convexUrls: [] })).toEqual(['UNKNOWN_CONVEX'])
  })

  it('refuses the live backend approval variable in LOCAL mode', () => {
    expect(localCodes({ liveBackendApproval: LIVE })).toEqual([
      'LOCAL_LIVE_APPROVAL',
    ])
    const error = guardError(() =>
      assertTestnetOnly({
        ...LOCAL_INPUT,
        convexUrls: [`https://${LIVE}.convex.cloud`],
        liveBackendApproval: LIVE,
      })
    )
    expect(error.codes).toEqual([
      'LOCAL_LIVE_APPROVAL',
      'LOCAL_CLOUD_CONVEX',
      'LIVE_BACKEND_NOT_APPROVED',
    ])
    expect(
      guardError(() =>
        assertScriptTestnetOnly('local', {
          ...LOCAL_ENV,
          [LIVE_BACKEND_APPROVAL_ENV]: LIVE,
        })
      ).codes
    ).toEqual(['LOCAL_LIVE_APPROVAL'])
  })

  it('accepts only the standalone passphrase', () => {
    expect(localCodes({ networkPassphrases: [TESTNET_PASSPHRASE] })).toEqual([
      'UNKNOWN_PASSPHRASE',
    ])
    for (const passphrase of UNKNOWN_PASSPHRASES) {
      expect(localCodes({ networkPassphrases: [passphrase] })).toEqual([
        'UNKNOWN_PASSPHRASE',
      ])
    }
    for (const passphrase of MAINNET_PASSPHRASE_FORMS) {
      expect(localCodes({ networkPassphrases: [passphrase] })).toEqual([
        'MAINNET_PASSPHRASE',
      ])
    }
  })

  it('accepts only localhost and 127.0.0.1 endpoints', () => {
    for (const url of [
      TESTNET_RPC,
      'https://horizon-testnet.stellar.org',
      'http://[::1]:8000/soroban/rpc',
      'http://127.0.0.2:8000',
      'http://0.0.0.0:8000',
      'http://localhost.example.org:8000',
      'http://localhost@rpc.example.org',
      'http://127.0.0.1.nip.io:8000',
    ]) {
      expect(localCodes({ stellarUrls: [url] })).toEqual(['LOCAL_REMOTE_URL'])
    }
    for (const url of MAINNET_RPC_FORMS) {
      expect(localCodes({ stellarUrls: [url] })).toEqual(['MAINNET_URL'])
    }
  })

  it('refuses LOCAL mixed with TESTNET', () => {
    expect(localCodes({ stellarNetworks: ['LOCAL', 'TESTNET'] })).toContain(
      'CONFLICTING_NETWORK'
    )
  })

  it('lets deploy tooling target a local backend only', () => {
    expect(
      assertScriptConvexDeployAllowed('push', {
        [NETWORK_GUARD_OPT_IN_ENV]: 'local',
        CONVEX_DEPLOYMENT: 'anonymous:anonymous-quilltip',
      }).network
    ).toBe('LOCAL')
    expect(
      guardError(() =>
        assertScriptConvexDeployAllowed('push', {
          [NETWORK_GUARD_OPT_IN_ENV]: 'local',
          CONVEX_DEPLOYMENT: `dev:${ALLOWED}`,
        })
      ).codes
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
  })

  it('reports LOCAL from the guard CLI', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(runNetworkGuardCli([], LOCAL_ENV)).toBe(0)
    expect(String(log.mock.calls[0]?.[0])).toContain('Stellar: LOCAL')
    log.mockRestore()
  })
})

describe('LOCAL mode runtime checks', () => {
  const BACKEND_LOCAL = {
    STELLAR_NETWORK: 'LOCAL',
    [NETWORK_GUARD_OPT_IN_ENV]: 'local',
    NETWORK_PASSPHRASE: LOCAL_PASSPHRASE,
    STELLAR_RPC_URL: LOCAL_RPC,
    CONVEX_CLOUD_URL: LOCAL_CONVEX,
  }

  it('accepts a local backend in LOCAL mode', () => {
    expect(assertBackendNetwork(BACKEND_LOCAL)).toBe('LOCAL')
    expect(() =>
      assertNonProductionBackend('seed', BACKEND_LOCAL)
    ).not.toThrow()
  })

  it('refuses LOCAL on a Convex cloud deployment', () => {
    expect(
      guardError(() =>
        assertBackendNetwork({
          ...BACKEND_LOCAL,
          CONVEX_CLOUD_URL: `https://${ALLOWED}.convex.cloud`,
        })
      ).codes
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
    expect(
      guardError(() =>
        assertBackendNetwork({ ...BACKEND_LOCAL, CONVEX_CLOUD_URL: undefined })
      ).codes
    ).toEqual(['UNKNOWN_CONVEX'])
    expect(
      guardError(() =>
        assertNonProductionBackend('seed', {
          ...BACKEND_LOCAL,
          CONVEX_CLOUD_URL: `https://${ALLOWED}.convex.cloud`,
        })
      ).codes
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
  })

  it('requires the local opt-in on the backend', () => {
    expect(
      guardError(() =>
        assertBackendNetwork({
          ...BACKEND_LOCAL,
          [NETWORK_GUARD_OPT_IN_ENV]: undefined,
        })
      ).codes
    ).toEqual(['MISSING_OPT_IN'])
  })

  it('refuses remote RPC and other passphrases on a LOCAL backend', () => {
    expect(
      guardError(() =>
        assertBackendNetwork({ ...BACKEND_LOCAL, STELLAR_RPC_URL: TESTNET_RPC })
      ).codes
    ).toEqual(['LOCAL_REMOTE_URL'])
    expect(
      guardError(() =>
        assertBackendNetwork({
          ...BACKEND_LOCAL,
          NETWORK_PASSPHRASE: MAINNET_PASSPHRASE,
        })
      ).codes
    ).toEqual(['MAINNET_PASSPHRASE'])
  })

  it('keeps TESTNET payment flows off a LOCAL backend', () => {
    expect(guardError(() => assertBackendTestnet(BACKEND_LOCAL)).codes).toEqual(
      ['NOT_TESTNET']
    )
  })

  it('accepts a LOCAL client only with a local Convex URL', () => {
    const client = {
      network: 'LOCAL',
      passphrase: LOCAL_PASSPHRASE,
      horizonUrl: 'http://localhost:8000',
      rpcUrl: LOCAL_RPC,
    }
    expect(assertClientNetwork({ ...client, convexUrl: LOCAL_CONVEX })).toBe(
      'LOCAL'
    )
    expect(
      guardError(() =>
        assertClientNetwork({
          ...client,
          convexUrl: `https://${ALLOWED}.convex.cloud`,
        })
      ).codes
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
    expect(guardError(() => assertClientNetwork(client)).codes).toEqual([
      'UNKNOWN_CONVEX',
    ])
    expect(
      guardError(() =>
        assertClientNetwork({
          ...client,
          rpcUrl: 'https://rpc.example.org',
          convexUrl: LOCAL_CONVEX,
        })
      ).codes
    ).toEqual(['LOCAL_REMOTE_URL'])
  })
})

// ---------------------------------------------------------------------------
// Stellar CLI wrapper
// ---------------------------------------------------------------------------

describe('Stellar CLI wrapper', () => {
  it('passes the testnet network, RPC URL, and passphrase explicitly', () => {
    const built = buildStellarCliCommand(
      'deploy',
      ['contract', 'deploy', '--wasm', 'core.wasm'],
      V2_SCRIPT_ENV
    )
    expect(built.args).toEqual([
      'contract',
      'deploy',
      '--wasm',
      'core.wasm',
      '--network',
      'testnet',
      '--rpc-url',
      TESTNET_RPC,
      '--network-passphrase',
      TESTNET_PASSPHRASE,
    ])
    expect(built.network).toBe('TESTNET')
    expect(built.env.STELLAR_RPC_URL).toBe(TESTNET_RPC)
    expect(built.env.STELLAR_NETWORK_PASSPHRASE).toBe(TESTNET_PASSPHRASE)
  })

  it('passes the local network, RPC URL, and standalone passphrase in LOCAL mode', () => {
    expect(stellarCliNetworkArgs('deploy', LOCAL_ENV)).toEqual([
      '--network',
      'local',
      '--rpc-url',
      LOCAL_RPC,
      '--network-passphrase',
      LOCAL_PASSPHRASE,
    ])
  })

  it('uses a configured testnet RPC provider', () => {
    expect(
      stellarCliNetworkArgs('deploy', {
        ...V2_SCRIPT_ENV,
        NEXT_PUBLIC_STELLAR_RPC_URL: 'http://localhost:9000/rpc',
      })
    ).toContain('http://localhost:9000/rpc')
  })

  it.each([
    ['--network', 'mainnet'],
    ['--network=mainnet'],
    ['--rpc-url', 'https://mainnet.sorobanrpc.com'],
    ['--rpc-url=https://mainnet.sorobanrpc.com'],
    ['--network-passphrase', MAINNET_PASSPHRASE],
    ['-n', 'mainnet'],
  ])('refuses caller network flags %j without printing values', (...flags) => {
    const error = guardError(() =>
      buildStellarCliCommand(
        'deploy',
        ['contract', 'deploy', ...flags],
        V2_SCRIPT_ENV
      )
    )
    expect(error.codes).toEqual(['CLI_NETWORK_FLAG'])
    expect(error.message).not.toContain('sorobanrpc')
    expect(error.message).not.toContain('Public Global')
  })

  it('runs the guard before building or running a command', () => {
    const spawn = vi.fn()
    expect(
      guardError(() =>
        runStellarCli('deploy', ['contract', 'deploy'], {
          env: { ...V2_SCRIPT_ENV, NETWORK_PASSPHRASE: MAINNET_PASSPHRASE },
          spawn,
        })
      ).codes
    ).toEqual(['MAINNET_PASSPHRASE'])
    expect(
      guardError(() =>
        runStellarCli('deploy', ['contract', 'deploy'], {
          env: { ...LOCAL_ENV, CONVEX_DEPLOYMENT: `dev:${ALLOWED}` },
          spawn,
        })
      ).codes
    ).toEqual(['LOCAL_CLOUD_CONVEX'])
    expect(spawn).not.toHaveBeenCalled()
  })

  it('runs the stellar binary with guarded arguments and env', () => {
    const spawn = vi.fn(() => ({ status: 0 }) as never)
    runStellarCli('version', ['--version'], {
      env: {
        ...V2_SCRIPT_ENV,
        SOROBAN_RPC_URL: 'https://mainnet.sorobanrpc.com',
      },
      spawn,
    })
    expect(spawn).toHaveBeenCalledTimes(1)
    const [command, args, options] = spawn.mock.calls[0] as unknown as [
      string,
      string[],
      { env: Record<string, string | undefined> },
    ]
    expect(command).toBe('stellar')
    expect(args.slice(-6)).toEqual([
      '--network',
      'testnet',
      '--rpc-url',
      TESTNET_RPC,
      '--network-passphrase',
      TESTNET_PASSPHRASE,
    ])
    expect(options.env.SOROBAN_RPC_URL).toBeUndefined()
    expect(options.env.STELLAR_NETWORK).toBe('testnet')
  })
})

// ---------------------------------------------------------------------------
// Maintenance-window approval (scripts/lib/live-window.ts)
// ---------------------------------------------------------------------------

const RELEASE = '3f2c9a1b7d4e5f60718293a4b5c6d7e8f9012345'
const CHECKOUT = '/work/quilltip-release'
const WINDOW_NOW = new Date('2026-12-15T03:00:00Z')
const WINDOW_VALUE = `${LIVE}@${RELEASE}@2026-12-15T02:00Z+3h`
const DEPLOY_KEY = `dev:${LIVE}|key-material-that-must-not-leak`

const WINDOW_ENV: Record<string, string | undefined> = {
  [NETWORK_GUARD_OPT_IN_ENV]: 'testnet',
  NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
  CONVEX_DEPLOY_KEY: DEPLOY_KEY,
  [LIVE_WINDOW_APPROVAL_ENV]: WINDOW_VALUE,
  [LIVE_WINDOW_RESTORE_ENV]: `${LIVE}@sha256:${'c'.repeat(64)}`,
}

const WINDOW_FACTS: LiveWindowFacts = {
  now: WINDOW_NOW,
  head: RELEASE,
  dirty: false,
  checkoutRoot: CHECKOUT,
  cwdRoot: CHECKOUT,
  envFileHits: [],
  committedHits: [],
}

const EXISTING_RESTORE = '/backups/restore.zip'
const RESTORE_DIGEST = 'c'.repeat(64)
const WINDOW_FILES = {
  exists: (file: string) => file === EXISTING_RESTORE,
  sha256: () => RESTORE_DIGEST,
}

/** A contract id with a matching strkey checksum. */
const VALID_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7))

/**
 * A strkey with any version byte and a matching checksum (SEP-23), so a
 * test can reach the version byte check on its own.
 */
function strkeyWithVersion(versionByte: number, key: Buffer): string {
  const body = Buffer.concat([Buffer.from([versionByte]), key])
  let crc = 0
  for (const byte of body) {
    crc ^= byte << 8
    for (let i = 0; i < 8; i++)
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  const bytes = Buffer.concat([body, Buffer.from([crc & 0xff, crc >> 8])])
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let out = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += alphabet[(buffer >> bits) & 31]
    }
  }
  return out
}

/** Every 4-character piece of a value, to show none reaches a text. */
const pieces = (value: string) =>
  Array.from({ length: value.length - 3 }, (_, i) => value.slice(i, i + 4))

function windowCodes(
  args: string[] | null,
  env: Record<string, string | undefined> = {},
  facts: Partial<LiveWindowFacts> = {}
): string[] {
  try {
    evaluateLiveWindow(
      args,
      { ...WINDOW_ENV, ...env },
      { ...WINDOW_FACTS, ...facts },
      WINDOW_FILES
    )
    return []
  } catch (error) {
    if (error instanceof NetworkGuardError) return error.codes
    throw error
  }
}

describe('window env-set: contract ids (#877)', () => {
  const CONTRACT_VARIABLES = [
    'CORE_CONTRACT_ID',
    'TAB_CONTRACT_ID',
    'NFT_CONTRACT_ID',
    'TOKEN_CONTRACT_ID',
  ]
  // One character changed in the middle: the shape still holds.
  const changed = `${VALID_CONTRACT.slice(0, 20)}${VALID_CONTRACT[20] === 'A' ? 'B' : 'A'}${VALID_CONTRACT.slice(21)}`
  const refused: Array<[string, string]> = [
    ['one changed character', changed],
    ['an account address', StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7))],
    // C… with a valid checksum, but version byte 2 << 3 | 1, not 2 << 3.
    [
      'a wrong version byte',
      strkeyWithVersion((2 << 3) | 1, Buffer.alloc(32, 7)),
    ],
    ['lower case', VALID_CONTRACT.toLowerCase()],
    ['one character short', VALID_CONTRACT.slice(0, 55)],
    ['one character long', `${VALID_CONTRACT}A`],
    ['the old pattern without a checksum', `C${'A'.repeat(55)}`],
  ]

  it.each(CONTRACT_VARIABLES)(
    'logs %s by name only for a well-shaped value with a bad checksum',
    (name) => {
      const value = changed
      expect(value).toMatch(/^C[A-Z2-7]{55}$/)
      const detail = envSetDetail(
        name,
        value,
        LIVE_WINDOW_ENV_SET[name]!.logForm
      )
      expect(detail).toBe(`env-set ${name}`)
      for (const piece of pieces(value)) expect(detail).not.toContain(piece)
    }
  )

  it('builds a wrong-version value that only the version byte check refuses', () => {
    const value = strkeyWithVersion((2 << 3) | 1, Buffer.alloc(32, 7))
    expect(value).toMatch(/^C[A-Z2-7]{55}$/)
    expect(strkeyWithVersion(2 << 3, Buffer.alloc(32, 7))).toBe(VALID_CONTRACT)
  })

  it.each(CONTRACT_VARIABLES)('accepts a valid contract id for %s', (name) => {
    expect(windowCodes(['env-set', name, VALID_CONTRACT])).toEqual([])
  })

  for (const name of CONTRACT_VARIABLES) {
    it.each(refused)(
      `refuses %s for ${name}, naming no part of it`,
      (_, value) => {
        let message = ''
        try {
          evaluateLiveWindow(
            ['env-set', name, value],
            WINDOW_ENV,
            WINDOW_FACTS,
            WINDOW_FILES
          )
        } catch (error) {
          if (!(error instanceof NetworkGuardError)) throw error
          expect(error.codes).toEqual(['LIVE_WINDOW_OPERATION'])
          message = error.message
        }
        expect(message).toContain(`${name} must be a contract address`)
        for (const piece of pieces(value)) expect(message).not.toContain(piece)
      }
    )
  }
})

/**
 * A name-shaped string built here: 56 characters, an S and upper-case
 * base32, like a secret seed in shape. Not a key: no checksum was made.
 */
const NAME_SHAPED = `S${Array.from(
  { length: 55 },
  (_, i) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[(i * 7 + 3) % 32]
).join('')}`

/** The name-position cases (#931): each puts NAME_SHAPED where a name goes. */
const NAME_POSITION: Array<[string, string[]]> = [
  ['env-set, the string as the name', ['env-set', NAME_SHAPED, 'true']],
  [
    'env-set, the arguments swapped',
    ['env-set', NAME_SHAPED, 'NETWORK_PASSPHRASE'],
  ],
  ['env-remove', ['env-remove', NAME_SHAPED]],
]

describe('window env-set and env-remove: the name position (#931)', () => {
  it('builds a 56-character upper-case base32 string', () => {
    expect(NAME_SHAPED).toMatch(/^S[A-Z2-7]{55}$/)
  })

  it.each(NAME_POSITION)(
    'refuses %s, showing <variable> and no piece of the string',
    (_, args) => {
      let error: unknown = null
      try {
        evaluateLiveWindow(args, WINDOW_ENV, WINDOW_FACTS, WINDOW_FILES)
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(NetworkGuardError)
      const guard = error as NetworkGuardError
      expect(guard.codes).toEqual(['LIVE_WINDOW_OPERATION'])
      expect(guard.message).toContain(
        `${args[0]} is not allowed for "<variable>"`
      )
      for (const piece of pieces(NAME_SHAPED))
        expect(guard.message).not.toContain(piece)
      expect(describeLiveWindowArgs(args)).toBe(`${args[0]} <variable>`)
    }
  )

  // A listed name with other spacing or case is not that name: shown as
  // <variable> in the refusal and the log label (#931 review).
  it.each([
    ['env-set', ' NETWORK_PASSPHRASE', TESTNET_PASSPHRASE],
    ['env-set', 'NETWORK_PASSPHRASE\n', TESTNET_PASSPHRASE],
    ['env-set', 'network_passphrase', TESTNET_PASSPHRASE],
    ['env-set', 'Chain_V2_Enabled', 'true'],
    ['env-remove', ' CORE_CONTRACT_ID '],
    ['env-remove', 'core_contract_id'],
  ])('shows <variable> for %s %j', (operation, name, ...value) => {
    const args = [operation, name, ...value]
    let message = ''
    try {
      evaluateLiveWindow(args, WINDOW_ENV, WINDOW_FACTS, WINDOW_FILES)
    } catch (caught) {
      message = (caught as Error).message
    }
    expect(message).toContain(`${operation} is not allowed for "<variable>"`)
    expect(describeLiveWindowArgs(args)).toBe(`${operation} <variable>`)
  })

  it('shows a listed name, for the operation that lists it only', () => {
    expect(
      describeLiveWindowArgs(['env-set', 'CHAIN_V2_ENABLED', 'true'])
    ).toBe('env-set CHAIN_V2_ENABLED')
    expect(describeLiveWindowArgs(['env-remove', 'CORE_CONTRACT_ID'])).toBe(
      'env-remove CORE_CONTRACT_ID'
    )
    // Listed for env-set, not for env-remove.
    expect(describeLiveWindowArgs(['env-remove', 'CHAIN_V2_ENABLED'])).toBe(
      'env-remove <variable>'
    )
    for (const [args, text] of [
      [
        ['env-set', 'CHAIN_V2_ENABLED', 'yes'],
        'CHAIN_V2_ENABLED must be true or false',
      ],
      [
        ['env-remove', 'CHAIN_V2_ENABLED'],
        'env-remove is not allowed for "<variable>"',
      ],
    ] as Array<[string[], string]>) {
      let message = ''
      try {
        evaluateLiveWindow(args, WINDOW_ENV, WINDOW_FACTS, WINDOW_FILES)
      } catch (caught) {
        message = (caught as Error).message
      }
      expect(message, args.join(' ')).toContain(text)
    }
  })
})

describe('window env-set: own keys only (#928)', () => {
  // Every name Object.prototype holds, __proto__ included.
  const INHERITED = [
    ...new Set([...Object.getOwnPropertyNames(Object.prototype), '__proto__']),
  ]
  // No piece of it can occur in a hex hash, a time or a listed name.
  const VALUE = 'qz7vxk9wj3'

  it('lists the inherited names it tries', () => {
    for (const name of [
      'constructor',
      'isPrototypeOf',
      'toString',
      'valueOf',
      'hasOwnProperty',
      '__proto__',
    ])
      expect(INHERITED).toContain(name)
  })

  it.each(INHERITED)(
    'refuses env-set %s in the parser, naming no part of the value',
    (name) => {
      let error: unknown = null
      try {
        evaluateLiveWindow(
          ['env-set', name, VALUE],
          WINDOW_ENV,
          WINDOW_FACTS,
          WINDOW_FILES
        )
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(NetworkGuardError)
      const guard = error as NetworkGuardError
      expect(guard.codes).toEqual(['LIVE_WINDOW_OPERATION'])
      // The name as typed is not shown: only the placeholder.
      expect(guard.message).toContain('env-set is not allowed for "<variable>"')
      expect(guard.message).not.toContain(name)
      for (const piece of pieces(VALUE))
        expect(guard.message).not.toContain(piece)
    }
  )

  // Exact names only: a listed name with spaces or a line end around it is
  // not that variable (#928 review).
  it.each(
    [' ', '\t', '\n'].flatMap((pad) => [
      `${pad}NETWORK_PASSPHRASE`,
      `NETWORK_PASSPHRASE${pad}`,
      `${pad}CHAIN_V2_ENABLED${pad}`,
    ])
  )('refuses the padded name %j, as typed, with nothing run', (name) => {
    const value = name.includes('NETWORK') ? TESTNET_PASSPHRASE : 'true'
    expect(windowCodes(['env-set', name, value])).toEqual([
      'LIVE_WINDOW_OPERATION',
    ])
  })

  it('still refuses a function name inherited from Object.prototype', () => {
    for (const name of INHERITED)
      expect(functionArgsRefusal(name, {}), name).toBe(
        'that function is not allowed'
      )
  })
})

describe('window approval: value format', () => {
  it('parses deployment, commit, start and end', () => {
    const parsed = parseLiveWindowApproval(WINDOW_VALUE)
    expect(parsed).toEqual({
      approval: {
        deployment: LIVE,
        commit: RELEASE,
        start: new Date('2026-12-15T02:00:00Z'),
        end: new Date('2026-12-15T05:00:00Z'),
        hours: 3,
      },
    })
  })

  it('treats an empty value as unset: refused as before', () => {
    expect(parseLiveWindowApproval('')).toHaveProperty(
      'refusal.code',
      'LIVE_WINDOW_INVALID'
    )
    expect(windowCodes(null, { [LIVE_WINDOW_APPROVAL_ENV]: '' })).toEqual([
      'LIVE_BACKEND_DEPLOY',
    ])
  })

  it.each([
    ['padded', ` ${WINDOW_VALUE}`],
    ['trailing newline', `${WINDOW_VALUE}\n`],
    ['upper-case deployment', WINDOW_VALUE.toUpperCase()],
    ['short commit', `${LIVE}@${RELEASE.slice(0, 12)}@2026-12-15T02:00Z+3h`],
    [
      'upper-case commit',
      `${LIVE}@${RELEASE.toUpperCase()}@2026-12-15T02:00Z+3h`,
    ],
    ['no time zone', `${LIVE}@${RELEASE}@2026-12-15T02:00+3h`],
    ['offset time zone', `${LIVE}@${RELEASE}@2026-12-15T02:00+01:00+3h`],
    ['date only', `${LIVE}@${RELEASE}@2026-12-15+3h`],
    ['impossible date', `${LIVE}@${RELEASE}@2026-02-30T02:00Z+3h`],
    ['impossible hour', `${LIVE}@${RELEASE}@2026-12-15T24:00Z+3h`],
    ['zero hours', `${LIVE}@${RELEASE}@2026-12-15T02:00Z+0h`],
    ['over the maximum', `${LIVE}@${RELEASE}@2026-12-15T02:00Z+5h`],
    ['minutes duration', `${LIVE}@${RELEASE}@2026-12-15T02:00Z+90m`],
    ['missing duration', `${LIVE}@${RELEASE}@2026-12-15T02:00Z`],
    ['deployment only', LIVE],
    ['typed deployment', `dev:${LIVE}@${RELEASE}@2026-12-15T02:00Z+3h`],
    ['extra field', `${WINDOW_VALUE}@x`],
    ['yes', 'yes'],
  ])('refuses a malformed value (%s)', (_label, value) => {
    expect(parseLiveWindowApproval(value)).toHaveProperty(
      'refusal.code',
      'LIVE_WINDOW_INVALID'
    )
    expect(windowCodes(null, { [LIVE_WINDOW_APPROVAL_ENV]: value })).toEqual([
      'LIVE_WINDOW_INVALID',
    ])
  })

  it(`accepts at most ${LIVE_WINDOW_MAX_HOURS} hours`, () => {
    expect(LIVE_WINDOW_MAX_HOURS).toBe(4)
    expect(
      parseLiveWindowApproval(`${LIVE}@${RELEASE}@2026-12-15T02:00Z+4h`)
    ).toHaveProperty('approval.hours', 4)
  })
})

describe('window approval: the allowed operations', () => {
  it('passes the dry check with no operation', () => {
    const decision = evaluateLiveWindow(null, WINDOW_ENV, WINDOW_FACTS)
    expect(decision.request).toBeNull()
    expect(decision.guard).toEqual({
      network: 'TESTNET',
      convexDeployments: [LIVE],
      liveBackendApproved: false,
      liveWindowApproved: true,
    })
  })

  it.each([
    [['deploy-dry-run'], ['deploy', '--dry-run']],
    [['deploy'], ['deploy']],
    [
      ['export', '/backups/stage0.zip'],
      ['export', '--include-file-storage', '--path', '/backups/stage0.zip'],
    ],
    [
      ['import', EXISTING_RESTORE],
      ['import', '--replace-all', '-y', EXISTING_RESTORE],
    ],
    [
      ['env-set', 'CHAIN_V2_ENABLED', 'true'],
      ['env', 'set', 'CHAIN_V2_ENABLED', 'true'],
    ],
    [
      ['env-set', 'CHAIN_V1_PREPARES_ENABLED', 'false'],
      ['env', 'set', 'CHAIN_V1_PREPARES_ENABLED', 'false'],
    ],
    [
      ['env-set', 'NETWORK_PASSPHRASE', TESTNET_PASSPHRASE],
      ['env', 'set', 'NETWORK_PASSPHRASE', TESTNET_PASSPHRASE],
    ],
    [
      ['env-set', 'STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org'],
      ['env', 'set', 'STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org'],
    ],
    [
      ['env-set', 'CORE_CONTRACT_ID', VALID_CONTRACT],
      ['env', 'set', 'CORE_CONTRACT_ID', VALID_CONTRACT],
    ],
    [
      ['env-set', 'CHAIN_EPOCH', 'testnet-2026-12-15'],
      ['env', 'set', 'CHAIN_EPOCH', 'testnet-2026-12-15'],
    ],
    [
      ['env-remove', 'INDEXER_START_LEDGER'],
      ['env', 'remove', 'INDEXER_START_LEDGER'],
    ],
    [
      ['convex-run', 'chain/backfill:setContractVersionV1', '{"table":"tips"}'],
      ['run', 'chain/backfill:setContractVersionV1', '{"table":"tips"}'],
    ],
    [
      ['convex-run', 'chain/config:getChainConfig'],
      ['run', 'chain/config:getChainConfig', '{}'],
    ],
    [['pause'], null],
    [['resume'], null],
  ])('allows %j', (args, convexArgs) => {
    const decision = evaluateLiveWindow(
      args,
      WINDOW_ENV,
      WINDOW_FACTS,
      WINDOW_FILES
    )
    expect(decision.request?.convexArgs ?? null).toEqual(convexArgs)
    expect(decision.guard.liveWindowApproved).toBe(true)
  })

  it('allows every listed function and no other', () => {
    const needsArgs = [
      'chain/backfill:setContractVersionV1',
      'earningsTotalsBackfill:reset',
      'chain/indexer:replayFrom',
      'chain/indexer:ingestBackfill',
      'chain/tabReconcile:run',
      'auth:applyEmailKey',
      'testAccounts:setTestAccount',
    ]
    for (const fn of LIVE_WINDOW_FUNCTIONS) {
      expect(windowCodes(['convex-run', fn])).toEqual(
        needsArgs.includes(fn) ? ['LIVE_WINDOW_OPERATION'] : []
      )
    }
    expect(LIVE_WINDOW_FUNCTIONS).toEqual([
      'chain/config:getChainConfig',
      'articleImageHosts:countImageHosts',
      'chain/config:refreshChainConfig',
      'chain/tabReadiness:read',
      'chain/indexer:redispatch',
      'chain/backfill:setContractVersionV1',
      'chain/tabClaims:seedClaimRecords',
      'chain/tabClaims:recomputeCollected',
      'chain/tabReconcile:run',
      'earningsTotalsBackfill:dryRun',
      'earningsTotalsBackfill:progress',
      'earningsTotalsBackfill:retryFailed',
      'earningsTotalsBackfill:reset',
      'chain/indexer:replayFrom',
      'chain/indexer:ingestBackfill',
      'auth:applyEmailKey',
      'testAccounts:setTestAccount',
    ])
    expect(LIVE_WINDOW_OPERATIONS).toEqual([
      'deploy-dry-run',
      'deploy',
      'export',
      'import',
      'env-set',
      'env-remove',
      'convex-run',
      'pause',
      'resume',
    ])
  })
})

const CURSOR = 'eyJjdXJzb3IiOiJhYmMifQ=='
const READER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const ROW_ID = 'k57a1b2c3d4e5f6g7h8j9k0m1n2p3q4r'

/** The refusal message of a window evaluation, or '' when it is allowed. */
function windowMessage(args: string[]): string {
  try {
    evaluateLiveWindow(args, WINDOW_ENV, WINDOW_FACTS, WINDOW_FILES)
    return ''
  } catch (error) {
    if (error instanceof NetworkGuardError) return error.message
    throw error
  }
}

describe('window approval: every runbook command', () => {
  it.each([
    ['chain/config:getChainConfig', undefined],
    // Stage 1, step 4 (read-only image host count).
    ['articleImageHosts:countImageHosts', undefined],
    ['articleImageHosts:countImageHosts', '{}'],
    // Stage 3.
    ['chain/config:refreshChainConfig', undefined],
    // Stage 6, before the switch-on (#692).
    ['chain/tabReadiness:read', undefined],
    ['chain/tabReadiness:read', '{}'],
    ['chain/indexer:redispatch', undefined],
    ['chain/indexer:redispatch', '{"limit":500}'],
    // Stage 4.
    ['chain/backfill:setContractVersionV1', '{"table":"tips"}'],
    ['chain/backfill:setContractVersionV1', '{"table":"tips","apply":true}'],
    [
      'chain/backfill:setContractVersionV1',
      `{"table":"articleNFTs","cursor":"${CURSOR}"}`,
    ],
    ['chain/tabClaims:seedClaimRecords', '{}'],
    ['chain/tabClaims:seedClaimRecords', '{"apply": true}'],
    ['chain/tabClaims:seedClaimRecords', `{"apply":true,"cursor":"${CURSOR}"}`],
    ['chain/tabClaims:recomputeCollected', '{}'],
    ['chain/tabClaims:recomputeCollected', `{"cursor":null}`],
    [
      'chain/tabClaims:recomputeCollected',
      `{"apply":true,"note":"Incident 12: claim counted twice","userId":"${ROW_ID}"}`,
    ],
    // Chain runbook, "Stale settlement reserves", step 3 (the apply).
    [
      'chain/tabReconcile:run',
      `{"reader":"${READER}","apply":true,"note":"Ticket 451: TabSettled lost in a gap"}`,
    ],
    // Stage 5A.
    ['earningsTotalsBackfill:dryRun', '{}'],
    ['earningsTotalsBackfill:dryRun', `{"cursor":"${CURSOR}"}`],
    ['earningsTotalsBackfill:dryRun', '{"limit":50}'],
    ['earningsTotalsBackfill:progress', undefined],
    ['earningsTotalsBackfill:retryFailed', '{}'],
    ['earningsTotalsBackfill:retryFailed', `{"id":"${ROW_ID}"}`],
    // Rollback and section 6.2.
    ['earningsTotalsBackfill:reset', '{"mode":"restart"}'],
    ['earningsTotalsBackfill:reset', '{"mode":"remove"}'],
    ['chain/indexer:replayFrom', '{"fromLedger": 123456}'],
    ['chain/indexer:replayFrom', '{"fromLedger":123456,"gapBackfilled":true}'],
    ['chain/indexer:ingestBackfill', '{"events":[{"id":"0001"}]}'],
    // Email normalization window: one account per call.
    ['auth:applyEmailKey', `{"accountId":"${ROW_ID}"}`],
  ])('allows convex-run %s %s', (fn, json) => {
    const args =
      json === undefined ? ['convex-run', fn] : ['convex-run', fn, json]
    const decision = evaluateLiveWindow(
      args,
      WINDOW_ENV,
      WINDOW_FACTS,
      WINDOW_FILES
    )
    const expected = JSON.stringify(json === undefined ? {} : JSON.parse(json))
    expect(decision.request?.convexArgs).toEqual(['run', fn, expected])
    expect(decision.request?.detail.startsWith(`convex-run ${fn} {`)).toBe(true)
    expect(decision.guard.liveWindowApproved).toBe(true)
  })

  it('logs a public chain number only for ledger arguments (#859)', () => {
    // Extend this list only for an argument that is a ledger number.
    const ALLOWED = ['chain/indexer:replayFrom.fromLedger']
    const chainNumbers = [
      ...Object.entries(LIVE_WINDOW_FUNCTION_SHAPES).map(
        ([fn, shape]) => [fn, shape.args] as const
      ),
      ...Object.entries(LIVE_READ_FUNCTIONS).map(
        ([fn, entry]) => [fn, entry.args] as const
      ),
    ].flatMap(([fn, args]) =>
      Object.entries(args)
        .filter(([, check]) => check.logForm.kind === 'chain-number')
        .map(([name]) => `${fn}.${name}`)
    )
    expect(chainNumbers).toEqual(ALLOWED)
  })

  it('gives every env-set variable a log form: the value for a switch only (#859)', () => {
    expect(
      Object.fromEntries(
        Object.entries(LIVE_WINDOW_ENV_SET).map(([name, check]) => [
          name,
          check.logForm,
        ])
      )
    ).toEqual({
      NETWORK_PASSPHRASE: 'value',
      STELLAR_RPC_URL: 'name',
      CHAIN_V2_ENABLED: 'value',
      CHAIN_V1_PREPARES_ENABLED: 'value',
      SETTLEMENT_ENABLED: 'value',
      CHAIN_EPOCH: 'epoch',
      CORE_CONTRACT_ID: 'contract-id',
      TAB_CONTRACT_ID: 'contract-id',
      NFT_CONTRACT_ID: 'contract-id',
      TOKEN_CONTRACT_ID: 'contract-id',
      INDEXER_START_LEDGER: 'ledger-number',
      TAB_DAILY_LIMIT: 'amount-limit',
      TAB_TIP_MAX: 'amount-limit',
      OPS_USER_IDS: 'name',
      EARNINGS_TOTALS_REBUILD_ENABLED: 'value',
      INTERNAL_ACCOUNT_EMAIL_DOMAINS: 'name',
    })
  })

  it('fails closed on a log form it does not know (#859)', () => {
    const withForm = (logForm: unknown) =>
      Object.assign(() => null, { logForm }) as unknown as ArgCheck
    const shape = {
      known: withForm({ kind: 'value' }),
      ledger: withForm({ kind: 'chain-number' }),
      hidden: withForm({ kind: 'placeholder', text: '<id>' }),
      // Only a cast can make a form the type does not list.
      unknown: withForm({ kind: 'future-form' }),
      missing: withForm({}),
    }
    expect(
      logSafeArgs(shape, {
        known: true,
        ledger: 4123456,
        hidden: 'MARKER-ID',
        unknown: 'MARKER-UNKNOWN',
        missing: 'MARKER-MISSING',
      })
    ).toBe(
      JSON.stringify({
        known: true,
        ledger: 4123456,
        hidden: '<id>',
        unknown: UNKNOWN_FORM_PLACEHOLDER,
        missing: UNKNOWN_FORM_PLACEHOLDER,
      })
    )
    expect(UNKNOWN_FORM_PLACEHOLDER).toBe('<hidden>')
    expect(envSetDetail('SETTLEMENT_ENABLED', 'true', 'value')).toBe(
      'env-set SETTLEMENT_ENABLED=true'
    )
    expect(envSetDetail('OPS_USER_IDS', 'markerid', 'name')).toBe(
      'env-set OPS_USER_IDS'
    )
    expect(
      envSetDetail(
        'OPS_USER_IDS',
        'markerid',
        'future-form' as unknown as EnvCheck['logForm']
      )
    ).toBe('env-set OPS_USER_IDS')
  })

  it('never gives a secret a value form (#859)', () => {
    // The tab secrets stay in the dashboard. If either is ever listed here,
    // it must log its name only; so must anything that looks secret.
    for (const name of ['TAB_SETTLER_SECRET', 'TAB_ACCEPTOR_SECRET']) {
      expect(LIVE_WINDOW_ENV_SET[name]?.logForm ?? 'name', name).toBe('name')
    }
    for (const [name, check] of Object.entries(LIVE_WINDOW_ENV_SET)) {
      if (/SECRET|PASSWORD|PRIVATE|_KEY$/.test(name)) {
        expect(check.logForm, name).toBe('name')
      }
    }
  })

  it('logs a public env value only in its strict shape (#859)', () => {
    const contract = StrKey.encodeContract(Buffer.alloc(32, 7))
    const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7))
    const badChecksum = `${contract.slice(0, -1)}${contract.endsWith('A') ? 'B' : 'A'}`
    const cases: Array<[EnvCheck['logForm'], string, boolean]> = [
      ['contract-id', contract, true],
      ['contract-id', badChecksum, false],
      ['contract-id', `CMARKER${'A'.repeat(49)}`, false],
      ['contract-id', account, false],
      ['contract-id', contract.toLowerCase(), false],
      ['ledger-number', '4123456', true],
      ['ledger-number', '0', false],
      ['ledger-number', '007', false],
      ['ledger-number', '+7', false],
      ['ledger-number', '-7', false],
      ['ledger-number', '1e5', false],
      ['ledger-number', ' 7', false],
      ['ledger-number', '7.0', false],
      ['ledger-number', '1'.repeat(20), false],
      ['amount-limit', '5000', true],
      ['amount-limit', '05000', false],
      ['amount-limit', '5,000', false],
      ['epoch', 'testnet-2026-12-15', true],
      ['epoch', 'mainnet-2026', false],
      ['epoch', 'testnet-Upper', false],
      ['epoch', `testnet-${'a'.repeat(41)}`, false],
    ]
    for (const [form, value, logged] of cases) {
      expect(envSetDetail('VAR', value, form), `${form} ${value}`).toBe(
        logged ? `env-set VAR=${value}` : 'env-set VAR'
      )
    }
  })

  it('logs an integer only when its range is small (#859)', () => {
    expect(integer(1, 500).logForm).toEqual({ kind: 'value' })
    expect(integer(1, 1000).logForm).toEqual({ kind: 'value' })
    expect(integer(1, 1001).logForm).toEqual({
      kind: 'placeholder',
      text: '<number>',
    })
    expect(integer(1, 2 ** 32 - 1).logForm).toEqual({
      kind: 'placeholder',
      text: '<number>',
    })
  })

  it('logs a choice list only when it is small (#859)', () => {
    const choices = (n: number) =>
      Array.from({ length: n }, (_, i) => `choice${i}`)
    expect(oneOf(...choices(16)).logForm).toEqual({ kind: 'value' })
    expect(() => oneOf(...choices(17))).toThrow('1 to 16 values')
    expect(() => oneOf()).toThrow('1 to 16 values')
  })

  it('gives every argument of both tools a log form, and logs closed values only (#859)', () => {
    // A new entry or argument fails here until its log form is listed.
    const forms = (args: Record<string, { logForm: unknown }>) =>
      Object.fromEntries(
        Object.entries(args).map(([name, check]) => [name, check.logForm])
      )
    const value = { kind: 'value' }
    const shown = (text: string) => ({ kind: 'placeholder', text })
    expect(
      Object.fromEntries(
        Object.entries(LIVE_WINDOW_FUNCTION_SHAPES).map(([fn, shape]) => [
          fn,
          forms(shape.args),
        ])
      )
    ).toEqual({
      'chain/config:getChainConfig': {},
      'articleImageHosts:countImageHosts': {},
      'chain/config:refreshChainConfig': {},
      'chain/tabReadiness:read': {},
      'chain/indexer:redispatch': { limit: value },
      'chain/backfill:setContractVersionV1': {
        table: value,
        apply: value,
        cursor: shown('<cursor>'),
      },
      'chain/tabClaims:seedClaimRecords': {
        apply: value,
        cursor: shown('<cursor>'),
      },
      'chain/tabClaims:recomputeCollected': {
        apply: value,
        note: shown('<note>'),
        userId: shown('<id>'),
        cursor: shown('<cursor>'),
      },
      'chain/tabReconcile:run': {
        reader: shown('<address>'),
        apply: value,
        note: shown('<note>'),
      },
      'earningsTotalsBackfill:dryRun': {
        cursor: shown('<cursor>'),
        limit: value,
      },
      'earningsTotalsBackfill:progress': {},
      'earningsTotalsBackfill:retryFailed': { id: shown('<id>') },
      'earningsTotalsBackfill:reset': { mode: value },
      'chain/indexer:replayFrom': {
        fromLedger: { kind: 'chain-number' },
        gapBackfilled: value,
      },
      'chain/indexer:ingestBackfill': { events: shown('<events>') },
      'auth:applyEmailKey': { accountId: shown('<id>') },
      'testAccounts:setTestAccount': {
        userId: shown('<id>'),
        email: shown('<address>'),
        isTestAccount: value,
      },
    })
    expect(
      Object.fromEntries(
        Object.entries(LIVE_READ_FUNCTIONS).map(([fn, entry]) => [
          fn,
          forms(entry.args),
        ])
      )
    ).toEqual({
      'chain/tabReconcile:run': { reader: shown('<address>') },
      'chain/config:getChainConfig': {},
      'earningsTotalsBackfill:progress': {},
      'auth:planEmailKeys': { paginationOpts: shown('<page>') },
      'articleImageHosts:countImageHosts': {},
      'userFieldLimits:countUserFieldsOverLimit': {},
      'userFieldLimits:countUserCopiesOverLimit': {},
      'unpublishedRows:countUnpublishedArticleRows': {},
    })
  })

  it('allows the writer totals rebuild switch, as true or false only', () => {
    expect(
      windowCodes(['env-set', 'EARNINGS_TOTALS_REBUILD_ENABLED', 'true'])
    ).toEqual([])
    expect(
      windowCodes(['env-set', 'EARNINGS_TOTALS_REBUILD_ENABLED', 'false'])
    ).toEqual([])
    expect(
      evaluateLiveWindow(
        ['env-set', 'EARNINGS_TOTALS_REBUILD_ENABLED', 'true'],
        WINDOW_ENV,
        WINDOW_FACTS,
        WINDOW_FILES
      ).request?.convexArgs
    ).toEqual(['env', 'set', 'EARNINGS_TOTALS_REBUILD_ENABLED', 'true'])
    for (const value of ['TRUE', 'yes', '1', ' true', '']) {
      expect(
        windowCodes(['env-set', 'EARNINGS_TOTALS_REBUILD_ENABLED', value])
      ).toEqual(['LIVE_WINDOW_OPERATION'])
    }
    expect(
      windowCodes(['env-remove', 'EARNINGS_TOTALS_REBUILD_ENABLED'])
    ).toEqual(['LIVE_WINDOW_OPERATION'])
  })

  it.each([
    'chain/tabClaims:seedClaimRecord',
    'chain/tabClaims:seedclaimrecords',
    'tabClaims:seedClaimRecords',
    'chain/tabClaims:recomputeCollected ',
    'chain/indexer:redispatchPending',
    'chain/indexer:Redispatch',
    'earningsTotalsBackfill:run',
    'earningsTotalsBackfill:resetPage',
    'earningsTotalsBackfill:dryrun',
    'earningsTotalsBackfill:progress:',
    'authorEarningsBackfill:run2',
    // Retired with their modules (#818).
    'legacyTipCleanup:run',
    'authorEarningsBackfill:run',
    'testAccounts:create',
  ])('refuses the near-miss function %j', (fn) => {
    expect(windowCodes(['convex-run', fn, '{}'])).toEqual([
      'LIVE_WINDOW_OPERATION',
    ])
    expect(windowMessage(['convex-run', fn, '{}'])).toContain(
      'not allowed for that function'
    )
  })

  it.each([
    ['EARNINGS_TOTALS_REBUILD_ENABLE', 'true'],
    ['EARNINGS_TOTAL_REBUILD_ENABLED', 'true'],
    ['earnings_totals_rebuild_enabled', 'true'],
    ['TAB_SETTLER_SECRET', 'S'],
    ['TAB_ACCEPTOR_SECRET', 'S'],
    ['ARWEAVE_WALLET_KEY', '{}'],
    ['ARWEAVE_ENABLED', 'true'],
  ])('refuses env-set for the near-miss or secret name %s', (name, value) => {
    expect(windowCodes(['env-set', name, value])).toEqual([
      'LIVE_WINDOW_OPERATION',
    ])
  })

  it.each([
    // Unknown or misspelled argument names.
    ['chain/tabClaims:seedClaimRecords', '{"Apply":true}', 'is not allowed'],
    [
      'chain/tabClaims:seedClaimRecords',
      '{"apply":true,"limit":5000}',
      'is not allowed',
    ],
    [
      'chain/tabClaims:recomputeCollected',
      '{"apply":true}',
      'apply needs a note',
    ],
    [
      'chain/tabClaims:recomputeCollected',
      '{"apply":"true","note":"x"}',
      'must be true or false',
    ],
    [
      'chain/tabClaims:recomputeCollected',
      '{"userId":"../../x"}',
      'must be a document ID',
    ],
    [
      'chain/tabClaims:recomputeCollected',
      '{"note":"line\\nbreak"}',
      'printable note',
    ],
    ['chain/indexer:redispatch', '{"limit":501}', 'from 1 to 500'],
    ['chain/indexer:redispatch', '{"limit":0}', 'from 1 to 500'],
    ['chain/indexer:redispatch', '{"limit":1.5}', 'from 1 to 500'],
    ['earningsTotalsBackfill:dryRun', '{"limit":51}', 'from 1 to 50'],
    ['earningsTotalsBackfill:dryRun', '{"cursor":42}', 'page cursor'],
    ['earningsTotalsBackfill:progress', '{"all":true}', 'allowed: none'],
    ['articleImageHosts:countImageHosts', '{"cursor":null}', 'allowed: none'],
    ['chain/tabReadiness:read', '{"verbose":true}', 'allowed: none'],
    [
      'earningsTotalsBackfill:retryFailed',
      '{"id":42}',
      'must be a document ID',
    ],
    ['earningsTotalsBackfill:reset', '{}', 'needs the argument "mode"'],
    [
      'earningsTotalsBackfill:reset',
      '{"mode":"wipe"}',
      'one of restart, remove',
    ],
    [
      'chain/backfill:setContractVersionV1',
      '{"table":"users"}',
      'one of tips, highlightTips, articleNFTs',
    ],
    [
      'chain/backfill:setContractVersionV1',
      '{"apply":true}',
      'needs the argument "table"',
    ],
    ['chain/indexer:replayFrom', '{"fromLedger":"1"}', 'must be an integer'],
    ['chain/indexer:replayFrom', '{"fromLedger":-1}', 'must be an integer'],
    ['chain/indexer:ingestBackfill', '{"events":[]}', 'event objects'],
    ['chain/indexer:ingestBackfill', '{"events":["x"]}', 'event objects'],
    ['chain/config:getChainConfig', '{"__proto__":{"x":1}}', 'is not allowed'],
  ])('refuses %s with %s', (fn, json, reason) => {
    expect(windowCodes(['convex-run', fn, json])).toEqual([
      'LIVE_WINDOW_OPERATION',
    ])
    expect(windowMessage(['convex-run', fn, json])).toContain(reason)
  })

  it('does not echo a refused argument value', () => {
    const message = windowMessage([
      'convex-run',
      'chain/tabClaims:recomputeCollected',
      '{"note":"SECRET-NOTE\\u0000","apply":true}',
    ])
    expect(message).toContain('printable note')
    expect(message).not.toContain('SECRET-NOTE')
  })
})

describe('window approval: the email lookup key step', () => {
  it.each([
    // Missing, extra or malformed arguments.
    undefined,
    '{}',
    `{"accountId":"${ROW_ID}","to":"reader@example.test"}`,
    `{"accountId":"${ROW_ID}","userId":"${ROW_ID}"}`,
    '{"accountId":"Reader@Example.test"}',
    '{"accountId":42}',
    `{"accountIds":["${ROW_ID}"]}`,
  ])('refuses apply with %s', (json) => {
    const args =
      json === undefined
        ? ['convex-run', 'auth:applyEmailKey']
        : ['convex-run', 'auth:applyEmailKey', json]
    expect(windowCodes(args)).toEqual(['LIVE_WINDOW_OPERATION'])
  })

  it('refuses the plan and near names in the window', () => {
    for (const fn of [
      'auth:planEmailKeys',
      'auth:applyemailkey',
      'auth:applyEmailKey ',
      'auth:applyEmailNormalization',
    ]) {
      expect(
        windowCodes(['convex-run', fn, `{"accountId":"${ROW_ID}"}`])
      ).toEqual(['LIVE_WINDOW_OPERATION'])
    }
  })
})

// Reserved example addresses only (RFC 2606 and RFC 6761).
const QA_EMAIL = 'qa-flag@example.test'
const QA_USER = 'j97f3k2m8n4p6q1r5s7t9v0w2x4y6z8a'

describe('window approval: the test account flag', () => {
  const FN = 'testAccounts:setTestAccount'
  const flag = (json: string | undefined) =>
    windowCodes(
      json === undefined ? ['convex-run', FN] : ['convex-run', FN, json]
    )

  it.each([
    [`{"userId":"${QA_USER}","isTestAccount":true}`, '<id>', 'userId'],
    [`{"email":"${QA_EMAIL}","isTestAccount":true}`, '<address>', 'email'],
    // Key order does not matter.
    [`{"isTestAccount":true,"email":"${QA_EMAIL}"}`, '<address>', 'email'],
  ])('allows %s', (json, placeholder, key) => {
    const decision = evaluateLiveWindow(
      ['convex-run', FN, json],
      WINDOW_ENV,
      WINDOW_FACTS,
      WINDOW_FILES
    )
    // The Convex call gets the real arguments; the detail gets neither.
    expect(decision.request?.convexArgs).toEqual([
      'run',
      FN,
      JSON.stringify(JSON.parse(json)),
    ])
    expect(decision.request?.detail).toBe(
      `convex-run ${FN} {"${key}":"${placeholder}","isTestAccount":true}`
    )
  })

  it.each([
    // The flag: literally true, and always present.
    [`{"userId":"${QA_USER}","isTestAccount":false}`, 'must be true'],
    [`{"email":"${QA_EMAIL}","isTestAccount":false}`, 'must be true'],
    [`{"userId":"${QA_USER}"}`, 'needs the argument "isTestAccount"'],
    [`{"email":"${QA_EMAIL}"}`, 'needs the argument "isTestAccount"'],
    [`{"userId":"${QA_USER}","isTestAccount":"true"}`, 'must be true'],
    [`{"userId":"${QA_USER}","isTestAccount":1}`, 'must be true'],
    [`{"userId":"${QA_USER}","isTestAccount":null}`, 'must be true'],
    // Exactly one of userId and email.
    [
      `{"userId":"${QA_USER}","email":"${QA_EMAIL}","isTestAccount":true}`,
      'exactly one of userId and email',
    ],
    ['{"isTestAccount":true}', 'exactly one of userId and email'],
    // No other key.
    [
      `{"userId":"${QA_USER}","isTestAccount":true,"note":"QA"}`,
      'argument <name> is not allowed',
    ],
    [
      `{"accountId":"${QA_USER}","isTestAccount":true}`,
      'argument <name> is not allowed',
    ],
    // A string ID and a well-formed address only.
    ['{"userId":42,"isTestAccount":true}', 'must be a document ID'],
    ['{"userId":"Not-An-Id","isTestAccount":true}', 'must be a document ID'],
    [`{"userId":["${QA_USER}"],"isTestAccount":true}`, 'must be a document ID'],
    ['{"email":42,"isTestAccount":true}', 'must be an email address'],
    [
      `{"email":["${QA_EMAIL}"],"isTestAccount":true}`,
      'must be an email address',
    ],
    ['{"email":"","isTestAccount":true}', 'must be an email address'],
    ['{"email":"qa-flag","isTestAccount":true}', 'must be an email address'],
    [
      '{"email":"@example.test","isTestAccount":true}',
      'must be an email address',
    ],
    ['{"email":"qa-flag@","isTestAccount":true}', 'must be an email address'],
    [
      '{"email":"qa-flag@example","isTestAccount":true}',
      'must be an email address',
    ],
    [
      '{"email":"qa-flag@@example.test","isTestAccount":true}',
      'must be an email address',
    ],
    [
      '{"email":"qa@flag@example.test","isTestAccount":true}',
      'must be an email address',
    ],
    [
      '{"email":"qa flag@example.test","isTestAccount":true}',
      'must be an email address',
    ],
    [
      '{"email":"qa-flag@example..test","isTestAccount":true}',
      'must be an email address',
    ],
    [
      '{"email":"qa-flag@example.test.","isTestAccount":true}',
      'must be an email address',
    ],
    [
      '{"email":"qa-fläg@example.test","isTestAccount":true}',
      'must be an email address',
    ],
    [
      '{"email":"qa-flag@example.test\\n","isTestAccount":true}',
      'must be an email address',
    ],
    [
      `{"email":"${'q'.repeat(243)}@example.test","isTestAccount":true}`,
      'must be an email address',
    ],
  ])('refuses %s', (json, reason) => {
    expect(flag(json)).toEqual(['LIVE_WINDOW_OPERATION'])
    expect(windowMessage(['convex-run', FN, json])).toContain(reason)
  })

  it('refuses no arguments, and allows 254 characters', () => {
    expect(flag(undefined)).toEqual(['LIVE_WINDOW_OPERATION'])
    expect(
      flag(`{"email":"${'q'.repeat(241)}@example.test","isTestAccount":true}`)
    ).toEqual([])
  })

  it('never echoes a refused address or ID', () => {
    for (const json of [
      '{"email":"MARKER qa-flag@example.test","isTestAccount":true}',
      '{"email":"MARKER@@example.test","isTestAccount":true}',
      '{"email":"MARKER@example.test","isTestAccount":false}',
      '{"email":"MARKER@example.test","userId":"markermarkermarker","isTestAccount":true}',
      '{"userId":"MARKER","isTestAccount":true}',
      '{"userId":"markermarkermarker","isTestAccount":"MARKER"}',
    ]) {
      const message = windowMessage(['convex-run', FN, json])
      expect(message).toContain('LIVE_WINDOW_OPERATION')
      expect(message.toLowerCase()).not.toContain('marker')
      const label = describeLiveWindowArgs(['convex-run', FN, json])
      expect(label).toBe(`convex-run ${FN}`)
    }
  })

  it('keeps the address and ID out of the lock label and the warning', () => {
    for (const json of [
      `{"email":"${QA_EMAIL}","isTestAccount":true}`,
      `{"userId":"${QA_USER}","isTestAccount":true}`,
    ]) {
      const args = ['convex-run', FN, json]
      expect(describeLiveWindowArgs(args)).toBe(`convex-run ${FN}`)
      const decision = evaluateLiveWindow(
        args,
        WINDOW_ENV,
        WINDOW_FACTS,
        WINDOW_FILES
      )
      const warning = liveWindowWarning(decision, WINDOW_FACTS.now)
      expect(warning).toContain(`Operation:  convex-run ${FN}`)
      for (const secret of [QA_EMAIL, QA_USER]) {
        expect(warning).not.toContain(secret)
      }
    }
  })
})

describe('window approval: the tab reconciliation apply', () => {
  const apply = (json: string) =>
    windowCodes(['convex-run', 'chain/tabReconcile:run', json])

  it('allows the apply with a reader and a note only', () => {
    expect(
      apply(`{"note":"Ticket 1","apply":true,"reader":"${READER}"}`)
    ).toEqual([])
  })

  it.each([
    // The dry run is a read-only operation, not a window step.
    `{"reader":"${READER}"}`,
    `{"reader":"${READER}","apply":false,"note":"Ticket 1"}`,
    `{"reader":"${READER}","note":"Ticket 1"}`,
    // An apply always carries its note.
    `{"reader":"${READER}","apply":true}`,
    `{"reader":"${READER}","apply":true,"note":""}`,
    `{"reader":"${READER}","apply":true,"note":"${'x'.repeat(501)}"}`,
    `{"reader":"${READER}","apply":true,"note":"tab\tnote"}`,
    `{"reader":"${READER}","apply":true,"note":"caf\u00e9"}`,
    `{"reader":"${READER}","apply":true,"note":1}`,
    `{"reader":"${READER}","apply":"true","note":"Ticket 1"}`,
    `{"reader":"${READER}","apply":1,"note":"Ticket 1"}`,
    // One pair only, or extra keys: not on the list.
    `{"reader":"${READER}","apply":true,"note":"Ticket 1","keyId":1}`,
    `{"reader":"${READER}","apply":true,"note":"Ticket 1","writer":"${READER}"}`,
    `{"reader":"${READER}","apply":true,"note":"Ticket 1","dryRun":false}`,
    // Readers that are not account addresses.
    `{"reader":"${READER.toLowerCase()}","apply":true,"note":"Ticket 1"}`,
    `{"reader":"${READER.slice(0, 54)}XF","apply":true,"note":"Ticket 1"}`,
    `{"reader":"C${READER.slice(1)}","apply":true,"note":"Ticket 1"}`,
    `{"apply":true,"note":"Ticket 1"}`,
    '{}',
  ])('refuses %s', (json) => {
    expect(apply(json)).toEqual(['LIVE_WINDOW_OPERATION'])
  })

  it('refuses the v1 stuck-tip recovery, removed from the backend after the cutover', () => {
    for (const fn of [
      'reconcileTips:recoverStuckPendingArticleTips',
      'reconcileTips:recoverStuckPendingHighlightTips',
    ]) {
      expect(windowCodes(['convex-run', fn])).toEqual(['LIVE_WINDOW_OPERATION'])
    }
  })

  it('refuses the functions it calls', () => {
    for (const fn of [
      'chain/tabReconcile:reconcile',
      'chain/tabReconcile:snapshot',
    ]) {
      expect(windowCodes(['convex-run', fn, '{}'])).toEqual([
        'LIVE_WINDOW_OPERATION',
      ])
    }
  })
})

describe('window approval: refusals', () => {
  it('leaves a deploy-kind run without it refused as before', () => {
    expect(
      windowCodes(['deploy'], { [LIVE_WINDOW_APPROVAL_ENV]: undefined })
    ).toEqual(['LIVE_BACKEND_DEPLOY'])
    expect(
      guardError(() =>
        assertScriptConvexDeployAllowed('push', {
          ...WINDOW_ENV,
          [LIVE_WINDOW_APPROVAL_ENV]: undefined,
        })
      ).codes
    ).toEqual(['LIVE_BACKEND_DEPLOY'])
  })

  it('does not let the operational approval open deploy-kind work', () => {
    expect(
      windowCodes(['deploy'], {
        [LIVE_WINDOW_APPROVAL_ENV]: undefined,
        [LIVE_BACKEND_APPROVAL_ENV]: LIVE,
      })
    ).toEqual(['APPROVAL_NOT_FOR_DEPLOY', 'LIVE_BACKEND_DEPLOY'])
    expect(
      windowCodes(['deploy'], { [LIVE_BACKEND_APPROVAL_ENV]: LIVE })
    ).toEqual(['APPROVAL_NOT_FOR_DEPLOY'])
  })

  it('refuses when HEAD is not the approved commit', () => {
    expect(windowCodes(['deploy'], {}, { head: 'b'.repeat(40) })).toEqual([
      'LIVE_WINDOW_COMMIT',
    ])
    expect(windowCodes(['deploy'], {}, { head: null })).toEqual([
      'LIVE_WINDOW_COMMIT',
    ])
  })

  it('refuses a dirty or unreadable checkout, or another working directory', () => {
    expect(windowCodes(['deploy'], {}, { dirty: true })).toEqual([
      'LIVE_WINDOW_DIRTY',
    ])
    expect(windowCodes(['deploy'], {}, { dirty: null })).toEqual([
      'LIVE_WINDOW_DIRTY',
    ])
    expect(windowCodes(['deploy'], {}, { cwdRoot: '/work/other' })).toEqual([
      'LIVE_WINDOW_DIRTY',
    ])
    expect(windowCodes(['deploy'], {}, { cwdRoot: null })).toEqual([
      'LIVE_WINDOW_DIRTY',
    ])
  })

  it('refuses before the start and from the end of the window', () => {
    expect(
      windowCodes(['deploy'], {}, { now: new Date('2026-12-15T01:59:59Z') })
    ).toEqual(['LIVE_WINDOW_NOT_STARTED'])
    expect(
      windowCodes(['deploy'], {}, { now: new Date('2026-12-15T05:00:00Z') })
    ).toEqual(['LIVE_WINDOW_EXPIRED'])
    expect(
      windowCodes(['deploy'], {}, { now: new Date('2027-01-01T00:00:00Z') })
    ).toEqual(['LIVE_WINDOW_EXPIRED'])
    expect(
      windowCodes(['deploy'], {}, { now: new Date('2026-12-15T04:59:59Z') })
    ).toEqual([])
  })

  it('refuses an approval found in a .env file or a committed file', () => {
    expect(
      windowCodes(['deploy'], {}, { envFileHits: [`${CHECKOUT}/.env.local`] })
    ).toEqual(['LIVE_WINDOW_IN_FILE'])
    expect(
      windowCodes(['deploy'], {}, { committedHits: ['docs/notes.md'] })
    ).toEqual(['LIVE_WINDOW_IN_FILE'])
  })

  it('refuses an approval for any deployment other than the live one', () => {
    for (const name of [ALLOWED, OTHER]) {
      expect(
        windowCodes(['deploy'], {
          [LIVE_WINDOW_APPROVAL_ENV]: `${name}@${RELEASE}@2026-12-15T02:00Z+3h`,
        })
      ).toEqual([
        // The window check and the shared guard each refuse the name.
        'LIVE_WINDOW_INVALID',
        'LIVE_WINDOW_CREDENTIAL',
        'LIVE_WINDOW_INVALID',
        'LIVE_WINDOW_OTHER_TARGET',
      ])
    }
  })

  it('refuses a deploy key for another deployment or of production type', () => {
    expect(
      windowCodes(['deploy'], { CONVEX_DEPLOY_KEY: `dev:${ALLOWED}|k` })
    ).toEqual(['LIVE_WINDOW_CREDENTIAL', 'LIVE_WINDOW_OTHER_TARGET'])
    expect(
      windowCodes(['deploy'], { CONVEX_DEPLOY_KEY: `prod:${LIVE}|k` })
    ).toEqual([
      'LIVE_WINDOW_CREDENTIAL',
      'PROD_CONVEX_TYPE',
      'LIVE_BACKEND_DEPLOY',
    ])
    expect(
      windowCodes(['deploy'], { CONVEX_DEPLOY_KEY: `prod:${OTHER}|k` })
    ).toEqual(['LIVE_WINDOW_CREDENTIAL', 'LIVE_WINDOW_OTHER_TARGET'])
    expect(windowCodes(['deploy'], { CONVEX_DEPLOY_KEY: undefined })).toEqual([
      'LIVE_WINDOW_CREDENTIAL',
      'UNKNOWN_CONVEX',
    ])
  })

  it('refuses every other Convex target in the same shell', () => {
    expect(
      windowCodes(['deploy'], { CONVEX_DEPLOYMENT: `dev:${LIVE}` })
    ).toEqual(['LIVE_WINDOW_OTHER_TARGET'])
    expect(
      windowCodes(['deploy'], { CONVEX_DEPLOYMENT: `dev:${ALLOWED}` })
    ).toEqual(['LIVE_WINDOW_OTHER_TARGET', 'LIVE_WINDOW_OTHER_TARGET'])
    expect(
      windowCodes(['deploy'], {
        NEXT_PUBLIC_CONVEX_URL: `https://${ALLOWED}.convex.cloud`,
      })
    ).toEqual(['LIVE_WINDOW_OTHER_TARGET'])
    expect(
      windowCodes(['deploy'], { CONVEX_URL: 'http://127.0.0.1:3210' })
    ).toEqual(['LIVE_WINDOW_OTHER_TARGET'])
    expect(
      windowCodes(['deploy'], {
        CONVEX_SELF_HOSTED_URL: 'http://127.0.0.1:3210',
      })
    ).toEqual(['LIVE_WINDOW_OTHER_TARGET', 'LIVE_WINDOW_OTHER_TARGET'])
    // The live URL itself may stay set.
    expect(
      windowCodes(['deploy'], {
        NEXT_PUBLIC_CONVEX_URL: `https://${LIVE}.convex.cloud`,
      })
    ).toEqual([])
  })

  it('refuses LOCAL mode', () => {
    const codes = windowCodes(['deploy'], {
      [NETWORK_GUARD_OPT_IN_ENV]: 'local',
      NEXT_PUBLIC_STELLAR_NETWORK: 'LOCAL',
    })
    expect(codes).toEqual(
      expect.arrayContaining(['LOCAL_LIVE_APPROVAL', 'LOCAL_CLOUD_CONVEX'])
    )
  })

  it('refuses mainnet in every form, approval or not', () => {
    const cases: Array<Record<string, string>> = [
      { NEXT_PUBLIC_STELLAR_NETWORK: 'MAINNET' },
      { NEXT_PUBLIC_STELLAR_NETWORK: 'PUBLIC' },
      { NEXT_PUBLIC_STELLAR_NETWORK: 'mainnet' },
      { STELLAR_NETWORK: 'MAINNET' },
      ...MAINNET_PASSPHRASE_FORMS.map((p) => ({ NETWORK_PASSPHRASE: p })),
      ...MAINNET_PASSPHRASE_FORMS.map((p) => ({
        NEXT_PUBLIC_NETWORK_PASSPHRASE: p,
      })),
      ...MAINNET_RPC_FORMS.map((u) => ({ STELLAR_RPC_URL: u })),
      ...MAINNET_RPC_FORMS.map((u) => ({ NEXT_PUBLIC_HORIZON_URL: u })),
    ]
    for (const env of cases) {
      const codes = windowCodes(['deploy'], env)
      expect(codes.length, JSON.stringify(env)).toBeGreaterThan(0)
      expect(
        codes.some((c) =>
          [
            'NOT_TESTNET',
            'CONFLICTING_NETWORK',
            'MAINNET_PASSPHRASE',
            'MAINNET_URL',
          ].includes(c)
        ),
        JSON.stringify(env)
      ).toBe(true)
    }
    expect(
      windowCodes(['deploy'], { NEXT_PUBLIC_STELLAR_NETWORK: undefined })
    ).toEqual(['MISSING_NETWORK'])
    expect(
      windowCodes(['deploy'], { [NETWORK_GUARD_OPT_IN_ENV]: undefined })
    ).toEqual(['MISSING_OPT_IN'])
  })

  it.each([
    [['unknown']],
    [['convex-dev']],
    [['deploy', '--prod']],
    [['deploy-dry-run', '--url', 'https://example.convex.cloud']],
    [['convex-run', 'testAccounts:setTestAccount', '{}']],
    [['convex-run', 'earningsTotalsBackfill:run']],
    [['convex-run', 'articleImageHosts:imageHostPage', '{"cursor":null}']],
    [['convex-run', 'chain/tabReadiness:getTabReadiness', '{}']],
    [['convex-run', 'chain/backfill:setContractVersionV1', '[1]']],
    [['convex-run', 'chain/backfill:setContractVersionV1', '{bad']],
    [['env-set', 'TAB_SETTLER_SECRET', 'S...']],
    [['env-set', 'ARWEAVE_ENABLED', 'true']],
    [['env-set', 'STELLAR_NETWORK', 'PUBLIC']],
    [['env-set', 'STELLAR_NETWORK', 'testnet']],
    [['env-set', 'NETWORK_PASSPHRASE', MAINNET_PASSPHRASE]],
    [['env-set', 'STELLAR_RPC_URL', 'https://mainnet.sorobanrpc.com']],
    [['env-set', 'HORIZON_URL', 'https://horizon.stellar.org']],
    [['env-set', 'HORIZON_URL', 'https://horizon-testnet.stellar.org']],
    [['env-set', 'STELLAR_NETWORK', 'TESTNET']],
    [['env-set', 'STELLAR_RPC_URL', 'http://soroban-testnet.stellar.org']],
    [['env-set', 'STELLAR_RPC_URL', 'https://rpc.example.org']],
    [['env-set', 'CHAIN_V2_ENABLED', 'yes']],
    [['env-set', 'CORE_CONTRACT_ID', 'GABC']],
    [['env-set', 'CHAIN_EPOCH', 'mainnet-1']],
    [['env-set', 'CHAIN_V2_ENABLED']],
    [['env-remove', 'STELLAR_NETWORK']],
    [['export', `${CHECKOUT}/snapshot.zip`]],
    [['export', '/backups/stage0.tar']],
    [['export', EXISTING_RESTORE]],
    [['import', '/backups/missing.zip']],
    [['import', `${CHECKOUT}/restore.zip`]],
    [['pause', 'now']],
  ])('refuses the request %j', (args) => {
    expect(windowCodes(args)).toEqual(['LIVE_WINDOW_OPERATION'])
  })

  it('reports every refusal at once', () => {
    expect(
      windowCodes(
        ['convex-dev'],
        { NEXT_PUBLIC_STELLAR_NETWORK: 'MAINNET' },
        { head: null, dirty: true, now: new Date('2027-01-01T00:00:00Z') }
      )
    ).toEqual([
      'LIVE_WINDOW_EXPIRED',
      'LIVE_WINDOW_COMMIT',
      'LIVE_WINDOW_DIRTY',
      'LIVE_WINDOW_OPERATION',
      'NOT_TESTNET',
    ])
  })
})

describe('window approval: restore archive binding', () => {
  const OTHER_DIGEST = 'd'.repeat(64)

  it('reports the approved digest for the import', () => {
    const decision = evaluateLiveWindow(
      ['import', EXISTING_RESTORE],
      WINDOW_ENV,
      WINDOW_FACTS,
      WINDOW_FILES
    )
    expect(decision.request).toMatchObject({
      sha256: RESTORE_DIGEST,
      // The base name only, never the folder.
      detail: `import restore.zip sha256:${RESTORE_DIGEST}`,
    })
  })

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['digest only', `sha256:${RESTORE_DIGEST}`],
    ['no algorithm', `${LIVE}@${RESTORE_DIGEST}`],
    ['short digest', `${LIVE}@sha256:${RESTORE_DIGEST.slice(1)}`],
    ['upper-case digest', `${LIVE}@sha256:${RESTORE_DIGEST.toUpperCase()}`],
    ['padded', ` ${LIVE}@sha256:${RESTORE_DIGEST}`],
    ['another deployment', `${ALLOWED}@sha256:${RESTORE_DIGEST}`],
    ['another archive', `${LIVE}@sha256:${OTHER_DIGEST}`],
  ])('refuses an import when the binding is %s', (_label, value) => {
    expect(
      windowCodes(['import', EXISTING_RESTORE], {
        [LIVE_WINDOW_RESTORE_ENV]: value,
      })
    ).toEqual(['LIVE_WINDOW_RESTORE'])
  })

  it('names the reason: no binding, or a malformed one', () => {
    const message = (value: string | undefined) =>
      guardError(() =>
        evaluateLiveWindow(
          ['import', EXISTING_RESTORE],
          { ...WINDOW_ENV, [LIVE_WINDOW_RESTORE_ENV]: value },
          WINDOW_FACTS,
          WINDOW_FILES
        )
      ).message
    expect(message(undefined)).toContain(
      `import needs ${LIVE_WINDOW_RESTORE_ENV}`
    )
    for (const value of [
      `${LIVE}@sha256:${RESTORE_DIGEST.toUpperCase()}`,
      `${LIVE}@sha256:${RESTORE_DIGEST.slice(1)}`,
      ` ${LIVE}@sha256:${RESTORE_DIGEST}`,
    ]) {
      expect(message(value)).toContain('is not in the format')
    }
  })

  it('refuses an archive that cannot be read', () => {
    expect(() =>
      evaluateLiveWindow(
        ['import', EXISTING_RESTORE],
        WINDOW_ENV,
        WINDOW_FACTS,
        {
          exists: WINDOW_FILES.exists,
          sha256: () => {
            throw new Error('EACCES')
          },
        }
      )
    ).toThrow(/LIVE_WINDOW_RESTORE/)
  })

  it('needs no binding for the other operations', () => {
    expect(
      windowCodes(['export', '/backups/stage0.zip'], {
        [LIVE_WINDOW_RESTORE_ENV]: undefined,
      })
    ).toEqual([])
  })
})

describe('window approval: shared guard input', () => {
  const WINDOW_INPUT: NetworkGuardInput = {
    ...SAFE,
    kind: 'deploy',
    convexUrls: [],
    convexDeployment: undefined,
    convexDeployKey: `dev:${LIVE}|k`,
    liveWindowDeployment: LIVE,
  }

  it('opens only the named live deployment for deploy-kind work', () => {
    expect(codesFor(WINDOW_INPUT)).toEqual([])
    expect(
      codesFor({ ...WINDOW_INPUT, liveWindowDeployment: undefined })
    ).toEqual(['LIVE_BACKEND_DEPLOY'])
    expect(
      codesFor({ ...WINDOW_INPUT, liveWindowDeployment: ALLOWED })
    ).toEqual(['LIVE_WINDOW_INVALID', 'LIVE_WINDOW_OTHER_TARGET'])
  })

  it('never applies to operational runs', () => {
    expect(codesFor({ ...WINDOW_INPUT, kind: 'operational' })).toEqual([
      'LIVE_WINDOW_NOT_FOR_TOOL',
      'LIVE_BACKEND_NOT_APPROVED',
    ])
  })

  it('never opens a production-type deployment', () => {
    expect(
      codesFor({ ...WINDOW_INPUT, convexDeployKey: `prod:${LIVE}|k` })
    ).toEqual(['PROD_CONVEX_TYPE', 'LIVE_BACKEND_DEPLOY'])
  })

  it('never relaxes control 1', () => {
    expect(
      codesFor({
        ...WINDOW_INPUT,
        stellarNetworks: ['MAINNET'],
        networkPassphrase: MAINNET_PASSPHRASE,
        stellarUrls: ['https://horizon.stellar.org'],
      })
    ).toEqual(['NOT_TESTNET', 'MAINNET_PASSPHRASE', 'MAINNET_URL'])
  })
})

describe('window approval: other tools refuse it', () => {
  const withWindow = { ...SCRIPT_ENV, [LIVE_WINDOW_APPROVAL_ENV]: WINDOW_VALUE }

  it('refuses operational, Stellar-only and deploy-kind script runs', () => {
    expect(
      guardError(() => assertScriptTestnetOnly('script', withWindow)).codes
    ).toEqual(['LIVE_WINDOW_NOT_FOR_TOOL'])
    expect(
      guardError(() =>
        assertScriptStellarTestnetOnly('contracts', {
          [NETWORK_GUARD_OPT_IN_ENV]: 'testnet',
          NEXT_PUBLIC_STELLAR_NETWORK: 'TESTNET',
          [LIVE_WINDOW_APPROVAL_ENV]: WINDOW_VALUE,
        })
      ).codes
    ).toEqual(['LIVE_WINDOW_NOT_FOR_TOOL'])
    expect(
      guardError(() => assertScriptConvexDeployAllowed('push', withWindow))
        .codes
    ).toEqual(['LIVE_WINDOW_NOT_FOR_TOOL'])
    expect(
      guardError(() => checkConvexDev(['--once'], withWindow)).codes
    ).toEqual(['LIVE_WINDOW_NOT_FOR_TOOL'])
  })

  it('keeps a live deploy through guard:convex refused', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(runNetworkGuardCli(['--convex'], WINDOW_ENV)).toBe(1)
    const message = String(errors.mock.calls[0]?.[0])
    expect(message).toContain('LIVE_BACKEND_DEPLOY')
    expect(message).toContain('LIVE_WINDOW_NOT_FOR_TOOL')
    expect(message).not.toContain('key-material')
    vi.restoreAllMocks()
  })
})

describe('window approval: backend guards on the live deployment', () => {
  const LIVE_BACKEND_ENV = {
    STELLAR_NETWORK: 'TESTNET',
    CONVEX_CLOUD_URL: `https://${LIVE}.convex.cloud`,
    [LIVE_WINDOW_APPROVAL_ENV]: WINDOW_VALUE,
  }

  it('lets payment paths run on the live backend with STELLAR_NETWORK=TESTNET', () => {
    expect(assertBackendTestnet(LIVE_BACKEND_ENV)).toBe('TESTNET')
  })

  it('keeps maintenance and fixture guards refusing the live backend', () => {
    expect(
      guardError(() => assertNonProductionBackend('seed', LIVE_BACKEND_ENV))
        .codes
    ).toEqual(['LIVE_BACKEND_DEPLOY'])
  })
})

/** A run lock for CLI tests: records calls, and can be held or stale. */
function testLock(
  events: string[] = [],
  mode: 'free' | 'busy' | 'takeover' = 'free'
) {
  return (request: {
    operation: string
    deployment: string
    takeOver: boolean
  }) => {
    events.push(
      `lock ${request.deployment} ${request.operation}${request.takeOver ? ' take-over' : ''}`
    )
    if (mode === 'busy') {
      throw new NetworkGuardError('live run lock', [
        {
          code: 'LIVE_LOCK_BUSY',
          message:
            'Another live run holds it: live-read read chain/config:getChainConfig, pid 4242 on host-a (user op) since 2026-12-15T02:59:00.000Z.',
        },
      ])
    }
    const holder = {
      tool: 'live-window' as const,
      operation: request.operation,
      deployment: request.deployment,
      pid: 1,
      host: 'host-a',
      user: 'op',
      startedAt: '2026-12-15T03:00:00.000Z',
      nonce: 'n',
    }
    return {
      holder,
      replaced:
        mode === 'takeover'
          ? { ...holder, tool: 'live-read' as const, pid: 4242 }
          : null,
      release: () => {
        events.push('release')
      },
    }
  }
}

describe('window CLI', () => {
  afterEach(() => vi.restoreAllMocks())

  function cli(
    argv: string[],
    options: {
      env?: Record<string, string | undefined>
      facts?: Partial<LiveWindowFacts>
      dryRunOutput?: string
      logFails?: boolean
      spawn?: (args: string[]) => void
      stage?: (file: string) => { path: string; cleanup: () => void }
      buildFails?: boolean
      lock?: 'free' | 'busy' | 'takeover'
    } = {}
  ) {
    const spawned: string[][] = []
    const built: string[] = []
    const locked: string[] = []
    const logged: LiveWindowLogEntry[] = []
    const out: string[] = []
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        out.push(args.map(String).join(' '))
      })
    }
    const code = runLiveWindowCli(
      argv,
      { ...WINDOW_ENV, ...options.env },
      {
        facts: () => ({ ...WINDOW_FACTS, ...options.facts }),
        build: () => {
          built.push('build')
          if (options.buildFails) {
            throw new NetworkGuardError('live window build', [
              { code: 'LIVE_WINDOW_BUILD', message: 'cannot build' },
            ])
          }
          return { tree: 'f'.repeat(40) }
        },
        close: () => {
          built.push('close')
        },
        spawn: (args, capture) => {
          spawned.push(args)
          options.spawn?.(args)
          return {
            status: 0,
            output: capture
              ? (options.dryRunOutput ??
                `Deploying code to deployment:\nhttps://${LIVE}.convex.cloud\n`)
              : '',
          }
        },
        log: (entry) => {
          if (options.logFails) {
            throw new NetworkGuardError('live window log', [
              { code: 'LIVE_WINDOW_LOG', message: 'cannot write' },
            ])
          }
          logged.push(entry)
        },
        sha256: sha256File,
        stage: options.stage ?? stageRestoreCopy,
        lock: testLock(locked, options.lock),
      }
    )
    return { code, spawned, logged, built, locked, out: out.join('\n') }
  }

  it('takes the run lock before the build and releases it after, also on failure', () => {
    const ok = cli(['run', 'env-set', 'CHAIN_V2_ENABLED', 'true'])
    expect(ok.code).toBe(0)
    expect(ok.locked).toEqual([
      `lock ${LIVE} env-set CHAIN_V2_ENABLED`,
      'release',
    ])
    const failed = cli(['run', 'deploy'], { buildFails: true })
    expect(failed.locked).toEqual([`lock ${LIVE} deploy`, 'release'])
    // Dashboard steps and dry checks send nothing and take no lock.
    expect(cli(['run', 'pause']).locked).toEqual([])
    expect(cli(['check', 'deploy']).locked).toEqual([])
  })

  it('refuses a contract id with a wrong checksum before any backend call, logging the name only (#877)', () => {
    const changed = `${VALID_CONTRACT.slice(0, 20)}${VALID_CONTRACT[20] === 'A' ? 'B' : 'A'}${VALID_CONTRACT.slice(21)}`
    const result = cli(['run', 'env-set', 'TAB_CONTRACT_ID', changed])
    expect(result.code).toBe(1)
    expect(result.locked).toEqual([])
    expect(result.built).toEqual([])
    expect(result.spawned).toEqual([])
    expect(result.logged.map((e) => [e.event, e.operation, e.codes])).toEqual([
      ['refused', 'env-set TAB_CONTRACT_ID', ['LIVE_WINDOW_OPERATION']],
    ])
    const texts = [result.out, JSON.stringify(result.logged)]
    for (const text of texts)
      for (const piece of pieces(changed)) expect(text).not.toContain(piece)
    // The valid id goes through, and the log holds it in its strict shape.
    const ok = cli(['run', 'env-set', 'TAB_CONTRACT_ID', VALID_CONTRACT])
    expect(ok.code).toBe(0)
    expect(ok.spawned).toEqual([
      ['env', 'set', 'TAB_CONTRACT_ID', VALID_CONTRACT],
    ])
  })

  it.each([
    ...new Set([...Object.getOwnPropertyNames(Object.prototype), '__proto__']),
  ])(
    'refuses env-set %s before the lock, the build and any command (#928)',
    (name) => {
      const value = 'qz7vxk9wj3'
      for (const command of ['run', 'check']) {
        const result = cli([command, 'env-set', name, value])
        expect(result.code, command).toBe(1)
        // The standard refusal, not another check's reason.
        expect(result.out, command).toContain('env-set is not allowed for')
        expect(result.locked, command).toEqual([])
        expect(result.built, command).toEqual([])
        expect(result.spawned, command).toEqual([])
        expect(
          result.logged.map((e) => [e.event, e.operation, e.codes]),
          command
        ).toEqual([
          ['refused', 'env-set <variable>', ['LIVE_WINDOW_OPERATION']],
        ])
        const texts = [result.out, JSON.stringify(result.logged)]
        for (const text of texts)
          for (const piece of pieces(value))
            expect(text, command).not.toContain(piece)
      }
    }
  )

  it.each(NAME_POSITION)(
    'refuses %s in the CLI before the lock, the build and any command (#931)',
    (_, args) => {
      for (const command of ['run', 'check']) {
        const result = cli([command, ...args])
        expect(result.code, command).toBe(1)
        expect(result.out, command).toContain(
          `${args[0]} is not allowed for "<variable>"`
        )
        expect(result.locked, command).toEqual([])
        expect(result.built, command).toEqual([])
        expect(result.spawned, command).toEqual([])
        expect(
          result.logged.map((e) => [e.event, e.operation, e.codes]),
          command
        ).toEqual([
          ['refused', `${args[0]} <variable>`, ['LIVE_WINDOW_OPERATION']],
        ])
        for (const text of [result.out, JSON.stringify(result.logged)])
          for (const piece of pieces(NAME_SHAPED))
            expect(text, command).not.toContain(piece)
      }
    }
  )

  it('logs a listed name for an env-remove it runs (#931)', () => {
    const result = cli(['run', 'env-remove', 'CORE_CONTRACT_ID'])
    expect(result.code).toBe(0)
    expect(result.logged.map((e) => e.operation)).toContain(
      'env-remove CORE_CONTRACT_ID'
    )
  })

  it('runs nothing while another live run holds the lock', () => {
    const result = cli(['run', 'deploy'], { lock: 'busy' })
    expect(result.code).toBe(1)
    expect(result.built).toEqual([])
    expect(result.spawned).toEqual([])
    expect(result.out).toContain('LIVE_LOCK_BUSY')
    expect(result.out).toContain('pid 4242 on host-a')
    expect(result.logged.map((e) => [e.event, e.codes ?? []])).toEqual([
      ['refused', ['LIVE_LOCK_BUSY']],
    ])
  })

  it('logs a takeover, and passes --take-over-lock on', () => {
    const result = cli(
      ['run', '--take-over-lock', 'env-set', 'CHAIN_V2_ENABLED', 'true'],
      { lock: 'takeover' }
    )
    expect(result.code).toBe(0)
    expect(result.locked[0]).toBe(
      `lock ${LIVE} env-set CHAIN_V2_ENABLED take-over`
    )
    const takeover = result.logged.find((e) => e.event === 'takeover')
    expect(takeover?.replaced).toContain('live-read')
    expect(result.spawned).toEqual([['env', 'set', 'CHAIN_V2_ENABLED', 'true']])
    // The flag is only read right after `run`.
    expect(cli(['run', 'deploy', '--take-over-lock']).code).toBe(1)
  })

  it('builds once per run from the approved commit, and runs nothing when the build fails', () => {
    const failed = cli(['run', 'deploy'], { buildFails: true })
    expect(failed.code).toBe(1)
    expect(failed.spawned).toEqual([])
    expect(failed.built).toEqual(['build', 'close'])
    expect(failed.logged.map((e) => [e.event, e.codes ?? []])).toEqual([
      ['allowed', []],
      ['finished', ['LIVE_WINDOW_BUILD']],
    ])
    expect(failed.out).toContain('Nothing was run.')
    // No build in dry mode or for a dashboard step.
    for (const argv of [['check'], ['check', 'deploy'], ['run', 'pause']]) {
      expect(cli(argv).built).toEqual([])
    }
  })

  it('check is a dry mode: no Convex call, one log line', () => {
    const result = cli(['check'])
    expect(result.code).toBe(0)
    expect(result.spawned).toEqual([])
    expect(result.out).toContain('Dry mode')
    expect(result.out).toContain('chain/backfill:setContractVersionV1')
    expect(result.logged).toEqual([
      {
        event: 'check',
        operation: 'check',
        deployment: LIVE,
        commit: RELEASE,
        windowEnd: '2026-12-15T05:00:00.000Z',
      },
    ])
  })

  it('check evaluates one operation', () => {
    expect(cli(['check', 'env-set', 'CHAIN_V2_ENABLED', 'true']).code).toBe(0)
    expect(cli(['check', 'env-set', 'TAB_SETTLER_SECRET', 'x']).code).toBe(1)
  })

  it('run prints the warning, logs, and runs the built command', () => {
    const result = cli(['run', 'env-set', 'CHAIN_V2_ENABLED', 'true'])
    expect(result.code).toBe(0)
    expect(result.spawned).toEqual([['env', 'set', 'CHAIN_V2_ENABLED', 'true']])
    for (const text of [
      LIVE,
      RELEASE,
      // A switch logs its value (#859).
      'env-set CHAIN_V2_ENABLED=true',
      '2026-12-15T05:00:00.000Z',
    ]) {
      expect(result.out).toContain(text)
    }
    expect(result.logged.map((e) => e.event)).toEqual([
      'allowed',
      'built',
      'finished',
    ])
    expect(result.logged[1]).toMatchObject({ tree: 'f'.repeat(40) })
    // One build per run, removed at the end.
    expect(result.built).toEqual(['build', 'close'])
    expect(JSON.stringify(result.logged)).not.toContain('key-material')
    expect(result.out).not.toContain('key-material')
  })

  it('deploy pushes only after a dry run that names the approved deployment', () => {
    expect(cli(['run', 'deploy']).spawned).toEqual([
      ['deploy', '--dry-run'],
      ['deploy'],
    ])
    for (const output of [
      `https://${ALLOWED}.convex.cloud`,
      `https://${LIVE}.convex.cloud https://${ALLOWED}.convex.cloud`,
      'no url',
    ]) {
      const result = cli(['run', 'deploy'], { dryRunOutput: output })
      expect(result.code).toBe(1)
      expect(result.spawned).toEqual([['deploy', '--dry-run']])
    }
  })

  it('runs nothing when refused, and logs the refusal', () => {
    const result = cli(['run', 'deploy'], { facts: { dirty: true } })
    expect(result.code).toBe(1)
    expect(result.spawned).toEqual([])
    expect(result.logged).toEqual([
      expect.objectContaining({
        event: 'refused',
        codes: ['LIVE_WINDOW_DIRTY'],
      }),
    ])
  })

  it('never logs or prints a refused value', () => {
    for (const argv of [
      ['run', 'env-set', 'TAB_SETTLER_SECRET', 'SSECRETVALUE'],
      ['run', 'env-set', 'CHAIN_V2_ENABLED', 'SSECRETVALUE'],
      ['check', 'convex-run', 'SSECRETVALUE:run'],
      ['run', 'SSECRETVALUE'],
      ['run', 'import', '/backups/SSECRETVALUE.zip'],
    ]) {
      const result = cli(argv)
      expect(result.code).toBe(1)
      expect(result.out).not.toContain('SSECRETVALUE')
      expect(JSON.stringify(result.logged)).not.toContain('SSECRETVALUE')
    }
    // An unlisted name is not shown either: only a listed one is (#931).
    expect(cli(['run', 'env-set', 'TAB_SETTLER_SECRET', 'x']).logged).toEqual([
      expect.objectContaining({ operation: 'env-set <variable>' }),
    ])
  })

  it('runs nothing when the log cannot be written', () => {
    const result = cli(['run', 'deploy'], { logFails: true })
    expect(result.code).toBe(1)
    expect(result.spawned).toEqual([])
  })

  it('records pause and resume without running a command', () => {
    const result = cli(['run', 'pause'])
    expect(result.code).toBe(0)
    expect(result.spawned).toEqual([])
    expect(result.logged.map((e) => e.event)).toEqual(['allowed', 'dashboard'])
  })

  describe('restore archives (synthetic files, stub Convex CLI)', () => {
    const dirs: string[] = []
    function archives() {
      const dir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'live-window-restore-'))
      )
      dirs.push(dir)
      const stage0 = path.join(dir, 'stage0.zip')
      const rebuilt = path.join(dir, 'restore.zip')
      fs.writeFileSync(stage0, 'PK synthetic stage 0 snapshot\n')
      fs.writeFileSync(rebuilt, 'PK synthetic rebuilt restore file\n')
      return { dir, stage0, rebuilt, digest: sha256File(rebuilt) }
    }
    afterEach(() => {
      for (const dir of dirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('imports a private copy of the approved archive and logs its digest', () => {
      const { rebuilt, digest } = archives()
      const seen: Array<{ file: string; digest: string }> = []
      const result = cli(['run', 'import', rebuilt], {
        env: { [LIVE_WINDOW_RESTORE_ENV]: `${LIVE}@sha256:${digest}` },
        spawn: (args) => {
          const file = args[3] as string
          seen.push({ file, digest: sha256File(file) })
        },
      })
      expect(result.code).toBe(0)
      expect(result.spawned).toHaveLength(1)
      expect(result.spawned[0]?.slice(0, 3)).toEqual([
        'import',
        '--replace-all',
        '-y',
      ])
      expect(seen[0]?.digest).toBe(digest)
      expect(seen[0]?.file).not.toBe(rebuilt)
      expect(fs.existsSync(seen[0]?.file as string)).toBe(false)
      expect(result.logged).toEqual([
        expect.objectContaining({ event: 'allowed', sha256: digest }),
        expect.objectContaining({ event: 'built', sha256: digest }),
        expect.objectContaining({
          event: 'finished',
          sha256: digest,
          exitCode: 0,
        }),
      ])
      expect(result.out).toContain(`sha256:${digest}`)
    })

    it('refuses the stage 0 export in place of the reviewed restore file', () => {
      const { stage0, digest } = archives()
      const result = cli(['run', 'import', stage0], {
        env: { [LIVE_WINDOW_RESTORE_ENV]: `${LIVE}@sha256:${digest}` },
      })
      expect(result.code).toBe(1)
      expect(result.spawned).toEqual([])
      expect(result.logged).toEqual([
        expect.objectContaining({
          event: 'refused',
          operation: 'import',
          codes: ['LIVE_WINDOW_RESTORE'],
        }),
      ])
    })

    it('imports nothing when the archive changes after the check', () => {
      const { dir, rebuilt, digest } = archives()
      const result = cli(['run', 'import', rebuilt], {
        env: { [LIVE_WINDOW_RESTORE_ENV]: `${LIVE}@sha256:${digest}` },
        stage: () => {
          const copy = path.join(dir, 'swapped.zip')
          fs.writeFileSync(copy, 'PK swapped after the check\n')
          return { path: copy, cleanup: () => fs.rmSync(copy) }
        },
      })
      expect(result.code).toBe(1)
      expect(result.spawned).toEqual([])
      expect(result.logged.at(-1)).toMatchObject({
        event: 'finished',
        codes: ['LIVE_WINDOW_RESTORE'],
      })
    })

    it('logs the digest of a finished export', () => {
      const { dir } = archives()
      const target = path.join(dir, 'after-incident.zip')
      const result = cli(['run', 'export', target], {
        spawn: (args) => fs.writeFileSync(args[3] as string, 'PK export\n'),
      })
      expect(result.code).toBe(0)
      expect(result.logged.at(-1)).toMatchObject({
        event: 'finished',
        sha256: sha256File(target),
      })
    })
  })

  describe('the test account flag: no address or ID in any output', () => {
    const FN = 'testAccounts:setTestAccount'
    const SECRETS = [QA_EMAIL, QA_USER, 'qa-flag', 'example.test']

    /** Every line the run printed, logged (as written) or locked with. */
    function rendered(result: ReturnType<typeof cli>): string {
      return [
        result.out,
        ...result.logged.map((entry) =>
          formatLiveWindowLogLine(entry, WINDOW_FACTS.now)
        ),
        ...result.locked,
      ].join('\n')
    }

    function expectNoSecret(text: string) {
      for (const secret of SECRETS) expect(text).not.toContain(secret)
    }

    it.each([
      ['email', `{"email":"${QA_EMAIL}","isTestAccount":true}`, '<address>'],
      ['userId', `{"userId":"${QA_USER}","isTestAccount":true}`, '<id>'],
    ])(
      'by %s: check, run, lock, build failure and takeover',
      (key, json, placeholder) => {
        const shown = `convex-run ${FN} {"${key}":"${placeholder}","isTestAccount":true}`
        const runs = {
          check: cli(['check', 'convex-run', FN, json]),
          run: cli(['run', 'convex-run', FN, json]),
          busy: cli(['run', 'convex-run', FN, json], { lock: 'busy' }),
          takeover: cli(['run', '--take-over-lock', 'convex-run', FN, json], {
            lock: 'takeover',
          }),
          buildFails: cli(['run', 'convex-run', FN, json], {
            buildFails: true,
          }),
          logFails: cli(['run', 'convex-run', FN, json], { logFails: true }),
        }
        for (const [name, result] of Object.entries(runs)) {
          expectNoSecret(rendered(result))
          for (const entry of result.logged) {
            expect([shown, `convex-run ${FN}`], name).toContain(entry.operation)
          }
        }
        expect(runs.check.code).toBe(0)
        expect(runs.check.out).toContain(`Operation allowed: ${shown}`)
        expect(runs.check.logged.map((e) => e.operation)).toEqual([shown])
        expect(runs.run.code).toBe(0)
        expect(runs.run.out).toContain(`Operation:  ${shown}`)
        expect(runs.run.locked).toEqual([
          `lock ${LIVE} convex-run ${FN}`,
          'release',
        ])
        expect(runs.run.logged.map((e) => [e.event, e.operation])).toEqual([
          ['allowed', shown],
          ['built', shown],
          ['finished', shown],
        ])
        // Only the Convex call itself carries the real arguments.
        expect(runs.run.spawned).toEqual([
          ['run', FN, JSON.stringify(JSON.parse(json))],
        ])
        expect(runs.busy.logged.map((e) => [e.event, e.operation])).toEqual([
          ['refused', shown],
        ])
        expect(runs.takeover.logged.map((e) => e.event)).toContain('takeover')
        expect(runs.buildFails.logged.at(-1)).toMatchObject({
          event: 'finished',
          operation: shown,
        })
        expect(runs.logFails.code).toBe(1)
        expect(runs.logFails.spawned).toEqual([])
      }
    )

    it('a refused request: printed, logged and locked without the address', () => {
      for (const json of [
        `{"email":"${QA_EMAIL}","isTestAccount":false}`,
        `{"email":"${QA_EMAIL}","userId":"${QA_USER}","isTestAccount":true}`,
        '{"email":"qa-flag@@example.test","isTestAccount":true}',
        `{"userId":"${QA_USER}","isTestAccount":true,"to":"${QA_EMAIL}"}`,
      ]) {
        for (const argv of [
          ['check', 'convex-run', FN, json],
          ['run', 'convex-run', FN, json],
        ]) {
          const result = cli(argv)
          expect(result.code).toBe(1)
          expect(result.spawned).toEqual([])
          expect(result.locked).toEqual([])
          expect(result.logged.map((e) => [e.event, e.operation])).toEqual([
            ['refused', `convex-run ${FN}`],
          ])
          expectNoSecret(rendered(result))
        }
      }
    })
  })

  describe('run log: no open value in any output (#859)', () => {
    // Every open value below carries "marker" (or is READER or the ledger
    // 987654321), so one search finds any that leaks.
    const MARK_ID = 'markeridzz00000000000000000000zz'
    const MARK_NOTE = 'MARKER note 42'
    const MARK_CURSOR = 'MARKERCURSOR'
    const MARK_LEDGER = 987654321
    const MARK_EMAIL = 'marker-mail@example.test'
    const dirs: string[] = []
    afterEach(() => {
      for (const dir of dirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    function markerDir() {
      const dir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'markerdir-'))
      )
      dirs.push(dir)
      return dir
    }

    /** Every line the run printed, logged (as written) or locked with. */
    function rendered(result: ReturnType<typeof cli>): string {
      return [
        result.out,
        ...result.logged.map((entry) =>
          formatLiveWindowLogLine(entry, WINDOW_FACTS.now)
        ),
        ...result.locked,
      ].join('\n')
    }

    function expectNoMarker(text: string, label: string) {
      expect(text.toLowerCase(), label).not.toContain('marker')
      expect(text, label).not.toContain(READER)
      expect(text, label).not.toContain(String(MARK_LEDGER))
      expect(text, label).not.toContain('example.test')
    }

    /** check, run, a busy lock, a takeover and a failed build. */
    function everySink(
      argv: string[],
      options: Parameters<typeof cli>[1] = {}
    ) {
      return {
        check: cli(['check', ...argv], options),
        run: cli(['run', ...argv], options),
        busy: cli(['run', ...argv], { ...options, lock: 'busy' }),
        takeover: cli(['run', '--take-over-lock', ...argv], {
          ...options,
          lock: 'takeover',
        }),
        buildFails: cli(['run', ...argv], { ...options, buildFails: true }),
      }
    }

    const RUNS: Array<[string, string | undefined, string]> = [
      ['chain/config:getChainConfig', undefined, '{}'],
      ['articleImageHosts:countImageHosts', '{}', '{}'],
      ['chain/config:refreshChainConfig', undefined, '{}'],
      ['chain/tabReadiness:read', undefined, '{}'],
      ['chain/indexer:redispatch', '{"limit":500}', '{"limit":500}'],
      [
        'chain/backfill:setContractVersionV1',
        `{"cursor":"${MARK_CURSOR}","table":"articleNFTs","apply":false}`,
        '{"table":"articleNFTs","apply":false,"cursor":"<cursor>"}',
      ],
      [
        'chain/tabClaims:seedClaimRecords',
        `{"apply":true,"cursor":"${MARK_CURSOR}"}`,
        '{"apply":true,"cursor":"<cursor>"}',
      ],
      [
        'chain/tabClaims:recomputeCollected',
        `{"userId":"${MARK_ID}","cursor":"${MARK_CURSOR}","note":"${MARK_NOTE}","apply":true}`,
        '{"apply":true,"note":"<note>","userId":"<id>","cursor":"<cursor>"}',
      ],
      [
        'chain/tabReconcile:run',
        `{"note":"${MARK_NOTE}","apply":true,"reader":"${READER}"}`,
        '{"reader":"<address>","apply":true,"note":"<note>"}',
      ],
      [
        'earningsTotalsBackfill:dryRun',
        `{"limit":50,"cursor":"${MARK_CURSOR}"}`,
        '{"cursor":"<cursor>","limit":50}',
      ],
      ['earningsTotalsBackfill:progress', undefined, '{}'],
      [
        'earningsTotalsBackfill:retryFailed',
        `{"id":"${MARK_ID}"}`,
        '{"id":"<id>"}',
      ],
      [
        'earningsTotalsBackfill:reset',
        '{"mode":"restart"}',
        '{"mode":"restart"}',
      ],
      [
        'chain/indexer:replayFrom',
        // A ledger number is public chain data: logged.
        '{"gapBackfilled":true,"fromLedger":4123456}',
        '{"fromLedger":4123456,"gapBackfilled":true}',
      ],
      [
        'chain/indexer:ingestBackfill',
        '{"events":[{"id":"MARKEREVENT","note":"marker"}]}',
        '{"events":"<events>"}',
      ],
      [
        'auth:applyEmailKey',
        `{"accountId":"${MARK_ID}"}`,
        '{"accountId":"<id>"}',
      ],
      [
        'testAccounts:setTestAccount',
        `{"isTestAccount":true,"email":"${MARK_EMAIL}"}`,
        '{"email":"<address>","isTestAccount":true}',
      ],
      [
        'testAccounts:setTestAccount',
        `{"userId":"${MARK_ID}","isTestAccount":true}`,
        '{"userId":"<id>","isTestAccount":true}',
      ],
    ]

    it('covers every listed function', () => {
      expect([...new Set(RUNS.map(([fn]) => fn))].sort()).toEqual(
        [...LIVE_WINDOW_FUNCTIONS].sort()
      )
    })

    it.each(RUNS)('convex-run %s %s', (fn, json, shown) => {
      const argv =
        json === undefined ? ['convex-run', fn] : ['convex-run', fn, json]
      const detail = `convex-run ${fn} ${shown}`
      const runs = everySink(argv)
      for (const [name, result] of Object.entries(runs)) {
        expectNoMarker(rendered(result), name)
        for (const entry of result.logged) {
          expect([detail, `convex-run ${fn}`], name).toContain(entry.operation)
        }
      }
      expect(runs.check.out).toContain(`Operation allowed: ${detail}`)
      expect(runs.run.out).toContain(`Operation:  ${detail}`)
      expect(runs.run.logged.map((e) => [e.event, e.operation])).toEqual([
        ['allowed', detail],
        ['built', detail],
        ['finished', detail],
      ])
      expect(runs.busy.logged.map((e) => e.operation)).toEqual([detail])
      expect(runs.takeover.logged.map((e) => e.event)).toContain('takeover')
      // Only the Convex call carries the arguments as given.
      expect(runs.run.spawned).toEqual([
        ['run', fn, JSON.stringify(json === undefined ? {} : JSON.parse(json))],
      ])
    })

    it.each([
      ['STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org'],
      ['OPS_USER_IDS', 'markeruserid1,markeruserid2'],
      ['INTERNAL_ACCOUNT_EMAIL_DOMAINS', 'marker-domain.example'],
    ])('env-set %s logs the name only', (name, value) => {
      expect(Object.keys(LIVE_WINDOW_ENV_SET)).toContain(name)
      const runs = everySink(['env-set', name, value])
      for (const [label, result] of Object.entries(runs)) {
        const text = rendered(result)
        expectNoMarker(text, label)
        expect(text, label).not.toContain(value)
        expect(text, label).not.toContain(`${name}=`)
      }
      expect(runs.check.out).toContain(`Operation allowed: env-set ${name}\n`)
      expect(runs.run.spawned).toEqual([['env', 'set', name, value]])
    })

    it.each([
      ['CHAIN_V2_ENABLED', 'false'],
      ['CHAIN_V1_PREPARES_ENABLED', 'true'],
      ['SETTLEMENT_ENABLED', 'true'],
      ['EARNINGS_TOTALS_REBUILD_ENABLED', 'false'],
      ['NETWORK_PASSPHRASE', TESTNET_PASSPHRASE],
      // Public chain data and money limits, in their strict shape.
      ['CHAIN_EPOCH', 'testnet-2026-12-15'],
      ['CORE_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 1))],
      ['TAB_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 2))],
      ['NFT_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 3))],
      ['TOKEN_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 4))],
      ['INDEXER_START_LEDGER', '4123456'],
      ['TAB_DAILY_LIMIT', '5000'],
      ['TAB_TIP_MAX', '1000'],
    ])('env-set %s logs the value of a closed check', (name, value) => {
      const detail = `env-set ${name}=${value}`
      const runs = everySink(['env-set', name, value])
      for (const [label, result] of Object.entries(runs)) {
        for (const entry of result.logged) {
          expect([detail, `env-set ${name}`], label).toContain(entry.operation)
        }
      }
      expect(runs.check.out).toContain(`Operation allowed: ${detail}\n`)
      expect(runs.run.out).toContain(`Operation:  ${detail}`)
      expect(runs.run.logged.map((e) => [e.event, e.operation])).toEqual([
        ['allowed', detail],
        ['built', detail],
        ['finished', detail],
      ])
    })

    it('export logs the base name, never the folder', () => {
      const dir = markerDir()
      const target = path.join(dir, 'after-incident.zip')
      const check = cli(['check', 'export', target])
      const run = cli(['run', 'export', target], {
        spawn: (args) => fs.writeFileSync(args[3] as string, 'PK export\n'),
      })
      for (const result of [check, run]) {
        expectNoMarker(rendered(result), 'export')
        expect(rendered(result)).not.toContain(dir)
      }
      expect(check.out).toContain(
        'Operation allowed: export after-incident.zip\n'
      )
      expect(run.logged.map((e) => e.operation)).toEqual([
        'export after-incident.zip',
        'export after-incident.zip',
        'export after-incident.zip',
      ])
      expect(run.spawned[0]?.at(-1)).toBe(target)
    })

    it('import logs the base name and the digest, never the folder', () => {
      const dir = markerDir()
      const file = path.join(dir, 'restore.zip')
      fs.writeFileSync(file, 'PK synthetic restore\n')
      const digest = sha256File(file)
      const env = { [LIVE_WINDOW_RESTORE_ENV]: `${LIVE}@sha256:${digest}` }
      const check = cli(['check', 'import', file], { env })
      const run = cli(['run', 'import', file], { env })
      for (const result of [check, run]) {
        expectNoMarker(rendered(result), 'import')
        expect(rendered(result)).not.toContain(dir)
      }
      const detail = `import restore.zip sha256:${digest}`
      expect(check.out).toContain(`Operation allowed: ${detail}\n`)
      expect(run.logged[0]).toMatchObject({
        event: 'allowed',
        operation: detail,
      })
    })

    it.each([
      `{"table":"tips","${MARK_ID}":1}`,
      `{"table":"tips","${MARK_EMAIL}":true}`,
      `{"table":"tips","MarkerKey":"${MARK_NOTE}"}`,
      `{"table":"${MARK_NOTE}"}`,
      `{"table":"tips","cursor":42,"note":"${MARK_NOTE}"}`,
    ])('a refused request echoes no key or value: %s', (json) => {
      for (const command of ['check', 'run']) {
        // A function with a choice, a flag and a cursor (#818 retired the
        // v1 cleanup this test first used).
        const result = cli([
          command,
          'convex-run',
          'chain/backfill:setContractVersionV1',
          json,
        ])
        expect(result.code).toBe(1)
        expect(result.spawned).toEqual([])
        expect(result.logged.map((e) => [e.event, e.operation])).toEqual([
          ['refused', 'convex-run chain/backfill:setContractVersionV1'],
        ])
        expectNoMarker(rendered(result), command)
      }
    })
  })

  it('shows usage for an unknown command', () => {
    expect(cli(['deploy']).code).toBe(2)
    expect(cli(['run']).code).toBe(2)
  })
})

describe('window log and local facts', () => {
  const tempDirs: string[] = []
  function tempDir(): string {
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'live-window-'))
    )
    tempDirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('defaults the log under the home directory', () => {
    expect(liveWindowLogPath({}, '/home/operator')).toBe(
      '/home/operator/.quilltip/live-window.log'
    )
    expect(liveWindowLogPath({ [LIVE_WINDOW_LOG_ENV]: '/var/log/w.log' })).toBe(
      '/var/log/w.log'
    )
  })

  it('appends JSON lines outside the repository and refuses a path inside it', () => {
    const repo = tempDir()
    const outside = tempDir()
    const file = path.join(outside, 'logs', 'window.log')
    const entry: LiveWindowLogEntry = {
      event: 'allowed',
      operation: 'deploy',
      deployment: LIVE,
      commit: RELEASE,
    }
    appendLiveWindowLog(
      entry,
      { [LIVE_WINDOW_LOG_ENV]: file },
      repo,
      WINDOW_NOW
    )
    appendLiveWindowLog(
      entry,
      { [LIVE_WINDOW_LOG_ENV]: file },
      repo,
      WINDOW_NOW
    )
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0] as string)).toEqual({
      time: '2026-12-15T03:00:00.000Z',
      event: 'allowed',
      operation: 'deploy',
      deployment: LIVE,
      commit: RELEASE,
      windowEnd: null,
      codes: [],
      exitCode: null,
      sha256: null,
      tree: null,
      replaced: null,
    })
    expect(
      guardError(() =>
        appendLiveWindowLog(
          entry,
          { [LIVE_WINDOW_LOG_ENV]: path.join(repo, 'window.log') },
          repo
        )
      ).codes
    ).toEqual(['LIVE_WINDOW_LOG'])
  })

  it('writes only named fields to the log', () => {
    const line = formatLiveWindowLogLine(
      {
        event: 'allowed',
        operation: 'deploy',
        ...({ key: DEPLOY_KEY } as object),
      } as LiveWindowLogEntry,
      WINDOW_NOW
    )
    expect(line).not.toContain('key-material')
  })

  it('finds the approval assigned in any .env file', () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, '.env.example'), 'A=1\n')
    fs.writeFileSync(
      path.join(dir, '.env.local'),
      `X=1\n${LIVE_WINDOW_APPROVAL_ENV}=${WINDOW_VALUE}\n`
    )
    fs.writeFileSync(
      path.join(dir, '.envrc'),
      `export ${LIVE_WINDOW_APPROVAL_ENV}="${WINDOW_VALUE}"\n`
    )
    expect(envFilesAssigningApproval([dir])).toEqual([
      path.join(dir, '.env.local'),
      path.join(dir, '.envrc'),
    ])
  })

  it('reads HEAD, changes and committed values from the checkout', () => {
    const repo = tempDir()
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    git('init', '-q')
    fs.writeFileSync(path.join(repo, 'README.md'), 'release\n')
    git('add', 'README.md')
    git(
      '-c',
      'user.name=Window Test',
      '-c',
      'user.email=window@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '-m',
      'release'
    )
    const head = git('rev-parse', 'HEAD').trim()
    const value = `${LIVE}@${head}@2026-12-15T02:00Z+3h`
    const env = { [LIVE_WINDOW_APPROVAL_ENV]: value }
    const clean = readLiveWindowFacts(env, { checkoutRoot: repo, cwd: repo })
    expect(clean).toMatchObject({
      head,
      dirty: false,
      checkoutRoot: repo,
      cwdRoot: repo,
      envFileHits: [],
      committedHits: [],
    })

    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'x\n')
    expect(
      readLiveWindowFacts(env, { checkoutRoot: repo, cwd: repo }).dirty
    ).toBe(true)
    fs.rmSync(path.join(repo, 'untracked.txt'))

    fs.writeFileSync(path.join(repo, 'notes.md'), `window ${value}\n`)
    git('add', 'notes.md')
    git(
      '-c',
      'user.name=Window Test',
      '-c',
      'user.email=window@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '-m',
      'notes'
    )
    expect(
      readLiveWindowFacts(env, { checkoutRoot: repo, cwd: repo }).committedHits
    ).toEqual(['notes.md'])

    const other = tempDir()
    expect(
      readLiveWindowFacts(env, { checkoutRoot: repo, cwd: other }).cwdRoot
    ).toBeNull()
  })
})

describe('window approval: the checkout is compared by content', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** A repository with one committed function file. */
  function releaseRepo() {
    const repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'live-window-content-'))
    )
    dirs.push(repo)
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    git('init', '-q')
    fs.mkdirSync(path.join(repo, 'convex'))
    fs.writeFileSync(
      path.join(repo, 'convex', 'tips.ts'),
      'export const a = 1\n'
    )
    fs.writeFileSync(path.join(repo, '.gitignore'), '.vercel\n.env*\n')
    git('add', '.')
    git(
      '-c',
      'user.name=Window Test',
      '-c',
      'user.email=window@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '-m',
      'release'
    )
    const facts = () =>
      readLiveWindowFacts(
        { [LIVE_WINDOW_APPROVAL_ENV]: WINDOW_VALUE },
        { checkoutRoot: repo, cwd: repo }
      )
    return { repo, git, facts }
  }

  it('is clean right after the commit', () => {
    const { repo, facts } = releaseRepo()
    expect(checkoutChanges(repo)).toEqual([])
    expect(facts().dirty).toBe(false)
  })

  it.each(['--skip-worktree', '--assume-unchanged'])(
    'sees a change to a file marked %s',
    (flag) => {
      const { repo, git, facts } = releaseRepo()
      git('update-index', flag, 'convex/tips.ts')
      fs.appendFileSync(
        path.join(repo, 'convex', 'tips.ts'),
        'export const b = 2\n'
      )
      expect(git('status', '--porcelain')).toBe('')
      expect(facts()).toMatchObject({
        dirty: true,
        dirtyPaths: ['convex/tips.ts'],
      })
    }
  )

  it('sees a function file hidden by an ignore rule or an exclude file', () => {
    const { repo, git, facts } = releaseRepo()
    // An ignored dot folder: the Convex CLI bundles the files in it.
    fs.mkdirSync(path.join(repo, 'convex', '.vercel'))
    fs.writeFileSync(
      path.join(repo, 'convex', '.vercel', 'extra.ts'),
      'export const x = 1\n'
    )
    // A file excluded through the repository's own exclude file.
    fs.appendFileSync(
      path.join(repo, '.git', 'info', 'exclude'),
      'convex/extra.ts\n'
    )
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const y = 1\n'
    )
    expect(git('status', '--porcelain', '--untracked-files=all')).toBe('')
    expect(facts()).toMatchObject({
      dirty: true,
      dirtyPaths: ['convex/.vercel/', 'convex/extra.ts'],
    })
  })

  it('ignores GIT_* variables that point git at another repository or exclude file', () => {
    const { repo, facts } = releaseRepo()
    const clean = releaseRepo()
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const y = 1\n'
    )
    const exclude = path.join(clean.repo, 'exclude')
    fs.writeFileSync(exclude, 'convex/extra.ts\n')
    const saved = { ...process.env }
    try {
      process.env.GIT_DIR = path.join(clean.repo, '.git')
      process.env.GIT_WORK_TREE = clean.repo
      process.env.GIT_CONFIG_COUNT = '1'
      process.env.GIT_CONFIG_KEY_0 = 'core.excludesFile'
      process.env.GIT_CONFIG_VALUE_0 = exclude
      expect(facts()).toMatchObject({ dirty: true, cwdRoot: repo })
    } finally {
      for (const name of Object.keys(process.env)) {
        if (!(name in saved)) delete process.env[name]
      }
      Object.assign(process.env, saved)
    }
  })

  it('allows only installed dependencies and build output as untracked paths', () => {
    const { repo, facts } = releaseRepo()
    for (const file of [
      'next-env.d.ts',
      'tsconfig.tsbuildinfo',
      'convex/.DS_Store',
    ]) {
      fs.writeFileSync(path.join(repo, file), '\n')
    }
    for (const allowed of [
      'node_modules',
      'node_modules/',
      '.next/',
      'next-env.d.ts',
      'tsconfig.tsbuildinfo',
      'convex/.DS_Store',
    ]) {
      expect(isAllowedUntrackedPath(allowed, repo)).toBe(true)
    }
    for (const refused of [
      '.env.local',
      'convex/.vercel/',
      'convex/extra.ts',
      'lib/node_modules/',
      'test-results/',
      'missing.tsbuildinfo',
    ]) {
      expect(isAllowedUntrackedPath(refused, repo)).toBe(false)
    }
    expect(facts().dirty).toBe(false)
    fs.mkdirSync(path.join(repo, 'node_modules', 'convex'), {
      recursive: true,
    })
    fs.writeFileSync(
      path.join(repo, 'node_modules', 'convex', 'index.js'),
      '\n'
    )
    expect(facts().dirty).toBe(false)
    fs.writeFileSync(
      path.join(repo, '.env.local'),
      'CONVEX_DEPLOYMENT=dev:other\n'
    )
    expect(facts()).toMatchObject({ dirty: true, dirtyPaths: ['.env.local'] })
  })
})

describe('window approval: review gaps', () => {
  it('does not open a deployment added to the extra production list', () => {
    const other = 'tacit-salmon-216'
    expect(
      windowCodes(['deploy'], {
        [LIVE_WINDOW_APPROVAL_ENV]: `${other}@${RELEASE}@2026-12-15T02:00Z+3h`,
        CONVEX_DEPLOY_KEY: `dev:${other}|key`,
        [EXTRA_PRODUCTION_DEPLOYMENTS_ENV]: other,
      })
    ).toEqual(['LIVE_WINDOW_INVALID', 'LIVE_WINDOW_INVALID'])
  })

  it('refuses an hour count with a leading zero', () => {
    expect(
      parseLiveWindowApproval(`${LIVE}@${RELEASE}@2026-12-15T02:00Z+03h`)
    ).toHaveProperty('refusal.code', 'LIVE_WINDOW_INVALID')
  })

  it('refuses an export path that reaches the repository through a link', () => {
    const outside = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'live-window-link-'))
    )
    const checkout = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'live-window-checkout-'))
    )
    try {
      fs.symlinkSync(checkout, path.join(outside, 'link'))
      const result = parseLiveWindowRequest(
        ['export', path.join(outside, 'link', 'snapshot.zip')],
        checkout,
        () => false
      )
      expect(result).toHaveProperty('refusals.0.code', 'LIVE_WINDOW_OPERATION')
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
      fs.rmSync(checkout, { recursive: true, force: true })
    }
  })

  it('checks the window again after the build, before any Convex command', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const spawned: string[][] = []
    let calls = 0
    const code = runLiveWindowCli(
      ['run', 'env-set', 'CHAIN_V2_ENABLED', 'true'],
      WINDOW_ENV,
      {
        // Open when the run starts; ended once the build is done.
        facts: () => ({
          ...WINDOW_FACTS,
          now: calls++ < 2 ? WINDOW_NOW : new Date('2026-12-15T05:00:00Z'),
        }),
        build: () => ({ tree: 'f'.repeat(40) }),
        close: () => {},
        spawn: (args) => {
          spawned.push(args)
          return { status: 0, output: '' }
        },
        log: () => {},
        sha256: sha256File,
        stage: stageRestoreCopy,
        lock: testLock(),
      }
    )
    vi.restoreAllMocks()
    expect(code).toBe(1)
    expect(spawned).toEqual([])
  })

  it('checks the window again after the deploy dry run', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const spawned: string[][] = []
    let calls = 0
    const code = runLiveWindowCli(['run', 'deploy'], WINDOW_ENV, {
      // Open for the first evaluation and after the build, ended after the
      // dry run.
      facts: () => ({
        ...WINDOW_FACTS,
        now: calls++ < 3 ? WINDOW_NOW : new Date('2026-12-15T05:00:00Z'),
      }),
      build: () => ({ tree: 'f'.repeat(40) }),
      close: () => {},
      spawn: (args) => {
        spawned.push(args)
        return { status: 0, output: `https://${LIVE}.convex.cloud\n` }
      },
      log: () => {},
      sha256: sha256File,
      stage: stageRestoreCopy,
      lock: testLock(),
    })
    vi.restoreAllMocks()
    expect(code).toBe(1)
    expect(spawned).toEqual([['deploy', '--dry-run']])
  })
})

describe('window approval: second review', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  function tempDir(prefix: string) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    dirs.push(dir)
    return dir
  }

  const identity = [
    '-c',
    'user.name=Window Test',
    '-c',
    'user.email=window@example.test',
    '-c',
    'commit.gpgsign=false',
  ]

  /** A repository with one committed function file. */
  function releaseRepo() {
    const repo = tempDir('live-window-second-')
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
    git('init', '-q')
    fs.mkdirSync(path.join(repo, 'convex'))
    fs.writeFileSync(
      path.join(repo, 'convex', 'tips.ts'),
      'export const a = 1\n'
    )
    git('add', '.')
    git(...identity, 'commit', '-q', '-m', 'release')
    const facts = () =>
      readLiveWindowFacts(
        { [LIVE_WINDOW_APPROVAL_ENV]: WINDOW_VALUE },
        { checkoutRoot: repo, cwd: repo }
      )
    return { repo, git, facts, head: git('rev-parse', 'HEAD') }
  }

  it('sees a function file that is staged but not committed', () => {
    const { repo, git, facts, head } = releaseRepo()
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const x = 1\n'
    )
    git('add', 'convex/extra.ts')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(facts()).toMatchObject({
      head,
      dirty: true,
      dirtyPaths: ['convex/extra.ts'],
    })
  })

  it('ignores a replace ref that shows another tree for the approved commit', () => {
    const { repo, git, facts, head } = releaseRepo()
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const x = 1\n'
    )
    git('add', 'convex/extra.ts')
    git(...identity, 'commit', '-q', '-m', 'other')
    const other = git('rev-parse', 'HEAD')
    git('reset', '-q', '--soft', head)
    git('replace', head, other)
    expect(git('ls-tree', '-r', '--name-only', 'HEAD')).toContain(
      'convex/extra.ts'
    )
    expect(facts()).toMatchObject({ head, dirty: true })
    expect(checkoutChanges(repo)).toEqual(['convex/extra.ts'])
  })

  it.each(['x.tsbuildinfo', '.DS_Store'])(
    'sees function files in a folder named %s',
    (name) => {
      const { repo, facts } = releaseRepo()
      fs.mkdirSync(path.join(repo, 'convex', name))
      fs.writeFileSync(
        path.join(repo, 'convex', name, 'extra.ts'),
        'export const x = 1\n'
      )
      expect(facts()).toMatchObject({
        dirty: true,
        dirtyPaths: [`convex/${name}/`],
      })
    }
  )

  it('sees a link named like build info that points at a folder', () => {
    const { repo, facts } = releaseRepo()
    const outside = tempDir('live-window-outside-')
    fs.writeFileSync(path.join(outside, 'extra.ts'), 'export const x = 1\n')
    fs.symlinkSync(outside, path.join(repo, 'convex', 'x.tsbuildinfo'))
    expect(facts()).toMatchObject({
      dirty: true,
      dirtyPaths: ['convex/x.tsbuildinfo'],
    })
  })

  it('compares the pushed folder even when core.worktree points elsewhere', () => {
    const { repo, git } = releaseRepo()
    const clean = tempDir('live-window-clean-')
    fs.cpSync(path.join(repo, 'convex'), path.join(clean, 'convex'), {
      recursive: true,
    })
    git('config', 'core.worktree', clean)
    fs.writeFileSync(
      path.join(repo, 'convex', 'extra.ts'),
      'export const x = 1\n'
    )
    expect(checkoutChanges(repo)).toEqual(['convex/extra.ts'])
  })

  it.each([
    ['NODE_OPTIONS', '--require /tmp/extra.js', 'LIVE_WINDOW_DIRTY'],
    ['NODE_PATH', '/tmp/modules', 'LIVE_WINDOW_DIRTY'],
    ['BUN_OPTIONS', '--preload /tmp/extra.ts', 'LIVE_WINDOW_DIRTY'],
    [
      'CONVEX_PROVISION_HOST',
      'https://api.example.org',
      'LIVE_WINDOW_OTHER_TARGET',
    ],
    ['CONVEX_OVERRIDE_ACCESS_TOKEN', 'token', 'LIVE_WINDOW_OTHER_TARGET'],
  ])('refuses a window run while %s is set', (name, value, code) => {
    expect(windowCodes(['deploy'], { [name]: value })).toEqual([code])
    expect(windowCodes(['deploy'], { [name]: '' })).toEqual([])
  })
})
