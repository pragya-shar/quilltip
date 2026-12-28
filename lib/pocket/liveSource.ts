'use client'

import { useSyncExternalStore } from 'react'
import { useConvex } from 'convex/react'
import { useActivity } from '@/hooks/payments/useActivity'
import { useBalance } from '@/hooks/payments/useBalance'
import { useEarnings } from '@/hooks/payments/useEarnings'
import { usePracticeAsk } from '@/hooks/payments/usePracticeAsk'
import { useStopKeys } from '@/hooks/payments/useStopKeys'
import { useSupporterNumber } from '@/hooks/payments/useSupporterNumber'
import { useSayThanks, useThanks } from '@/hooks/payments/useThanks'
import { usePasskeyAccount } from '@/hooks/profile/usePasskeyAccount'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import { figuresShown, paymentsStore } from '@/lib/payments/store'
import { api } from '@/convex/_generated/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { useAddedDeposit } from './addedDeposit'
import { useAskOpening } from './askOpening'
import { useAskTip } from './askTip'
import { useSentStart } from './sentStart'
import type { PocketSource } from './source'

/** The account whose figures are shown, from the session pair
 * (`<userId>|<sessionId>`); null while they may not be shown. */
const shownAccount = () => {
  const s = paymentsStore.get()
  return figuresShown(s) && s.owner ? (s.owner.split('|')[0] ?? null) : null
}
/** The reader's own deposit by its transaction, once the index applied it. */
const useDepositReceipt = (txHash: string | null) =>
  useSteadyQuery(api.balance.depositReceipt, txHash ? { txHash } : 'skip')
/**
 * The balance on the money layer (hooks/payments). Only the balance's own
 * components import this, and they load with the sheet or panel when it
 * opens and with /pocket, never in a public first load.
 */
export const liveSource: PocketSource = {
  // A backend client is there in the app; not in a page rendered without it.
  useWired: () => Boolean(useConvex()),
  format: {
    money: (cents) => formatMoney(cents),
    token: (baseUnits) => formatTokenAmount(baseUnits),
  },
  useBalance,
  useEarnings,
  useActivity,
  useAskTip,
  // Adding money is its own sheet (components/pocket/sheets/AddMoney.tsx),
  // reached through the "Add testnet money" link, which opens it.
  useAddMoney: () => null,
  usePasskeyAccount,
  usePracticeAsk,
  useAskOpening,
  useStopKeys,
  useSentStart: (balance) =>
    useSentStart(
      useSyncExternalStore(paymentsStore.subscribe, shownAccount, () => null),
      balance.status === 'closing'
    ),
  useAddedDeposit: () =>
    useAddedDeposit(
      useSyncExternalStore(paymentsStore.subscribe, shownAccount, () => null),
      useDepositReceipt
    ),
  useSupporterNumber,
  useThanks,
  useSayThanks,
}
