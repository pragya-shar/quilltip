/**
 * The reader's tab as the screens show it: status, the three balance
 * figures, the withdrawal unlock estimate, and the standing conditions that
 * apply to the whole tab (05-flows-and-admin.md, sections 5.5 and 5.9;
 * docs/design-system/payment-states.md, "When to show").
 */
import {
  estimateLedgerTime,
  formatDay,
  withdrawUnlock,
} from '@/lib/payments/format'
import { isSettlementDelayed } from '@/lib/payments/settlement-delay'
import { withdrawAmount } from '@/lib/pocket/withdrawAmount'
import { DAY_LEDGERS } from '@/lib/stellar/v2/tab'
import { isPositive } from './amounts'
import type {
  ChainConfigView,
  LedgerClock,
  MyTab,
  MyTabEarnings,
  MyTabTips,
  TabSettlementView,
} from './types'

/** `WITHDRAW_DELAY` of the Tab contract (03-tab-contract.md, section 3.1). */
export const WITHDRAW_DELAY_LEDGERS = 3 * DAY_LEDGERS

export type TabStatusView =
  | { kind: 'loading' }
  /** Payments v2 or the Tab contract is not configured on this deployment. */
  | { kind: 'unavailable' }
  /** No tab yet (or no verified address, which a tab needs). */
  | { kind: 'none' }
  | { kind: 'open' }
  | {
      kind: 'closing'
      unlockLedger: number | null
      /** The unlock ledger has passed, by the latest ledger read. */
      ready: boolean
      /** Formatted estimate, for example "Monday 30 November". */
      unlocksAround: string | null
      unlocksAt: Date | null
      /**
       * The estimated moment has passed but the unlock ledger has not been
       * reached (ledgers ran slower, or the clock read is old): the copy
       * says "soon", never a date in the past (#671).
       */
      overdue: boolean
    }
  | { kind: 'closed' }

export function tabStatusView(input: {
  tab: MyTab | null | undefined
  chainConfig: ChainConfigView | undefined
  clock: LedgerClock | null
  locale?: string
  /** The time now, in ms; `Date.now()` when not given. */
  now?: number
}): TabStatusView {
  const { tab, chainConfig, clock } = input
  if (chainConfig === undefined || tab === undefined) return { kind: 'loading' }
  if (!chainConfig.v2Enabled || !chainConfig.tabContractId) {
    return { kind: 'unavailable' }
  }
  // An open that is prepared, sent or confirming has no tab on chain yet:
  // nothing to show as open until its first event is indexed.
  if (tab === null || !tab.onChain) return { kind: 'none' }
  if (tab.status === 'OPEN') return { kind: 'open' }
  if (tab.status === 'CLOSED') return { kind: 'closed' }
  const unlockLedger = tab.withdrawUnlockLedger
  // The one unlock rule, shared with the balance (lib/payments/format.ts).
  return {
    kind: 'closing',
    unlockLedger,
    ...withdrawUnlock({
      unlockLedger,
      clock,
      now: input.now ?? Date.now(),
      locale: input.locale,
    }),
  }
}

/**
 * The date a withdrawal started now would unlock, for the statement before
 * the reader closes the tab. An estimate from the ledger clock.
 */
export function closeUnlockEstimate(
  clock: LedgerClock | null,
  locale?: string
): { at: Date; day: string } | null {
  if (!clock) return null
  const at = estimateLedgerTime(clock.sequence + WITHDRAW_DELAY_LEDGERS, clock)
  return { at, day: formatDay(at, locale) }
}

export type TabBalances = {
  /** On chain, from indexed events. */
  confirmed: string
  /** Accepted tips not settled yet. */
  committed: string
  /** `confirmed − committed`: what quick tips can still use. */
  free: string
}

// The short-tab rules live in `./tab-short`, which the wallet page loads.
export { tabIsShort, tabShortBy } from './tab-short'

export function tabBalances(tab: MyTab): TabBalances {
  return {
    confirmed: tab.confirmedBalance,
    committed: tab.outstanding,
    free: BigInt(tab.available) > BigInt(0) ? tab.available : '0',
  }
}

/**
 * What a withdrawal does with the tab balance, as the contract pays it:
 * `amount` goes to the wallet and `stays` is practice money, which does not.
 * Null when money is there and the server does not say how much of it is
 * practice money (a backend from before `gift`): the screens then name no
 * amount.
 */
export function tabWithdrawal(
  tab: Pick<MyTab, 'confirmedBalance'> & { gift?: string }
): { amount: string; stays: string } | null {
  if (tab.gift === undefined && isPositive(tab.confirmedBalance)) return null
  return withdrawAmount({ confirmed: tab.confirmedBalance, gift: tab.gift })
}

export type SettlementHealth =
  | { kind: 'ok' }
  /**
   * `SETTLEMENT_ENABLED` is off: Convex accepts no quick tip, and tips
   * already accepted wait (`waiting`) until it is back on.
   */
  | { kind: 'off'; waiting: boolean }
  /** Late by the settler's own rules (03, sections 3.7 and 3.8). */
  | { kind: 'delayed' }

/**
 * Settlement health. `settlement` (`getTabSettlement`, no tab needed) says
 * whether it is on; the receipt activity says whether tips wait and whether
 * they are late, by the one delay rule of `lib/payments/settlement-delay`.
 * Settlement that is off is "off", never "delayed".
 */
export function settlementHealth(
  activity:
    | (Pick<
        MyTabTips,
        'settlementEnabled' | 'oldestUnsettledAt' | 'settleWindowEndsSoon'
      > &
        Partial<Pick<MyTabTips, 'settlementExpectedWithinMs'>>)
    | null
    | undefined,
  now: number,
  settlement?: TabSettlementView
): SettlementHealth {
  const enabled = settlement?.settlementEnabled ?? activity?.settlementEnabled
  const waiting = !!activity && activity.oldestUnsettledAt !== null
  if (enabled === false) return { kind: 'off', waiting }
  if (!activity) return { kind: 'ok' }
  if (
    isSettlementDelayed(activity.oldestUnsettledAt, now, {
      expectedWithinMs: activity.settlementExpectedWithinMs,
    }) ||
    (waiting && activity.settleWindowEndsSoon)
  ) {
    return { kind: 'delayed' }
  }
  return { kind: 'ok' }
}

/**
 * Whether a writer's waiting tab tips are delayed: the same rule, on the
 * oldest unsettled receipt paid to them. Only while something waits and
 * settlement is on; with settlement off the screen says it is paused.
 */
export function collectIsDelayed(
  earnings: Pick<
    MyTabEarnings,
    'settlementEnabled' | 'oldestUnsettledAt' | 'settleWindowEndsSoon'
  > &
    Partial<Pick<MyTabEarnings, 'settlementExpectedWithinMs'>> & {
      /** Net base units accepted and not yet settled. */
      pendingNet: string
    },
  now: number
): boolean {
  return (
    earnings.settlementEnabled &&
    isPositive(earnings.pendingNet) &&
    (isSettlementDelayed(earnings.oldestUnsettledAt, now, {
      expectedWithinMs: earnings.settlementExpectedWithinMs,
    }) ||
      earnings.settleWindowEndsSoon)
  )
}

/** Tab operations the Tab contract's pause blocks (I-27). */
export function pauseBlocks(
  flow:
    | 'tab-open'
    | 'tab-top-up'
    | 'tab-new-key'
    | 'tab-revoke-key'
    | 'tab-close'
    | 'tab-withdraw'
    | 'collect'
): boolean {
  return flow === 'tab-open' || flow === 'tab-top-up' || flow === 'tab-new-key'
}

export function tabPaused(chainConfig: ChainConfigView | undefined): boolean {
  const paused = chainConfig?.paused as { tab?: boolean } | undefined
  return paused?.tab === true
}
