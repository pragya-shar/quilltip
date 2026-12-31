'use client'

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useConvex, useMutation, useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { Icon } from '@/system/components/Icon'
import { Spinner } from '@/system/components/Spinner'
import { TipButtonFace } from '@/system/components/TipButtonFace'
import { focusDestination } from '@/system/inputModality'
import { DoneIcon, FailIcon } from '@/system/icons'
import type { Money } from '@/hooks/read/payments'
import { tipAmount } from '@/lib/payments/money'
import {
  isFinal,
  receiptPhase,
  type WalletTipPhase,
} from '@/lib/walletTip/flow'
import {
  clearPending,
  holdsBrowser,
  pendingSnapshot,
  readPending,
  releaseAt,
  subscribePending,
} from '@/lib/walletTip/pending'
import { announceWalletTipSent, onWalletTipSent } from '@/lib/walletTip/sent'
import type { WalletTipReceiptView } from '@/lib/walletTip/services'
import {
  ACTION_FROM,
  QUIET,
  WORDS,
  action,
  wayAfter,
} from '@/lib/walletTip/words'
import { labelAmount } from '@/system/money/tip'
import { focusIsOurs } from './dockFocus'
import { holdTips } from './holdTips'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import type { SentTip } from './TipBar'
import type { WalletTipProps, WithoutWallet } from './walletTip'
import { walletTip } from './walletTipStore'

/** The one amount a wallet tip sends, in cents and in the bar's words. */
const AMOUNT = { cents: 100, display: '$1' }

/** How long the bar keeps the line and the balance tip for a wallet tip the
 * network has: then the reader goes on, and the action still says it. */
export const WALLET_HOLD_MS = 20_000

/** The line a wallet tip is under way for; null with the tip over. */
export type WalletHold = { line: ChosenLine | null } | null

/**
 * "Tip Deniz $1 from wallet", under the balance tip: one press, one approval
 * in the reader's own wallet, and no account. The button says where the tip is
 * from the press to its end, and the line holds its ink meanwhile; a tip
 * that did not go says why above it, with one way on. Once the server has
 * verified the payment, the bar's receipt says it arrived (`onSent`).
 *
 * TipBar loads it after the page, in a row kept for it. No wallet code loads
 * before the press: a tip this tab has open (after a reload, say) is
 * read here with its own key, and no second one starts meanwhile.
 */
export function WalletTipAction({
  article,
  passage,
  off,
  quiet = false,
  sent = null,
  onHold,
  onSent,
  withoutWallet = null,
}: {
  article: IslandArticle
  passage: ChosenLine | null
  /** Another tip is under way: no press, and no words left from before. */
  off: boolean
  /** Beside a newcomer's one button: a text link, until it is pressed. */
  quiet?: boolean
  /** A tip from here just arrived: said in its place until the receipt has
   * covered the bar. */
  sent?: Money | null
  onHold: (hold: WalletHold) => void
  onSent: (sent: SentTip) => void
  /** The bar's tip without a wallet (a passkey), offered in the sheet to a
   * reader who has none; null where the bar does not offer it. */
  withoutWallet?: WithoutWallet | null
}) {
  const convex = useConvex()
  const run = useSyncExternalStore(
    walletTip.subscribe,
    walletTip.get,
    () => null
  )
  const mine = run?.asked.articleId === article.id ? run : null
  useEffect(() => () => walletTip.stop(), [article.id])
  // The line as it was chosen, with its anchor: the receipt's Share uses it.
  const pressed = useRef<ChosenLine | null>(null)

  const stored = useSyncExternalStore(
    subscribePending,
    () => pendingSnapshot(),
    () => ''
  )
  // Redrawn when the kept tip lets the tab go.
  const [now, setNow] = useState(() => Date.now())
  const kept = useMemo(() => (stored ? readPending() : null), [stored])
  const open = holdsBrowser(kept, now) ? kept : null
  /** How this tab's kept tip ended, when no run here says it. */
  const [ended, setEnded] = useState<WalletTipPhase | null>(null)

  useEffect(() => {
    if (!kept?.submissionId) return
    const wait = releaseAt(kept) - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(() => {
      setNow(Date.now())
      if (!walletTip.get())
        setEnded({ phase: 'not-sent', message: WORDS.unconfirmed })
    }, wait + 50)
    return () => clearTimeout(timer)
  }, [kept])

  // The open tip's receipt, read with this tab's observer key.
  const receipt = useQuery(
    api.walletTips.receipt,
    open
      ? {
          submissionId: open.submissionId as Id<'chainSubmissions'>,
          observerKey: open.observerKey,
        }
      : 'skip'
  ) as WalletTipReceiptView | null | undefined
  useEffect(() => {
    if (!open || receipt === undefined) return
    // Deleted by the server once no ledger could take it: nothing was sent.
    // One the network took can also be missing from an older copy of the
    // server's database: that proves nothing.
    if (receipt === null) {
      if (!walletTip.get())
        setEnded({
          phase: 'not-sent',
          message: open.txHash ? WORDS.unconfirmed : WORDS.notSent,
        })
      clearPending(open.requestId)
      return
    }
    const phase = receiptPhase(receipt, open.txHash !== null)
    if (!isFinal(phase.phase)) return
    if (phase.phase === 'sent')
      announceWalletTipSent({
        requestId: open.requestId,
        articleId: open.articleId,
        amountCents: open.amountCents,
        line: open.line,
      })
    else if (!walletTip.get()) setEnded(phase)
    clearPending(open.requestId)
  }, [open, receipt])
  // Sent, and the server has no hash for it (the page went away first): it
  // is told again, once. A run here tells it itself.
  const record = useMutation(api.walletTips.recordSubmitted)
  const told = useRef<string | null>(null)
  useEffect(() => {
    if (walletTip.get() || !open?.txHash || !receipt || receipt.txHash) return
    if (told.current === open.requestId) return
    told.current = open.requestId
    void record({
      submissionId: open.submissionId as Id<'chainSubmissions'>,
      observerKey: open.observerKey,
      txHash: open.txHash,
    }).catch(() => {})
  }, [open, receipt, record])

  // A verified wallet tip on this article marks its line.
  useEffect(
    () =>
      onWalletTipSent((sent) => {
        if (sent.articleId !== article.id) return
        const line = pressed.current
        onSent({
          requestId: sent.requestId,
          amount: tipAmount(sent.amountCents),
          passage: !sent.line
            ? null
            : line?.startOffset === sent.line.startOffset &&
                line.endOffset === sent.line.endOffset
              ? line
              : {
                  ...sent.line,
                  // The offsets are what mark the line.
                  startContainerPath: '',
                  endContainerPath: '',
                  via: 'tap',
                  anchor: null,
                },
        })
      }),
    [article.id, onSent]
  )

  const phase: WalletTipPhase['phase'] | 'idle' =
    mine?.phase.phase ??
    (open
      ? receipt
        ? receiptPhase(receipt, open.txHash !== null).phase
        : open.txHash
          ? 'sending'
          : 'waiting'
      : (ended?.phase ?? 'idle'))
  const stopped = mine ? mine.phase : open ? null : ended
  const failure = !stopped
    ? null
    : stopped.phase === 'cancelled'
      ? WORDS.cancelled
      : 'message' in stopped
        ? stopped.message
        : null
  const busy = phase !== 'idle' && !failure
  const way = failure
    ? ((stopped && 'way' in stopped ? stopped.way : undefined) ??
      wayAfter(failure))
    : null
  const words = failure
    ? {
        again: WORDS.tryAgain,
        another: WORDS.anotherWallet,
        leave: WORDS.keepReading,
      }[way!]
    : phase === 'idle'
      ? action(article.writer.firstName || article.writer.name)
      : !mine && open?.articleId !== article.id
        ? WORDS.elsewhere
        : phase === 'approve'
          ? WORDS.approve
          : phase === 'sending'
            ? WORDS.sending
            : phase === 'waiting'
              ? WORDS.waiting
              : WORDS.opening
  const offered = phase === 'idle' && !failure
  const amount =
    offered || (phase === 'sending' && words === WORDS.sending)
      ? AMOUNT.display
      : null

  // The bar holds the line from the press; with the network, not for long.
  const [held, setHeld] = useState(true)
  const sending = phase === 'sending'
  useEffect(() => {
    setHeld(true)
    if (!sending) return
    const stop = setTimeout(setHeld, WALLET_HOLD_MS, false)
    return () => clearTimeout(stop)
  }, [sending])
  const holding = !!mine && busy && held
  useLayoutEffect(() => {
    onHold(holding ? { line: pressed.current } : null)
    return () => onHold(null)
  }, [holding, onHold])

  const clear = () => {
    setEnded(null)
    if (failure) walletTip.stop()
  }
  // A failure's words are for the line they were about, until the reader
  // goes on to another or tips another way.
  const place = passage ? `${passage.startOffset}-${passage.endOffset}` : ''
  const shownFor = useRef(place)
  useEffect(() => {
    if (shownFor.current === place && !off) return
    shownFor.current = place
    clear()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, off])

  // The reason is read by focus, or by the status when the reader is
  // somewhere else.
  const note = useRef<HTMLParagraphElement>(null)
  const [unread, setUnread] = useState(false)
  useLayoutEffect(() => {
    const ours = focusIsOurs(note.current?.closest('.qt-dock'))
    setUnread(!!failure && !ours)
    if (failure && ours) focusDestination(note.current)
  }, [failure])

  // Safari does not focus a pressed button: focus is put on it, so the end
  // of the tip can be read from it.
  const button = useRef<HTMLButtonElement>(null)
  // Still the second way in: before a press, and after one that came to
  // nothing and can be made again (its reason is then the bar's first row).
  const link = quiet && !sent && (phase === 'idle' || way === 'again')
  const press = () => {
    if (busy || off) return
    focusDestination(button.current)
    if (way === 'leave') {
      holdTips(button.current)
      return clear()
    }
    setEnded(null)
    pressed.current = passage
    const asked: WalletTipProps = {
      articleId: article.id,
      articleSlug: article.slug,
      writerName: article.writer.firstName || article.writer.name,
      payee: article.writer.payTo,
      amountCents: AMOUNT.cents,
      amountDisplay: AMOUNT.display,
      line: passage && {
        text: passage.text,
        startOffset: passage.startOffset,
        endOffset: passage.endOffset,
      },
      withoutWallet,
    }
    void walletTip.press(asked, convex, {
      // A link states no amount: it opens the choice of wallet, which does.
      ask: link || way === 'another',
    })
  }
  return (
    <div
      className="qt-tip qt-read__wallet-tip"
      data-phase={sent ? 'sent' : undefined}
    >
      {failure ? (
        <p className="qt-tip__note" ref={note} tabIndex={-1}>
          <Icon icon={FailIcon} size={20} />
          <span>{failure}</span>
        </p>
      ) : null}
      <button
        ref={button}
        type="button"
        className="qt-tip__button"
        // Safari's Tab passes over a button that does not say it is a stop.
        tabIndex={0}
        data-wallet-tip-action={sent ? 'sent' : failure ? 'failed' : phase}
        data-quiet={link || undefined}
        data-status={busy ? '' : undefined}
        aria-busy={busy || undefined}
        aria-disabled={busy || off || undefined}
        onClick={press}
      >
        {link ? (
          QUIET
        ) : sent ? (
          <TipButtonFace
            words="Sent"
            amount={labelAmount(sent)}
            mark={<Icon icon={DoneIcon} size={20} />}
          />
        ) : (
          <TipButtonFace
            words={words}
            amount={amount}
            after={offered ? ACTION_FROM : null}
            mark={busy ? sending ? undefined : <Spinner /> : null}
          />
        )}
      </button>
      <span className="qt-visually-hidden" role="status">
        {failure
          ? unread
            ? failure
            : ''
          : busy
            ? `${words}${amount ? ` ${amount}` : ''}`
            : ''}
      </span>
    </div>
  )
}
