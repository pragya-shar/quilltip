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
  paymentsStore,
  readerHere,
  readerOf,
  tokenKey,
} from '@/lib/payments/store'
import {
  isFinal,
  receiptPhase,
  type WalletTipPhase,
} from '@/lib/walletTip/flow'
import {
  clearKnown,
  clearUnconfirmed,
  holdsBrowser,
  isOver,
  leaveUnconfirmed,
  pendingSnapshot,
  readPending,
  readUnconfirmed,
  releaseAt,
  settleReader,
  settleUnconfirmed,
  subscribePending,
  type KeptWalletTip,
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

/** Whether this page may read the session token at all. */
const tokenReadable = () => {
  try {
    window.localStorage.getItem(tokenKey() ?? '')
    return true
  } catch {
    return false
  }
}

/** Who is here, null for nobody; undefined while the page does not know. Where
 * the browser lets no page read a token, who the server answered for. */
const whoIsHere = (): string | null | undefined => {
  const here = readerHere()
  if (here !== undefined) return here
  const { auth, session, owner } = paymentsStore.get()
  return auth === 'signed-in' && !session && owner && !tokenReadable()
    ? readerOf(owner)
    : undefined
}

/** The same, with the token read again. */
const readerNow = () => {
  paymentsStore.readSession()
  return whoIsHere()
}

/** A run here still has its tip, also past its time: the wallet may answer. */
const underWay = () => {
  const run = walletTip.get()
  return !!run && !isFinal(run.phase.phase)
}

/** What the tab and this page hold of a wallet tip, for who is here now. */
const settle = () => {
  const here = readerNow()
  // Not known yet: it is not drawn, and nothing of it goes.
  if (here === undefined) return
  walletTip.settle(here)
  if (underWay()) settleReader(here)
  else settleUnconfirmed(here)
}

/** How a tip ended, and whose it was. */
type Ended = { phase: WalletTipPhase; reader: string | null }

/** Whether nobody heard how it ended: said to its own reader alone. */
const isUnconfirmed = (phase: WalletTipPhase | null) =>
  !!phase &&
  'message' in phase &&
  (phase.message === WORDS.unconfirmed ||
    phase.message === WORDS.unconfirmedLast)

/**
 * Nobody heard how `tip` ended, and it may still arrive: its note stays in the
 * tab, for its own reader. How this page says it to them, on this article.
 */
const endedUnconfirmed = (tip: KeptWalletTip, articleId: string): Ended => {
  leaveUnconfirmed(tip)
  settle()
  return {
    phase: {
      phase: 'not-sent',
      message:
        tip.articleId === articleId ? WORDS.unconfirmed : WORDS.unconfirmedLast,
    },
    reader: tip.reader,
  }
}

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
 * read here with its own key, and no second one starts meanwhile. One whose
 * end nobody heard (its time went over, or it was sent and the server has no
 * row for it) is said in the same place, on each article and after each load,
 * before a next one can start, until the reader has read it or is not here any
 * more (`readUnconfirmed`). While the page does not know who is here, none of
 * that is said, and no next one starts.
 *
 * A visitor can leave a tip that is under way to sign in, and then nobody is
 * told how it ended: a quiet line says before that to look in the wallet, for
 * as long as no result is known.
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
  const [ended, setEnded] = useState<Ended | null>(null)

  const reader = useSyncExternalStore(
    paymentsStore.subscribe,
    whoIsHere,
    () => undefined
  )
  const noted = useMemo(() => (stored ? readUnconfirmed() : null), [stored])
  // Before the first frame, at each change of who is here, and as a run here
  // lets its tip go.
  const running = !!run && !isFinal(run.phase.phase)
  useLayoutEffect(settle, [reader, stored, running])

  useEffect(() => {
    if (!kept?.submissionId) return
    const wait = releaseAt(kept) - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(() => {
      setNow(Date.now())
      if (walletTip.get()) return
      setEnded(endedUnconfirmed(kept, article.id))
    }, wait + 50)
    return () => clearTimeout(timer)
  }, [kept, article.id])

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
    // One the network took can be missing from an older copy of the server's
    // database: that proves nothing.
    if (receipt === null && open.txHash) {
      const over = endedUnconfirmed(open, article.id)
      if (!walletTip.get()) setEnded(over)
      return
    }
    // Else it was deleted by the server once no ledger could take it: nothing
    // was sent.
    const phase: WalletTipPhase = receipt
      ? receiptPhase(receipt, open.txHash !== null)
      : { phase: 'not-sent', message: WORDS.notSent }
    if (!isFinal(phase.phase)) return
    // What this tab knows goes before what it did not: its time can have run
    // out a moment ago, with a note, and words here.
    clearKnown(open.requestId)
    if (phase.phase !== 'sent') {
      if (!walletTip.get()) setEnded({ phase, reader: open.reader })
      return
    }
    setEnded(null)
    announceWalletTipSent({
      requestId: open.requestId,
      articleId: open.articleId,
      amountCents: open.amountCents,
      line: open.line,
    })
  }, [open, receipt, article.id])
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
            : line?.text === sent.line.text &&
                line.startOffset === sent.line.startOffset &&
                line.endOffset === sent.line.endOffset
              ? line
              : {
                  ...sent.line,
                  // Use the words of the receipt even after an edit.
                  startContainerPath: '',
                  endContainerPath: '',
                  via: 'tap',
                  anchor: null,
                },
        })
      }),
    [article.id, onSent]
  )

  // Said until it is read; not while another tip has the bar.
  const over: Ended | null =
    ended ??
    (noted && noted.reader === reader && !off
      ? {
          phase: { phase: 'not-sent', message: WORDS.unconfirmedLast },
          reader,
        }
      : null)
  const end = mine ? mine.phase : open ? null : (over?.phase ?? null)
  const whose = mine ? mine.asked.reader : (open ?? over)?.reader
  // A tip that may still arrive is said to its own reader, and to nobody
  // else who comes to this page.
  const lost = isUnconfirmed(end)
  const hidden = lost && whose !== reader
  const stopped = hidden ? null : end
  const phase: WalletTipPhase['phase'] | 'idle' = hidden
    ? 'idle'
    : (mine?.phase.phase ??
      (open
        ? receipt
          ? receiptPhase(receipt, open.txHash !== null).phase
          : open.txHash
            ? 'sending'
            : 'waiting'
        : (over?.phase.phase ?? 'idle')))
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
  /** The page finds out who is here before it says anything of an earlier tip
   * with no known end: no next one starts meanwhile. */
  const waits =
    reader === undefined && offered && (hidden || !!noted || isOver(kept, now))
  /** A visitor's tip is with the wallet or the network, with no result. */
  const checkFirst =
    reader === null &&
    whose === null &&
    (phase === 'approve' || phase === 'sending' || phase === 'waiting')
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
    if (failure || hidden) walletTip.stop()
  }
  const unconfirmed = lost && !hidden
  /** Then no other tip is offered beside it. One from the balance that is
   * under way stays in view until it is over, and so do the words of one that
   * is checked or was refused (read.css). */
  const alone = unconfirmed && !off
  useLayoutEffect(() => {
    // Somebody else is here, or nobody: it does not come back for its reader.
    if (hidden && reader !== undefined) clear()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden, reader])
  // A failure's words are for the line they were about, until the reader
  // goes on to another or tips another way.
  const place = passage
    ? `${article.id} ${passage.startOffset}-${passage.endOffset}:${passage.text}`
    : article.id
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
    // `alone`: the button of the other tip, which may have the focus, goes.
  }, [failure, alone])

  // Safari does not focus a pressed button: focus is put on it, so the end
  // of the tip can be read from it.
  const button = useRef<HTMLButtonElement>(null)
  // Still the second way in: before a press, and after one that came to
  // nothing and can be made again (its reason is then the bar's first row).
  const link = quiet && !sent && (phase === 'idle' || way === 'again')
  const press = () => {
    if (busy || off || waits) return
    focusDestination(button.current)
    if (way === 'leave') {
      holdTips(button.current)
      if (unconfirmed) clearUnconfirmed()
      return clear()
    }
    setEnded(null)
    pressed.current = passage
    const asked: WalletTipProps = {
      articleId: article.id,
      articleSlug: article.slug,
      writerName: article.writer.firstName || article.writer.name,
      payee: article.writer.payTo,
      // Not known yet: whom the token names. Who it turns out to be decides
      // (`settle`).
      reader: readerNow() ?? readerOf(paymentsStore.get().session),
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
      {checkFirst ? (
        <p className="qt-read__dock-note" data-check-first="">
          {WORDS.checkFirst}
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
        data-unconfirmed={alone || undefined}
        data-status={busy ? '' : undefined}
        aria-busy={busy || undefined}
        aria-disabled={busy || off || waits || undefined}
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
            ? `${words}${amount ? ` ${amount}` : ''}${checkFirst ? `. ${WORDS.checkFirst}` : ''}`
            : ''}
      </span>
    </div>
  )
}
