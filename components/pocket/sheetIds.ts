/**
 * The sheets the Pocket adds to the shell's stack. Other surfaces open them
 * by these ids: the tip control's "Add money" opens `ADD_MONEY_SHEET` with
 * `{ need }` (the tip it could not afford).
 */
export const ADD_MONEY_SHEET = 'add-money'
/** The writer's earnings withdrawal (Quilltip sends them). */
export const WITHDRAW_SHEET = 'withdraw'
/** The reader's own closing balance, once unlocked, to their wallet. */
export const BALANCE_WITHDRAW_SHEET = 'balance-withdraw'
export const RECEIPT_SHEET = 'pocket-receipt'
export const EXACT_AMOUNT_SHEET = 'pocket-exact-amount'

/** Where testnet money is added today, until the money layer can add it
 * here (the current balance page). */
export const ADD_MONEY_PAGE = '/dashboard/tab'
