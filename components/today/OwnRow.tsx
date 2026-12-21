'use client'

import { AppLink } from '@/system/components/AppLink'
import { Icon } from '@/system/components/Icon'
import { ReadItIcon, WriteIcon } from '@/system/icons'
import type { DraftSummary } from './draftRow'
import type { LatestSummary } from './latestRow'
import type { OwnKind } from './ownRows'
import { ThanksRow } from './ThanksRow'
import type { ThanksSummary } from './thanksNotice'
import { TipsRow } from './TipsRow'
import type { TipsSummary } from './tipsNotice'

/** The signed-in person's one row: the kind `chooseOwn` chose. */
export function OwnRow({
  kind,
  tips,
  thanks,
  latest,
  draft,
}: {
  kind: OwnKind
  tips: TipsSummary | null | undefined
  thanks?: ThanksSummary | null
  latest: LatestSummary | null | undefined
  draft: DraftSummary | null | undefined
}) {
  if (kind === 'tips' && tips) return <TipsRow tips={tips} />
  if (kind === 'thanks' && thanks) return <ThanksRow thanks={thanks} />
  if (kind === 'latest' && latest) {
    const from = latest.newest ? 'Latest from' : 'More from'
    return (
      <AppLink
        href={latest.href}
        className="qt-today__row"
        aria-label={`${from} ${latest.writer}: ${latest.title}. Read more`}
      >
        <Icon icon={ReadItIcon} size={20} />
        <span className="qt-today__row-stack">
          <span className="qt-today__row-label">
            {from} <bdi>{latest.writer}</bdi>
          </span>
          <span className="qt-today__row-title">{latest.title}</span>
        </span>
        <span className="qt-today__row-go">Read more</span>
      </AppLink>
    )
  }
  if (kind === 'draft' && draft) {
    const words = `${draft.words} ${draft.words === 1 ? 'word' : 'words'}`
    return (
      <AppLink
        href={`/write?id=${encodeURIComponent(draft.id)}`}
        className="qt-today__row"
        aria-label={`Your draft: ${draft.title}, ${words}`}
      >
        <Icon icon={WriteIcon} size={20} />
        <span className="qt-today__row-label">Your draft</span>
        <span className="qt-today__row-title">{draft.title}</span>
        <span className="qt-today__row-meta">{words}</span>
      </AppLink>
    )
  }
  return null
}
