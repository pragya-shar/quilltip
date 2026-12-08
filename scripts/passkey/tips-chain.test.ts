/**
 * The chain a passkey writer turns tips on against comes from the build
 * alone, and only on a network the guard allows.
 */
import { describe, expect, it } from 'vitest'
import { readTipsChain, type TipsChainEnv } from '../../lib/passkey/tipsChain'

const TESTNET = 'Test SDF Network ; September 2015'
const XLM_TESTNET = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const CORE = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const TAB = 'CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
const VERIFIER = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'

const env = (more: Partial<TipsChainEnv> = {}): TipsChainEnv => ({
  network: 'TESTNET',
  passphrase: TESTNET,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  coreContractId: CORE,
  tabContractId: TAB,
  verifierContractId: VERIFIER,
  ...more,
})

describe('readTipsChain', () => {
  it('testnet with every contract: the chain, with the native XLM contract by default', () => {
    expect(readTipsChain(env())).toEqual({
      chain: {
        networkPassphrase: TESTNET,
        coreContractId: CORE,
        tabContractId: TAB,
        tokenContractId: XLM_TESTNET,
        verifierContractId: VERIFIER,
      },
      rpcUrl: 'https://soroban-testnet.stellar.org',
    })
  })

  it('a missing or malformed contract: none', () => {
    expect(readTipsChain(env({ verifierContractId: undefined }))).toBeNull()
    expect(readTipsChain(env({ coreContractId: '' }))).toBeNull()
    expect(readTipsChain(env({ tabContractId: 'GABC' }))).toBeNull()
    expect(readTipsChain(env({ tokenContractId: 'not-a-contract' }))).toBeNull()
  })

  it('mainnet, by name or by passphrase: none', () => {
    expect(
      readTipsChain(env({ network: 'MAINNET', passphrase: undefined }))
    ).toBeNull()
    expect(
      readTipsChain(
        env({ passphrase: 'Public Global Stellar Network ; September 2015' })
      )
    ).toBeNull()
  })
})
