'use client'

import { createContext, useContext } from 'react'
import type { ThanksView } from '@/lib/payments/thanks'
import type { AskTip } from './askTip'
import type { ClaimServices } from './claim'
import { liveSource } from './liveSource'
import type { OpenAgain } from './openAgain'
import type { RefillAsk } from './practiceRefill'
import type { SentStart } from './sentStart'
import type { StopKeys } from './stopOthers'
import type { TippedWordsView, WordsPlaceView } from './tippedWords'
import type { ActivityView, BalanceView, EarningsView } from './types'
import type { Withdrawal } from './useWithdrawal'

/**
 * Where the balance reads money from: the money layer by default
 * (`liveSource`), or a fixture through `PocketSourceContext`. Only the
 * balance's own components import this file, and they load with the sheet
 * or panel when it opens and with /pocket: the money layer is never in a
 * public first load.
 */

/**
 * A money act started from a sheet. The sheet renders
 * its phases and moves focus to its status and result; the money layer owns
 * what happens. Null while the act does not exist in the backend: the sheet
 * then says what will be possible and offers no action.
 */
export type MoneyActPhase =
  | { phase: 'idle' }
  /** Started; nothing is final. `status`: "Adding $10". */
  | { phase: 'working'; status: string }
  /** The server confirmed it. `result`: "$10 added to your balance". */
  | { phase: 'done'; result: string }
  /** It did not happen. `reason` says what was and was not moved. */
  | { phase: 'failed'; reason: string }

export type MoneyAct = {
  /** The button, stating what it does: "Add $10". */
  label: string
  state: MoneyActPhase
  start(): void
  reset(): void
}

export type PocketSource = {
  /** False where no money layer can answer (no backend client): the
   * balance then says so and points to the pages that work. */
  useWired(): boolean
  /** The money layer's own formatters: `money` writes exact dollars (to six
   * decimals when there are fractions of a cent, as `formatMoney` does);
   * `token` writes a base-unit amount ("2.8571428 XLM"). */
  format: {
    money(cents: number): string
    token(baseUnits: string): string
  }
  useBalance(): BalanceView
  useEarnings(): EarningsView
  useActivity(role: 'reader' | 'writer'): ActivityView
  /** Reads one tip the reader sent, by its receipt's id, for one their list
   * does not hold. Absent: it opens at the list. */
  useAskTip?(): AskTip
  /** Adding testnet money from a wallet; null until the money layer can. */
  useAddMoney(): MoneyAct | null
  /** Collecting a writer's earnings to their wallet. */
  useWithdraw?(earnings: EarningsView): Withdrawal | null
  /** The writer's own wallet withdrawal (`Tab.claim`), for a fixture: an
   * emulated wallet and chain. Absent: the live services, loaded with the
   * Withdraw sheet. */
  claimServices?: ClaimServices
  /** Whether this account is a passkey account, which no wallet can fund:
   * null until known. Absent: a wallet account. */
  usePasskeyAccount?(): boolean | null
  /** Practice money again for a passkey account
   * (`lib/pocket/practiceRefill.ts`): the ask. Whether there is one to ask
   * for is the balance's word (`practice.refillFor`). Null where the money
   * layer cannot ask. Absent: never offered. */
  usePracticeAsk?(): RefillAsk | null
  /** Asks the server to open the reader's passkey account again, where it did
   * not open (`practice.opening`, `lib/pocket/openAgain.ts`). Null where the
   * money layer cannot ask. Absent: never offered. */
  useAskOpening?(): OpenAgain | null
  /** Turns quick tips off for the reader's other devices
   * (`lib/pocket/stopOthers.ts`). Which keys those are is the balance's word
   * (`otherKeys`). Null where the money layer cannot ask. Absent: never
   * offered. */
  useStopKeys?(): StopKeys | null
  /** A start of the balance's withdrawal this tab sent, which the balance
   * read does not show yet (./sentStart). Absent: none. */
  useSentStart?(balance: BalanceView): SentStart
  /** A deposit this tab saw Stellar testnet confirm, which the balance read
   * does not show yet (./addedDeposit). Absent: none. */
  useAddedDeposit?(): { cents: number } | null
  /** The reader's supporter number for a tip, by its request id; null while
   * not known and when there is none. Absent: never a number. */
  useSupporterNumber?(requestId: string | null): number | null
  /** Whether these tips were thanked, by receipt id. Absent: not known. */
  useThanks?(receiptIds: readonly string[]): ThanksView
  /** Says thanks for a tip received; rejects when it is refused. */
  useSayThanks?(): (receiptId: string) => Promise<unknown>
  /** The writer's tips by the words they were given for, of one article or
   * of all (null), and where one tip's words stand now. Absent: the live
   * reads, loaded with the sheet that lists them. */
  useTippedWords?(articleId: string | null): TippedWordsView
  useWordsPlace?(receiptId: string): WordsPlaceView
}

const noop = () => {}

const unavailableBalance: BalanceView = {
  status: 'unavailable',
  available: null,
  pending: null,
  deviceReady: false,
  device: 'unavailable',
  limits: null,
  amounts: [],
  noAmountReason: null,
  settlement: { enabled: false, expectedWithinMs: 0 },
  online: true,
  network: 'testnet',
}

const unavailableEarnings: EarningsView = {
  status: 'unavailable',
  pending: null,
  available: null,
  collected: null,
  total: null,
  onHold: null,
  notPaid: null,
  counts: null,
  lagging: false,
  exact: null,
}

const unavailableActivity: ActivityView = {
  status: 'unavailable',
  items: [],
  canLoadMore: false,
  loadMore: noop,
}

/** Until the money layer is connected: nothing to read. */
export const unwiredSource: PocketSource = {
  useWired: () => false,
  format: { money: () => '', token: () => '' },
  useBalance: () => unavailableBalance,
  useEarnings: () => unavailableEarnings,
  useActivity: () => unavailableActivity,
  useAddMoney: () => null,
  useWithdraw: () => null,
}

export const PocketSourceContext = createContext<PocketSource>(liveSource)

export function usePocketSource(): PocketSource {
  return useContext(PocketSourceContext)
}
