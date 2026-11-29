'use client'

import { useEffect, useMemo, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { IconButton } from '@/system/components/IconButton'
import { AddImageIcon, LinkIcon } from '@/system/icons'
import { Dock } from '@/shell/Dock'
import { wordCount } from '@/lib/drafts/documentText'
import {
  SHOW_LIMIT_FROM,
  checkLimits,
  type LimitName,
} from '@/lib/drafts/limits'
import { estimateArticleReadingMinutes } from '@/lib/reading-time'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import type { DraftSession } from '@/lib/drafts/session'
import { useSettledDoc } from '@/hooks/write/useSettledDoc'
import { TextStyleMenu } from './TextStyleMenu'

const LIMIT_WORDS: Record<LimitName, string> = {
  size: 'of the size an article can be',
  nodes: 'of the pieces an article can have',
  list: 'of the paragraphs or items one list can have',
  title: 'of the length a title can be',
  shape: 'of what an article can hold',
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
  session,
  editable,
  focus,
  onFocus,
  onLink,
  onImage,
  imageBlocked,
}: {
  editor: Editor | null
  /** Counted a moment after typing pauses, never at every keystroke. */
  session: DraftSession
  editable: boolean
  focus: boolean
  onFocus: (on: boolean) => void
  onLink: () => void
  onImage: () => void
  /** Why a picture cannot be added now, if it cannot. */
  imageBlocked: string | null
}) {
  const lift = useKeyboardLift()
  const doc = useSettledDoc(session) ?? session.editorDoc
  const { words, minutes, limit } = useMemo(() => {
    // How close the draft is to a limit, and the count.
    const report = checkLimits('', doc, deploymentSources())
    return {
      words: wordCount(doc),
      minutes: estimateArticleReadingMinutes(doc),
      limit: report.closest.share >= SHOW_LIMIT_FROM ? report.closest : null,
    }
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
          icon={AddImageIcon}
          label="Add an image"
          className="qt-write__tool"
          unavailable={imageBlocked ?? !editable}
          onClick={onImage}
        />
        <IconButton
          icon={LinkIcon}
          label="Add a link"
          className="qt-write__tool"
          unavailable={!editable}
          onClick={onLink}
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
          ) : words > 0 ? (
            <>
              <span>
                {words.toLocaleString('en-GB')} {words === 1 ? 'word' : 'words'}
              </span>{' '}
              <span className="qt-write__minutes">· {minutes} min</span>
            </>
          ) : null}
        </span>
      </div>
    </Dock>
  )
}
