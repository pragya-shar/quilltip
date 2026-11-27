'use client'

import { liveShelf } from '@/hooks/shelf/useLiveShelf'
import { ShelfSourceContext } from './source'
import { ShelfView } from './ShelfView'

/** The Shelf on its live sources. Fixtures render ShelfView with their own. */
export function ShelfLive() {
  return (
    <ShelfSourceContext.Provider value={liveShelf}>
      <ShelfView />
    </ShelfSourceContext.Provider>
  )
}
