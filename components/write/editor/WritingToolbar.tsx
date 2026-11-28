'use client'

import { useEffect, useRef, useState } from 'react'
import type { Editor, JSONContent } from '@tiptap/core'
import { IconButton } from '@/system/components/IconButton'
import { LinkIcon } from '@/system/icons'
import { Dock } from '@/shell/Dock'
import { wordCount } from '@/lib/drafts/documentText'
import {
  SHOW_LIMIT_FROM,
  checkLimits,
  type LimitName,
} from '@/lib/drafts/limits'
import { estimateArticleReadingMinutes } from '@/lib/reading-time'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import { ImageIcon } from '../writeIcons'
import { TextStyleMenu } from './TextStyleMenu'

const LIMIT_WORDS: Record<LimitName, string> = {
  size: 'of the size an article can be',
  nodes: 'of the pieces an article can have',
  list: 'of the paragraphs or items one list can have',
  title: 'of the length a title can be',
  depth: 'of the nesting an article can have',
  text: 'of the length one paragraph can be',
  images: 'of the pictures an article can have',
  embeds: 'of the videos an article can have',
}

/**
 * Lifts the toolbar above the on-screen keyboard where the browser does
 * not resize the page for it (iOS Safari): the gap between the layout
 * viewport and the visual viewport is the keyboard.
 */
function useKeyboardLift() {
  const [lift, setLift] = useState(0)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () =>
      setLift(
        Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)))
      )
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])
  return lift
}

/** The writing tools, above the keyboard, with the word and minute count. */
export function WritingToolbar({
  editor,
  doc,
  editable,
  focus,
  onFocus,
  onLink,
  onImage,
  imageBlocked,
}: {
  editor: Editor | null
  doc: JSONContent
  editable: boolean
  focus: boolean
  onFocus: (on: boolean) => void
  onLink: () => void
  onImage: () => void
  /** Why a picture cannot be added now, if it cannot. */
  imageBlocked: string | null
}) {
  const lift = useKeyboardLift()
  const words = wordCount(doc)
  const minutes = estimateArticleReadingMinutes(doc)
  // How close the draft is to a limit, measured a moment after typing.
  const [limit, setLimit] = useState<{ name: LimitName; share: number } | null>(
    null
  )
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const report = checkLimits('', doc, deploymentSources())
      setLimit(report.closest.share >= SHOW_LIMIT_FROM ? report.closest : null)
    }, 400)
    return () => clearTimeout(timer.current)
  }, [doc])

  return (
    <Dock className="qt-write__dock">
      <div
        className="qt-write__toolbar"
        role="toolbar"
        aria-label="Formatting"
        style={lift ? { transform: `translateY(${-lift}px)` } : undefined}
      >
        <TextStyleMenu editor={editor} disabled={!editable} />
        <IconButton
          icon={ImageIcon}
          label={
            imageBlocked ? `Add an image. ${imageBlocked}` : 'Add an image'
          }
          className="qt-write__tool"
          aria-disabled={!editable || !!imageBlocked || undefined}
          onClick={() => {
            if (editable && !imageBlocked) onImage()
          }}
        />
        <IconButton
          icon={LinkIcon}
          label="Add a link"
          className="qt-write__tool"
          aria-disabled={!editable || undefined}
          onClick={() => {
            if (editable) onLink()
          }}
        />
        <button
          type="button"
          className="qt-write__chip"
          aria-pressed={focus}
          onClick={() => onFocus(!focus)}
        >
          Focus
        </button>
        <span className="qt-write__count" aria-live="off">
          {limit ? (
            <span
              className="qt-write__limit"
              data-over={limit.share > 1 || undefined}
            >
              {Math.round(limit.share * 100)}% {LIMIT_WORDS[limit.name]}
            </span>
          ) : (
            <>
              {words.toLocaleString('en-GB')} {words === 1 ? 'word' : 'words'} ·{' '}
              {minutes} min
            </>
          )}
        </span>
      </div>
    </Dock>
  )
}
