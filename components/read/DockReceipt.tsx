'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import './dockReceipt.css'
import { useBalance } from '@/hooks/read/payments'
import { Icon } from '@/system/components/Icon'
import { focusDestination } from '@/system/inputModality'
import { DoneIcon, ForwardIcon } from '@/system/icons'
import { labelAmount } from '@/system/money/tip'
import { focusIsOurs } from './dockFocus'
import type { SentReceipt } from './receipt'
import { ReceiptShare } from './ReceiptShare'
import { SaveAccount } from './SaveAccount'
import { FollowWriter } from './sheets/FollowWriter'

/** How far the reader scrolls on before the receipt makes room. */
export const FOLD_AFTER_PX = 96

/** The dock's testnet claim on the receipt, where the money just moved. */
const TESTNET_RECEIPT = 'Practice money on testnet, no cash value.'

/** The keys that scroll a page: the reader reading on. */
const SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
])

export type DockReceiptProps = {
  receipt: SentReceipt
  /** Put away: one row over the usual bar, with the way back to it. */
  folded: boolean
  onFold: (folded: boolean) => void
  /** Once it is on screen: the bar lets the tip go and the page makes room
   * for the line above it. */
  onShown: () => void
  /** Says it when the receipt's title does not take focus. */
  say: () => void
  /** The balance left, when it is known here. */
  left: string | null
  /** For a reader with no account: opens the sign-in sheet, where the
   * passkey offered here cannot be made. */
  onSave: ((mode: 'create' | 'sign-in') => void) | null
}

/**
 * The receipt, and the bar's sent state: it rises from the bar the tip was
 * sent with. What was sent and to whom, the writer's share (the line is
 * marked above it; the figure and where it is are in Balance), then Share,
 * Follow and, for a reader with no account, the way to have one. No scrim, no title bar, no close
 * button: the article goes on behind it, and reading on (a scroll of
 * `FOLD_AFTER_PX`, Escape, a tap on the page) puts it away as one row over
 * the usual bar. Loaded after the page (`receiptLoader.ts`).
 */
export function DockReceipt({
  receipt,
  folded,
  onFold,
  onShown,
  say,
  left,
  onSave,
}: DockReceiptProps) {
  const box = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const row = useRef<HTMLSpanElement>(null)
  const { article, line } = receipt
  const { writer } = article
  const amount = labelAmount(receipt.amount)

  // The first tip out of Quilltip's gift also says where the money came
  // from: only while the server's own figures add up to the gift.
  const { available, onlyTip } = useBalance()
  const gift =
    receipt.payer === 'balance' &&
    onlyTip?.requestId === receipt.requestId &&
    left === available?.display &&
    available.cents + receipt.amount.cents === onlyTip.gift.cents
      ? onlyTip.gift.display
      : null

  // On screen, once per tip: the title takes focus, so it is read, unless
  // the reader is somewhere else by now.
  useLayoutEffect(() => {
    if (focusIsOurs(box.current?.closest('.qt-dock')))
      focusDestination(title.current)
    else say()
    onShown()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.requestId])

  /** Whether focus was in the receipt when it was put away. */
  const held = useRef(false)
  const fold = useRef(onFold)
  useEffect(() => {
    fold.current = onFold
  })
  useEffect(() => {
    if (folded) return
    const stop = new AbortController()
    const options = { passive: true, signal: stop.signal }
    const away = () => {
      held.current = Boolean(box.current?.contains(document.activeElement))
      fold.current(true)
    }
    // Counted from where the reader takes the page over, so the page's own
    // move that keeps the line in view never puts the receipt away. The
    // browser scrolls before it says so: from where the page last stood.
    let from: number | null = null
    let stood = scrollY
    const takeOver = (event: Event) => {
      if (box.current?.contains(event.target as Node)) return
      from ??= stood
    }
    addEventListener('wheel', takeOver, options)
    addEventListener('touchmove', takeOver, options)
    addEventListener(
      'keydown',
      (event) => {
        // Focus is about to move, and the browser scrolls the page to a
        // control where it is drawn: until the rise ends, that is below the
        // screen. The receipt takes its place now.
        if (event.key === 'Tab')
          box.current?.style.setProperty('animation', 'none')
        else if (event.key === 'Escape' && !event.defaultPrevented) away()
        else if (SCROLL_KEYS.has(event.key)) takeOver(event)
      },
      options
    )
    addEventListener(
      'scroll',
      () => {
        if (from === null) stood = scrollY
        else if (Math.abs(scrollY - from) >= FOLD_AFTER_PX) away()
      },
      options
    )
    document.addEventListener(
      'click',
      (event) => {
        const target = event.target as Element
        if (
          target.isConnected &&
          !box.current?.contains(target) &&
          !target.closest('dialog, .qt-toasts')
        )
          away()
      },
      options
    )
    return () => stop.abort()
  }, [folded])

  // Focus follows: to the row when the receipt folds from under it (its
  // words, never its button: the key that scrolled must not press it), and
  // back to the title when the reader opens it again.
  const was = useRef(folded)
  useLayoutEffect(() => {
    if (was.current === folded) return
    was.current = folded
    if (!folded) focusDestination(title.current)
    else if (held.current) focusDestination(row.current)
  }, [folded])

  if (folded)
    return (
      <div className="qt-tipped">
        <Icon icon={DoneIcon} size={20} />
        <span ref={row} tabIndex={-1}>
          You tipped{' '}
          {line && !article.credit ? (
            'this line'
          ) : (
            <bdi>{writer.firstName}</bdi>
          )}{' '}
          {amount}
        </span>
        <button type="button" onClick={() => onFold(false)}>
          <span>Receipt</span>
          <Icon icon={ForwardIcon} size={16} />
        </button>
      </div>
    )
  return (
    <section ref={box} className="qt-receipt" aria-label="Receipt">
      <h2 ref={title} tabIndex={-1}>
        <span className="qt-receipt__tick" aria-hidden="true">
          <Icon icon={DoneIcon} size={20} />
        </span>
        <span>
          Sent {amount} to <bdi>{writer.name}</bdi>
        </span>
      </h2>
      <p className="qt-receipt__facts">
        {article.credit ? (
          // Quilltip put the text up itself, so all of the tip is its own.
          'All of it goes to Quilltip.'
        ) : (
          <>
            97.5% goes to <bdi>{writer.firstName}</bdi>.
          </>
        )}
        <span className="qt-receipt__small">
          {left
            ? `${left} left${gift ? ` of ${gift} from Quilltip` : ''}. `
            : null}
          <span data-testnet="">{TESTNET_RECEIPT}</span>
        </span>
      </p>
      {/* Another receipt's Share starts anew: it keeps no earlier address. */}
      <ReceiptShare key={receipt.requestId} article={article} line={line} />
      {writer.id ? (
        <FollowWriter writerId={writer.id} writer={writer.firstName} />
      ) : null}
      {onSave ? <SaveAccount onForm={onSave} /> : null}
    </section>
  )
}
