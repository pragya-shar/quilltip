/**
 * Where the tips step finds the code that turns tips on. The editor fills
 * it (components/write/editor/EditorApp.tsx); the Publish sheet's own code
 * never names that module, so a surface that only declares the sheet (every
 * page with the shell) never builds the wallet kit it loads.
 */
import type { TipsRegistrar } from '@/lib/drafts/tipsRegistrar'

/** Turning tips on (`default`), and the two steps of moving a paused
 * article to the writer's confirmed address. */
export type Registrars = {
  default: TipsRegistrar
  proposeMove: TipsRegistrar
  acceptMove: TipsRegistrar
  /** The network's latest ledger (`v2Runtime().latestLedger`). */
  latestLedger: () => Promise<number>
}

type Load = () => Promise<Registrars>

let load: Load | null = null

/** The editor provides the loader once its own code is here. */
export function provideRegistrar(loader: Load) {
  load = loader
}

/** The registrar, loaded on the writer's press. */
export function loadRegistrar(): Promise<Registrars> {
  return load
    ? load()
    : Promise.reject(new Error('The tips step opened without the editor'))
}
