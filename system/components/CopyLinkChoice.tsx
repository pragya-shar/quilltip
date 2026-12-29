'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { copyText } from '../clipboard'
import { showToast } from '../toast'
import { Button } from './Button'
import { TextField } from './TextField'
import { useLateFlag } from './useLateFlag'

export const COPY_LINK_TOAST = {
  title: 'Link copied',
  description: 'It opens on this line.',
} as const

export const COPY_BY_HAND_LABEL = 'Copy this link'

/** The button's own words after a copy, with `confirm="label"`. */
export const LINK_COPIED = 'Link copied'

/** How long the button says `LINK_COPIED`, in ms. */
export const LINK_COPIED_MS = 2000

type CopyLinkChoiceProps = {
  /** The absolute address to copy. Null while it is being made: the
   * button ignores presses at once and shows a spinner after
   * `SPINNER_AFTER_MS`. */
  href: string | null
  /** Makes the address on the first press while `href` is null: the
   * button takes presses at once, and copies what this answers (null:
   * nothing is copied). */
  make?: () => Promise<string | null>
  /** No link can be made: the reason, said on the button, which takes no
   * press and shows no wait. A link made before is not offered any more. */
  unavailable?: string
  primary?: boolean
  /** How a copy is confirmed: a toast (default), or the button's own
   * words, `LINK_COPIED` for `LINK_COPIED_MS`, with no toast. */
  confirm?: 'toast' | 'label'
  /** With inline confirmation, identify the link when there are several. */
  copiedLabel?: string
  /** The toast after a copy. Defaults to `COPY_LINK_TOAST`. */
  toast?: { title?: string; description?: string }
  /** When the source withdraws its link, discard an open or delayed
   * copy-by-hand fallback without replacing the button or losing focus. */
  linkRevision?: number
  /** Told whether the copy worked. */
  onCopied?: (copied: boolean) => void
  children: ReactNode
}

/**
 * A choice that copies a link. After a copy, a toast says so. When the
 * browser refuses the copy, the link shows in a read-only field, focused and
 * selected, for a copy by hand; there is no toast then. When `href` becomes
 * another address, or `unavailable` says that there is none, the earlier one
 * is offered nowhere: not in the field, and no copy of it is confirmed. What
 * is on the clipboard already stays there.
 */
export function CopyLinkChoice({
  href,
  make,
  unavailable,
  primary,
  confirm = 'toast',
  copiedLabel = LINK_COPIED,
  linkRevision = 0,
  toast,
  onCopied,
  children,
}: CopyLinkChoiceProps) {
  const [byHand, setByHand] = useState(false)
  const [busy, setBusy] = useState(false)
  /** The copy that worked last, while the button says so. */
  const [copied, setCopied] = useState<{ href: string } | null>(null)
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const field = useRef<HTMLInputElement>(null)
  // The address of the last press, for a copy by hand (made on the press when
  // `href` was null).
  const [pressedHref, setPressedHref] = useState<string | null>(null)
  /** The one address to give now. */
  const offered = unavailable ? null : (href ?? pressedHref)
  const saysCopied = copied !== null && copied.href === offered
  const fieldShown = byHand && offered !== null
  const revision = useRef(linkRevision)
  useLayoutEffect(() => {
    if (revision.current === linkRevision) return
    revision.current = linkRevision
    setByHand(false)
    setPressedHref(null)
  }, [linkRevision])

  const waiting = href === null && !make && !unavailable
  const waitShown = useLateFlag(waiting)
  // The sheet can close while the browser copies: after that, nothing here
  // changes. A copy that worked still says so, since the toast outlives the
  // sheet. A second press during a copy is ignored before any re-render.
  const mounted = useRef(false)
  const copying = useRef(false)
  const now = useRef({ href, unavailable })
  useLayoutEffect(() => {
    now.current = { href, unavailable }
  })
  /** Whether this address is still the one to give: another can come while
   * the browser copies. */
  const stands = (target: string) =>
    linkRevision === revision.current &&
    !now.current.unavailable &&
    (now.current.href ?? target) === target

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (copied === null) return
    const timer = setTimeout(() => setCopied(null), LINK_COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!byHand) return
    const input = field.current
    if (!input) return
    // The sheet brings a focused field into view (modalViewport.ts).
    input.focus({ preventScroll: true })
    input.select()
  }, [byHand])

  // Another link in the field takes the selection away: a reader who is
  // there still copies the whole of it. What is said about that link can
  // push the field below the screen: it comes back.
  useEffect(() => {
    const input = field.current
    if (!input || document.activeElement !== input) return
    input.select()
    input.closest('.qt-field')?.scrollIntoView({ block: 'nearest' })
  }, [offered])

  // The field can go while the reader is in it. The focus then goes to the
  // button, not out of the sheet. (The clean-up runs before the field leaves
  // the page.)
  const leftInField = useRef(false)
  const setField = useCallback((input: HTMLInputElement | null) => {
    field.current = input
    leftInField.current = false
    return () => {
      leftInField.current = document.activeElement === input
      field.current = null
    }
  }, [])
  useLayoutEffect(() => {
    if (fieldShown || !leftInField.current) return
    leftInField.current = false
    button.current?.focus({ preventScroll: true })
  }, [fieldShown])

  const copy = async () => {
    if (waiting || unavailable || copying.current) return
    copying.current = true
    setBusy(true)
    const target = href ?? (await make!())
    if (target === null || linkRevision !== revision.current) {
      copying.current = false
      if (mounted.current) setBusy(false)
      return
    }
    if (mounted.current) setPressedHref(target)
    const worked = await copyText(target, () => stands(target))
    copying.current = false
    const here = mounted.current
    if (here) setBusy(false)
    if (worked) {
      if (here) setByHand(false)
      if (confirm === 'label') {
        if (here) setCopied({ href: target })
      } else if (stands(target))
        showToast({
          tone: 'done',
          title: toast?.title ?? COPY_LINK_TOAST.title,
          description: toast?.description ?? COPY_LINK_TOAST.description,
        })
    } else if (here && linkRevision === revision.current) {
      setByHand(true)
    }
    if (linkRevision === revision.current) onCopied?.(worked)
  }

  return (
    <div className="qt-choice">
      <Button
        ref={button}
        variant={primary ? 'primary' : 'secondary'}
        block
        loading={busy || waitShown}
        unavailable={unavailable ?? waiting}
        onClick={() => void copy()}
      >
        {saysCopied ? copiedLabel : children}
      </Button>
      {confirm === 'label' ? (
        // Present before the copy, so a screen reader hears the words arrive
        // (a focused button's new name is not always read).
        <span className="qt-visually-hidden" aria-live="polite">
          {saysCopied ? copiedLabel : ''}
        </span>
      ) : null}
      {fieldShown ? (
        <TextField
          ref={setField}
          className="qt-choice__by-hand"
          label={COPY_BY_HAND_LABEL}
          value={offered}
          readOnly
          onFocus={(event) => event.currentTarget.select()}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      ) : null}
    </div>
  )
}
