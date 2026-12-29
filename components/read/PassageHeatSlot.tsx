'use client'

import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { Id } from '@/convex/_generated/dataModel'
import { lazyPart } from '@/system/lazyPart'
import { LiveBoundary } from './LiveBoundary'
import { READ_PASSAGE_TIPS_ID } from './readIds'

const PassageHeat = lazyPart(() =>
  import('./PassageHeat').then((module) => module.PassageHeat)
)

export function PassageHeatSlot({ articleId }: { articleId: Id<'articles'> }) {
  const [failed, setFailed] = useState(false)
  const status = PassageHeat.useStatus()
  const target = document.getElementById(READ_PASSAGE_TIPS_ID)
  if (!target) return null

  return createPortal(
    failed || status === 'failed' ? (
      <p role="status">
        The words readers tipped cannot be shown now. Reload to try again.
      </p>
    ) : (
      <LiveBoundary onError={() => setFailed(true)}>
        <PassageHeat.Part articleId={articleId} />
      </LiveBoundary>
    ),
    target
  )
}
