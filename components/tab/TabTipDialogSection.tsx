'use client'

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  PaymentNotice,
  TestnetLabel,
  TransactionProgress,
  XlmAmount,
} from '@/components/payments'
import { Button } from '@/components/ui/button'
import { useTabServices } from '@/hooks/tab/TabServicesContext'
import { useTabTip, type TabTipTarget } from '@/hooks/tab/useTabTip'
import { TAB_ACTIONS, TAB_TIP, TAB_TIP_DIALOG } from '@/lib/copy/tab'
import { NOTICE_COPY, TAB_REFUSAL_COPY } from '@/lib/copy/payment-states'
import { formatXlm } from '@/lib/payments/format'
import { formatCents } from '@/lib/tip/v2/amount'
import {
  checkTabTipAmount,
  nextLimitsChange,
  tabTipMaxOf,
  type TabTipAmountCheck,
  type TabTipMax,
} from '@/lib/tab-ui/tip-limits'
import { TabTipAvailabilityNotice } from './TabTipAvailabilityNotice'
import {
  TabTipDialogSkeleton,
  type TabTipPlaceholder,
} from './TabTipDialogSkeleton'
import { TabTipOutcomeNotice } from './TabTipOutcomeNotice'

/**
 * Where the tab section stands, for the dialog around it:
 * - `loading`: the section is still finding out (#701); the dialog keeps
 *   the shape it expected until another phase arrives.
 * - `unavailable`: no quick tip here (no tab, no key on this device, …);
 *   the wallet tip is the primary action.
 * - `ready`: the tab can send the dialog's amount; its button is primary.
 * - `blocked`: the tab is ready, but a limit stops this amount (explained in
 *   the section); the wallet tip is primary again.
 * - `busy` / `result`: a quick tip is sending or has an answer; the dialog
 *   shows only this section.
 */
export type TabTipDialogPhase =
  | 'loading'
  | 'unavailable'
  | 'ready'
  | 'blocked'
  | 'busy'
  | 'result'

export type TabTipDialogProps = TabTipTarget & {
  /** The dialog's amount in US cents; null while it is not a valid amount. */
  amountCents: number | null
  writerName?: string
  manageHref?: string
  /**
   * The largest tab tip in whole cents at today's price while a quick tip is
   * on offer, else null. The dialog offers no preset above it.
   */
  /** The tab maximum at the current price, or null (#676). */
  onMaxChange?: (max: TabTipMax | null) => void
  onPhaseChange?: (phase: TabTipDialogPhase) => void
  /** "Send from your tab" was pressed without a valid amount. */
  onInvalidAmount?: () => void
  /** Closes the dialog after a result. */
  onDone?: () => void
  onAccepted?: (receiptId: string) => void
  /**
   * The shape to hold while the section loads: what the dialog expects from
   * the reader's tab (#701). Defaults to the one "no tab" line.
   */
  placeholder?: TabTipPlaceholder
  /**
   * Moves to the dialog's wallet tip, keeping the amount and passage; it
   * opens no wallet prompt. Offered where no quick tip can be made here.
   */
  onTipFromWallet?: () => void
}

function limitCopy(
  check: Exclude<TabTipAmountCheck, { ok: true }>,
  /** `TAB_TIP_MAX` in base units, for the above-max notice. */
  tipMax: string | null
): { title: string; detail: string } | null {
  switch (check.reason) {
    case 'no-price':
      return TAB_REFUSAL_COPY.noPrice
    case 'below-minimum':
      return TAB_REFUSAL_COPY.belowMinimum
    case 'above-max':
      // Without the limit in hand, the server's own words: no figure.
      return tipMax === null
        ? TAB_REFUSAL_COPY.aboveMax
        : TAB_TIP_DIALOG.aboveMax(
            formatXlm(tipMax),
            formatCents(check.maxCents)
          )
    case 'daily-limit':
      return TAB_TIP_DIALOG.dailyLimit(formatXlm(check.left))
    case 'key-limit':
      return TAB_TIP_DIALOG.keyLimit(formatXlm(check.left))
    case 'balance':
      return null
  }
}

/**
 * The tip dialog's "from your tab" section (issue #546). It sends the
 * dialog's amount with this browser's session key, with no wallet prompt,
 * and says before the reader sends when a limit stands in the way, so an
 * expected refusal never reaches the server.
 */
export function TabTipDialogSection({
  amountCents,
  writerName,
  manageHref = '/dashboard/tab',
  onMaxChange,
  onPhaseChange,
  onInvalidAmount,
  onDone,
  onAccepted,
  placeholder = { shape: 'line' },
  onTipFromWallet,
  ...target
}: TabTipDialogProps) {
  const tip = useTabTip(target)
  const id = useId()
  const { availability, state, outcome, progress, refusal, reader } = tip
  const ready = availability.kind === 'ready'
  const limits = reader.tab?.tipLimits ?? null
  const key =
    ready && reader.tab
      ? (reader.tab.keys.find((k) => k.keyId === availability.keyId) ?? null)
      : null

  // The limits hold until the price turns stale or the UTC day ends; the
  // query does not re-run as time passes, so the page checks again then.
  const services = useTabServices()
  const [now, setNow] = useState(() => services.now())
  useEffect(() => {
    if (!limits) return
    const wait = nextLimitsChange(limits, now) - services.now()
    const timer = setTimeout(
      () => setNow(services.now()),
      Math.min(Math.max(wait, 0), 2 ** 31 - 1)
    )
    return () => clearTimeout(timer)
  }, [limits, now, services])
  const checkAt = (at: number) =>
    ready && limits && amountCents !== null
      ? checkTabTipAmount({
          cents: amountCents,
          limits,
          free: availability.free,
          key,
          now: at,
        })
      : null
  const check = checkAt(now)

  const running = state.phase === 'running'
  const result = outcome?.kind === 'accepted' || outcome?.kind === 'unconfirmed'
  const phase: TabTipDialogPhase = running
    ? 'busy'
    : availability.kind === 'loading'
      ? 'loading'
      : result
        ? 'result'
        : ready
          ? check && !check.ok
            ? 'blocked'
            : 'ready'
          : 'unavailable'

  // While the tab can send, the dialog's presets follow its maximum at the
  // current price; a stale price offers no tab maximum. The dialog hears the
  // maximum and the phase before the browser paints (#701): a tab that
  // answers late would otherwise show, for a frame, the refusal of a preset
  // the maximum is about to lower.
  const max = ready && limits ? tabTipMaxOf(limits, now) : null
  const maxCents = max?.cents ?? null
  const tipMax = max?.stroops ?? null
  useLayoutEffect(
    () =>
      onMaxChange?.(
        maxCents !== null && tipMax !== null
          ? { cents: maxCents, stroops: tipMax }
          : null
      ),
    [maxCents, tipMax, onMaxChange]
  )
  useLayoutEffect(() => onPhaseChange?.(phase), [phase, onPhaseChange])
  useLayoutEffect(() => () => onMaxChange?.(null), [onMaxChange])

  // A refusal answered the amount it was sent with; a new amount clears it.
  const sentAmount = useRef<number | null>(null)
  const { reset } = tip
  useEffect(() => {
    if (
      outcome &&
      !result &&
      sentAmount.current !== null &&
      amountCents !== sentAmount.current
    ) {
      sentAmount.current = null
      reset()
    }
  }, [amountCents, outcome, result, reset])

  const send = async () => {
    if (amountCents === null) {
      onInvalidAmount?.()
      return
    }
    if (check && !check.ok) return
    // Check again at the press: the price or the day may have moved since.
    const current = services.now()
    const late = checkAt(current)
    if (late && !late.ok) {
      setNow(current)
      return
    }
    sentAmount.current = amountCents
    // Tell the dialog in this press, so it cannot close before the effect
    // below reports the running tip.
    onPhaseChange?.('busy')
    const sent = await tip.send(amountCents)
    if (sent?.kind === 'accepted') onAccepted?.(sent.receiptId)
  }

  const titleId = `${id}-title`
  const limitId = `${id}-limit`

  // The notice announces itself (the kit's live region); the button's
  // description points at it.
  // States that need no tab section of their own: the wallet gate already
  // asks the reader to sign in or verify, and an off switch says nothing.
  if (availability.kind === 'gate' || availability.kind === 'unavailable') {
    return null
  }
  if (availability.kind === 'loading') {
    return <TabTipDialogSkeleton {...placeholder} amountCents={amountCents} />
  }
  if (availability.kind === 'tab-none') {
    return (
      <p className="tip-tab-line">
        {TAB_TIP_DIALOG.noTab}{' '}
        <Link href={manageHref} className="tip-tab-link">
          {TAB_ACTIONS.open}
        </Link>
      </p>
    )
  }

  // The button's description: the notice's words once (the notice itself
  // also holds a live copy for the announcement).
  const reasonCopy =
    check && !check.ok
      ? check.reason === 'balance'
        ? NOTICE_COPY.insufficientTab(formatXlm(check.free))
        : limitCopy(check, limits?.tipMax ?? null)
      : null
  const explain =
    check && !check.ok ? (
      check.reason === 'balance' ? (
        <PaymentNotice
          kind="insufficient-balance"
          source="tab"
          available={check.free}
          action={{ href: manageHref, label: TAB_ACTIONS.topUp }}
          announce
          headingLevel={4}
        />
      ) : (
        <PaymentNotice
          kind="refused"
          copy={limitCopy(check, limits?.tipMax ?? null)!}
          // The daily and device limits, and the maximum when its XLM limit
          // is in hand, state an XLM amount (#676).
          showsAmount={
            check.reason === 'daily-limit' ||
            check.reason === 'key-limit' ||
            (check.reason === 'above-max' && limits?.tipMax != null)
          }
          announce
          headingLevel={4}
        />
      )
    ) : null

  return (
    <section className="tip-tab" aria-labelledby={titleId} data-phase={phase}>
      <div className="tip-tab-head">
        <h3 id={titleId} className="tip-tab-title">
          {TAB_TIP_DIALOG.heading}
        </h3>
        {ready ? (
          <span className="tip-tab-free">
            <span>
              <XlmAmount amount={availability.free} /> {TAB_TIP_DIALOG.free}
            </span>
            {/* The amount carries the network beside it (#676). */}
            <TestnetLabel />
          </span>
        ) : null}
      </div>

      {ready ? null : (
        <TabTipAvailabilityNotice
          availability={availability}
          manageHref={manageHref}
          walletAction={
            // This browser cannot hold a protected key (#764): the wallet
            // tip below is the way, with the same amount.
            availability.kind === 'key' &&
            availability.device.kind === 'unprotected' &&
            onTipFromWallet
              ? { onClick: onTipFromWallet, label: TAB_TIP.tipFromWallet }
              : undefined
          }
        />
      )}

      {progress ? (
        <TransactionProgress
          flow="tab-tip"
          source={progress}
          txHash={tip.settledTxHash}
          startedByUser
          audience="reader"
          summary={
            outcome?.kind === 'accepted'
              ? { amount: outcome.amount, to: writerName }
              : undefined
          }
          resultPlace="your tab"
          headingLevel={4}
          doneAction={
            outcome?.kind === 'accepted' && onDone
              ? { onClick: onDone, label: TAB_TIP_DIALOG.done }
              : undefined
          }
        />
      ) : null}

      <TabTipOutcomeNotice
        refusal={refusal}
        outcome={outcome}
        free={ready ? availability.free : undefined}
        manageHref={manageHref}
      />

      {phase === 'ready' || phase === 'blocked' ? (
        <>
          <div className="tip-tab-limit">{explain}</div>
          {reasonCopy ? (
            <p id={limitId} hidden>
              {reasonCopy.title}. {reasonCopy.detail}
            </p>
          ) : null}
          <p className="tip-hint">{TAB_TIP.noPrompt}</p>
          <Button
            type="button"
            className="tip-primary"
            aria-disabled={(check !== null && !check.ok) || undefined}
            aria-describedby={reasonCopy ? limitId : undefined}
            onClick={() => void send()}
          >
            {amountCents === null
              ? TAB_TIP_DIALOG.heading
              : // The wallet button's form: "$1", "$0.10" (#676).
                TAB_TIP_DIALOG.send(formatCents(amountCents))}
          </Button>
        </>
      ) : null}

      {phase === 'result' ? (
        <div className="tip-actions">
          {outcome?.kind === 'unconfirmed' && onDone ? (
            <Button type="button" className="tip-primary" onClick={onDone}>
              {TAB_TIP_DIALOG.done}
            </Button>
          ) : null}
          {outcome?.kind === 'unconfirmed' ? (
            <Link href={manageHref} className="tip-tab-link">
              {TAB_ACTIONS.manage}
            </Link>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="tip-v2-secondary"
              onClick={tip.reset}
            >
              {TAB_TIP.another}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  )
}
