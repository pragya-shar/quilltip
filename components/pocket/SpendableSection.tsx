'use client'

import { Button } from '@/system/components/Button'
import { Icon } from '@/system/components/Icon'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { Notice } from '@/system/components/Notice'
import { AddIcon, ForwardIcon, PendingIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { ADD_MONEY_SHEET, EXACT_AMOUNT_SHEET } from './sheetIds'
import { usePocketSource } from '@/lib/pocket/source'
import { AddMoneyLink } from './money/AddMoneyLink'
import { QuickTipsSection } from './money/QuickTipsSection'
import type { BalanceView } from '@/lib/pocket/types'
import { pricePauseWords } from '@/lib/payments/pricePause'

/**
 * What the person can tip with now: one figure, exactly as the money layer
 * writes it, with the exact token amount one tap away. Tips on their way
 * out are said in words beside it (they are already out of it), never as a
 * second balance. Add money appears only once the money layer can add money;
 * until then a line says how money arrives today, with a link to the page
 * that does it. When the money layer knows no
 * price, the balance is the exact token amount and no dollar value is shown.
 */
export function SpendableSection({
  balance,
  compact,
}: {
  balance: BalanceView
  /** A writer: the earnings below lead, so this figure is smaller. */
  compact: boolean
}) {
  const source = usePocketSource()
  const addMoney = source.useAddMoney()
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
  const tokenFigure = noPrice && exact ? exact.available : null
  const outgoing =
    status === 'ready' && balance.pending && balance.pending.cents > 0
      ? balance.pending
      : null
  const figure = tokenFigure ? (
    <span className="qt-money qt-pocket__token-balance" data-size="m">
      <span className="qt-pocket__token-figure">
        {source.format.token(tokenFigure)}
      </span>
      <span className="qt-money__label">Ready to tip</span>
    </span>
  ) : (
    <MoneyFigure
      value={available}
      status={status}
      size={compact ? 'm' : 'xl'}
      label="Ready to tip"
      unavailableText={
        noPrice ? 'Dollar value not known' : 'Not available right now'
      }
    />
  )
  return (
    <section className="qt-pocket__spend" aria-label="Ready to tip">
      {converted && exact ? (
        // A converted figure is a button: it opens the exact token amount
        // with an explanation.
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
      {converted ? (
        <p className="qt-pocket__fine">
          Held in Lumens. The dollar figure moves with the price.
        </p>
      ) : noPrice ? (
        <p className="qt-pocket__fine">
          Dollar amounts are not available right now, so tipping is paused.
        </p>
      ) : null}
      {status === 'ready' && balance.pricePausedUntil ? (
        <p className="qt-pocket__fine">
          {pricePauseWords(balance.pricePausedUntil, Date.now())}
        </p>
      ) : null}
      {outgoing ? (
        <p className="qt-pocket__line">
          <Icon icon={PendingIcon} size={16} />
          <span>
            <MoneyFigure value={outgoing} size="s" /> in tips on its way to
            writers. It is already taken out of what you can tip.
          </span>
        </p>
      ) : null}
      {balance.status === 'closing' ? (
        <Notice tone="pending">
          Your balance is being withdrawn. Tipping is paused until it finishes.
        </Notice>
      ) : null}
      {addMoney ? (
        <Button
          variant={compact ? 'secondary' : 'primary'}
          icon={AddIcon}
          {...warmSheet(ADD_MONEY_SHEET)}
          onClick={() => sheetStack.open(ADD_MONEY_SHEET)}
        >
          Add money
        </Button>
      ) : status === 'ready' ? (
        // How money arrives today, at a zero balance too: the current
        // balance page, until the money layer can add money here.
        // One sentence and one control at full height (44 px), not a
        // sentence and an inline link that repeat each other.
        <div className="qt-pocket__add">
          <p className="qt-pocket__fine">
            Money comes from a Stellar testnet wallet.
          </p>
          <AddMoneyLink>Add testnet money</AddMoneyLink>
        </div>
      ) : null}
      {status === 'ready' ? <QuickTipsSection /> : null}
    </section>
  )
}
