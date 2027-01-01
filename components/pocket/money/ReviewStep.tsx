'use client'

import { Button } from '@/system/components/Button'
import { Switch } from '@/system/components/Switch'
import { warmSheet } from '@/shell/sheets/preload'
import {
  LEDGER_FINE_PRINT,
  MONEY_ONLY_LINE,
  QUICK_TIPS_DEFINITION,
  TURN_OFF_LATER,
  consentLine,
  withdrawalReadyLine,
} from '@/lib/addMoney/words'
import type { QuickTipsChoice } from '@/lib/addMoney/plan'
import { UNLOCK_DAYS } from '@/lib/pocket/startWithdrawal'
import { BALANCE_WITHDRAW_SHEET } from '../sheetIds'
import { AskButton } from './AskButton'
import { Rows } from './Rows'

/**
 * What the pressed button said. Only the button that reads "… and cancel
 * the withdrawal" agrees to cancel one: the sheet takes the reader's
 * consent from this press, never from what the page knows of a withdrawal.
 */
export type ReviewPress = { cancelsWithdrawal: boolean }

/**
 * State 9: what the request does, with its fee, before the wallet is
 * asked. The primary button names what the reader agrees to. Quick tips
 * are stated in their exact unit (the cap in XLM, the end as a date and a
 * time), from the prepared request.
 */
export function ReviewStep({
  title,
  stepLabel,
  rows,
  choice,
  withQuickTips,
  consent,
  replaces = null,
  unavailableLine = null,
  timeNote = true,
  cancelsWithdrawal,
  onWithdrawFirst = null,
  practiceStays = false,
  primary,
  againLabel,
  asks,
  busy,
  onPrimary,
  onChoice,
  onNotNow,
}: {
  title: string
  /** "Step 2 of 2" after linking in this sheet. */
  stepLabel: string | null
  rows: { label: string; value: string; spoken?: string; show?: boolean }[]
  /** The note that the end time can move: only where a time is shown. */
  timeNote?: boolean
  choice: QuickTipsChoice
  withQuickTips: boolean
  /** The until and cap of the approval, when the request carries one. */
  consent: { until: string; cap: string } | null
  /** What this device's current approval allows, when this one replaces
   * it ("This replaces … up to 39.27 XLM (≈ $5.00) …"). */
  replaces?: string | null
  /** With no choice: why quick tips are not offered here. */
  unavailableLine?: string | null
  cancelsWithdrawal: boolean
  /** With `cancelsWithdrawal`, when that withdrawal can be made now: goes
   * to it, and leaves this request. Null: nothing is said of that. */
  onWithdrawFirst?: (() => void) | null
  /** With `onWithdrawFirst`: practice money stays in the balance. */
  practiceStays?: boolean
  primary: string
  /** "Also set up quick tips" / "Also renew quick tips". */
  againLabel: string
  /** What the wallet is asked for (`AskButton`). */
  asks: string
  busy: boolean
  /** The press that asks the wallet, with what its button said. */
  onPrimary: (press: ReviewPress) => void
  onChoice: (withQuickTips: boolean) => void
  onNotNow: () => void
}) {
  const consentBlock =
    withQuickTips && consent ? (
      <>
        <p className="qt-add__consent">
          {consentLine(consent.until, consent.cap)}
        </p>
        {replaces ? <p className="qt-add__fine">{replaces}</p> : null}
        {timeNote ? <p className="qt-add__fine">{LEDGER_FINE_PRINT}</p> : null}
        <p className="qt-add__fine">{TURN_OFF_LATER}</p>
      </>
    ) : null
  return (
    <div className="qt-add__step">
      {stepLabel ? <p className="qt-add__step-label">{stepLabel}</p> : null}
      <p className="qt-add__lead">{title}</p>
      <Rows rows={rows} />
      {cancelsWithdrawal ? (
        <p className="qt-add__body">
          {onWithdrawFirst
            ? withdrawalReadyLine(UNLOCK_DAYS, practiceStays)
            : 'A withdrawal of your balance is under way. Adding money cancels it, and your balance stays here.'}
        </p>
      ) : null}
      {choice === 'switch' ? (
        <>
          <Switch
            label="Also set up quick tips on this device"
            description={QUICK_TIPS_DEFINITION}
            checked={withQuickTips}
            disabled={busy}
            onChange={onChoice}
          />
          {consentBlock}
        </>
      ) : choice === 'add-only' ? (
        withQuickTips ? (
          <>
            <p className="qt-add__body">{QUICK_TIPS_DEFINITION}</p>
            {consentBlock}
          </>
        ) : (
          <p className="qt-add__body">{MONEY_ONLY_LINE}</p>
        )
      ) : unavailableLine ? (
        <p className="qt-add__body">{unavailableLine}</p>
      ) : null}
      <div className="qt-add__actions">
        {cancelsWithdrawal ? (
          // Adding money here cancels the withdrawal: never the primary
          // action, and its button says so before the press.
          <>
            {onWithdrawFirst ? (
              <Button
                variant="primary"
                size="l"
                block
                {...warmSheet(BALANCE_WITHDRAW_SHEET)}
                onClick={onWithdrawFirst}
              >
                Withdraw first
              </Button>
            ) : (
              <Button
                data-leaves=""
                variant="primary"
                size="l"
                block
                onClick={onNotNow}
              >
                Keep the withdrawal
              </Button>
            )}
            <AskButton
              asks={`${asks}|cancels`}
              variant="secondary"
              block
              loading={busy}
              onClick={() => onPrimary({ cancelsWithdrawal: true })}
            >
              {`${primary} and cancel the withdrawal`}
            </AskButton>
          </>
        ) : (
          <>
            <AskButton
              asks={asks}
              variant="primary"
              size="l"
              block
              loading={busy}
              onClick={() => onPrimary({ cancelsWithdrawal: false })}
            >
              {primary}
            </AskButton>
            {choice === 'add-only' ? (
              <Button
                variant="quiet"
                block
                disabled={busy}
                onClick={() => onChoice(!withQuickTips)}
              >
                {withQuickTips ? 'Add money only' : againLabel}
              </Button>
            ) : null}
            <Button
              data-leaves=""
              variant="quiet"
              block
              disabled={busy}
              onClick={onNotNow}
            >
              Not now
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
