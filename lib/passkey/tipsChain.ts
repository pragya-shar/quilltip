/**
 * The chain a passkey writer turns tips on against, from the build and never
 * from a server answer: the network passphrase, the RPC the page reads its
 * own ledger from, the contracts the registration names, and the WebAuthn
 * verifier the writer's account trusts. Pure and small: no Stellar SDK.
 *
 * Null when any part is missing or not a contract address, or when the
 * network guard refuses the setting (anything but testnet, or a local
 * network with a local backend). Then the tips block stays idle.
 */
import type { PasskeyChain } from './approve'
import { assertClientNetwork } from '@/lib/stellar/network-guard'
import { pickRpcUrl, resolveStellarNetwork } from '@/lib/stellar/network'
import { tokenContractIdFor } from '@/lib/payments/tokenSetting'

export type TipsChainEnv = {
  network?: string
  passphrase?: string
  rpcUrl?: string
  legacyRpcUrl?: string
  convexUrl?: string
  coreContractId?: string
  tabContractId?: string
  /** Unset: the network's native XLM contract (`lib/payments/tokenSetting.ts`). */
  tokenContractId?: string
  verifierContractId?: string
}

export type TipsChain = {
  chain: PasskeyChain & { coreContractId: string }
  rpcUrl: string
}

const CONTRACT = /^C[A-Z2-7]{55}$/

function contract(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed && CONTRACT.test(trimmed) ? trimmed : null
}

export function readTipsChain(env: TipsChainEnv): TipsChain | null {
  const coreContractId = contract(env.coreContractId)
  const tabContractId = contract(env.tabContractId)
  const verifierContractId = contract(env.verifierContractId)
  if (!coreContractId || !tabContractId || !verifierContractId) return null
  try {
    const resolved = resolveStellarNetwork({
      network: env.network,
      passphrase: env.passphrase,
      rpcUrl: pickRpcUrl(env.rpcUrl, env.legacyRpcUrl),
    })
    assertClientNetwork({ ...resolved, convexUrl: env.convexUrl })
    const tokenContractId = contract(
      tokenContractIdFor(resolved.passphrase, env.tokenContractId)
    )
    if (!tokenContractId) return null
    return {
      chain: {
        networkPassphrase: resolved.passphrase,
        coreContractId,
        tabContractId,
        tokenContractId,
        verifierContractId,
      },
      rpcUrl: resolved.rpcUrl,
    }
  } catch {
    return null
  }
}

/** The build's own values. Each name is written out, so Next inlines it. */
export function buildTipsChain(): TipsChain | null {
  return readTipsChain({
    network: process.env.NEXT_PUBLIC_STELLAR_NETWORK,
    passphrase: process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE,
    rpcUrl: process.env.NEXT_PUBLIC_STELLAR_RPC_URL,
    legacyRpcUrl: process.env.NEXT_PUBLIC_SOROBAN_RPC_URL,
    convexUrl: process.env.NEXT_PUBLIC_CONVEX_URL,
    coreContractId: process.env.NEXT_PUBLIC_CORE_CONTRACT_ID,
    tabContractId: process.env.NEXT_PUBLIC_TAB_CONTRACT_ID,
    tokenContractId: process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID,
    verifierContractId: process.env.NEXT_PUBLIC_PASSKEY_VERIFIER_CONTRACT_ID,
  })
}
