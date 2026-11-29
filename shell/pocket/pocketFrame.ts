import { lazyPart } from '@/system/lazyPart'
import { SheetLayerPart } from '../sheetLayerPart'

/**
 * The balance's frame (the wide panel, and the body inside the sheet),
 * out of every page's first load: its code loads when the page is idle
 * after load, when the Balance item is pointed at or focused
 * (`warmPocketFrame`), or when it first opens. Its content loads on its own
 * (./loadPocket).
 */
export const PocketPanelPart = lazyPart(() =>
  import('./PocketPanel').then((module) => module.PocketPanel)
)
export const PocketBodyPart = lazyPart(() =>
  import('./PocketBody').then((module) => module.PocketBody)
)

/** Starts loading the balance's frame; safe to call many times. */
export function warmPocketFrame() {
  SheetLayerPart.preload()
  PocketPanelPart.preload()
  PocketBodyPart.preload()
}
