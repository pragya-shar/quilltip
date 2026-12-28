'use client'

import { useSyncExternalStore } from 'react'
import { firstTipState } from '@/shell/firstTipState'
import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { TESTNET_NOTE_SHORT } from '@/system/components/TestnetNote'
import { AddIcon, ForwardIcon, PendingIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import {
  ADD_MONEY_SHEET,
  BALANCE_WITHDRAW_SHEET,
  EXACT_AMOUNT_SHEET,
  type BalanceWithdrawProps,
} from './sheetIds'
import { usePocketSource } from '@/lib/pocket/source'
import { addedDepositWords } from '@/lib/pocket/addedDeposit'
import { AddMoneyLink } from './money/AddMoneyLink'
import { BeforeMoney } from './BeforeMoney'
import { PracticeRefill } from './PracticeRefill'
import type { AddMoneyProps } from './sheets/AddMoney'
import { figureWidthStyle, tokenWidth } from './figureWidth'
import { LargeMoney } from './LargeMoney'
import { OtherDevices } from './OtherDevices'
import { QuietAdd } from './QuietAdd'
import { QuickTipsSection } from './money/QuickTipsSection'
import { SavedTipSection } from './SavedTipSection'
import { STOPPED_LABEL } from './stoppedWords'
import {
  BALANCE_END_WITHDRAWAL_LABEL,
  BALANCE_WITHDRAW_LABEL,
  closingLabel,
  START_CONFIRMED_NOTE,
  START_SENT_LABEL,
  START_SENT_NOTE,
  START_WITHDRAWAL_LABEL,
  closingWords,
  practiceStaysBehind,
  unlockedLeft,
} from './copy'
import type { BalanceView } from '@/lib/pocket/types'
import { PRICE_PAUSE_BALANCE_WORDS } from '@/lib/payments/pricePause'
import { ADD_MONEY_LATER, addMoneyWay } from '@/lib/pocket/addMoneyWay'

/**
 * What the person can tip with now: one figure, exactly as the money layer
 * writes it, with the exact token amount one tap away. Tips on their way
 * out are said in words beside it (they are already out of it), never as a
 * second balance. Add money appears only once the money layer can add money;
 * until then a line says how money arrives today, with a link to the page
 * that does it, for an account a wallet funds (`addMoneyWay`); a passkey
 * account is told adding its own money comes later, and what else stands
 * before its first money (`BeforeMoney`). When the money layer knows no price,
 * the balance is the exact token amount and no dollar value is shown.
 *
 * Practice money from Quilltip is said as such:
 * its exact dollars, no token amount, no wallet and no quick tips, since a
 * reader who holds it approves nothing for it. In a balance that also holds
 * the reader's own money, one line says how much of the figure it is.
 * Where the server offers a passkey account more of it, one press asks from
 * here (`PracticeRefill`); "Adding your own money comes later." stays beside
 * it, since practice money is never the reader's own. While some of it is
 * left, a passkey account can turn quick tips off on its other devices from
 * here (`OtherDevices`).
 *
 * A balance being withdrawn is what comes back to the reader, not what can
 * be tipped: two lines say when it unlocks (a day, "soon", or unlocked,
 * `closingWords`) and that adding money cancels the withdrawal, and quick
 * tips are not offered. Once unlocked, a wallet account withdraws it to its
 * wallet from here (the balance withdraw sheet); a passkey account is
 * offered no wallet step and is told so. With nothing of the reader's own
 * left (only practice money, or nothing at all) the control ends the
 * withdrawal instead: it sends nothing (`unlockedLeft`). While closing,
 * adding money is named only for a reader who can add it, and the
 * practice money lines are not shown, so no two lines disagree: the line
 * that says how much of the figure is practice money says it stays.
 *
 * An open balance with money of the reader's own can start its withdrawal
 * from here: a quiet control under the others, never the primary, that
 * opens the same sheet at its first step. Not for practice money alone or
 * an empty balance (the contract refuses a start), nor for a passkey
 * account (no wallet signs it), so no words promise it to them.
 *
 * `quiet`: a writer whose tip balance is empty, below their earnings. No
 * figure: one line about adding money, only one that is true for this
 * account (a passkey account cannot be funded from a wallet), and quick
 * tips, which hold the control that turns a device's quick tips off.
 *
 * A first tip saved, not sent, with nothing else to tip with: that, and no
 * figure (`SavedTipSection`).
 */
export function SpendableSection({
  balance,
  compact,
  quiet = false,
}: {
  balance: BalanceView
  /** A writer: the earnings below lead, so this figure is smaller. */
  compact: boolean
  quiet?: boolean
}) {
  const source = usePocketSource()
  const addMoney = source.useAddMoney()
  const usePasskeyAccount = source.usePasskeyAccount ?? walletAccount
  const passkey = usePasskeyAccount()
  const startSent = (source.useSentStart ?? noStartSent)(balance)
  const added = (source.useAddedDeposit ?? noDepositAdded)()
  // A deposit Stellar testnet confirmed that the figure does not hold yet:
  // said until the balance read shows it, so the earlier figure is never
  // the only word after "Added". A first deposit has no balance yet
  // (`none`): the zero there is an answered one too.
  const addedLine =
    added &&
    (balance.status === 'ready' ||
      balance.status === 'closing' ||
      balance.status === 'none') ? (
      <p className="qt-pocket__line" role="status">
        <Icon icon={PendingIcon} size={16} />
        <span>{addedDepositWords(source.format.money(added.cents))}</span>
      </p>
    ) : null
  const firstTip = useSyncExternalStore(
    firstTipState.subscribe,
    firstTipState.get,
    firstTipState.get
  )
  if (firstTip.phase === 'saved' && !balance.available?.cents)
    return <SavedTipSection saved={firstTip} />
  // A passkey is being removed: nothing here can be tipped or added now, and
  // `TippingStopped` says so above. The figure says only where the money is.
  const stopped = !!balance.backupClosed
  if (quiet && stopped) return null
  if (quiet)
    return <QuietAdd balance={balance} passkey={passkey} lead={addedLine} />
  // How this account can add money (`addMoneyWay`): a passkey account,
  // which no wallet can fund, is never sent to the wallet's page.
  const way = addMoneyWay(balance, passkey)
  const status =
    balance.status === 'loading'
      ? 'loading'
      : balance.status === 'unavailable' || balance.status === 'signed-out'
        ? 'unavailable'
        : 'ready'
  const available = status === 'ready' ? balance.available : null
  // The money layer says which figure is converted at today's price; the screen
  // never decides it.
  const converted = available?.converted === true
  const exact = status === 'ready' ? balance.exact : null
  // Read, but with no price to say it in dollars: the token amount stands in
  // for the figure. Never a dollar zero.
  const noPrice =
    status === 'ready' && balance.noAmountReason === 'price' && !available
  // A passkey account acts on dollars only: the token amount is its record,
  // one tap away (the exact amount), never the figure it reads first. Only
  // an account known to be a wallet's reads it first: while the kind loads,
  // the figure says no dollar value, so it never flips from a token amount.
  const tokenFigure =
    noPrice && exact && passkey === false ? exact.available : null
  const exactBehind = (converted || (noPrice && passkey === true)) && exact
  const outgoing =
    status === 'ready' && balance.pending && balance.pending.cents > 0
      ? balance.pending
      : null
  // Being withdrawn: when it unlocks, in the Pocket's words (#671). Once
  // unlocked, what is left to withdraw decides the words and the control:
  // own money (Withdraw), or nothing of the reader's own (End, which sends
  // nothing).
  const left = balance.status === 'closing' ? unlockedLeft(balance) : 'own'
  const closing =
    balance.status === 'closing'
      ? closingWords(balance.closing, {
          left,
          practiceStays: practiceStaysBehind(balance),
          canAdd: way === 'add',
          passkey: passkey === true,
          grantsOn: balance.practice?.grantsOn === true,
        })
      : null
  // Practice money and nothing of the reader's own. While the balance is
  // being withdrawn the closing words alone say what it can do.
  const practiceOnly =
    status === 'ready' && balance.holds === 'practice' && !closing
  const practiceToTip = practiceOnly && !!available && available.cents > 0
  // Starting a withdrawal: an open balance, a wallet account, and money of
  // the reader's own (`unlockedLeft` reads what is the reader's own).
  const canStart =
    balance.status === 'ready' &&
    passkey === false &&
    unlockedLeft(balance) === 'own'
  const practiceIn =
    status === 'ready' &&
    balance.holds === 'both' &&
    balance.practiceLeft &&
    balance.practiceLeft.cents > 0
      ? balance.practiceLeft
      : null
  // Practice money does not come back: the label then says where it is.
  const figureLabel = closing
    ? closingLabel(balance)
    : stopped
      ? STOPPED_LABEL
      : 'Ready to tip'
  const figure = tokenFigure ? (
    <span className="qt-money qt-pocket__token-balance" data-size="m">
      <span
        className="qt-pocket__token-figure"
        style={figureWidthStyle(tokenWidth(source.format.token(tokenFigure)))}
      >
        {source.format.token(tokenFigure)}
      </span>
      <span className="qt-money__label">{figureLabel}</span>
    </span>
  ) : (
    <LargeMoney
      value={available}
      status={status}
      size={compact ? 'm' : 'xl'}
      label={figureLabel}
      unavailableText={
        noPrice ? 'Dollar value not known' : 'Not available right now'
      }
    />
  )
  return (
    <section className="qt-pocket__spend" aria-label={figureLabel}>
      {exactBehind ? (
        // A converted figure, or a passkey account's figure with no price,
        // is a button: it opens the exact token amount with an explanation.
        <button
          type="button"
          className="qt-pocket__figure-button"
          aria-haspopup="dialog"
          {...warmSheet(EXACT_AMOUNT_SHEET)}
          onClick={() => sheetStack.open(EXACT_AMOUNT_SHEET)}
        >
          {figure}
          {/* Seen on touch too, where no hover hints that it opens. */}
          <span className="qt-pocket__figure-hint" aria-hidden="true">
            Exact amount
            <Icon icon={ForwardIcon} size={16} />
          </span>
          <span className="qt-visually-hidden">. Show the exact amount</span>
        </button>
      ) : (
        figure
      )}
      {practiceIn ? (
        <p className="qt-pocket__fine">
          Includes {practiceIn.display} of practice money.{' '}
          {closing
            ? 'It stays in your balance.'
            : stopped
              ? null
              : 'It can only be tipped.'}
        </p>
      ) : null}
      {converted ? (
        <p className="qt-pocket__fine">
          Held in Lumens. The dollar figure moves with the price.
        </p>
      ) : noPrice ? (
        <p className="qt-pocket__fine">
          Dollar amounts are not available right now, so tipping is paused.
        </p>
      ) : null}
      {status === 'ready' && balance.pricePausedUntil && !noPrice ? (
        <p className="qt-pocket__fine">{PRICE_PAUSE_BALANCE_WORDS}</p>
      ) : null}
      {addedLine}
      {outgoing ? (
        <p className="qt-pocket__line">
          <Icon icon={PendingIcon} size={16} />
          <span>
            <MoneyFigure value={outgoing} size="s" /> in tips on its way to
            writers. It is already taken out of what you can tip.
          </span>
        </p>
      ) : null}
      {closing ? (
        // The column's full width, not a boxed notice: at 200% text on a
        // 320 px screen a notice's padding and glyph leave a long day
        // ("Wednesday,") no room, and it breaks.
        <div className="qt-pocket__closing" data-closing={closing.form}>
          <p className="qt-pocket__closing-title">{closing.title}</p>
          <p className="qt-pocket__fine">{closing.body}</p>
          {closing.form === 'unlocked' && passkey === false ? (
            <Button
              variant="primary"
              {...warmSheet(BALANCE_WITHDRAW_SHEET)}
              onClick={() =>
                sheetStack.open(
                  BALANCE_WITHDRAW_SHEET,
                  practiceIn
                    ? ({
                        practice: practiceIn.display,
                      } satisfies BalanceWithdrawProps)
                    : undefined
                )
              }
            >
              {left === 'own'
                ? BALANCE_WITHDRAW_LABEL
                : BALANCE_END_WITHDRAWAL_LABEL}
            </Button>
          ) : null}
        </div>
      ) : null}
      {stopped ? (
        <p className="qt-pocket__fine">
          {practiceOnly ? 'Practice money from Quilltip. ' : null}
          {TESTNET_NOTE_SHORT}
        </p>
      ) : practiceOnly ? (
        <div className="qt-pocket__practice">
          {practiceToTip ? (
            <p className="qt-pocket__fine">
              <strong>Practice money from Quilltip.</strong>{' '}
              {balance.practice?.keyHere
                ? 'On this phone, tips from it need no approval. '
                : null}
              It can only be tipped.
            </p>
          ) : null}
          {/* Practice money again, where the server offers it on this
              phone; else the account's lines, as they always were. */}
          <PracticeRefill
            balance={balance}
            passkey={passkey}
            otherwise={
              <>
                {available && available.cents > 0 ? null : (
                  <BeforeMoney balance={balance} way={way} />
                )}
                {/* The figure's own group says testnet: "practice money"
                    alone does not. */}
                <p className="qt-pocket__fine">
                  {ADD_MONEY_LATER} {TESTNET_NOTE_SHORT}
                </p>
              </>
            }
          />
        </div>
      ) : addMoney && way === 'add' ? (
        <Button
          variant={compact ? 'secondary' : 'primary'}
          icon={AddIcon}
          {...warmSheet(ADD_MONEY_SHEET)}
          onClick={() =>
            sheetStack.open(
              ADD_MONEY_SHEET,
              practiceIn
                ? ({ practice: practiceIn.display } satisfies AddMoneyProps)
                : undefined
            )
          }
        >
          Add money
        </Button>
      ) : status === 'ready' && way === 'add' ? (
        // How money arrives, at a zero balance too: a press opens the Add
        // money sheet (the link's address is only a fallback).
        // One sentence and one control at full height (44 px), not a
        // sentence and an inline link that repeat each other.
        <div className="qt-pocket__add">
          <p className="qt-pocket__fine">
            Money comes from a Stellar testnet wallet.
          </p>
          <AddMoneyLink practice={practiceIn?.display}>
            Add testnet money
          </AddMoneyLink>
        </div>
      ) : status === 'ready' &&
        (way === 'later' || way === 'not-open') &&
        !closing ? (
        // A passkey account: no wallet line and no way to its page. Not
        // while closing: the closing words say what it can do then. The
        // wallet's line above names testnet; this one does too.
        <>
          <BeforeMoney balance={balance} way={way} />
          <p className="qt-pocket__fine">
            {ADD_MONEY_LATER} {TESTNET_NOTE_SHORT}
          </p>
        </>
      ) : null}
      {canStart && startSent ? (
        // A start this tab sent, not in the balance read yet: no second
        // start is offered. The control opens the same sheet, which follows
        // the request already sent and never asks the wallet again.
        <div className="qt-pocket__add">
          <p className="qt-pocket__fine" role="status">
            {startSent === 'started' ? START_CONFIRMED_NOTE : START_SENT_NOTE}
          </p>
          <Button
            variant="quiet"
            {...warmSheet(BALANCE_WITHDRAW_SHEET)}
            onClick={() =>
              sheetStack.open(BALANCE_WITHDRAW_SHEET, {
                start: true,
              } satisfies BalanceWithdrawProps)
            }
          >
            {START_SENT_LABEL}
          </Button>
        </div>
      ) : canStart ? (
        <Button
          variant="quiet"
          {...warmSheet(BALANCE_WITHDRAW_SHEET)}
          onClick={() =>
            sheetStack.open(BALANCE_WITHDRAW_SHEET, {
              start: true,
            } satisfies BalanceWithdrawProps)
          }
        >
          {START_WITHDRAWAL_LABEL}
        </Button>
      ) : null}
      {/* Quick tips are off while a balance is being withdrawn. */}
      {status === 'ready' && !practiceOnly && !closing && !stopped ? (
        <QuickTipsSection />
      ) : null}
      {practiceToTip && passkey && !stopped ? (
        <OtherDevices balance={balance} />
      ) : null}
    </section>
  )
}

/** A source that does not say: a wallet account. */
const walletAccount = () => false

/** A source that does not say: no start was sent from here. */
const noStartSent = () => null

/** A source that does not say: no deposit was confirmed from here. */
const noDepositAdded = () => null
