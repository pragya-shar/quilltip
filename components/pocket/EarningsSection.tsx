'use client'

import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { Icon } from '@/system/components/Icon'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { Notice } from '@/system/components/Notice'
import { TestnetNote } from '@/system/components/TestnetNote'
import { PendingIcon, WithdrawIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { paidTo } from '@/lib/pocket/paidTo'
import { usePocketSource } from '@/lib/pocket/source'
import type { ActivityView, EarningsView } from '@/lib/pocket/types'
import { usePocketWithdrawal } from '@/lib/pocket/withdrawalSource'
import {
  earlierWallet,
  earningsStayHere,
  passkeyPaidStays,
  passkeyWithdrawalLater,
  walletCollect,
  walletCollectGuidance,
  withdrawalLater,
  withdrawalMoney,
  withdrawalUnavailable,
  withdrawalView,
} from '@/lib/pocket/withdrawal'
import { EarningsWallet } from './EarningsWallet'
import { figureWidthStyle, tokenWidth } from './figureWidth'
import { FirstTipWords } from './FirstTipWords'
import { LargeMoney } from './LargeMoney'
import { WithdrawFigure } from './WithdrawFigure'
import { EARNINGS_WITHDRAW_LABEL, tipsCount } from './copy'
import { WITHDRAW_SHEET } from './sheetIds'
import { WORDS_SHEET, WORDS_TITLE } from './wordsSheet'

/** A source that does not say: a wallet account. */
const walletAccount = () => false

const positive = (money: { cents: number } | null | undefined) =>
  (money?.cents ?? 0) > 0

/**
 * A writer's money, three figures kept apart: what has arrived (collectable
 * once withdrawing exists), what is on its way (accepted, not arrived) and
 * what was paid to your wallet, or to your passkey account. Each is the sum
 * of the shares its rows show, net of the 2.5%, said once. Slow, held and
 * incomplete tips are told by their own rows. The first figure is called
 * "Ready to withdraw" when the backend says it is ready. The paid figure
 * appears once something was paid. Before the first tip arrives, what is on
 * its way is the one figure, with the words it was given for. The screen's
 * one testnet line sits right under the share, so the 97.5% is never said
 * without it (Pocket leaves its foot without one).
 */
export function EarningsSection({
  earnings,
  received,
  headingLevel,
  lead = false,
}: {
  earnings: EarningsView
  /** The tips to this writer, newest first. */
  received: ActivityView
  headingLevel: 2 | 3
  /** First in the balance: no rule above it. */
  lead?: boolean
}) {
  const source = usePocketSource()
  const withdraw = usePocketWithdrawal(source, earnings)
  const usePasskeyAccount = source.usePasskeyAccount ?? walletAccount
  const profile = usePasskeyAccount()
  const wallet = withdraw?.walletAddress
  const walletLoading =
    Boolean(withdraw) &&
    (wallet === undefined || (wallet === null && profile === null))
  const passkey = profile === true || wallet?.startsWith('C') === true
  const classicWallet = !passkey && wallet?.startsWith('G') === true
  // Where the money paid out so far went, by its own records: a writer can
  // have had a wallet before this passkey account. From a server that does
  // not say, by the account of now; the verified address says its kind too,
  // when the profile has not yet.
  const went = earnings.moves?.earningsTo
  const paidPasskey =
    went !== undefined
      ? went && went === 'passkey'
      : passkey
        ? true
        : classicWallet
          ? false
          : profile
  const withdrawal = withdraw?.entry
  const updating = withdraw?.updating
  const liveUnavailable =
    withdraw?.latest?.state === 'off' ||
    withdraw?.latest?.state === 'not_eligible'
  const inProgress =
    withdrawal?.state === 'sending' ||
    withdrawal?.state === 'checking' ||
    withdrawal?.state === 'still_checking'
  const readyToWithdraw =
    withdrawal?.state === 'ready' && !walletLoading && !updating
  const canViewWithdrawal =
    updating ||
    (withdrawal?.state !== 'off' &&
      withdrawal?.state !== 'not_eligible' &&
      !readyToWithdraw &&
      (inProgress || (!liveUnavailable && Boolean(withdrawal?.jobId))))
  const withdrawMoney = readyToWithdraw
    ? withdrawalMoney(earnings, withdrawal.amountBaseUnits)
    : null
  const withdrawToken =
    readyToWithdraw && withdrawal.amountBaseUnits
      ? source.format.token(withdrawal.amountBaseUnits)
      : null
  const withdrawAmount = withdrawMoney?.display ?? withdrawToken
  const canWithdraw = readyToWithdraw && withdrawal.canRequest && withdrawAmount
  // Quilltip's withdrawal off: a classic wallet account withdraws with its
  // own wallet (`Tab.claim`) in the same Withdraw sheet.
  const collect = walletCollect({
    latest: withdraw?.latest,
    walletAddress: wallet,
    passkey: passkey ? true : profile,
    earnings,
  })
  // A Withdraw button sits beside the line only when `collect` offers it
  // (the help is not shown while a withdrawal is ready or open).
  const earlier = earlierWallet(earnings, collect === 'collect')
  const guidance =
    walletLoading ||
    (classicWallet && withdraw?.latest?.state === 'off' && profile === null)
      ? withdrawalView(undefined).message
      : passkey
        ? passkeyWithdrawalLater
        : !withdraw
          ? earningsStayHere
          : !classicWallet
            ? withdrawalLater
            : collect
              ? walletCollectGuidance(collect, earlier)
              : liveUnavailable
                ? withdrawalUnavailable
                : withdrawalView(withdrawal).message
  const status =
    earnings.status === 'ready'
      ? 'ready'
      : earnings.status === 'loading'
        ? 'loading'
        : 'unavailable'
  const ready = status === 'ready'
  const counts = ready ? earnings.counts : null
  const pendingCount = counts?.pending ?? 0
  const withdrawalHelp =
    ready && !readyToWithdraw && !canViewWithdrawal && (guidance || earlier) ? (
      <>
        {guidance ? <p className="qt-pocket__plain">{guidance}</p> : null}
        {earlier ? (
          <p className="qt-pocket__plain" data-earlier-wallet="">
            {earlier.line}
          </p>
        ) : null}
      </>
    ) : null
  // Where earnings go, with the way to confirm or change it: shown once
  // the earnings are read, never for a passkey account.
  const earningsWallet = ready ? (
    <EarningsWallet address={wallet} passkey={passkey ? true : profile} />
  ) : null
  const heading = (
    <Heading level={headingLevel} variant="section" id="pocket-earnings">
      Your earnings
    </Heading>
  )
  if (
    ready &&
    !readyToWithdraw &&
    !canViewWithdrawal &&
    !positive(earnings.available) &&
    !positive(earnings.pending) &&
    !positive(earnings.onHold) &&
    !positive(earnings.notPaid) &&
    !positive(earnings.collected) &&
    !earnings.lagging
  )
    return (
      <section
        className="qt-pocket__earn"
        aria-labelledby="pocket-earnings"
        data-lead={lead || undefined}
      >
        {heading}
        <div className="qt-pocket__share">
          <p className="qt-pocket__plain">
            No earnings yet. Tips on your writing show up here, and you keep
            97.5% of each.
          </p>
          <TestnetNote />
        </div>
        {withdrawalHelp}
        {earningsWallet}
      </section>
    )
  const available = ready && !updating ? earnings.available : null
  // Nothing has arrived yet: no large zero above the money on its way.
  const onlyComing =
    available?.cents === 0 &&
    !readyToWithdraw &&
    !canViewWithdrawal &&
    !positive(earnings.collected) &&
    positive(earnings.pending)
  const coming = (
    <LargeMoney
      value={ready ? earnings.pending : null}
      status={status}
      size={onlyComing ? 'xl' : 'pending'}
      label={
        <span className="qt-pocket__with-icon">
          <Icon icon={PendingIcon} size={16} />
          {pendingCount > 0
            ? `On its way, ${tipsCount(pendingCount)}`
            : 'On its way'}
        </span>
      }
      unavailableText="Not available"
    />
  )
  return (
    <section
      className="qt-pocket__earn"
      aria-labelledby="pocket-earnings"
      aria-busy={status === 'loading' || undefined}
      data-lead={lead || undefined}
    >
      {heading}
      {status === 'unavailable' ? (
        <Notice tone="failure">
          Your earnings cannot be shown right now. Nothing you earned is lost.
        </Notice>
      ) : null}
      {updating ? (
        <MoneyFigure
          value={null}
          status="unavailable"
          size="xl"
          unavailableText="Updating…"
        />
      ) : readyToWithdraw ? (
        <WithdrawFigure
          money={withdrawMoney}
          token={withdrawToken}
          size="xl"
          label="Ready to withdraw"
        />
      ) : onlyComing ? (
        coming
      ) : (
        <LargeMoney
          value={available}
          status={status}
          size="xl"
          label={
            earlier?.kind === 'shared' ? 'Arrived, all your wallets' : 'Arrived'
          }
          unavailableText="Not available right now"
        />
      )}
      {onlyComing ? (
        pendingCount === 1 ? (
          <FirstTipWords received={received} />
        ) : null
      ) : (
        <div className="qt-pocket__pair">
          {coming}
          {positive(earnings.collected) ? (
            <LargeMoney
              value={ready ? earnings.collected : null}
              status={status}
              size="pending"
              label={`Paid ${paidTo(paidPasskey)}`}
              unavailableText="Not available"
            />
          ) : null}
        </div>
      )}
      {ready ? (
        <p className="qt-pocket__plain">
          {earnings.lagging
            ? 'Some tips are taking longer than usual. Quilltip has recorded them, but they have not arrived in your earnings yet.'
            : 'Quilltip records a new tip first and shows it as on its way. Your share arrives in your earnings only after Stellar testnet confirms it.'}
        </p>
      ) : null}
      {/* Tips that earned nothing have no line there. */}
      {ready &&
      [
        earnings.available,
        earnings.pending,
        earnings.onHold,
        earnings.collected,
      ].some(positive) ? (
        <Button
          variant="secondary"
          {...warmSheet(WORDS_SHEET)}
          onClick={() => sheetStack.open(WORDS_SHEET)}
        >
          {WORDS_TITLE}
        </Button>
      ) : null}
      {withdrawalHelp}
      {ready &&
      passkey &&
      paidPasskey !== false &&
      positive(earnings.collected) ? (
        <p className="qt-pocket__plain">{passkeyPaidStays}</p>
      ) : null}
      {collect === 'collect' && !canWithdraw && !canViewWithdrawal ? (
        <Button
          variant="primary"
          size="l"
          className="qt-pocket__withdraw"
          icon={WithdrawIcon}
          block
          {...warmSheet(WITHDRAW_SHEET)}
          onClick={() => sheetStack.open(WITHDRAW_SHEET)}
        >
          {EARNINGS_WITHDRAW_LABEL}
        </Button>
      ) : canWithdraw || canViewWithdrawal ? (
        <Button
          variant={canWithdraw ? 'primary' : 'secondary'}
          size="l"
          className="qt-pocket__withdraw"
          icon={canWithdraw ? WithdrawIcon : undefined}
          block
          {...warmSheet(WITHDRAW_SHEET)}
          onClick={() => {
            withdraw?.open()
            sheetStack.open(WITHDRAW_SHEET)
          }}
        >
          {canWithdraw ? (
            <span
              className="qt-pocket__withdraw-words"
              style={figureWidthStyle(tokenWidth(withdrawAmount))}
            >
              {`Withdraw ${withdrawAmount}`}
            </span>
          ) : (
            'View withdrawal'
          )}
        </Button>
      ) : null}
      {[available, earnings.pending, earnings.collected].some(
        (figure) => ready && figure?.converted === true
      ) ? (
        // Only when the money layer marks a figure as converted at today's
        // price.
        <p className="qt-pocket__fine">
          Held in Lumens. Figures move with the price; each tip below shows its
          dollars at the time.
        </p>
      ) : null}
      {earningsWallet}
      <div className="qt-pocket__share">
        <p className="qt-pocket__fine">
          These are your share. You keep 97.5% of every tip.
        </p>
        <TestnetNote />
      </div>
    </section>
  )
}
