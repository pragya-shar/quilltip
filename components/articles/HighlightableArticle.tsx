'use client'

import '@/components/highlights/highlights.css'

import { focusLibraryHighlight } from '@/lib/library/focusHighlight'

import { createPortal } from 'react-dom'
import { useEffect, useState, useCallback, useRef } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import {
  useEditor,
  EditorContent,
  type Editor,
  type JSONContent,
} from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Underline from '@tiptap/extension-underline'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { lowlight } from '@/lib/lowlight'
import { ResizableImage } from '@/components/editor/extensions/ResizableImage'
import HighlightExtension from '@/components/editor/extensions/HighlightExtension'
import { EditorKeymap } from '@/components/editor/extensions/EditorKeymap'
import { createArticleLinkExtension } from '@/lib/tiptap/articleLink'
import { createReaderYoutubeNode } from '@/lib/tiptap/youtubeEmbed'
import { HighlightConverter } from '@/lib/highlights/HighlightConverter'
import { TextSelection } from '@tiptap/pm/state'
import { useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { useArticleById, useArticleHighlightsQuery } from '@/hooks/convex'
import type { Id } from '@/types/convex'
import { HighlightPopover } from '@/components/highlights/HighlightPopover'
import { HighlightSignInPrompt } from '@/components/highlights/HighlightSignInPrompt'
import { HighlightDetailsPanel } from '@/components/highlights/HighlightDetailsPanel'
import { cn } from '@/lib/utils'
import { AnimatePresence } from 'motion/react'
import { useAuth } from '@/components/providers/AuthContext'
import { toast } from 'sonner'
import { PUBLISHED_PROSE_CLASS } from '@/lib/constants'
import { handleArticleHighlightOverlayPointerDown } from '@/lib/highlights/articleOverlayPointerDismiss'
import { getRangeTopCenterAnchor } from '@/lib/highlights/utils'
import {
  applyPendingHighlightToEditor,
  readPendingHighlightPopoverAnchor,
  shouldKeepTryingHighlightSelectionResume,
} from '@/lib/highlight/resumePendingHighlightSelection'
import type { TocHeading } from '@/lib/tiptap/headings'
import { ArticlePassageRail } from '@/components/articles/ArticlePassageRail'
import { useEnsureHeadingIds } from '@/components/articles/useEnsureHeadingIds'
import {
  createOfferPress,
  type OfferPress,
} from '@/components/articles/offerPress'
import { getCurrentReturnPath } from '@/lib/auth/safeReturnPath'
import {
  clearPendingHighlightSelection,
  readPendingHighlightSelection,
  writePendingHighlightSelection,
} from '@/lib/highlight/pendingHighlightSelection'

interface HighlightData {
  _id: Id<'highlights'>
  text: string
  startOffset: number
  endOffset: number
  startContainerPath: string
  endContainerPath: string
  highlightId: string
  color?: string
  note?: string
  isPublic: boolean
  userId: Id<'users'>
  userName?: string
  userAvatar?: string
  createdAt: number
}

interface HighlightableArticleProps {
  articleId: Id<'articles'>
  content: JSONContent
  editable?: boolean
  showHighlights?: boolean
  onHighlightClick?: (highlight: HighlightData) => void
  className?: string
  tocHeadings?: TocHeading[]
  passageRailTarget?: HTMLElement | null
  /** Keeps the editor out of layout while a static copy is still shown. */
  hidden?: boolean
  /** Called once the editor has rendered the article into the page. */
  onReady?: () => void
}

export function HighlightableArticle({
  articleId,
  content,
  editable = false,
  showHighlights = true,
  onHighlightClick,
  className,
  tocHeadings = [],
  passageRailTarget,
  hidden,
  onReady,
}: HighlightableArticleProps) {
  const [selectedText, setSelectedText] = useState<{
    text: string
    from: number
    to: number
  } | null>(null)
  const [popoverPosition, setPopoverPosition] = useState<{
    top: number
    left: number
  } | null>(null)
  const [highlightTooltip, setHighlightTooltip] = useState<{
    highlight: HighlightData
    viewerId?: string
    position: { top: number; left: number }
  } | null>(null)
  const [signInPromptPosition, setSignInPromptPosition] = useState<{
    top: number
    left: number
  } | null>(null)
  const [signInSelection, setSignInSelection] = useState<{
    text: string
    from: number
    to: number
  } | null>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  const isApplyingHighlightsRef = useRef(false)
  const selectionRestoredEditorRef = useRef<Editor | null>(null)
  const pendingSelectionNeedsClearRef = useRef(false)
  // During a drag, onSelectionUpdate fires on every move; if we mount the
  // popover at 3 chars, HighlightPopover's FocusScope trap steals focus from
  // the article body and the native selection collapses. Defer popover to pointerup.
  const isDraggingRef = useRef(false)
  const isKeyboardSelectingRef = useRef(false)
  // A touch reader selects in two steps: a long press picks one word, then the
  // handles extend it. Opening the passage slip at the first step would stop
  // the selection at that word, so touch input first offers a button that
  // opens the slip with the selection as it is when the reader taps it (#665).
  const touchInputRef = useRef(false)
  // The press on the offer, with one owner (offerPress.ts): the browser may
  // clear the native selection on that press, which must not withdraw the
  // offer. Every selection read asks it whether a press is on.
  const offerPressRef = useRef<OfferPress | null>(null)
  if (offerPressRef.current === null) offerPressRef.current = createOfferPress()
  const [touchOffer, setTouchOffer] = useState<{
    text: string
    from: number
    to: number
    anchor: { top: number; left: number }
    /** Where the offer sits: away from the selection and its handles. */
    place: 'top' | 'bottom'
  } | null>(null)

  const { user, isAuthenticated } = useAuth()
  const currentUserIdRef = useRef(user?._id)
  useEffect(() => {
    currentUserIdRef.current = user?._id
  }, [user?._id])
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const returnPath =
    getCurrentReturnPath(pathname, searchParams) +
    (typeof window !== 'undefined' ? window.location.hash : '')
  const libraryHighlight = searchParams.get('highlight')
  const focusedLibraryHighlight = useRef<string | null>(null)
  const highlightsActive = showHighlights && isAuthenticated
  const signInPromptActive = showHighlights && !isAuthenticated

  useEnsureHeadingIds(tocHeadings, { rootSelector: '.highlightable-article' })
  const article = useArticleById(articleId)
  const highlights = useArticleHighlightsQuery(articleId, highlightsActive)

  const highlightsRef = useRef(highlights)
  useEffect(() => {
    highlightsRef.current = highlights
  }, [highlights])

  const createHighlight = useMutation(api.highlights.createHighlight)

  const applySignedOutTextSelection = useCallback(
    (text: string, from: number, to: number, range: Range) => {
      const anchor = getRangeTopCenterAnchor(range)
      if (!anchor) return

      setSelectedText({ text, from, to })
      setPopoverPosition(anchor)
      setSignInSelection(null)
      setSignInPromptPosition(null)
    },
    []
  )

  const offerTouchSelection = useCallback((state: Editor['state']) => {
    const { from, to } = state.selection
    const text = state.doc.textBetween(from, to, ' ')
    const domSelection = window.getSelection()
    const range =
      text.trim().length >= 3 && domSelection && domSelection.rangeCount > 0
        ? domSelection.getRangeAt(0)
        : null
    const anchor = range ? getRangeTopCenterAnchor(range) : null
    if (!range || !anchor) {
      setTouchOffer(null)
      return
    }
    // The offer goes to the side of the screen with more room, so it does not
    // cover the words or their handles. Under pinch zoom the visual viewport
    // is the visible area.
    const box = range.getBoundingClientRect()
    const viewport = window.visualViewport
    const top = viewport ? viewport.offsetTop : 0
    const height = viewport ? viewport.height : window.innerHeight
    const place = box.top - top > top + height - box.bottom ? 'top' : 'bottom'
    setTouchOffer({ text, from, to, anchor, place })
  }, [])

  const presentSelection = useCallback(
    (state: Editor['state']) => {
      if (editable || isApplyingHighlightsRef.current) return
      if (!showHighlights) return
      // Touch: follow the selection as it changes, also while a handle is
      // dragged. iOS sends no touchend for a handle drag, so the offer cannot
      // wait for one. A press on the offer may empty the selection; keep it.
      if (touchInputRef.current) {
        if (!offerPressRef.current!.active(performance.now()))
          offerTouchSelection(state)
        return
      }
      // Keyboard selection (shift+arrow, ctrl+a) still runs this path.
      if (isDraggingRef.current || isKeyboardSelectingRef.current) return

      const { selection } = state
      const { from, to } = selection
      const text = state.doc.textBetween(from, to, ' ')

      if (text.trim().length >= 3) {
        const domSelection = window.getSelection()
        if (domSelection && domSelection.rangeCount > 0) {
          const range = domSelection.getRangeAt(0)

          if (signInPromptActive) {
            applySignedOutTextSelection(text, from, to, range)
          } else if (highlightsActive) {
            const anchor = getRangeTopCenterAnchor(range)
            if (!anchor) return
            setSelectedText({ text, from, to })
            setPopoverPosition(anchor)
            setSignInSelection(null)
            setSignInPromptPosition(null)
          }
        }
      } else {
        setSelectedText(null)
        setPopoverPosition(null)
        setSignInSelection(null)
        setSignInPromptPosition(null)
        setTouchOffer(null)
      }
    },
    [
      editable,
      showHighlights,
      signInPromptActive,
      highlightsActive,
      applySignedOutTextSelection,
      offerTouchSelection,
    ]
  )

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          // StarterKit v3 ships codeBlock, link, and underline by default; we
          // register customised versions below, so disable them here.
          codeBlock: false,
          link: false,
          underline: false,
        }),
        Underline,
        createArticleLinkExtension({ openOnClick: false }),
        CodeBlockLowlight.configure({
          lowlight,
        }),
        ResizableImage,
        createReaderYoutubeNode(),
        ...(editable ? [EditorKeymap] : []),
        ...(highlightsActive
          ? [
              HighlightExtension.configure({
                multicolor: true,
                highlights:
                  highlights?.map((h) => ({
                    id: h._id,
                    startOffset: h.startOffset,
                    endOffset: h.endOffset,
                    color: h.color || '#FFEB3B',
                    userId: h.userId,
                    userName: h.userName,
                    userAvatar: h.userAvatar,
                    note: h.note,
                    createdAt: h.createdAt,
                  })) || [],
                onHighlightClick: (highlightAttrs, event) => {
                  const currentHighlights = highlightsRef.current

                  let fullHighlight = currentHighlights?.find(
                    (h) => h._id === highlightAttrs.id
                  )

                  if (!fullHighlight && highlightAttrs.id) {
                    fullHighlight = currentHighlights?.find(
                      (h) => h.highlightId === highlightAttrs.id
                    )
                  }

                  if (fullHighlight) {
                    if (onHighlightClick) {
                      onHighlightClick(fullHighlight)
                    } else {
                      const target = event.target as HTMLElement
                      const rect = target.getBoundingClientRect()
                      setHighlightTooltip({
                        highlight: fullHighlight,
                        viewerId: currentUserIdRef.current,
                        position: {
                          top: rect.top - 10,
                          left: rect.left + rect.width / 2,
                        },
                      })
                    }
                  }
                },
              }),
            ]
          : []),
      ],
      content,
      editable,
      immediatelyRender: false,
      editorProps: {
        handleDOMEvents: {
          keydown(view, event) {
            touchInputRef.current = false
            if (
              editable ||
              !showHighlights ||
              !event.shiftKey ||
              ![
                'ArrowLeft',
                'ArrowRight',
                'ArrowUp',
                'ArrowDown',
                'Home',
                'End',
              ].includes(event.key)
            )
              return false
            const selection = window.getSelection()
            if (!selection?.modify) return false
            isKeyboardSelectingRef.current = true
            if (
              !selection.anchorNode ||
              !view.dom.contains(selection.anchorNode)
            ) {
              const range = document.createRange()
              const start = view.domAtPos(1)
              range.setStart(start.node, start.offset)
              range.collapse(true)
              selection.removeAllRanges()
              selection.addRange(range)
            }
            const forward = ['ArrowRight', 'ArrowDown', 'End'].includes(
              event.key
            )
            const vertical = ['ArrowUp', 'ArrowDown'].includes(event.key)
            const boundary = ['Home', 'End'].includes(event.key)
            const largeStep = event.ctrlKey || event.metaKey
            const granularity = boundary
              ? largeStep
                ? 'documentboundary'
                : 'lineboundary'
              : vertical
                ? largeStep
                  ? 'paragraph'
                  : 'line'
                : largeStep || event.altKey
                  ? 'word'
                  : 'character'
            const edgePosition = forward
              ? TextSelection.atEnd(view.state.doc).head
              : TextSelection.atStart(view.state.doc).head
            const edge = view.domAtPos(edgePosition)
            if (boundary && largeStep) {
              selection.extend(edge.node, edge.offset)
            } else {
              selection.modify(
                'extend',
                forward ? 'forward' : 'backward',
                granularity
              )
              // Native selection boundaries refer to the entire web page.
              // Keep the quote and its offsets inside the published article.
              if (
                selection.focusNode &&
                !view.dom.contains(selection.focusNode)
              ) {
                selection.extend(edge.node, edge.offset)
              }
            }
            if (
              selection.anchorNode &&
              selection.focusNode &&
              view.dom.contains(selection.anchorNode) &&
              view.dom.contains(selection.focusNode)
            ) {
              const anchor = view.posAtDOM(
                selection.anchorNode,
                selection.anchorOffset
              )
              const head = view.posAtDOM(
                selection.focusNode,
                selection.focusOffset
              )
              view.dispatch(
                view.state.tr.setSelection(
                  TextSelection.create(view.state.doc, anchor, head)
                )
              )
            }
            event.preventDefault()
            return true
          },
          keyup(view, event) {
            if (event.key === 'Shift' && isKeyboardSelectingRef.current) {
              isKeyboardSelectingRef.current = false
              presentSelection(view.state)
            }
            return false
          },
          blur() {
            isKeyboardSelectingRef.current = false
            return false
          },
        },
        attributes: {
          class: `${PUBLISHED_PROSE_CLASS} prose-stone`,
          tabindex: '0',
        },
      },
      onSelectionUpdate: ({ editor }) => presentSelection(editor.state),
    },
    [
      showHighlights,
      highlightsActive,
      signInPromptActive,
      editable,
      articleId,
      applySignedOutTextSelection,
    ]
  )

  useEffect(() => {
    if (!showHighlights) {
      setSelectedText(null)
      setPopoverPosition(null)
      setHighlightTooltip(null)
      setSignInSelection(null)
      setSignInPromptPosition(null)
    }
  }, [showHighlights])

  useEffect(() => {
    if (!isAuthenticated || !highlightsActive || !editor) return

    const pending = readPendingHighlightSelection()
    if (
      !shouldKeepTryingHighlightSelectionResume(
        pending,
        String(articleId),
        selectionRestoredEditorRef.current,
        editor
      )
    ) {
      return
    }

    let cancelled = false

    const tryRestoreSelection = (): boolean => {
      if (cancelled || !pending) return true
      if (selectionRestoredEditorRef.current === editor) return true

      applyPendingHighlightToEditor(editor, pending)

      const anchor = readPendingHighlightPopoverAnchor(editor)
      if (!anchor) return false

      selectionRestoredEditorRef.current = editor
      pendingSelectionNeedsClearRef.current = true
      setSelectedText({
        text: pending.highlightText,
        from: pending.startOffset,
        to: pending.endOffset,
      })
      setPopoverPosition(anchor)
      setSignInSelection(null)
      setSignInPromptPosition(null)

      return true
    }

    if (tryRestoreSelection()) return

    const intervalId = window.setInterval(() => {
      if (tryRestoreSelection()) {
        window.clearInterval(intervalId)
      }
    }, 100)

    const timeoutId = window.setTimeout(() => {
      window.clearInterval(intervalId)
    }, 15_000)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
      window.clearTimeout(timeoutId)
    }
  }, [isAuthenticated, highlightsActive, articleId, editor])

  useEffect(() => {
    if (!pendingSelectionNeedsClearRef.current) return
    if (!popoverPosition || !selectedText) return

    // Clear storage only after we can observe the popover in the DOM.
    const raf1 = requestAnimationFrame(() => {
      const raf2 = requestAnimationFrame(() => {
        const popover = document.querySelector(
          '[data-testid="highlight-popover"]'
        )
        if (popover) {
          clearPendingHighlightSelection()
          pendingSelectionNeedsClearRef.current = false
        }
      })
      return () => cancelAnimationFrame(raf2)
    })
    return () => cancelAnimationFrame(raf1)
  }, [popoverPosition, selectedText])

  const focusPassage = useCallback((id: string) => {
    const root = editorRef.current
    return root
      ? focusLibraryHighlight(
          root,
          id,
          matchMedia('(prefers-reduced-motion: reduce)').matches
        )
      : false
  }, [])

  useEffect(() => {
    if (!editor || !highlights || !highlightsActive) return

    // Suppress popover during programmatic highlight application
    isApplyingHighlightsRef.current = true
    HighlightConverter.applyHighlightsToEditor(editor, highlights)
    // Clear flag after selection events from apply have fired
    const frame = requestAnimationFrame(() => {
      isApplyingHighlightsRef.current = false
      if (
        libraryHighlight &&
        focusedLibraryHighlight.current !== libraryHighlight &&
        focusPassage(libraryHighlight)
      )
        focusedLibraryHighlight.current = libraryHighlight
    })
    return () => {
      cancelAnimationFrame(frame)
      isApplyingHighlightsRef.current = false
    }
  }, [editor, highlights, highlightsActive, libraryHighlight, focusPassage])

  // Show overlay only after the user releases a drag-select.
  useEffect(() => {
    const container = editorRef.current
    if (!container || editable || !showHighlights) return

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      // A new press in the article ends any press on the offer. Its own
      // release may never come: the offer can close mid-press (this press
      // closes it), and a mouse released off it sends it nothing. A guard
      // left on would keep every later offer away (#751).
      offerPressRef.current!.reset()
      touchInputRef.current = e.type === 'touchstart'
      handleArticleHighlightOverlayPointerDown(e.target, {
        closeCreatePopover: () => {
          isDraggingRef.current = true
          setSelectedText(null)
          setPopoverPosition(null)
          setSignInSelection(null)
          setSignInPromptPosition(null)
          setTouchOffer(null)
        },
        closeDetailsPanel: () => setHighlightTooltip(null),
        closeSignInPrompt: () => {
          setSignInSelection(null)
          setSignInPromptPosition(null)
        },
      })
    }

    const handlePointerUp = () => {
      if (!isDraggingRef.current) return
      isDraggingRef.current = false
      // Defer one frame so the browser and Tiptap commit the final selection.
      requestAnimationFrame(() => {
        if (!editor) return
        if (touchInputRef.current) {
          // A press on the offer may already have come and emptied the
          // selection, on a page busy past this frame: keep the offer, as
          // the selection follower does. After the press, the follower
          // reads the next selection change.
          if (!offerPressRef.current!.active(performance.now()))
            offerTouchSelection(editor.state)
          return
        }
        const { from, to } = editor.state.selection
        const text = editor.state.doc.textBetween(from, to, ' ')
        if (text.trim().length < 3) return
        const domSelection = window.getSelection()
        if (!domSelection || domSelection.rangeCount === 0) return
        const range = domSelection.getRangeAt(0)
        const anchor = getRangeTopCenterAnchor(range)
        if (!anchor) return

        if (signInPromptActive) {
          applySignedOutTextSelection(text, from, to, range)
        } else if (highlightsActive) {
          setSelectedText({ text, from, to })
          setPopoverPosition(anchor)
          setSignInSelection(null)
          setSignInPromptPosition(null)
        }
      })
    }

    container.addEventListener('mousedown', handlePointerDown)
    container.addEventListener('touchstart', handlePointerDown, {
      passive: true,
    })
    document.addEventListener('mouseup', handlePointerUp)
    document.addEventListener('touchend', handlePointerUp)
    // A long press can end in a cancel (Android Chrome): treat it as the end.
    document.addEventListener('touchcancel', handlePointerUp)
    document.addEventListener('pointercancel', handlePointerUp)

    return () => {
      container.removeEventListener('mousedown', handlePointerDown)
      container.removeEventListener('touchstart', handlePointerDown)
      document.removeEventListener('mouseup', handlePointerUp)
      document.removeEventListener('touchend', handlePointerUp)
      document.removeEventListener('touchcancel', handlePointerUp)
      document.removeEventListener('pointercancel', handlePointerUp)
    }
  }, [
    editor,
    editable,
    showHighlights,
    highlightsActive,
    signInPromptActive,
    applySignedOutTextSelection,
    offerTouchSelection,
  ])

  // A press on the offer ends with any release or cancel in the document,
  // heard in the capture phase: the offer may have closed mid-press, and a
  // mouse released off it sends it nothing (#751).
  useEffect(() => {
    const end = (event: PointerEvent) =>
      offerPressRef.current!.end(performance.now(), event.pointerId)
    document.addEventListener('pointerup', end, true)
    document.addEventListener('pointercancel', end, true)
    return () => {
      document.removeEventListener('pointerup', end, true)
      document.removeEventListener('pointercancel', end, true)
    }
  }, [])

  // While an offer is up, follow the page's selection. A tap outside the
  // article clears the native selection but the editor keeps its own, so the
  // offer would open a slip for words no longer selected: withdraw it. A
  // change inside the article refreshes the offer from the editor, because
  // presentSelection skips updates while saved highlights are being applied.
  const hasTouchOffer = touchOffer !== null
  useEffect(() => {
    if (!hasTouchOffer) return
    let frame = 0
    const follow = () => {
      if (offerPressRef.current!.active(performance.now())) return
      const selection = window.getSelection()
      const container = editorRef.current
      const inside =
        !!selection &&
        !selection.isCollapsed &&
        !!container &&
        !!selection.anchorNode &&
        container.contains(selection.anchorNode)
      if (!inside) {
        setTouchOffer(null)
        return
      }
      // The editor reads the same event; read its state on the next frame.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (editor && !offerPressRef.current!.active(performance.now()))
          offerTouchSelection(editor.state)
      })
    }
    document.addEventListener('selectionchange', follow)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', follow)
    }
  }, [hasTouchOffer, editor, offerTouchSelection])

  const handleCreateHighlight = useCallback(
    async (
      color: string,
      note?: string,
      isPublic: boolean = true,
      keepOpen = false
    ) => {
      if (!selectedText || !editor) return false

      try {
        // Live highlight updates can move the editor selection while this panel
        // is open. Save the passage that opened it, using the same offset mapping.
        const highlightData = HighlightConverter.selectionToHighlightData(
          editor,
          TextSelection.create(
            editor.state.doc,
            selectedText.from,
            selectedText.to
          ),
          {
            color,
            note,
            isPublic,
          }
        )

        if (highlightData) {
          await createHighlight({
            articleId,
            ...highlightData,
          })

          if (!keepOpen) {
            setSelectedText(null)
            setPopoverPosition(null)
            window.getSelection()?.removeAllRanges()
          }
          // Highlights re-apply when the Convex query refetches.
          return true
        }
        return false
      } catch (error) {
        console.error('Error creating highlight:', error)
        toast.error('Failed to create highlight', {
          description:
            error instanceof Error
              ? error.message
              : 'Please try again or refresh the page.',
        })
        return false
      }
    },
    [selectedText, editor, articleId, createHighlight]
  )

  const restoreArticleFocus = useCallback(() => {
    // An outside click may already have focused another reader control.
    if (document.activeElement && document.activeElement !== document.body)
      return
    // Resolve the current DOM: a live query can recreate the read-only editor.
    editorRef.current
      ?.querySelector<HTMLElement>('.tiptap')
      ?.focus({ preventScroll: true })
  }, [])

  const handlePopoverClose = useCallback(() => {
    if (editor) {
      const { from, to } = editor.state.selection
      if (from !== to) {
        editor.chain().setTextSelection(from).run()
      }
    }
    setSelectedText(null)
    setPopoverPosition(null)
    window.getSelection()?.removeAllRanges()
  }, [editor])

  const handleTooltipClose = useCallback(() => {
    setHighlightTooltip(null)
  }, [])

  const handleHighlightDeleted = useCallback(
    (highlightId: Id<'highlights'>) => {
      const remainingHighlights = (highlightsRef.current ?? []).filter(
        (highlight) => highlight._id !== highlightId
      )

      highlightsRef.current = remainingHighlights
      setHighlightTooltip((current) =>
        current?.highlight._id === highlightId ? null : current
      )

      if (editor && highlightsActive) {
        HighlightConverter.applyHighlightsToEditor(editor, remainingHighlights)
      }
    },
    [editor, highlightsActive]
  )

  const handleSignInPromptClose = useCallback(() => {
    if (editor) {
      const { from, to } = editor.state.selection
      if (from !== to) {
        editor.chain().setTextSelection(from).run()
      }
    }
    setSignInSelection(null)
    setSignInPromptPosition(null)
    window.getSelection()?.removeAllRanges()
  }, [editor])

  const saveHighlightSelectionBeforeAuth = useCallback(() => {
    if (!signInSelection) return
    return writePendingHighlightSelection({
      articleId: String(articleId),
      highlightText: signInSelection.text,
      startOffset: signInSelection.from,
      endOffset: signInSelection.to,
    })
  }, [articleId, signInSelection])

  const ownPassages =
    highlightsActive && user
      ? highlights
          ?.filter((highlight) => highlight.userId === user._id)
          .sort((a, b) => a.startOffset - b.startOffset)
      : undefined

  const activeTooltipHighlight =
    highlightTooltip &&
    highlights?.find((h) => h._id === highlightTooltip.highlight._id)

  // EditorContent mounts the editor DOM during commit, so by this effect the
  // article is rendered and the parent can swap it in for the static copy.
  useEffect(() => {
    if (editor) onReady?.()
  }, [editor, onReady])

  return (
    <div
      className={cn('highlightable-article relative', className)}
      ref={editorRef}
      hidden={hidden}
    >
      <EditorContent editor={editor} />

      {passageRailTarget &&
        editor &&
        highlights &&
        ownPassages &&
        createPortal(
          <ArticlePassageRail
            key={`${articleId}:${user?._id}`}
            passages={ownPassages}
            onActivate={focusPassage}
          />,
          passageRailTarget
        )}

      {touchOffer &&
        !selectedText &&
        (highlightsActive || signInPromptActive) &&
        createPortal(
          <button
            type="button"
            className="highlight-touch-offer"
            data-place={touchOffer.place}
            onPointerDown={(event) => {
              offerPressRef.current!.begin(performance.now(), event.pointerId)
            }}
            onClick={() => {
              offerPressRef.current!.reset()
              setSelectedText({
                text: touchOffer.text,
                from: touchOffer.from,
                to: touchOffer.to,
              })
              setPopoverPosition(touchOffer.anchor)
              setSignInSelection(null)
              setSignInPromptPosition(null)
              setTouchOffer(null)
            }}
          >
            Keep these words
          </button>,
          document.body
        )}

      <AnimatePresence>
        {popoverPosition &&
          selectedText &&
          article &&
          editor &&
          (highlightsActive || signInPromptActive) && (
            <HighlightPopover
              position={popoverPosition}
              onCreateHighlight={handleCreateHighlight}
              onSignInToSave={() => {
                setSignInSelection(selectedText)
                setSignInPromptPosition(popoverPosition)
                setSelectedText(null)
                setPopoverPosition(null)
              }}
              onClose={handlePopoverClose}
              onRestoreFocus={restoreArticleFocus}
              selectedText={selectedText.text}
              articleId={articleId}
              articleSlug={article.slug}
              articleTitle={article.title}
              authorName={
                article.author?.name || article.authorName || 'Author'
              }
              authorStellarAddress={article.author?.stellarAddress}
              startOffset={HighlightConverter.getTextOffset(
                editor.state.doc,
                selectedText.from
              )}
              endOffset={HighlightConverter.getTextOffset(
                editor.state.doc,
                selectedText.to
              )}
              startContainerPath={`text.${selectedText.from}`}
              endContainerPath={`text.${selectedText.to}`}
            />
          )}
      </AnimatePresence>

      <AnimatePresence>
        {signInPromptActive && signInPromptPosition && signInSelection && (
          <HighlightSignInPrompt
            position={signInPromptPosition}
            selectedText={signInSelection.text}
            returnPath={returnPath}
            onBeforeAuthNavigate={saveHighlightSelectionBeforeAuth}
            onClose={handleSignInPromptClose}
            onRestoreFocus={restoreArticleFocus}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {highlightTooltip &&
          article &&
          highlightsActive &&
          activeTooltipHighlight &&
          highlightTooltip.viewerId === user?._id && (
            <HighlightDetailsPanel
              key={`${user?._id ?? 'guest'}:${highlightTooltip.highlight._id}`}
              highlight={activeTooltipHighlight}
              position={highlightTooltip.position}
              onClose={handleTooltipClose}
              onRestoreFocus={restoreArticleFocus}
              onDeleted={handleHighlightDeleted}
              currentUserId={user?._id as Id<'users'> | undefined}
              articleId={articleId}
              articleSlug={article.slug}
              articleTitle={article.title}
              authorName={
                article.author?.name || article.authorName || 'Author'
              }
              authorStellarAddress={article.author?.stellarAddress}
            />
          )}
      </AnimatePresence>
    </div>
  )
}
