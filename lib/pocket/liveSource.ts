'use client'

import { useConvex } from 'convex/react'
import { useActivity } from '@/hooks/payments/useActivity'
import { useBalance } from '@/hooks/payments/useBalance'
import { useEarnings } from '@/hooks/payments/useEarnings'
import { usePracticeAsk } from '@/hooks/payments/usePracticeAsk'
import { useSupporterNumber } from '@/hooks/payments/useSupporterNumber'
import { useSayThanks, useThanks } from '@/hooks/payments/useThanks'
import { usePasskeyAccount } from '@/hooks/profile/usePasskeyAccount'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import type { PocketSource } from './source'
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
  // Adding money is its own sheet (components/pocket/sheets/AddMoney.tsx),
  // reached through the "Add testnet money" link, which opens it.
  useAddMoney: () => null,
  usePasskeyAccount,
  usePracticeAsk,
  useSupporterNumber,
  useThanks,
  useSayThanks,
}
