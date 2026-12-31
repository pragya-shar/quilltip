'use client'

import './pocket.css'
import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { Notice } from '@/system/components/Notice'
import { Skeleton } from '@/system/components/Skeleton'
import { TestnetNote } from '@/system/components/TestnetNote'
import { BalanceIcon } from '@/system/icons'
import { useBalanceReading } from '@/shell/balance'
import { POCKET } from '@/shell/navigation'
import { openSignIn } from '@/shell/signIn'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { figuresShown, paymentsStore } from '@/lib/payments/store'
import { usePocketSource } from '@/lib/pocket/source'
import type {
  ActivityView,
  BalanceView,
  EarningsView,
} from '@/lib/pocket/types'
import { activityLists, LOADING_ACTIVITY } from './activityModel'
import { ActivitySection } from './ActivitySection'
import { useAskedTip } from './askedTip'
import { ago } from './copy'
import { EarningsSection } from './EarningsSection'
import { LargeMoney } from './LargeMoney'
import { SpendableSection } from './SpendableSection'
import { TippingStopped } from './TippingStopped'
import { useNow } from '@/hooks/payments/useNow'
import { useThanksWait } from '@/hooks/payments/useThanksWait'
import { NO_THANKS } from '@/lib/payments/thanks'
import { tipCounts } from '@/lib/payments/tipCounts'
import { useOpenAt } from './openAt'
import { PocketPlaceholder } from './PocketPlaceholder'
import { usePracticeKeyRenewal } from './practiceRenewal'
import { writerMemory } from './writerMemory'

const someMoney = (money: { cents: number } | null | undefined) =>
  (money?.cents ?? 0) > 0

/**
 * A writer with earnings whose tip balance is known to be empty: earnings
 * lead, and adding money is one quiet line below them. An empty balance is
 * an exact or converted zero the server answered, with no tip on its way
 * out and a known price; a balance still loading, closing or unavailable
 * keeps its own figure first.
 */
function leadsWithEarnings(balance: BalanceView, earnings: EarningsView) {
  return emptyBalance(balance) && earningsLead(earnings)
}

/** The balance half: an answered zero, nothing on its way out, a price. */
function emptyBalance(balance: BalanceView) {
  if (balance.status !== 'ready' && balance.status !== 'none') return false
  if (!balance.available || balance.available.cents > 0) return false
  return !someMoney(balance.pending) && !balance.pricePausedUntil
}

/** The earnings half: answered, with a figure or tips running late. */
function earningsLead(earnings: EarningsView) {
  if (earnings.status !== 'ready') return false
  return (
    earnings.lagging ||
    [
      earnings.available,
      earnings.pending,
      earnings.onHold,
      earnings.notPaid,
      earnings.collected,
    ].some(someMoney)
  )
}

/**
 * Whether the order of spending and earnings still waits on an answer: a
 * person who writes, or may, with an answer still loading that could put
 * the earnings first. A balance with money to tip, or earnings with
 * nothing in them, settle it without the other answer.
 */
function orderOpen(
  balance: BalanceView,
  earnings: EarningsView,
  isWriter: boolean | null
) {
  if (isWriter === false) return false
  if (balance.status !== 'loading' && earnings.status !== 'loading')
    return false
  const balanceMayLead = balance.status === 'loading' || emptyBalance(balance)
  const earningsMayLead =
    earnings.status === 'loading' || earningsLead(earnings)
  return balanceMayLead && earningsMayLead
}

/** How long one placeholder may hold both sections. */
export const ORDER_HOLD_MS = 3_000

/**
 * True once an open order was given up for this mount: after
 * ORDER_HOLD_MS, or at once while offline. The balance then keeps its own
 * order, so an answer that comes later moves nothing already drawn.
 */
function useReleasedOrder(open: boolean, offline: boolean): boolean {
  const [released, setReleased] = useState(false)
  // Offline: given up in this render, before anything is drawn.
  if (open && offline && !released) setReleased(true)
  useEffect(() => {
    if (!open || released) return
    const timer = setTimeout(() => setReleased(true), ORDER_HOLD_MS)
    return () => clearTimeout(timer)
  }, [open, released])
  return released
}

/** Whether this person writes, as the money layer says: true, false, or
 * null while it does not know (loading, signed out, unavailable). */
function writerSignal(earnings: EarningsView): boolean | null {
  return earnings.isWriter ?? null
}

/** A source that reads no thanks. */
const noThanks = () => NO_THANKS
/** The tips of a list that can be thanked. */
const countedIds = (view: ActivityView) =>
  view.items.filter(tipCounts).map((item) => item.id)

/**
 * The balance: what you can tip with, a writer's earnings kept apart, and
 * money activity with a receipt for each row. The same content in the
 * phone sheet, the desktop panel and the /pocket page. A failure of payments
 * stays here: the figures say they are unavailable and nothing else breaks.
 */
export function Pocket({ headingLevel = 3 }: { headingLevel?: 2 | 3 }) {
  const reading = useBalanceReading()
  const source = usePocketSource()
  // Whose figures these are (null in a fixture): the remembered writer
  // state is kept for that account only, and read only while the figures
  // may be shown (the session binding), so another session never gets the
  // last account's writer layout.
  const owner = useSyncExternalStore(
    paymentsStore.subscribe,
    () => {
      const s = paymentsStore.get()
      return figuresShown(s) ? s.owner : null
    },
    () => null
  )
  const wired = source.useWired()
  const balance = source.useBalance()
  usePracticeKeyRenewal(balance, owner)
  const earnings = source.useEarnings()
  const reader = source.useActivity('reader')
  const writer = source.useActivity('writer')
  const now = useNow()
  // One read for each list's tips, not one per row. The lists wait for it
  // a moment, so a row is drawn once, with its thanks.
  const useThanks = source.useThanks ?? noThanks
  const thanks = {
    reader: useThanks(countedIds(reader)),
    writer: useThanks(countedIds(writer)),
  }
  const lists = activityLists(reader, writer)
  const thanksReady = useThanksWait(
    lists.status === 'ready',
    thanks.reader.settled && thanks.writer.settled
  )
  const activity =
    lists.status === 'ready' && !thanksReady ? LOADING_ACTIVITY : lists
  const root = useRef<HTMLDivElement>(null)
  useOpenAt(
    writer.status === 'ready' &&
      activity.status !== 'loading' &&
      balance.status !== 'loading' &&
      earnings.status !== 'loading',
    root,
    useAskedTip(reader)
  )
  const open = orderOpen(
    balance,
    earnings,
    writerSignal(earnings) ?? writerMemory.get(owner)
  )
  const released = useReleasedOrder(open, !balance.online)
  const signedOut =
    reading.auth === 'signed-out' || balance.status === 'signed-out'
  if (signedOut) {
    writerMemory.forget()
    return (
      <div className="qt-pocket">
        <EmptyState
          icon={BalanceIcon}
          title="Sign in to see your balance and your tips."
          action={
            // The sign-in sheet when the Account surface has registered it;
            // otherwise the link goes to the sign-in page.
            <span
              onClickCapture={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return
                if (openSignIn()) event.preventDefault()
              }}
            >
              <Button variant="primary" href={POCKET.signIn}>
                Sign in
              </Button>
            </span>
          }
        />
        <TestnetNote />
      </div>
    )
  }
  // Until auth is known, nobody is known to be signed in: a neutral
  // placeholder in the shape of the shell's, with no labels or words that
  // belong to a signed-in person.
  if (reading.auth === 'loading') return <PocketPlaceholder />
  if (!wired)
    // Before the money layer is connected: the shell's own reading of what
    // can be tipped (the bar shows the same), and plainly what is not here
    // yet.
    return (
      <div className="qt-pocket" data-wired="false">
        <div className="qt-pocket__spend">
          <LargeMoney
            value={reading.available}
            status={reading.status}
            size="xl"
            label="Ready to tip"
            unavailableText="Not available right now"
          />
        </div>
        <Notice tone="info" title="Your tips and earnings are not here yet">
          This build does not show them yet. They are safe.
        </Notice>
        <TestnetNote />
      </div>
    )
  const signal = writerSignal(earnings)
  if (signal !== null) writerMemory.set(owner, signal)
  const isWriter = signal ?? writerMemory.get(owner)
  const down =
    balance.status === 'unavailable' &&
    earnings.status === 'unavailable' &&
    activity.status === 'unavailable'
  const asOf = balance.asOf ?? null
  // While the order waits on an answer, one placeholder holds both
  // sections, so the order chosen once both answered is the first one
  // drawn. Given up after a short hold or offline: the balance's own order.
  const answering = open && !released
  const earningsFirst =
    !open &&
    !released &&
    isWriter === true &&
    leadsWithEarnings(balance, earnings)
  return (
    <div className="qt-pocket" data-writer={isWriter || undefined} ref={root}>
      {down ? (
        <Notice
          tone="info"
          title="Payments are not answering right now"
          action={
            <Button variant="quiet" onClick={paymentsStore.retry}>
              Try again
            </Button>
          }
        >
          Your money is safe and nothing you sent is lost. Reading works as
          usual; try again in a moment.
        </Notice>
      ) : !balance.online ? (
        <Notice tone="offline">
          {asOf
            ? `Offline. These figures are from ${ago(asOf, now)}.`
            : 'Offline. These are the last figures this device received.'}{' '}
          Tipping waits until you are back online.
        </Notice>
      ) : null}
      {balance.backupClosed ? (
        <TippingStopped closed={balance.backupClosed} />
      ) : null}
      {answering ? (
        // No heading, label or figure that could be wrong, and nothing that
        // moves once the order is known.
        <>
          <MoneyFigure
            value={null}
            status="loading"
            size={isWriter === true ? 'm' : 'xl'}
          />
          <div
            className="qt-pocket__earn-placeholder"
            aria-busy="true"
            aria-label="Loading"
          >
            <Skeleton shape="block" height="100%" />
          </div>
        </>
      ) : earningsFirst ? (
        <>
          <EarningsSection
            earnings={earnings}
            received={writer}
            headingLevel={headingLevel}
            lead
          />
          <SpendableSection balance={balance} compact quiet />
        </>
      ) : (
        <>
          <SpendableSection balance={balance} compact={isWriter === true} />
          {isWriter === true ? (
            <EarningsSection
              earnings={earnings}
              received={writer}
              headingLevel={headingLevel}
            />
          ) : isWriter === null && earnings.status === 'loading' ? (
            // Not yet known whether this person writes: space held at a
            // fixed height, with no heading or figures that could be wrong.
            <div
              className="qt-pocket__earn-placeholder"
              aria-busy="true"
              aria-label="Loading"
            >
              <Skeleton shape="block" height="100%" />
            </div>
          ) : null}
        </>
      )}
      <ActivitySection
        activity={activity}
        balance={balance}
        moves={earnings.moves}
        thanks={thanks}
        headingLevel={headingLevel}
      />
      {/* Where the earnings show, the one testnet line sits under their
          97.5% (EarningsSection); otherwise here. */}
      {!answering && isWriter === true ? null : <TestnetNote />}
    </div>
  )
}
