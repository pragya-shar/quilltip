import { describe, expect, it, vi } from 'vitest'
import {
  assetBySac,
  balanceAssets,
  formatAssetAmount,
  receiptAssetBySac,
} from '../../lib/tokens/display'
import * as registry from '../../lib/tokens/registry'

const { registryFor, TokenConfigError } = registry
const tab = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const other = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const assets = balanceAssets({
  network: 'TESTNET',
  balanceContracts: 'xlm:' + tab + ',usdc:' + other,
})
const usdc = registryFor('TESTNET').find((t) => t.id === 'usdc')!
const coin = assetBySac(assets, usdc.sac)!
const xlm = assets.find((a) => a.code === 'XLM')!
const localSac = 'CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4'

describe('balance presentation', () => {
  it('uses a dedicated Tab, network and full issuer identity for each asset', () => {
    expect(coin).toMatchObject({
      network: 'TESTNET',
      label: 'Testnet USD Coin',
      issuer: usdc.issuer,
      decimals: 7,
      code: 'USDC',
      tabContractId: other,
    })
    expect(balanceAssets({ network: 'TESTNET', tabContractId: tab })).toEqual([
      xlm,
    ])
    expect(balanceAssets({ network: 'TESTNET' })).toEqual([])
    for (const sac of [null, undefined, 'USDC', tab, other, usdc.issuer]) {
      expect(assetBySac(assets, sac)).toBeNull()
    }
    expect(assetBySac([...assets, coin], usdc.sac)).toBeNull()
    expect(formatAssetAmount('1', null).display).toBe('Unknown asset')
  })
  it('names the network and speaks native XLM in lumens', () => {
    const local = balanceAssets({
      network: 'LOCAL',
      tokenContractId: localSac,
      tabContractId: tab,
    })[0]!
    expect(xlm.label).toBe('Testnet Lumens')
    expect(local.label).toBe('Local Lumens')
    expect(formatAssetAmount('10000000', xlm)).toEqual({
      display: '1 testnet XLM',
      spoken: '1 testnet lumen',
    })
    expect(formatAssetAmount('12500000', xlm)).toEqual({
      display: '1.25 testnet XLM',
      spoken: '1 point 2 5 testnet lumens',
    })
    expect(formatAssetAmount('12500000', local)).toEqual({
      display: '1.25 local XLM',
      spoken: '1 point 2 5 local lumens',
    })
  })
  it('distinguishes two issuers even with the same code, name and similar addresses', () => {
    const second = {
      ...usdc,
      id: 'other',
      issuer: usdc.issuer!.replace('P7M', 'P7N'),
      sac: other,
    }
    expect(second.issuer).not.toBe(usdc.issuer)
    expect(
      formatAssetAmount('1', { ...coin, issuer: second.issuer }).display
    ).toContain(second.issuer)
    const entries = [...registryFor('TESTNET'), second]
    const spy = vi.spyOn(registry, 'registryFor').mockReturnValue(entries)
    try {
      for (const token of [usdc, second]) {
        const row = receiptAssetBySac('TESTNET', token.sac)!
        expect(row.label).toBe('Testnet USD Coin (' + token.issuer + ')')
        expect(formatAssetAmount('10000000', row)).toEqual({
          display: '1 testnet USDC (' + token.issuer + ')',
          spoken: '1 testnet U S D C (' + token.issuer + ')',
        })
      }
    } finally {
      spy.mockRestore()
    }
  })
  it('identifies an old receipt without making an inactive asset available as a balance', () => {
    const onlyXlm = balanceAssets({ network: 'TESTNET', tabContractId: tab })
    expect(assetBySac(onlyXlm, usdc.sac)).toBeNull()
    const receipt = receiptAssetBySac('TESTNET', usdc.sac)
    expect(receipt).not.toHaveProperty('tabContractId')
    expect(formatAssetAmount('1', receipt).display).toBe(
      '0.0000001 testnet USDC'
    )
    expect(receiptAssetBySac('LOCAL', localSac)?.label).toBe('Local Lumens')
    expect(receiptAssetBySac('LOCAL', xlm.sacContractId)).toBeNull()
    for (const sac of [localSac, tab, 'USDC', usdc.issuer, null, undefined]) {
      expect(receiptAssetBySac('TESTNET', sac)).toBeNull()
    }
  })
  it('requires callers to handle invalid settings without defaulting to XLM', () => {
    expect(() =>
      balanceAssets({ network: 'TESTNET', tabContractId: 'invalid' })
    ).toThrow(TokenConfigError)
    expect(() =>
      balanceAssets({ network: 'MAINNET' as never, tabContractId: tab })
    ).toThrow(TokenConfigError)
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
  it('refuses a malformed scale instead of moving the decimal point', () => {
    for (const decimals of [0, -1, 0.5, NaN, Infinity, 6]) {
      expect(
        formatAssetAmount('123', { ...coin, decimals: decimals as 7 })
      ).toEqual({ display: 'Amount unavailable', spoken: 'Amount unavailable' })
    }
  })
  it('keeps sub-cent amounts and integers above safe Number precision exact', () => {
    expect(formatAssetAmount('4875000', coin)).toEqual({
      display: '0.4875 testnet USDC',
      spoken: '0 point 4 8 7 5 testnet U S D C',
    })
    expect(formatAssetAmount('125000', coin).display).toBe(
      '0.0125 testnet USDC'
    )
    expect(formatAssetAmount('1', coin).display).toBe('0.0000001 testnet USDC')
    expect(formatAssetAmount('0', coin).display).toBe('0 testnet USDC')
    expect(formatAssetAmount('9007199254740993', coin).display).toBe(
      '900719925.4740993 testnet USDC'
    )
    expect(
      formatAssetAmount(String(BigInt(2) ** BigInt(127) - BigInt(1)), coin)
        .display
    ).toBe('17014118346046923173168730371588.4105727 testnet USDC')
    for (const input of [
      1 as never,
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
