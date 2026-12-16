'use client'

import {
  PocketSourceContext,
  unwiredSource,
  usePocketSource,
} from '@/lib/pocket/source'
import { Pocket } from './Pocket'

/**
 * The balance's content, as the shell renders it in the phone sheet and the
 * desktop panel (`shell/pocket/PocketBody`, loaded when it first opens). The
 * /pocket page renders `PocketPage`, the same content under its own title.
 * Its live reads need a backend client and throw without one, so a page
 * rendered with none gets the source that reads nothing.
 */
export function PocketContent({ headingLevel }: { headingLevel?: 2 | 3 }) {
  if (usePocketSource().useWired())
    return <Pocket headingLevel={headingLevel} />
  return (
    <PocketSourceContext.Provider value={unwiredSource}>
      <Pocket headingLevel={headingLevel} />
    </PocketSourceContext.Provider>
  )
}
