'use client'

/**
 * The app's `TabServices`: Convex for the tab ledger, the wallet for
 * signatures, Stellar RPC for views and sending, and the browser tab library
 * for session keys. Imported only by the tab screens' lazy entry points, so
 * none of it reaches a first load (scripts/perf).
 */
import { useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation } from 'convex/react'
import { rpc } from '@stellar/stellar-sdk'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { useAuth } from '@/components/providers/AuthContext'
import { useWallet } from '@/components/providers/WalletProvider'
import { liveKeyGuards } from '@/lib/tab-ui/liveKeyGuards'
import { tabWalletGate } from '@/lib/tab-ui/wallet-gate'
import { v2Config } from '@/lib/stellar/v2/config'
import {
  createSessionKeyStore,
  defaultTabSigningDeps,
  type SessionKeyStore,
} from '@/lib/stellar/v2/tab'
import { pollTransaction } from '@/lib/stellar/v2/tx'
import { liveTabSend } from '@/lib/tab-ui/liveSend'
import {
  readClaimable,
  readTabLimits,
  readWalletFunds,
} from '@/lib/tab-ui/tab-calls'
import type {
  TabClientConfig,
  TabServices,
  WalletAccess,
} from '@/lib/tab-ui/types'
import { noteLeaving } from '@/shell/address'

let server: rpc.Server | null = null
function rpcServer(): rpc.Server {
  if (!server) {
    const config = v2Config()
    server = new rpc.Server(config.rpcUrl, { allowHttp: config.allowHttp })
  }
  return server
}

let keyStore: SessionKeyStore | null = null
function sharedKeyStore(): SessionKeyStore {
  keyStore ??= createSessionKeyStore()
  return keyStore
}

const VERIFY_HREF = '/dashboard/wallet'
const INSTALL_HREF = '/wallet/practice#wallet-help'

function useLiveWalletAccess(): WalletAccess {
  const router = useRouter()
  const { user, isLoading, isAuthenticated } = useAuth()
  const walletState = useWallet({ activateOnMount: true })
  return useMemo<WalletAccess>(() => {
    let passphrase: string | null = null
    try {
      passphrase = v2Config().passphrase
    } catch {
      passphrase = null
    }
    const verified =
      user?.stellarAddress &&
      typeof user.stellarAddressVerifiedAt === 'number' &&
      user.stellarAddressVerifiedNetwork === passphrase
        ? user.stellarAddress
        : null
    const gate = tabWalletGate({
      authLoading: isLoading,
      signedIn: isAuthenticated && Boolean(user),
      verified,
      passphrase,
      wallet: walletState,
    })
    return {
      gate,
      userId: user?._id ?? null,
      address: verified,
      // The panel can open over any page, Write's editor included: a
      // rename there waits while these load (shell/address.ts).
      onSignIn: () => {
        const href = `/login?next=${encodeURIComponent(window.location.pathname)}`
        noteLeaving(href)
        router.push(href)
      },
      onInstall: () => {
        noteLeaving(INSTALL_HREF)
        router.push(INSTALL_HREF)
      },
      onConnect: () => {
        void walletState.connect().catch(() => {})
      },
      onRecheck: () => {
        void walletState.refreshConnection().catch(() => {})
      },
      verifyHref: VERIFY_HREF,
    }
  }, [user, isLoading, isAuthenticated, walletState, router])
}

/** One `TabServices` object per mount; its hooks are called in a fixed order. */
export function useLiveTabServices(): TabServices {
  const prepareOpen = useMutation(api.tabs.prepareOpen)
  const prepareDeposit = useMutation(api.tabs.prepareDeposit)
  const prepareRegisterKey = useMutation(api.tabs.prepareRegisterKey)
  const prepareRevokeKey = useMutation(api.tabs.prepareRevokeKey)
  const prepareWithdrawStart = useMutation(api.tabs.prepareWithdrawStart)
  const prepareWithdraw = useMutation(api.tabs.prepareWithdraw)
  const checkTipRequests = useMutation(api.tabs.checkTipRequests)
  const prepareTip = useMutation(api.tabs.prepareTip)
  const releasePrepare = useMutation(api.tabs.releasePrepare)
  const submitTip = useMutation(api.tabs.submitTip)

  return useMemo<TabServices>(
    () => ({
      config: liveTabConfig,
      useMyTab: () =>
        useSteadyQuery(api.tabs.getMyTab, {}, { lasting: 'throw' }),
      useMyTabTips: () =>
        useSteadyQuery(api.tabActivity.getMyTabTips, {}, { lasting: 'throw' }),
      useMyTabEarnings: () =>
        useSteadyQuery(
          api.tabActivity.getMyTabEarnings,
          {},
          { lasting: 'throw' }
        ),
      useChainConfig: () =>
        useSteadyQuery(
          api.chain.config.getChainConfig,
          {},
          { lasting: 'throw', callerIndependent: true }
        ),
      useTabSettlement: () =>
        useSteadyQuery(
          api.tabActivity.getTabSettlement,
          {},
          { lasting: 'throw' }
        ),
      useWalletAccess: useLiveWalletAccess,

      prepareOpen: (args) => prepareOpen(args),
      prepareDeposit: (args) => prepareDeposit(args),
      prepareRegisterKey: (args) => prepareRegisterKey(args),
      prepareRevokeKey: (args) => prepareRevokeKey(args),
      prepareWithdrawStart: () => prepareWithdrawStart({}),
      prepareWithdraw: () => prepareWithdraw({}),
      prepareTip: async (args) => {
        const prepared = await prepareTip({
          ...args,
          expectedReader: {
            ...args.expectedReader,
            userId: args.expectedReader.userId as Id<'users'>,
          },
          articleId: args.articleId as Id<'articles'>,
        })
        // Said only to a press that names itself, which this page never does.
        if ('accepted' in prepared)
          throw new Error('That tip was accepted before.')
        return { ...prepared, prepareId: prepared.prepareId as string }
      },
      checkEarlierTip: async (requestId) => {
        const [answer] = await checkTipRequests({ requestIds: [requestId] })
        if (
          !answer ||
          answer.requestId !== requestId ||
          answer.state === 'none'
        )
          return 'unknown'
        if (
          answer.state === 'closed' &&
          answer.replacedByRequestId !== undefined
        )
          return { replacedByRequestId: answer.replacedByRequestId }
        if (answer.state === 'closed' && answer.mayRefresh) return 'open'
        return answer.state
      },
      releasePrepare: async (args) =>
        (await releasePrepare({
          ...args,
          prepareId: args.prepareId as Id<'tips'> | Id<'highlightTips'>,
        })) === true,
      submitTip: async (args) => {
        const accepted = await submitTip({
          ...args,
          prepareId: args.prepareId as Id<'tips'> | Id<'highlightTips'>,
        })
        return { ...accepted, receiptId: accepted.receiptId as string }
      },

      latestLedger: async () => {
        const latest = await rpcServer().getLatestLedger()
        const closedAt = Number(latest.closeTime) * 1000
        return {
          sequence: latest.sequence,
          closedAt:
            Number.isFinite(closedAt) && closedAt > 0 ? closedAt : Date.now(),
        }
      },
      walletFunds: (address) => readWalletFunds(rpcServer(), address),
      tabLimits: async () => {
        const config = v2Config()
        if (!config.tabContractId) return null
        try {
          return await readTabLimits(rpcServer(), {
            tabContractId: config.tabContractId,
            networkPassphrase: config.passphrase,
          })
        } catch {
          return null
        }
      },
      claimable: (address) => {
        const config = v2Config()
        return readClaimable(rpcServer(), {
          tabContractId: config.tabContractId!,
          networkPassphrase: config.passphrase,
          owner: address,
        })
      },
      send: (request, onStep, beforeSend) =>
        liveTabSend(rpcServer, request, onStep, beforeSend),
      poll: (hash, maxTime, signal) =>
        pollTransaction({ server: rpcServer() }, hash, maxTime, signal),

      keyStore: sharedKeyStore,
      ...liveKeyGuards,
      signingDeps: (readerAddress) => ({
        ...defaultTabSigningDeps({ readerAddress }),
        keys: sharedKeyStore(),
      }),
      now: () => Date.now(),
      newRequestId: () => crypto.randomUUID(),
    }),
    [
      prepareOpen,
      prepareDeposit,
      prepareRegisterKey,
      prepareRevokeKey,
      prepareWithdrawStart,
      prepareWithdraw,
      prepareTip,
      checkTipRequests,
      releasePrepare,
      submitTip,
    ]
  )
}

/** The configured network passphrase and Tab contract, or null when v2 is off. */
export function liveTabConfig(): TabClientConfig | null {
  try {
    const config = v2Config()
    return config.tabContractId
      ? {
          networkPassphrase: config.passphrase,
          tabContractId: config.tabContractId,
        }
      : null
  } catch {
    return null
  }
}
