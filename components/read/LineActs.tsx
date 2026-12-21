'use client'

import { useEffect } from 'react'
import { KeepButton } from '@/system/components/KeepButton'
import {
  usePassageActions,
  type PassageActions,
} from '@/hooks/passages/usePassageActions'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import { ShareLineButton } from './ShareLineButton'

/**
 * A chosen line's actions in the tip bar's first row: Keep, then Share,
 * and Keep's mutations, which it hands to the island (`onActions`) once
 * they are set up. Loaded as one part (`lineActsPart.ts`), never with the
 * page: the bar keeps the row's room until it is here.
 */
export function LineActs({
  article,
  line,
  share,
  kept,
  pending,
  onKeep,
  onActions,
}: {
  article: IslandArticle
  line: ChosenLine
  /** Share beside Keep: on the article, not on a bar away from it. */
  share: boolean
  kept: boolean
  pending: boolean
  onKeep: (next: boolean) => void
  onActions?: (actions: PassageActions) => void
}) {
  // Keep is a toggle: its pressed state confirms; only failures are said.
  const actions = usePassageActions({ quiet: true })
  useEffect(() => onActions?.(actions), [actions, onActions])
  return (
    <>
      <KeepButton kept={kept} pending={pending} onChange={onKeep} />
      {share ? <ShareLineButton article={article} line={line} /> : null}
    </>
  )
}
