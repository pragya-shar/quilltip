import { NATIVE_TOKEN_BY_PASSPHRASE } from '../payments/tokenSetting'
import {
  activeTokens,
  looksLikeContractId,
  TokenConfigError,
  type TokenEntry,
  type TokenSettings,
} from './registry'

/** Display metadata only. A visible balance never authorizes spending. */
export type BalanceAsset = Pick<
  TokenEntry,
  'id' | 'network' | 'code' | 'issuer' | 'decimals'
> & {
  label: string
  sacContractId: string
  tabContractId: string
}

/** One display row per configured Tab. No dependency on wallet or SDK code. */
export function balanceAssets(settings: TokenSettings): BalanceAsset[] {
  if (settings.network === 'LOCAL') {
    const native =
      NATIVE_TOKEN_BY_PASSPHRASE['Standalone Network ; February 2017']
    if (settings.tokenContractId?.trim() !== native) {
      throw new TokenConfigError(
        'Expected the standalone network native token.'
      )
    }
  } else if (settings.network !== 'TESTNET') {
    throw new TokenConfigError('Unsupported balance network.')
  }
  const isContract = settings.isContractId ?? looksLikeContractId
  const tokens = activeTokens(settings)
  return tokens.flatMap((token) => {
    const tab = token.balanceContract
    if (!tab) return []
    if (!isContract(tab) || tokens.some((entry) => entry.sac === tab)) {
      throw new TokenConfigError('Expected a balance contract.')
    }
    return [
      {
        id: token.id,
        code: token.code,
        network: token.network,
        issuer: token.issuer,
        decimals: token.decimals,
        label: token.display.name,
        sacContractId: token.sac,
        tabContractId: tab,
      },
    ]
  })
}

export function assetBySac(
  assets: readonly BalanceAsset[],
  sacContractId: string | null | undefined
): BalanceAsset | null {
  const matches = assets.filter(
    (asset) => asset.sacContractId === sacContractId
  )
  return matches.length === 1 ? matches[0]! : null
}

/** Balance, payout and receipt amounts are nonnegative Stellar i128s. */
export function formatAssetAmount(
  baseUnits: string,
  asset: BalanceAsset | null
) {
  if (!asset) return { display: 'Unknown asset', spoken: 'Unknown asset' }
  if (
    typeof baseUnits !== 'string' ||
    !/^(0|[1-9][0-9]{0,38})$/.test(baseUnits) ||
    BigInt(baseUnits) >= BigInt(2) ** BigInt(127)
  ) {
    return { display: 'Amount unavailable', spoken: 'Amount unavailable' }
  }
  const digits = baseUnits.padStart(asset.decimals + 1, '0')
  const whole = digits.slice(0, -asset.decimals)
  const fraction = digits.slice(-asset.decimals).replace(/0+$/, '')
  const amount = fraction ? whole + '.' + fraction : whole
  const spoken = fraction ? whole + ' point ' + [...fraction].join(' ') : whole
  return {
    display: amount + ' ' + asset.code,
    spoken: spoken + ' ' + [...asset.code].join(' '),
  }
}
