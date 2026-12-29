'use client'

import { useState } from 'react'
import { inShownOrder, type WordsLine as Line } from '@/lib/pocket/tippedWords'
import { WordsLine } from './WordsLine'

/**
 * The lines of one article. Newest first, they keep the places they were
 * first shown at; in the article's order they stand as its text does.
 */
export function WordsList({
  lines,
  newest,
  level,
  inOrder,
}: {
  lines: readonly Line[]
  newest: number | null
  level: 3 | 4
  inOrder: boolean
}) {
  const now = lines.map(({ key }) => key)
  const [shown, setShown] = useState(now)
  const order = inOrder ? now : inShownOrder(shown, now)
  if (order.join('\n') !== shown.join('\n')) setShown(order)
  const byKey = new Map(lines.map((line) => [line.key, line]))
  return (
    <ul className="qt-words__lines">
      {order.map((key) => (
        <WordsLine
          key={key}
          line={byKey.get(key)!}
          newest={newest}
          level={level}
        />
      ))}
    </ul>
  )
}
