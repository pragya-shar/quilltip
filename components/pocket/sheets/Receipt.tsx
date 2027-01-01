'use client'

import { useMemo, useRef, useState } from 'react'
import '../pocket.css'
import { TestnetNote } from '@/system/components/TestnetNote'
import { TextLink } from '@/system/components/TextLink'
import { labelAmount } from '@/system/money/tip'
import { holdPresses, SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { sheetStack } from '@/shell/sheetStack'
import { noteThanksSeen } from '@/components/today/thanksSeen'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { usePocketSource } from '@/lib/pocket/source'
import {
  SETTLE_MS,
  useSettlingPresses,
} from '@/hooks/addMoney/useSettlingPresses'
import type { ActivityItem } from '@/lib/pocket/types'
import {
  CREDIT_WORDS,
  KEPT_TITLE,
  paidTo,
  recordHref,
  rowWords,
  SHORT_WHEN_PAID,
  whenLong,
} from '../copy'
import { useItemNow } from '../itemNow'
import { PaidTo } from '../PaidTo'
import { LargeMoney } from '../LargeMoney'
import { ReceiptFact as Fact } from '../ReceiptFact'
import { rowAmount, shareReadsZero } from '../rowAmount'
import { NO_THANKS, thankedBy } from '@/lib/payments/thanks'
import { tipCounts } from '@/lib/payments/tipCounts'
import { SupporterLine } from '@/components/payments/SupporterLine'
import { ThankedYou } from '@/components/payments/ThankedYou'
import { ThanksNews } from '@/components/thanks/ThanksNews'
import { ThankAction } from '../ThankAction'
import { useSeen } from '../useSeen'
import { useWaitingTip } from '../useWaitingTip'
import { AddMoneyLink } from '../money/AddMoneyLink'
import { SendPress } from '../SendPress'
import {
  ADD_MONEY_LATER,
  addMoneyWay,
  PRACTICE_ON_ITS_WAY,
} from '@/lib/pocket/addMoneyWay'
import { formatExactAmount } from '@/lib/tokens/exact'

export type ReceiptProps = { item: ActivityItem }

/**
 * One tip's receipt, over the balance (declared in shell/sheets/pocket.ts,
 * loaded when it first opens). The figure is what the row shows, and the
 * receipt follows the row while it is open (`useItemNow`). The exact share
 * and Quilltip's fee are stated once, below, and only once the tip is
 * accepted. A tip received never names the reader.
 */
export default function ReceiptBody({
  props,
  close,
  open,
}: SheetBodyProps<ReceiptProps>) {
  const source = usePocketSource()
  const { format } = source
  const balance = source.useBalance()
  const usePasskeyAccount = source.usePasskeyAccount ?? walletAccount
  const passkey = usePasskeyAccount()
  // How this account can add money (`addMoneyWay`): the wallet's page only
  // for an account a wallet funds.
  const way = addMoneyWay(balance, passkey)
  // Open while the tip arrives, it says so: the list the balance under it
  // already reads, so nothing more is asked of the server.
  const activity = source.useActivity(props.item.role)
  const now = useItemNow(props.item, activity.items)
  const { item } = now
  const reader = item.role === 'reader'
  // A tip kept unsent: whether it can still go out, and its press on Send.
  // The receipt closes once that press was taken, not at the press: one that
  // sent nothing has its answer here.
  const { state, waited, presses, send } = useWaitingTip({
    now,
    list: activity.status,
    balance,
    // It closes by itself, up to seconds after the press: a key meant for it
    // presses nothing of what stood under it (system/pressGuard, rule 6). One
    // that the reader closed meanwhile is on its way out, and changes nothing.
    taken: () => {
      if (open === false) return
      holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
      close()
    },
  })
  const checking = state === 'asked' || state === 'reading'
  const sendable = state === 'send' || state === 'again'
  // "Send" sends on the press, with no later question. So a receipt that
  // offers it holds the second tap of the double tap that opened it; and
  // when the button comes into a receipt already open (the tip came to wait
  // meanwhile, or the last press was not taken), a tap that was on its way
  // to what stood there before. A receipt with no Send holds nothing as it
  // opens. Send can also go at any moment: a tap on its way to it presses
  // nothing of what stands there then. A sentence that changes by itself
  // holds Send alone: every other control, as Close, the scrim or "Read more",
  // takes a tap at once.
  const body = useSettlingPresses<HTMLDivElement>(
    sendable ? `send|${presses}` : checking ? `check|${presses}` : 'read',
    sendable ? SETTLE_MS : 0,
    !sendable,
    sendable,
    true
  )
  // The sentence that takes the place of Send, and its focus.
  const why = useRef<HTMLParagraphElement>(null)
  const words = rowWords(item, state)
  const neverSent = state !== null && words.status === 'failed'
  // Once the tip has waited here, what comes of it is said in the same
  // sentence: the focus may be on it, or on the Send that goes.
  const inPlace = state !== null || (waited && !words.waitingForBalance)
  // Words that the status has in full are shown and said there alone.
  const more = words.long !== words.short
  // What arrived and what did not, in this side's terms: the tip for the
  // reader, the share for the writer. Written by the money layer.
  const paid = reader ? item.paid : item.paidNet
  const unpaid = reader ? item.unpaid : item.unpaidNet
  const rest =
    item.status === 'not-paid' && paid.cents > 0 && unpaid ? unpaid : null
  // A share that reads $0.00 has no headline figure: the receipt says
  // whose tip it was, its status and the tip as sent.
  const zero = shareReadsZero(item)
  // A tip that did not arrive in full (paid in part, or waiting for the
  // reader's balance): its share and token amount are the whole tip's, so
  // they say so, on both sides. Only "Paid so far" or "Arrived so far"
  // arrived.
  const ifFull = item.status === 'not-paid'
  // A tip the server has not accepted has no share or fee yet.
  const accepted = item.status !== 'sending'
  // Only a reader's tip that counts has a supporter number, and a text that
  // Quilltip put up itself has no writer to support.
  const supporterOf =
    reader && tipCounts(item) && !item.credit ? item.requestId : null
  const useSupporterNumber = source.useSupporterNumber ?? noSupporterNumber
  const supporter = useSupporterNumber(supporterOf)
  const useThanks = source.useThanks ?? noThanks
  const read = useThanks(tipCounts(item) ? [item.id] : [])
  const thanks = read.of(item.id)
  const thanker = reader ? thankedBy(read, item.id) : null
  // A thanks not known when the receipt opens has one line held for it, for
  // as long as the receipt is open. The list under it usually knows.
  const [thanksHeld] = useState(reader && !read.settled)
  // Read here, it no longer waits: the balance's dot and Today's row.
  const slip = useRef<HTMLDivElement>(null)
  const said = thanker ? thanks?.thankedAt : null
  useSeen(
    slip,
    said ? { id: item.id, at: said } : undefined,
    '.qt-pocket__thanker',
    noteThanksSeen
  )
  const thankers = useMemo(
    () => [{ id: item.id, by: thanker, writer: item.counterparty.name }],
    [item.id, item.counterparty.name, thanker]
  )
  const token = item.exact
    ? formatExactAmount(
        reader ? item.exact.gross : item.exact.net,
        item.exact.token
      )
    : null
  return (
    <div className="qt-pocket__receipt" ref={body}>
      <div className="qt-pocket__slip" ref={slip}>
        {zero ? (
          <p className="qt-pocket__fine">
            {`A tip from a reader, for ${item.passage ? 'this line' : 'your article'}`}
          </p>
        ) : (
          <LargeMoney
            value={rowAmount(item)}
            size="l"
            tone={words.status === 'failed' ? 'muted' : 'default'}
            label={
              item.kept ? (
                KEPT_TITLE
              ) : reader ? (
                <PaidTo item={item} />
              ) : (
                `your share of a ${item.amount.display} tip from a reader, for ${item.passage ? 'this line' : 'your article'}`
              )
            }
          />
        )}
        {supporterOf ? <SupporterLine number={supporter} /> : null}
        {thanksHeld || thanker ? (
          <p className="qt-pocket__thanker">
            {thanker ? (
              <>
                <ThankedYou writerName={thanks!.writerName} />.
              </>
            ) : null}
          </p>
        ) : null}
        {reader ? <ThanksNews tips={thankers} /> : null}
        {item.passage && !item.kept ? (
          <blockquote className="qt-pocket__quote">
            {item.passageWhole ?? item.passage}
          </blockquote>
        ) : null}
        <dl className="qt-pocket__facts">
          {/* "Arrived" only for a tip that was paid out: a part paid whose
          share reads $0.00 still says what its row says. */}
          <Fact label="Status">
            <span aria-live="polite">
              {item.status === 'on-chain' ? 'Arrived' : words.short}
            </span>
          </Fact>
          {rest ? (
            <Fact label={reader ? 'Paid so far' : 'Arrived so far'}>
              {format.money(paid.cents)}{' '}
              {reader ? `reached ${paidTo(item)}` : 'arrived'};{' '}
              {format.money(rest.cents)}{' '}
              {item.reason === 'shortfall'
                ? 'is waiting'
                : reader
                  ? 'is back in your balance'
                  : 'did not complete'}
            </Fact>
          ) : null}
          {rest || zero ? (
            <Fact label="Tip as sent">{item.amount.display}</Fact>
          ) : null}
          <Fact label="When">{whenLong(item.at)}</Fact>
          {/* A tip that was not sent took nothing from anywhere, and of one
              nobody can tell that it did. */}
          {item.notSent || item.lost || neverSent ? null : (
            <Fact label={reader ? 'From' : 'To'}>
              {reader ? 'Your balance' : 'Your earnings'}
            </Fact>
          )}
          {/* All of a tip on a credited text is Quilltip's: no share of it
              is a writer's. */}
          {accepted && words.status !== 'failed' && !item.credit ? (
            <Fact
              label={
                reader
                  ? ifFull
                    ? 'Writer’s share if paid in full'
                    : 'Writer’s share'
                  : ifFull
                    ? 'Your share if paid in full'
                    : 'Your share'
              }
            >
              {item.fee && item.net
                ? `${format.money(item.net.cents)}, after Quilltip’s ${format.money(item.fee.cents)}`
                : '97.5%, after Quilltip’s 2.5%'}
            </Fact>
          ) : null}
          {token ? (
            <Fact
              label={
                !ifFull
                  ? 'Exact amount'
                  : reader
                    ? 'Tip as sent, in tokens'
                    : 'Your share in tokens if paid in full'
              }
            >
              <span className="qt-pocket__token">{token}</span>
            </Fact>
          ) : null}
          {/* The public record is the reader's own transaction: it names
              their account, so a writer's receipt never links it. */}
          {reader && item.txHash ? (
            <Fact label="Public record">
              <TextLink href={recordHref(item.txHash)} external>
                View
              </TextLink>
            </Fact>
          ) : null}
        </dl>
      </div>
      {/* The receipt shows dollars over the screen under it: it says the
          testnet line itself, once. The exact amount and, for the reader,
          the public record stay: they are the tip's true record. */}
      <TestnetNote />
      {inPlace ? (
        <div className="qt-pocket__add">
          {/* It has the focus from the press on, so its next words are said
              as they come. */}
          <p
            className={more ? 'qt-pocket__fine' : 'qt-visually-hidden'}
            ref={why}
            tabIndex={-1}
            aria-live={presses > 0 && more ? 'polite' : undefined}
          >
            {words.long}
          </p>
          {sendable ? (
            // Sent only by this press, once, for the reader it belongs to.
            // The request holds one tip: its amount and whom it pays.
            <SendPress
              asks={`${item.requestId}|${presses}`}
              to={why}
              onPress={send}
            >
              {`Send ${labelAmount(item.amount)}`}
            </SendPress>
          ) : null}
        </div>
      ) : reader && words.waitingForBalance && way === 'add' ? (
        // What to do, with the action beside it.
        <div className="qt-pocket__add">
          <p className="qt-pocket__fine">{words.long}</p>
          <AddMoneyLink>Add testnet money</AddMoneyLink>
        </div>
      ) : reader && words.waitingForBalance ? (
        // An account that cannot add money (or not known yet): what
        // happened, and no way to add money that would lead nowhere.
        <p className="qt-pocket__fine">
          {SHORT_WHEN_PAID}
          {way === 'later'
            ? ` ${ADD_MONEY_LATER}`
            : way === 'on-its-way'
              ? ` ${PRACTICE_ON_ITS_WAY}`
              : null}
        </p>
      ) : more ? (
        <p className="qt-pocket__fine">{words.long}</p>
      ) : null}
      {item.credit ? (
        <p className="qt-pocket__fine">{CREDIT_WORDS[item.credit.kind]}</p>
      ) : null}
      {item.article.href ? (
        // Leaving for the article closes this receipt and the balance under
        // it, so nothing stays open over the next page.

        <p
          className="qt-pocket__article"
          onClickCapture={(event) => {
            if ((event.target as HTMLElement).closest('a')) {
              close()
              sheetStack.close('pocket')
            }
          }}
        >
          {item.article.title}{' '}
          <TextLink href={item.article.href} variant="standalone">
            Read more
          </TextLink>
        </p>
      ) : null}
      {reader ? null : <ThankAction item={item} thanks={thanks} block />}
    </div>
  )
}

/** A source that does not say: a wallet account. */
const walletAccount = () => false
/** A source with no supporter numbers. */
const noSupporterNumber = () => null
/** A source that reads no thanks. */
const noThanks = () => NO_THANKS
