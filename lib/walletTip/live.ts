'use client'

/**
 * The live services of Tip from wallet: the Quilltip server
 * (`convex/walletTips.ts`), Stellar testnet RPC and the reader's wallet.
 * Loaded with the sheet (`import()`), never in a first load.
 *
 * The one Core call goes through `runTip`, the same client path as every
 * direct tip: the prepared values are checked against this site's network,
 * Core and token and the reader's own request, the call is simulated with
 * the payer as source, the wallet signs exactly that envelope, and only a
 * sent envelope's hash is recorded. The server alone says it was paid.
 */
import type { ConvexReactClient } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { bytesToHex } from '@/lib/stellar/bytes'
import { v2Runtime } from '@/lib/stellar/v2/chain-runtime'
import { runTip } from '@/lib/stellar/v2/tip-actions'
import { wallet } from '@/lib/stellar/v2/wallet-kit'
import { convexErrorCode } from '@/lib/tab-ui/tip-flow'
import { tabStore } from './pending'
import type {
  PayResult,
  WalletRow,
  WalletTipReceiptView,
  WalletTipServices,
} from './services'
import { WORDS } from './words'

function siteOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

function howToUse(access: WalletRow['access'], url?: string): string {
  if (access === 'web') return `Opens ${siteOf(url)} in a new window`
  if (access === 'mobile') return 'Opens a wallet app on your phone'
  if (access === 'not-installed') return 'Browser extension'
  if (access === 'installed') return 'Installed'
  return 'Cannot be used on this page'
}

export function createLiveWalletTipServices(
  convex: ConvexReactClient
): WalletTipServices {
  return {
    async connection() {
      const now = wallet.getConnection()
      if (now) return now.address
      // A wallet that still allows this site answers with no prompt.
      return (await wallet.restore().catch(() => null))?.address ?? null
    },
    async wallets() {
      const options = await wallet.listWallets()
      return options.map((o) => ({
        id: o.id,
        name: o.name,
        access: o.access,
        howToUse:
          o.access === 'unavailable'
            ? (o.unavailableReason ?? howToUse(o.access))
            : howToUse(o.access, o.webUrl ?? o.url),
        icon: o.icon,
        installUrl: o.url,
        unavailableReason: o.unavailableReason,
      }))
    },
    async connect(walletId) {
      return (await wallet.connect({ walletId })).address
    },
    async pay(input): Promise<PayResult> {
      const runtime = v2Runtime()
      const { request } = input
      const highlight = request.line
        ? {
            text: request.line.text,
            startOffset: request.line.startOffset,
            endOffset: request.line.endOffset,
          }
        : null
      let submissionId: string | null = null
      // The server's clock when it prepared the tip.
      let serverNow = Date.now()
      // The prepared payee must be the address the page was given.
      let payeeDiffers = false
      const result = await runTip({
        config: runtime.config,
        server: runtime.server,
        request: [
          {
            articleId: request.articleId,
            highlight: highlight
              ? { articleSlug: request.articleSlug, ...highlight }
              : null,
          },
        ],
        requestId: input.requestId,
        prepare: async (requestId) => {
          const prepared = await convex.mutation(api.walletTips.prepare, {
            requestId,
            articleId: request.articleId as Id<'articles'>,
            amountCents: request.amountCents,
            highlight,
            payerAddress: input.address,
            observerKey: input.observerKey,
          })
          serverNow = prepared.serverNow
          return prepared
        },
        connect: async () => {
          if (payeeDiffers) return null
          return wallet.getConnection()?.address ?? null
        },
        sign: async (xdr, address) =>
          (await wallet.signTransaction(xdr, { address })).signedTxXdr,
        recordSubmitted: async (id, txHash) => {
          await convex.mutation(api.walletTips.recordSubmitted, {
            submissionId: id as Id<'chainSubmissions'>,
            observerKey: input.observerKey,
            txHash,
          })
        },
        recordSendFailed: async (id, reason) => {
          await convex.mutation(api.walletTips.recordSendFailed, {
            submissionId: id as Id<'chainSubmissions'>,
            observerKey: input.observerKey,
            reason,
          })
        },
        onPrepared: (prepared) => {
          submissionId = prepared.submissionId
          const payee = prepared.items[0]?.authorAddress ?? null
          if (request.payee && payee !== request.payee) payeeDiffers = true
          input.onPrepared(prepared.submissionId, prepared.maxTime, serverNow)
        },
        onStep: (step) => {
          if (step === 'signing') input.onSigning()
        },
        onSent: (_id, txHash) => input.onSent(txHash),
      })
      switch (result.kind) {
        case 'prepare_failed': {
          if (typeof navigator !== 'undefined' && navigator.onLine === false)
            return { kind: 'not-sent', submissionId, message: WORDS.offline }
          return {
            kind: 'refused',
            code: convexErrorCode(result.error)?.code ?? null,
            submissionId,
          }
        }
        case 'check_failed':
          return { kind: 'not-sent', submissionId, message: result.message }
        case 'wrong_account':
          return {
            kind: 'not-sent',
            submissionId,
            message:
              'Your wallet changed account before signing. Nothing was sent.',
          }
        case 'tracking':
          return {
            kind: 'tracking',
            submissionId: result.prepared.submissionId,
          }
        case 'sent':
          return {
            kind: 'sent',
            submissionId: result.prepared.submissionId,
            txHash: result.txHash,
          }
        case 'stopped': {
          if (payeeDiffers)
            return {
              kind: 'refused',
              code: 'PAYOUT_ADDRESS_CHANGED',
              submissionId,
            }
          const show = result.view.show
          if (show.kind === 'cancelled' || show.kind === 'declined')
            return { kind: 'cancelled', submissionId }
          return { kind: 'not-sent', submissionId, message: WORDS.failed }
        }
      }
    },
    async record(submissionId, observerKey, txHash) {
      await convex.mutation(api.walletTips.recordSubmitted, {
        submissionId: submissionId as Id<'chainSubmissions'>,
        observerKey,
        txHash,
      })
    },
    watch(submissionId, observerKey, onReceipt) {
      const watch = convex.watchQuery(api.walletTips.receipt, {
        submissionId: submissionId as Id<'chainSubmissions'>,
        observerKey,
      })
      const read = () => {
        const value = watch.localQueryResult()
        if (value !== undefined) onReceipt(value as WalletTipReceiptView | null)
      }
      const stop = watch.onUpdate(read)
      read()
      return stop
    },
    newObserverKey() {
      const bytes = new Uint8Array(32)
      crypto.getRandomValues(bytes)
      return bytesToHex(bytes)
    },
    newRequestId() {
      return `wt-${crypto.randomUUID()}`
    },
    now: () => Date.now(),
    store: tabStore,
  }
}
