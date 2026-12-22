/**
 * Turns tips on for one published article, on the writer's press: the
 * account prepares the registration (its article id, content hash, the
 * writer's confirmed receiving address as the signer, the configured
 * contract and network); the request is checked against this site's own
 * settings before the wallet is asked; the writer chooses a wallet in
 * Quilltip's picker, which must be on that address and network; the fee
 * the network asks is shown and must be under the ceiling; the wallet
 * signs; the transaction is sent and recorded. The account confirms it
 * from the network afterwards: until then the sheet says "checking".
 * Loaded only after the press (the Stellar client and the wallet kit).
 *
 * A connection this step made is ended when the step ends without sending
 * (a wrong account, a refusal, a closed picker), so the next press asks
 * again and nothing of the wallet kit stays behind. When the writer leaves
 * the step (`signal`), no further step starts: the picker closes, and the
 * wallet is never asked to sign. What the wallet signed must be exactly
 * what was shown (its fee included), or nothing is sent.
 */
import { TransactionBuilder } from '@stellar/stellar-sdk'
import { api } from '@/convex/_generated/api'
import { bytesToHex } from '@/lib/stellar/bytes'
import type { Id } from '@/convex/_generated/dataModel'
import {
  runArticleAction,
  type ArticleActionDeps,
} from '@/lib/stellar/v2/article-actions'
import { v2Runtime } from '@/lib/stellar/v2/chain-runtime'
import { wallet } from '@/lib/stellar/v2/wallet-kit'
import { openWalletPicker, walletPicker } from '@/lib/stellar/v2/wallet-picker'
import { WalletError, isWalletError } from '@/lib/stellar/v2/wallet-errors'
import { forgetRememberedWallet } from '@/lib/wallet/remembered-wallet'
import { sheetStack } from '@/shell/sheetStack'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import {
  NO_WALLET,
  feeRefusal,
  type RegistrarResult,
  type TipsRegistrar,
} from '@/lib/drafts/tipsRegistrar'
import { setTipsWalletDisconnect } from '@/lib/drafts/tipsWallet'
import { noUsableWallet, setNoUsableWallet } from './pickerChoice'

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

/**
 * Opens the picker and settles its request however the sheet goes: a
 * choice, or nothing chosen when the sheet closes (also before its body
 * has loaded, or when it cannot open at all), when the writer leaves the
 * step, or at the request's time bound (`untilMs`), after which the
 * network would refuse it anyway.
 */
async function chooseWallet(signal: AbortSignal | undefined, untilMs: number) {
  setNoUsableWallet(false)
  const chosen = openWalletPicker()
  const cancelWhenClosed = () => {
    if (sheetStack.isOpen(WALLET_SHEET) || !walletPicker.isOpen()) return
    // Closed with no wallet that works here: the step says so.
    if (noUsableWallet())
      walletPicker.reject(
        new WalletError('no-wallet', 'No wallet that works here')
      )
    else walletPicker.cancel()
  }
  const cancel = () => {
    if (walletPicker.isOpen()) walletPicker.cancel()
  }
  // The picker is handed this kit: its own code never loads one.
  const opened = sheetStack.open(WALLET_SHEET, { kit: wallet })
  const stop = sheetStack.subscribe(cancelWhenClosed)
  signal?.addEventListener('abort', cancel)
  const bound = setTimeout(cancel, Math.max(0, untilMs - Date.now()))
  if (!opened) cancelWhenClosed()
  try {
    return await chosen
  } finally {
    stop()
    signal?.removeEventListener('abort', cancel)
    clearTimeout(bound)
  }
}

const left = (): RegistrarResult => ({ status: 'cancelled' })

/** How long one read of the network's latest ledger may take. */
export const LEDGER_READ_MS = 10_000

/**
 * The network's latest ledger. The RPC client sets no time bound of its
 * own, so a connection that stalls would hold the step with nothing to
 * press: a read with no answer in `LEDGER_READ_MS` fails as one the
 * network refused does.
 */
function readLedger(
  runtime: Pick<ReturnType<typeof v2Runtime>, 'latestLedger'>
): Promise<number> {
  return new Promise((resolve, reject) => {
    const bound = setTimeout(
      () => reject(new Error('The ledger read ran out of time')),
      LEDGER_READ_MS
    )
    runtime
      .latestLedger()
      .then(resolve, reject)
      .finally(() => clearTimeout(bound))
  })
}

type Prepare = (input: {
  articleId: Id<'articles'>
  to: string | undefined
  convex: Parameters<TipsRegistrar>[0]['convex']
  runtime: ReturnType<typeof v2Runtime>
}) => ReturnType<ArticleActionDeps['prepare']>

/**
 * One request for one article, as the account prepares it (`prepare`),
 * signed in the wallet on the address it names and sent. `notHere` is
 * the title when this site cannot send it at all; `what` names the
 * request when the network fee is far above normal.
 */
const articleCall =
  (prepareCall: Prepare, notHere: string, what: string): TipsRegistrar =>
  async ({ articleId, convex, onPhase, signal, to }) => {
    if (signal?.aborted) return left()
    setTipsWalletDisconnect(() => wallet.disconnect())
    let runtime: ReturnType<typeof v2Runtime>
    try {
      runtime = v2Runtime()
    } catch {
      return {
        status: 'failed',
        code: 'NOT_CONFIGURED',
        title: notHere,
        detail: 'Nothing was signed or sent.',
      }
    }
    // A connection made by this step, a fee past the ceiling, a changed
    // envelope, a picker past the time bound.
    let connected = false
    let feeTooHigh: string | null = null
    let envelopeChanged = false
    let timedOut = false
    let noWallet = false
    let submitted = false
    let untilMs = Date.now() + 300_000
    try {
      const result = await runArticleAction({
        convexArticleId: articleId,
        config: runtime.config,
        server: runtime.server,
        prepare: async () => {
          const prepared = await prepareCall({
            articleId: articleId as Id<'articles'>,
            to,
            convex,
            runtime,
          })
          untilMs = prepared.maxTime * 1000
          return prepared
        },
        connect: async (signer) => {
          if (signal?.aborted) return null
          // A wallet already connected on the receiving address signs; one
          // on another address is not used: the picker opens.
          const current = wallet.getConnection()
          if (current?.address === signer) return current.address
          try {
            const connection = await chooseWallet(signal, untilMs)
            connected = true
            if (signal?.aborted) return null
            return connection.address
          } catch (error) {
            if (isWalletError(error, 'cancelled')) {
              if (!signal?.aborted && Date.now() >= untilMs) timedOut = true
              return null
            }
            // No wallet that works here: said once by the step, no retry.
            if (isWalletError(error, 'no-wallet')) {
              noWallet = true
              return null
            }
            throw error
          }
        },
        sign: async (xdr, signer) => {
          const stopped = (reason: string) =>
            new WalletError('cancelled', reason)
          if (signal?.aborted) throw stopped('The writer left the step')
          // What the network asks as a fee, said before the wallet is asked,
          // and refused past the ceiling (nothing is signed then).
          const shown = TransactionBuilder.fromXDR(
            xdr,
            runtime.config.passphrase
          )
          const fee = shown.fee
          onPhase('signing', { feeStroops: fee })
          if (BigInt(fee) > FEE_CEILING_STROOPS) {
            feeTooHigh = fee
            throw stopped('The fee is above the ceiling')
          }
          const signed = (
            await wallet.signTransaction(xdr, { address: signer })
          ).signedTxXdr
          // Exactly what was shown, or nothing is sent.
          const back = TransactionBuilder.fromXDR(
            signed,
            runtime.config.passphrase
          )
          if (bytesToHex(back.hash()) !== bytesToHex(shown.hash())) {
            envelopeChanged = true
            throw stopped('The wallet changed the request')
          }
          if (signal?.aborted) throw stopped('The writer left the step')
          return signed
        },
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
            ...(feeTooHigh
              ? { detail: 'fee_above_ceiling' }
              : envelopeChanged
                ? { detail: 'envelope_changed' }
                : detail
                  ? { detail }
                  : {}),
          })
        },
        onPhase: (phase) => onPhase(phase),
      })
      if (result.status === 'submitted') {
        submitted = true
        return { status: 'submitted' }
      }
      // Stopped before the wallet was asked (`sendContractCall`), or here in
      // `sign`: the same refusal.
      if (result.status === 'failed' && result.feeStroops)
        return feeRefusal(result.feeStroops, what)
      if (feeTooHigh) return feeRefusal(feeTooHigh, what)
      if (envelopeChanged)
        return {
          status: 'failed',
          code: 'ENVELOPE_CHANGED',
          title: 'Your wallet changed the request',
          detail:
            'What it signed is not what was shown here, so it was not sent. Nothing was sent.',
        }
      if (noWallet)
        return {
          status: 'failed',
          code: NO_WALLET,
          title: 'No wallet works in this browser',
          detail: 'Nothing was signed.',
        }
      if (timedOut)
        return {
          status: 'failed',
          code: 'TIMED_OUT',
          title: 'The request ran out of time',
          detail: 'No wallet was chosen in time. Nothing was signed.',
        }
      if (result.status === 'cancelled') return left()
      // A wallet that signs before it can be checked (it cannot report its
      // network) is refused after signing: what it did is never sent.
      const detail =
        result.stage === 'wallet' &&
        !/Nothing was (signed|sent)/.test(result.message.detail)
          ? `${result.message.detail} Nothing was sent.`
          : result.message.detail
      return {
        status: 'failed',
        code: result.code,
        title: result.message.title,
        detail,
      }
    } finally {
      sheetStack.close(WALLET_SHEET)
      if (walletPicker.isOpen()) walletPicker.cancel()
      // Nothing sent: the connection this step made goes, so the next press
      // asks again (another wallet, another account).
      if (connected && !submitted) await wallet.disconnect().catch(() => {})
      tidyKitStorage()
    }
  }

/** Turns tips on: the article's registration, signed by the writer's
 * confirmed receiving address. */
const registerTips = articleCall(
  ({ articleId, convex }) =>
    convex.mutation(api.chain.articles.prepareRegistration, {
      articleId,
      requestId: crypto.randomUUID(),
    }),
  'Tips cannot be turned on on this site yet',
  'turning on tips for this article'
)

/** Moving a paused article, step 1: the address it pays proposes the
 * move to the writer's confirmed address. The proposal's last ledger
 * counts from the network's latest. */
export const proposeMove = articleCall(
  async ({ articleId, convex, runtime, to }) => {
    // The move goes only to the address this page shows as the writer's:
    // the server refuses any other before saving anything (WALLET_CHANGED),
    // and none is ever put to the wallet that signs it.
    if (!to) throw new Error('No wallet for earnings to move to')
    const prepared = await convex.mutation(
      api.chain.articles.prepareAuthorProposal,
      {
        articleId,
        requestId: crypto.randomUUID(),
        currentLedger: await readLedger(runtime),
        newAuthor: to,
      }
    )
    if (prepared.newAuthor !== to)
      throw new Error('The move names another address')
    return prepared
  },
  'Tips cannot be moved on this site yet',
  'moving this article’s tips'
)

/** Step 2: the writer's confirmed address accepts the move. */
export const acceptMove = articleCall(
  async ({ articleId, convex, runtime }) =>
    convex.mutation(api.chain.articles.prepareAuthorAccept, {
      articleId,
      requestId: crypto.randomUUID(),
      currentLedger: await readLedger(runtime),
    }),
  'Tips cannot be moved on this site yet',
  'moving this article’s tips'
)

/** The network's latest ledger, read before an acceptance is offered. */
export const latestLedger = (): Promise<number> => readLedger(v2Runtime())

export default registerTips
