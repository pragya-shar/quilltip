'use client'

import { Skeleton } from '@/system/components/Skeleton'
import type { ActivityView } from '@/lib/pocket/types'

/**
 * What a writer's first tip was given for: the exact words, or the article.
 * From the tips to them that the balance holds anyway. Its row below has the
 * receipt and the thanks. Nothing where the one tip on its way is not known.
 */
export function FirstTipWords({ received }: { received: ActivityView }) {
  if (received.status === 'loading') return <Skeleton width="80%" />
  const coming = received.items.filter((item) => item.status === 'sent')
  const [tip] = coming
  if (!tip || coming.length > 1) return null
  const words = tip.passageWhole ?? tip.passage
  return (
    <figure className="qt-pocket__first">
      {words ? (
        <blockquote className="qt-pocket__quote" dir="auto">
          {words}
        </blockquote>
      ) : null}
      <figcaption>
        {words ? 'From ' : 'For the whole of '}
        <bdi>{tip.article.title}</bdi>
      </figcaption>
    </figure>
  )
}
