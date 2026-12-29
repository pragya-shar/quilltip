/**
 * The sheets the Pocket adds to the shell's stack. Other surfaces open them
 * by these ids: the tip control's "Add money" opens `ADD_MONEY_SHEET` with
 * `{ need }` (the tip it could not afford).
 */
export const ADD_MONEY_SHEET = 'add-money'
/** The writer's earnings withdrawal: Quilltip sends them, or, while that
 * is off, the writer's own wallet withdraws them (`Tab.claim`). */
export const WITHDRAW_SHEET = 'withdraw'
/** The reader's own closing balance, once unlocked, to their wallet. */
export const BALANCE_WITHDRAW_SHEET = 'balance-withdraw'
export type BalanceWithdrawProps =
  | {
      /** Its first step: start the withdrawal of an open balance. */
      start?: boolean
      /** The dollars the balance page states for the practice money in the
       * balance ("$1.00"), so the sheet names the same figure; the page
       * passes it, and the sheet reads no balance of its own for it. */
      practice?: string
      /** It opens in another sheet's place, from a press on that sheet. */
      inPlace?: boolean
    }
  | null
  | undefined
/** The wallet a writer's earnings go to: confirm it, or replace it. Other
 * surfaces open it by this id (the write desk's tips step, with
 * `{ from: 'write' }`); declared once their code loads (`walletSheet.ts`). */
export const WALLET_SHEET = 'pocket-wallet'
export type WalletSheetProps = { from?: 'pocket' | 'write' } | null | undefined
/** The words readers tipped, with what each earned, for their writer alone:
 * of one article, or of all. Declared once the code of what opens it loads
 * (`wordsSheet.ts`). */
export const WORDS_SHEET = 'tipped-words'
export type WordsSheetProps = { articleId?: string } | null | undefined
export const RECEIPT_SHEET = 'pocket-receipt'
export const EXACT_AMOUNT_SHEET = 'pocket-exact-amount'
