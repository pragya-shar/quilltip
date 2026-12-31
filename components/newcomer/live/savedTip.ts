/**
 * A newcomer's first tip, saved while the network costs too much for a first
 * gift (`convex/savedTips.ts`): the server fixes its receipt, this browser
 * signs it with the device key, and Quilltip sends it when the network is
 * cheaper, with or without this page.
 *
 * 1. **Signed as any tip is.** The press's price, this build's token and the
 *    writer the page was rendered with bound it (`signingBounds`), with the
 *    article id derived for that writer. `signTabTip` checks the receipt and
 *    writes it ahead in the local ledger before the signature leaves, so a
 *    tip that Quilltip sends days later is this browser's own on its next tip.
 * 2. **Saved once.** Every call carries the press's request id. The same id
 *    is the same tip on the server, so a lost answer is asked again with it.
 *    Nothing is saved before the signature is there.
 * 3. **Never by an old press.** From `FIRST_TIP_FOR_MS` after the press, by the
 *    wall clock (a phone may have slept in any wait here), nothing more is
 *    asked, signed or sent: before each save, before the signature, and before
 *    each time the signature leaves. A tip that was fixed and never signed is
 *    dropped; one whose signature may have arrived is only not known. An answer
 *    that says "saved" stands, whenever it is heard.
 * 4. **Noted for a sign-out.** From just before the first ask, this browser
 *    keeps the id, so that a sign-out the server never hears of drops the tip
 *    all the same (shell/signOut/savedTipNote.ts).
 */
import { pressTooOld } from '@/lib/payments/firstTipRequest'
import type { FirstTipRequest } from '@/lib/payments/types'
import {
  buildTokenContractId,
  readPriceMemory,
  signingBounds,
} from '@/lib/payments/signBounds'
import { signTabTip } from '@/lib/stellar/v2/tab/sign-tip'
import type { LocalLedger } from '@/lib/stellar/v2/tab/local-ledger'
import type {
  SessionKeyScope,
  SessionKeyStore,
} from '@/lib/stellar/v2/tab/session-key'
import { receiptLeafHex } from '@/lib/stellar/v2/tab/merkle'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'
import type { SignedTip, TipToSave } from '@/convex/savedTips'
import type { SavedEndReason } from '@/convex/lib/chain/savedTip'
import { forgetSavedTip, noteSavedTip } from '@/shell/signOut/savedTipNote'
import { pressNames } from '../firstPress'
import type { SaveNo, SaveResult } from '../services'

export type SavedTipDeps = {
  /** `savedTips.save`, by the site's own route. */
  save: (args: {
    devicePublicKey: string
    extractable: boolean
    tip: SaveFields & ReturnType<typeof pressNames>
  }) => Promise<unknown>
  /** `savedTips.sign`. */
  sign: (args: { requestId: string; signature: string }) => Promise<unknown>
  /** `savedTips.drop`: a receipt this browser does not sign. */
  drop: (args: { requestId: string }) => Promise<unknown>
  scope: Promise<SessionKeyScope>
  networkPassphrase: string
  keys: SessionKeyStore
  ledger: LocalLedger
  now?: () => number
}

type SaveFields = Pick<
  FirstTipRequest,
  'requestId' | 'articleId' | 'amountCents' | 'highlight'
>

const codeOf = (error: unknown): string | null => {
  const data = (error as { data?: unknown } | null)?.data
  const code = (data as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

/** The present number, which a refusal of an old id brings. */
const revisionOf = (error: unknown): string | null => {
  const { data } = (error ?? {}) as { data?: { tipRevision?: unknown } }
  const text = data?.tipRevision
  return typeof text === 'string' ? text : null
}

const no = (reason: SaveNo): SaveResult => ({ ok: false, reason })

const REFUSED: Record<string, SaveNo> = {
  SAVED_TIP_LIMIT: 'save-limit',
  SAVED_TIP_LIVE: 'already-saved',
  TAB_FIRST_TIP_HELD: 'already-saved',
  SAVED_TIP_NOT_FIRST: 'not-first',
  PRACTICE_NOT_PASSKEY: 'not-passkey',
  TAB_KEY_UNPROTECTED: 'key-unprotected',
  TAB_PRICE_UNAVAILABLE: 'price',
  SIGN_IN_AGAIN: 'sign-in-again',
  UNAUTHENTICATED: 'sign-in-again',
  WRONG_ACCOUNT: 'reader-changed',
  TAB_ARTICLE_UNKNOWN: 'article',
  TAB_ARTICLE_NOT_REGISTERED: 'article',
  TAB_ARTICLE_HAS_SPLITS: 'article',
  TAB_WRITER_UNVERIFIED: 'article',
  TAB_SELF_TIP: 'article',
  INVALID_PREPARE: 'article',
}
/** Any other refusal is definite too: no tip can be saved now. */
const refusalOf = (code: string): SaveNo => REFUSED[code] ?? 'save-closed'

/** Why a tip ended before it was saved, as the sheet names it. */
const ENDED: Partial<Record<SavedEndReason, SaveNo>> = {
  'article-gone': 'article',
  'text-changed': 'article',
  'payout-changed': 'article',
  price: 'price',
  'signed-out': 'sign-in-again',
}

/** Asked once more after no answer: the same request, so the same tip. */
async function twice<T>(ask: () => Promise<T>, still: () => boolean) {
  try {
    return await ask()
  } catch (error) {
    if (codeOf(error) !== null || !still()) throw error
    return ask()
  }
}

/**
 * Saves the press's tip. `mine`: whether the run that asked still goes on,
 * for the same reader; nothing is asked or signed after it ends.
 */
export async function saveFirstTip(
  deps: SavedTipDeps,
  input: {
    tip: Omit<FirstTipRequest, 'madeAt' | 'prepared'>
    devicePublicKey: string
    extractable: boolean
    priceUsd: number | null
    /** When the reader pressed, by the wall clock. */
    pressedAt: number
    payTo: string | null
    mine: () => boolean
  }
): Promise<SaveResult> {
  const { tip, mine } = input
  const now = deps.now ?? Date.now
  const old = () => pressTooOld(input.pressedAt, now())
  /** Another ask after a lost answer: only while the press is good. */
  const still = () => mine() && !old()
  // This browser's bounds first: a tip it would not sign is not asked for.
  const token = buildTokenContractId()
  if (!token) return no('save-closed')
  if (!input.payTo) return no('article')
  if (!input.priceUsd) return no('price')
  const scope = await deps.scope.catch(() => null)
  if (!scope || !mine()) return { ok: 'unknown' }
  const bounds = signingBounds(
    {
      amountCents: tip.amountCents,
      priceUsd: input.priceUsd,
      priceToken: token,
      payTo: input.payTo,
    },
    { tokenContractId: token },
    readPriceMemory(scope.readerAddress),
    now()
  )
  if ('refused' in bounds) return no('price')
  let article: string
  try {
    article = bytesToHex(articleId(bounds.writer, articleRef(tip.articleId)))
  } catch {
    return no('article')
  }
  const key = await deps.keys
    .getByPublicKey(scope, input.devicePublicKey)
    .catch(() => null)
  if (!key) return no('device')

  let fixed: TipToSave
  const first = noteSavedTip(tip.requestId)
  /** Its note goes only when no signature of it can be with the server: an
   * earlier ask of this press may have had no answer. */
  const never = (reason: SaveNo): SaveResult => {
    if (first) forgetSavedTip(tip.requestId)
    return no(reason)
  }
  const over = (result: SaveResult): SaveResult => {
    forgetSavedTip(tip.requestId)
    return result
  }
  /** The press is old by now, and nothing signed here has left. With no ask
   * of it before this one, its tip was never saved. */
  const tooOld = (): SaveResult =>
    first ? over({ ok: 'old' }) : { ok: 'unknown' }
  /** And what the server fixed for it goes now, not when its minutes are
   * over. */
  const dropped = (): SaveResult => {
    if (first) void deps.drop({ requestId: tip.requestId }).catch(() => {})
    return tooOld()
  }
  if (old()) return tooOld()
  try {
    fixed = (await twice(
      () =>
        deps.save({
          devicePublicKey: input.devicePublicKey,
          extractable: input.extractable,
          tip: {
            requestId: tip.requestId,
            articleId: tip.articleId,
            amountCents: tip.amountCents,
            highlight: tip.highlight,
            ...pressNames(tip),
          },
        }),
      still
    )) as TipToSave
  } catch (error) {
    const code = codeOf(error)
    // Nothing has this id.
    const present = revisionOf(error)
    if (code === 'TAB_OLD_ID' && present)
      return over({ ok: 'old-id', tipRevision: present })
    if (code !== null) return never(refusalOf(code))
    // The site of an earlier release does not take what this page says of its
    // press: it asked nothing for it.
    if ((error as { status?: unknown }).status === 400)
      return never('save-closed')
    return mine() && old() ? dropped() : { ok: 'unknown' }
  }
  // An earlier ask of this press, whose answer was lost.
  if (fixed.status === 'saved') return { ok: true, endsAt: fixed.endsAt }
  if (fixed.status === 'sent') return over({ ok: 'over' })
  if (fixed.status === 'ended')
    return over(
      fixed.signed
        ? { ok: 'over', ended: fixed.reason ?? 'other' }
        : { ok: 'lapsed' }
    )
  if (!mine()) return { ok: 'unknown' }
  if (old()) return dropped()

  const notSigned = (reason: SaveNo): SaveResult => {
    // Fixed and never signed: it was never saved, and goes now rather than
    // when its minutes are over.
    void deps.drop({ requestId: tip.requestId }).catch(() => {})
    return never(reason)
  }
  let signed: Awaited<ReturnType<typeof signTabTip>>
  let leafHash: string
  try {
    leafHash = receiptLeafHex(fixed.receipt)
    signed = await signTabTip(
      {
        prepareId: fixed.requestId,
        tabContractId: fixed.tabContractId,
        readerAddress: fixed.readerAddress,
        writer: fixed.writer,
        keyId: fixed.keyId,
        seq: fixed.seq,
        cumulativeBefore: fixed.cumulativeBefore,
        amount: fixed.amount,
        receipt: fixed.receipt,
        leafHashes: fixed.leafHashes,
        expiresAt: fixed.endsAt,
        existing: fixed.existing,
      },
      {
        // The device key the gift registers as key 0: not bound here yet.
        keys: { ...deps.keys, get: async () => key },
        ledger: deps.ledger,
        networkPassphrase: deps.networkPassphrase,
        tabContractId: scope.tabContractId,
        readerAddress: scope.readerAddress,
        maxAmount: bounds.maxAmount,
        minAmount: bounds.minAmount,
        writer: bounds.writer,
        keyId: 0,
        articleId: article,
        pressOld: old,
      }
    )
  } catch {
    // Not signed, or signed and not written ahead: it never leaves.
    return notSigned('device')
  }
  if (signed.kind === 'press_old') return dropped()
  if (signed.kind === 'retry_prepare') return notSigned('save-closed')
  if (signed.kind === 'stop')
    return notSigned(
      signed.reason === 'above_limit' || signed.reason === 'below_limit'
        ? 'price'
        : signed.reason === 'wrong_writer' || signed.reason === 'wrong_article'
          ? 'article'
          : 'save-closed'
    )
  if (!mine()) {
    void notSigned('save-closed')
    return { ok: 'unknown' }
  }

  const { signature } = signed.submit
  const forgetLeaf = () =>
    deps.ledger
      .forgetPending(scope, 0, fixed.writer, fixed.requestId, {
        seq: 1,
        leafHash,
      })
      .catch(() => {})
  /** Never saved, for certain: its leaf, written ahead, goes too. */
  const notSaved = async (reason: SaveNo): Promise<SaveResult> => {
    await forgetLeaf()
    return no(reason)
  }
  // Signed in time, and it has not left: it does not leave now.
  if (old()) {
    if (first) await forgetLeaf()
    return dropped()
  }
  let answer: SignedTip
  try {
    answer = (await twice(
      () => deps.sign({ requestId: fixed.requestId, signature }),
      still
    )) as SignedTip
  } catch (error) {
    const code = codeOf(error)
    if (code === null) return { ok: 'unknown' }
    const reason = refusalOf(code)
    // The same tip is signed again once the reader has confirmed.
    return reason === 'sign-in-again' ? no(reason) : notSaved(reason)
  }
  if (answer.status === 'saved') return { ok: true, endsAt: answer.endsAt }
  if (answer.status === 'sent') return over({ ok: 'over' })
  return over(
    answer.reason === 'expired'
      ? { ok: 'lapsed' }
      : await notSaved(ENDED[answer.reason] ?? 'save-closed')
  )
}
