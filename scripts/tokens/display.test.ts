import { describe, expect, it } from 'vitest'
import {
  assetBySac,
  balanceAssets,
  formatAssetAmount,
} from '../../lib/tokens/display'
import { registryFor, TokenConfigError } from '../../lib/tokens/registry'

const tab = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const other = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const assets = balanceAssets({
  network: 'TESTNET',
  balanceContracts: 'xlm:' + tab + ',usdc:' + other,
})
const usdc = registryFor('TESTNET').find((t) => t.id === 'usdc')!
const coin = assetBySac(assets, usdc.sac)!

describe('balance presentation', () => {
  it('uses a dedicated Tab, network and full issuer identity for each asset', () => {
    expect(coin).toMatchObject({
      network: 'TESTNET',
      issuer: usdc.issuer,
      decimals: 7,
      code: 'USDC',
      tabContractId: other,
    })
    expect(balanceAssets({ network: 'TESTNET', tabContractId: tab })).toEqual([
      assets.find((a) => a.code === 'XLM'),
    ])
    expect(balanceAssets({ network: 'TESTNET' })).toEqual([])
    for (const sac of [null, undefined, 'USDC', tab, other, usdc.issuer]) {
      expect(assetBySac(assets, sac)).toBeNull()
    }
    expect(assetBySac([...assets, coin], usdc.sac)).toBeNull()
    expect(formatAssetAmount('1', null).display).toBe('Unknown asset')
  })
  it('never treats another network or an asset contract as a Tab', () => {
    expect(() =>
      balanceAssets({
        network: 'LOCAL',
        tokenContractId: usdc.sac,
        tabContractId: tab,
      })
    ).toThrow(TokenConfigError)
    expect(() =>
      balanceAssets({ network: 'TESTNET', tabContractId: usdc.sac })
    ).toThrow(TokenConfigError)
  })
  it('keeps sub-cent amounts and integers above safe Number precision exact', () => {
    expect(formatAssetAmount('4875000', coin)).toEqual({
      display: '0.4875 USDC',
      spoken: '0 point 4 8 7 5 U S D C',
    })
    expect(formatAssetAmount('125000', coin).display).toBe('0.0125 USDC')
    expect(formatAssetAmount('1', coin).display).toBe('0.0000001 USDC')
    expect(formatAssetAmount('0', coin).display).toBe('0 USDC')
    expect(formatAssetAmount('9007199254740993', coin).display).toBe(
      '900719925.4740993 USDC'
    )
    for (const input of [
      '',
      ' 1',
      '00',
      '1.0',
      '1e7',
      '-1',
      String(BigInt(2) ** BigInt(127)),
    ]) {
      expect(formatAssetAmount(input, coin).display).toBe('Amount unavailable')
    }
  })
})
