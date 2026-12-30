'use client'

import { useId, useState } from 'react'
import { Icon } from '@/system/components/Icon'
import { ExpandIcon } from '@/system/icons'
import type { WordsLine as Line } from '@/lib/pocket/tippedWords'
import { WordsFigures } from './WordsFigures'
import { WordsGist } from './WordsGist'
import { WordsPlace } from './WordsPlace'
import { WordsTips } from './WordsTips'
import { WordsWhere } from './WordsWhere'

/**
 * One line of tipped words, how many tips it has, and in short what they came
 * to. Pressing the words shows them whole, every figure and every tip. What
 * an open line needs from the server is read when it opens, and let go when
 * it closes.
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
  // The newest tip when the line came: a later one asks nothing again.
  const [first] = useState(line.tips[0]!.id)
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
            <span className="qt-words__whole">
              {line.on === 'unknown' ? 'Words not known' : 'The whole article'}
            </span>
          ) : (
            <span className="qt-words__words" dir="auto">
              {line.words}
            </span>
          )}
          <Icon icon={ExpandIcon} size={20} />
        </button>
      </Title>
      {line.again ? <WordsWhere receiptId={first} /> : null}
      <WordsGist
        figures={line.figures}
        tips={line.tips.length}
        newest={newest}
        open={open}
      />
      <div id={id} className="qt-words__open" hidden={!open}>
        {open ? (
          <>
            <WordsFigures figures={line.figures} atLeast={newest !== null} />
            <WordsPlace receiptId={first} said={line.again} />
            <WordsTips tips={line.tips} />
          </>
        ) : null}
      </div>
    </li>
  )
}
