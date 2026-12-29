'use client'

import { useId, useState } from 'react'
import { Icon } from '@/system/components/Icon'
import { ExpandIcon } from '@/system/icons'
import type { WordsLine as Line } from '@/lib/pocket/tippedWords'
import { WordsFigures } from './WordsFigures'
import { WordsTips } from './WordsTips'

/**
 * One line of tipped words and what it earned. Pressing the words opens their
 * tips under them and shows the words whole. What an open line needs from the
 * server is read when it opens, and let go when it closes.
 */
export function WordsLine({
  line,
  newest,
  level,
}: {
  line: Line
  newest: number | null
  level: 3 | 4
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const Title = `h${level}` as const
  return (
    <li className="qt-words__line" data-open={open || undefined}>
      <Title className="qt-words__title">
        <button
          type="button"
          className="qt-words__press"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {line.words === null ? (
            <span className="qt-words__whole">The whole article</span>
          ) : (
            <span className="qt-words__words" dir="auto">
              {line.words}
            </span>
          )}
          <Icon icon={ExpandIcon} size={20} />
        </button>
      </Title>
      {line.again ? (
        <p className="qt-words__from">
          Listed apart from the same words in another place or an earlier text.
        </p>
      ) : null}
      <WordsFigures
        figures={line.figures}
        tips={line.tips.length}
        newest={newest}
      />
      <div id={id} className="qt-words__open" hidden={!open}>
        {open ? <WordsTips tips={line.tips} /> : null}
      </div>
    </li>
  )
}
