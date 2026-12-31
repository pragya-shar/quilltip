import type { ConvexReactClient } from 'convex/react'
import { sheetStack } from '@/shell/sheetStack'
import { WALLET_TIP_SHEET } from '@/lib/walletTip/flag'
import {
  isFinal,
  walletTipRun,
  type WalletTipPhase,
  type WalletTipRun,
} from '@/lib/walletTip/flow'
import type { WalletRow, WalletTipServices } from '@/lib/walletTip/services'
import { WORDS } from '@/lib/walletTip/words'
import { LEFT } from '@/lib/walletTip/pending'
import { loadWalletTipServices } from './walletTipLoader'
import type { WalletTipProps } from './walletTip'

/** This page's wallet tip: what was asked for, and where it is. */
export type WalletTipNow = { asked: WalletTipProps; phase: WalletTipPhase }

/**
 * The one wallet tip this page runs, read by the tip bar's action, which
 * draws it, and by the sheet that chooses a wallet. The sheet opens only for
 * that choice: closed by the reader it ends the press, with nothing sent,
 * and once a wallet is connected it closes itself and the bar goes on.
 */
let now: WalletTipNow | null = null
let run: WalletTipRun | null = null
let loaded: Promise<WalletTipServices> | null = null
/** Which press the answers belong to. */
let turn = 0
const listeners = new Set<() => void>()

function set(next: WalletTipNow | null) {
  now = next
  listeners.forEach((listener) => listener())
}

const choosing = () => now?.phase.phase === 'choose'

function drop() {
  turn += 1
  run?.stop()
  run = null
}

/** The sheet follows the choice: open while there is one to make. */
function followSheet(asked: WalletTipProps) {
  if (!choosing()) return sheetStack.close(WALLET_TIP_SHEET)
  if (sheetStack.isOpen(WALLET_TIP_SHEET)) return
  if (!sheetStack.open(WALLET_TIP_SHEET, asked)) return walletTip.stop()
  const unwatch = sheetStack.subscribe(() => {
    if (sheetStack.isOpen(WALLET_TIP_SHEET)) return
    unwatch()
    // Closed by the reader (or the page changed) with no wallet connected.
    if (choosing()) walletTip.stop()
  })
}

export const walletTip = {
  get: () => now,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  /**
   * Tips from the wallet: asks it at once when one is connected here, else
   * after the reader has chosen one. `ask`: choose one in any case. A press
   * while a tip is under way does nothing.
   */
  async press(
    ask: WalletTipProps,
    convex: ConvexReactClient | null,
    options: { ask?: boolean } = {}
  ) {
    if (now && !isFinal(now.phase.phase)) return
    drop()
    const mine = turn
    // Its own, for `settle`.
    const asked = { ...ask }
    set({ asked, phase: { phase: 'loading' } })
    let services: WalletTipServices
    try {
      services = await (loaded ??= loadWalletTipServices(convex))
    } catch {
      loaded = null
      if (mine === turn)
        set({ asked, phase: { phase: 'not-sent', message: WORDS.unloaded } })
      return
    }
    if (mine !== turn) return
    run = walletTipRun(
      services,
      {
        articleId: asked.articleId,
        articleSlug: asked.articleSlug,
        amountCents: asked.amountCents,
        line: asked.line,
        payee: asked.payee,
        // As it is when the tip is kept: they can leave while the wallet is
        // being chosen.
        get reader() {
          return asked.reader
        },
      },
      (phase) => {
        if (mine !== turn) return
        const before = choosing()
        // Sent is the receipt's to say.
        set(phase.phase === 'sent' ? null : { asked, phase })
        if (before || choosing()) followSheet(asked)
      }
    )
    void run.start(options)
  },
  /** Who is here now, once the page knows it. Not who pressed: that tip is
   * nobody's from now on (`LEFT`), as the kept one is (`settleReader`). */
  settle(here: string | null) {
    if (now && now.asked.reader !== here) now.asked.reader = LEFT
  },
  /** The wallets to choose from, for the sheet. */
  wallets: async (): Promise<WalletRow[]> => (await loaded)?.wallets() ?? [],
  choose: (row: WalletRow) => void run?.choose(row),
  /** Leaves it: a failure read, a choice not made, another page. A tip
   * already with the wallet goes on, and stays kept (`pending.ts`). */
  stop() {
    drop()
    if (now) set(null)
  },
}
