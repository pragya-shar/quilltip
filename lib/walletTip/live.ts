'use client'

/**
 * The live services of Tip from wallet: the Quilltip server
 * (`convex/walletTips.ts`), Stellar testnet RPC and the reader's wallet.
 * Loaded with the sheet (`import()`), never in a first load.
 *
 * The one Core call goes through `runTip`, the same client path as every
 * direct tip: the prepared values are checked against this site's network,
 * Core and token and the reader's own request, the call is simulated with
 * the payer as source, a payer who cannot spend the tip and its fee is not
 * asked, the wallet signs exactly that envelope, and only a sent envelope's
 * hash is recorded. The server alone says it was paid.
 */
import type { ConvexReactClient } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { bytesToHex } from '@/lib/stellar/bytes'
import { v2Runtime } from '@/lib/stellar/v2/chain-runtime'
import { highFeeWords } from '@/lib/payments/highFee'
import { runTip } from '@/lib/stellar/v2/tip-actions'
import { isWalletError } from '@/lib/stellar/v2/wallet-errors'
import { wallet } from '@/lib/stellar/v2/wallet-kit'
import { convexErrorCode } from '@/lib/tab-ui/tip-flow'
import { payerOnNetwork } from './payerOnNetwork'
import { tabStore } from './pending'
import { walletRowsOf } from './rows'
import type {
  PayResult,
  WalletTipReceiptView,
  WalletTipServices,
} from './services'
import { STOPPED, stoppedWords } from './stopped'
import { WORDS } from './words'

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
      return walletRowsOf(await wallet.listWallets())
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
      const payer = payerOnNetwork(runtime)
      // The wallet this tip is asked of, and whether it was found on another
      // account before it signed.
      let asked = wallet.getConnection()
      let moved = false
      const result = await runTip({
        config: runtime.config,
        server: payer.server,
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
          asked = wallet.getConnection()
          return asked?.address ?? null
        },
        sign: async (xdr, address) => {
          try {
            return (await wallet.signTransaction(xdr, { address })).signedTxXdr
          } catch (error) {
            // Only an error from before the signature names that account.
            moved =
              isWalletError(error, 'wrong-account') && !!error.walletAddress
            throw error
          }
        },
        canSpend: payer.canSpend,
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
            message: STOPPED.moved,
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
          // A fee far above normal: the wallet was not asked, and a try
          // at once meets the same fee, so the reader reads on.
          if (result.feeStroops)
            return {
              kind: 'not-sent',
              submissionId,
              message: highFeeWords('this tip', result.feeStroops),
              way: 'leave',
            }
          const show = result.view.show
          if (show.kind === 'cancelled' || show.kind === 'declined')
            return { kind: 'cancelled', submissionId }
          const missing = await payer.missing()
          // Read after that wait, with none before the words: the reader can
          // change account, or wallet, until then. None by now counts too: no
          // failure of a wallet ends the connection, only a disconnect does.
          const now = wallet.getConnection()
          const changed =
            now?.address !== asked?.address || now?.walletId !== asked?.walletId
          return {
            kind: 'not-sent',
            submissionId,
            ...stoppedWords(result.view, { moved, changed, missing }),
          }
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
