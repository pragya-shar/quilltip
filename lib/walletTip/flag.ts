/**
 * Tip from wallet is built in only when `NEXT_PUBLIC_WALLET_TIP=on` at build
 * time. A build constant: with it off (the default) the tip bar draws no
 * wallet action and no wallet tip code reaches any page. The backend has its
 * own switch (`WALLET_TIPS_ENABLED`), also off by default, so each
 * environment turns the two on together.
 */
export const WALLET_TIP_ON = process.env.NEXT_PUBLIC_WALLET_TIP === 'on'

/** The sheet the action opens (declared in shell/sheets/read.ts). */
export const WALLET_TIP_SHEET = 'read-wallet-tip'
