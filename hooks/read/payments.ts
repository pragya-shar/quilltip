'use client'

/**
 * The money layer as the reading view uses it: `useTip` and `useBalance`
 * from `hooks/payments`, the types from `lib/payments/types`, targets from
 * `lib/payments/target` and amounts from `lib/payments/money`. Its README
 * is the contract. Nothing here formats, rounds or adds money.
 */
export { useTip } from '@/hooks/payments/useTip'
export { useBalance } from '@/hooks/payments/useBalance'
export { articleIdOf, tipTargetOf } from '@/lib/payments/target'
export { formatMoney } from '@/lib/payments/money'
export type {
  BalanceView,
  Cents,
  Money,
  PassageRef,
  TipController,
  TipMeta,
  TipPhase,
  TipTarget,
  UnavailableReason,
} from '@/lib/payments/types'
