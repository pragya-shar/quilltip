import { NATIVE_TOKEN_BY_PASSPHRASE } from '../payments/tokenSetting'
import {
  activeTokens,
  looksLikeContractId,
  nativeEntry,
  registryFor,
  TokenConfigError,
  type TokenEntry,
  type TokenNetwork,
  type TokenSettings,
} from './registry'

/** Display metadata only. A visible balance never authorizes spending. */
export type ReceiptAsset = Pick<
  TokenEntry,
  'id' | 'network' | 'code' | 'issuer' | 'decimals'
> & {
  label: string
  sacContractId: string
}

export type BalanceAsset = ReceiptAsset & { tabContractId: string }

const native = NATIVE_TOKEN_BY_PASSPHRASE['Standalone Network ; February 2017']!
const networkName = { TESTNET: 'Testnet', LOCAL: 'Local' }

// Keep the ordinary case short. If the code alone could suggest another
// issuer, show the full account, even if the other Tab is no longer active.
function issuerSuffix(asset: Pick<TokenEntry, 'network' | 'code' | 'issuer'>) {
  if (asset.issuer === null) return ''
  const peers = registryFor(asset.network).filter((t) => t.code === asset.code)
  return peers.length === 1 && peers[0]!.issuer === asset.issuer
    ? ''
    : ' (' + asset.issuer + ')'
}

function receiptAsset(token: TokenEntry): ReceiptAsset {
  return {
    id: token.id,
    code: token.code,
    network: token.network,
    issuer: token.issuer,
    decimals: token.decimals,
    label:
      networkName[token.network] +
      ' ' +
      token.display.name +
      issuerSuffix(token),
    sacContractId: token.sac,
  }
}

/** Old receipts identify an asset independently of today's balance settings. */
export function receiptAssetBySac(
  network: TokenNetwork,
  sacContractId: string | null | undefined
): ReceiptAsset | null {
  const tokens =
    network === 'LOCAL' ? [nativeEntry(network, native)] : registryFor(network)
  return assetBySac(tokens.map(receiptAsset), sacContractId)
}

/**
 * One display row per configured Tab. Every caller must catch TokenConfigError
 * and show balances as unavailable. Never substitute a default asset.
 */
export function balanceAssets(settings: TokenSettings): BalanceAsset[] {
  if (settings.network === 'LOCAL') {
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
    return [{ ...receiptAsset(token), tabContractId: tab }]
  })
}

export function assetBySac<T extends ReceiptAsset>(
  assets: readonly T[],
  sacContractId: string | null | undefined
): T | null {
  const matches = assets.filter(
    (asset) => asset.sacContractId === sacContractId
  )
  return matches.length === 1 ? matches[0]! : null
}

/** Balance, payout and receipt amounts are nonnegative Stellar i128s. */
export function formatAssetAmount(
  baseUnits: string,
  asset: ReceiptAsset | null
) {
  if (!asset) return { display: 'Unknown asset', spoken: 'Unknown asset' }
  if (
    asset.decimals !== 7 ||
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
  const network = networkName[asset.network].toLowerCase()
  const issuer = issuerSuffix(asset)
  const unit =
    asset.issuer === null && asset.code === 'XLM'
      ? amount === '1'
        ? 'lumen'
        : 'lumens'
      : [...asset.code].join(' ')
  return {
    display: amount + ' ' + network + ' ' + asset.code + issuer,
    spoken: spoken + ' ' + network + ' ' + unit + issuer,
  }
}
