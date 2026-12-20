import type { SheetDeclarations } from './types'

/**
 * The pocket package's lazily loaded sheets. Owned by that package. Any
 * surface may open them before the balance's code has loaded: the tip bar
 * opens 'add-money' with `{ need }` when the balance is short, and
 * 'quick-tips' when this device needs its approval.
 */
export const sheets: SheetDeclarations = {
  'add-money': {
    title: (props: { need?: { display: string } } | null | undefined) =>
      props?.need ? `Add money to tip ${props.need.display}` : 'Add money',
    load: () => import('@/components/pocket/sheets/AddMoney'),
  },
  // Quick tips: set up or renew on this device (`{ need, verb,
  // limitReached }`), or turn off for one device (`{ off }`). The body
  // states which; a short fixed title keeps every first load small.
  'quick-tips': {
    title: 'Quick tips',
    load: () => import('@/components/pocket/sheets/QuickTips'),
  },
  // The writer's earnings: Quilltip sends them, or, while that is off,
  // the writer's own wallet withdraws them.
  withdraw: {
    title: 'Withdraw',
    load: () => import('@/components/pocket/sheets/Withdraw'),
  },
  // The reader's own closing balance, once unlocked, signed by their wallet.
  'balance-withdraw': {
    title: 'Withdraw your balance',
    load: () => import('@/components/pocket/sheets/BalanceWithdraw'),
  },
  // The wallet a writer's earnings go to; the write desk's tips step opens
  // it too. A fixed title keeps every first load small.
  'pocket-wallet': {
    title: 'Your earnings wallet',
    load: () => import('@/components/pocket/sheets/YourWallet'),
  },
  'pocket-exact-amount': {
    title: 'Exact amount',
    load: () => import('@/components/pocket/sheets/ExactAmount'),
  },
  'pocket-receipt': {
    title: 'Receipt',
    afterSend: true,
    load: () => import('@/components/pocket/sheets/Receipt'),
  },
}
