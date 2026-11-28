/**
 * Turns tips on for one published article, on the writer's press: the
 * account prepares the registration (its article id, content hash, the
 * writer's confirmed receiving address as the signer, the configured
 * contract and network); the request is checked against this site's own
 * settings before the wallet is asked; the writer chooses a wallet in
 * Quilltip's picker, which must be on that address and network; the wallet
 * signs; the transaction is sent and recorded. The account confirms it
 * from the network afterwards: until then the sheet says "checking".
 * Loaded only after the press (the Stellar client and the wallet kit).
 */
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { runArticleAction } from '@/lib/stellar/v2/article-actions'
import { v2Runtime } from '@/lib/stellar/v2/chain-runtime'
import { wallet } from '@/lib/stellar/v2/wallet-kit'
import { openWalletPicker } from '@/lib/stellar/v2/wallet-picker'
import { isWalletError } from '@/lib/stellar/v2/wallet-errors'
import { forgetRememberedWallet } from '@/lib/wallet/remembered-wallet'
import { sheetStack } from '@/shell/sheetStack'
import type { TipsRegistrar } from '@/lib/drafts/tipsRegistrar'
import { setTipsWalletDisconnect } from '@/lib/drafts/tipsWallet'

/** The id of the wallet picker sheet (shell/sheets/write.ts). */
export const WALLET_SHEET = 'write-wallet'

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The kit keeps its own keys; with no wallet connected none may stay. */
function tidyKitStorage() {
  if (!wallet.getConnection()) forgetRememberedWallet(storage())
}

const registerTips: TipsRegistrar = async ({ articleId, convex, onPhase }) => {
  setTipsWalletDisconnect(() => wallet.disconnect())
  let runtime: ReturnType<typeof v2Runtime>
  try {
    runtime = v2Runtime()
  } catch {
    return {
      status: 'failed',
      title: 'Tips cannot be turned on on this site yet',
      detail: 'Nothing was signed or sent.',
    }
  }
  try {
    const result = await runArticleAction({
      convexArticleId: articleId,
      config: runtime.config,
      server: runtime.server,
      prepare: () =>
        convex.mutation(api.chain.articles.prepareRegistration, {
          articleId: articleId as Id<'articles'>,
          requestId: crypto.randomUUID(),
        }),
      connect: async () => {
        const current = wallet.getConnection()
        if (current) return current.address
        const chosen = openWalletPicker()
        sheetStack.open(WALLET_SHEET)
        try {
          return (await chosen).address
        } catch (error) {
          if (isWalletError(error, 'cancelled')) return null
          throw error
        }
      },
      sign: async (xdr, signer) =>
        (await wallet.signTransaction(xdr, { address: signer })).signedTxXdr,
      recordSubmitted: async (submissionId, txHash) => {
        await convex.mutation(api.chain.submissions.recordSubmitted, {
          submissionId: submissionId as Id<'chainSubmissions'>,
          txHash,
        })
      },
      recordFailed: async (submissionId, reason, detail) => {
        await convex.mutation(api.chain.submissions.recordSendFailed, {
          submissionId: submissionId as Id<'chainSubmissions'>,
          reason,
          ...(detail ? { detail } : {}),
        })
      },
      onPhase: (phase) => onPhase(phase),
    })
    if (result.status === 'submitted') return { status: 'submitted' }
    if (result.status === 'cancelled') return { status: 'cancelled' }
    return {
      status: 'failed',
      title: result.message.title,
      detail: result.message.detail,
    }
  } finally {
    sheetStack.close(WALLET_SHEET)
    tidyKitStorage()
  }
}

export default registerTips
