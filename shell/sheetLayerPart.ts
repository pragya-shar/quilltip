import { lazyPart } from '@/system/lazyPart'

/** The sheet layer (./SheetLayer), out of every page's first load. */
export const SheetLayerPart = lazyPart(() =>
  import('./SheetLayer').then((module) => module.SheetLayer)
)
