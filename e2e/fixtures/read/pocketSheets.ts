// The Pocket's sheet declarations for the read suite: the real ones, with
// quick tips replaced by a stand-in (the real sheet needs a wallet). It
// records what the bar opened it with, and "Back to your tip" sets up
// quick tips here and closes, as the real one does once the key is listed.
import { sheets as real } from '../../../shell/sheets/pocket'
import type { SheetDeclarations } from '../../../shell/sheets/types'

export const sheets: SheetDeclarations = {
  ...real,
  'quick-tips': {
    title: 'Quick tips',
    load: () => import('./QuickTipsStandIn'),
  },
}
