import { declareSheets } from '@/shell/declareLater'
import { WALLET_SHEET } from './sheetIds'

/**
 * The wallet a writer's earnings go to, declared by the two surfaces that
 * open it (Pocket's earnings and the write desk's tips step) once their
 * code loads, so no page's first load carries it (shell/declareLater.ts).
 * Open sheets are not kept across a reload, so it is always declared
 * before it can open.
 */
declareSheets({
  [WALLET_SHEET]: {
    title: 'Your earnings wallet',
    load: () => import('./sheets/YourWallet'),
  },
})

export { WALLET_SHEET }
