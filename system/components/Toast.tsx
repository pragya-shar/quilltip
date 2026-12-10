'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { DoneIcon, FailIcon, InfoIcon } from '../icons'
import { rescueFocus } from '../focusRescue'
import { watchKeyboard } from '../keyboardInset'
import { toastRoom, watchToastRoom } from '../toastRoom'
import { dismissToast, toastDuration, type ToastItem } from '../toast'
import { Icon } from './Icon'

const GLYPH = { done: DoneIcon, failure: FailIcon, info: InfoIcon }

/**
 * One toast. It leaves on its own. Every tap passes through the card to
 * what is under it, except on its one action; focus on the action pauses
 * it (keyboard and screen reader), and so does a pointer resting on it.
 * It also waits, unseen and with its time stopped, while there is no room
 * to show it (system/toastRoom.ts).
 * When it leaves with focus on its action (the action pressed, or a newer
 * toast pushed it out), focus goes back where it came from
 * (system/focusRescue.ts).
 */
export function Toast({ item }: { item: ToastItem }) {
  const [paused, setPaused] = useState(false)
  // Its entry played: the region moves into a modal and back, and a moved
  // element would play it again.
  const [entered, setEntered] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  // Where focus was before it came to the toast.
  const cameFrom = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const node = card.current
    return () => rescueFocus(node, cameFrom.current)
  }, [])
  // While a toast is up it sits above the on-screen keyboard (overlay.css).
  // The watch starts before the toast is painted, and lives in this part,
  // not in the page's first load.
  useLayoutEffect(() => watchKeyboard(), [])
  // With no room to show it (system/toastRoom.ts) it waits, unseen, and
  // its time starts again when it shows.
  useLayoutEffect(
    () =>
      watchToastRoom(card.current?.closest<HTMLElement>('.qt-toasts') ?? null),
    []
  )
  const waiting = useSyncExternalStore(
    toastRoom.subscribe,
    toastRoom.waiting,
    () => false
  )
  useEffect(() => {
    const node = card.current
    if (!node) return
    const done = (event: AnimationEvent) => {
      if (event.target === node) setEntered(true)
    }
    node.addEventListener('animationend', done)
    node.addEventListener('animationcancel', done)
    return () => {
      node.removeEventListener('animationend', done)
      node.removeEventListener('animationcancel', done)
    }
  }, [])
  // The time it was in view before it had to wait does not count.
  const full = toastDuration(item)
  const left = useRef(full)
  useEffect(() => {
    if (waiting) {
      left.current = full
      return
    }
    if (paused) return
    const started = Date.now()
    const id = window.setTimeout(() => dismissToast(item.id), left.current)
    return () => {
      window.clearTimeout(id)
      left.current -= Date.now() - started
    }
  }, [paused, waiting, full, item.id])
  return (
    <div
      ref={card}
      className="qt-toast"
      data-tone={item.tone}
      data-entered={entered || undefined}
      onFocus={(event) => {
        setPaused(true)
        const from = event.relatedTarget
        if (from && !event.currentTarget.contains(from)) cameFrom.current = from
      }}
      onBlur={() => setPaused(false)}
    >
      <span className="qt-toast__glyph" aria-hidden="true">
        <Icon icon={GLYPH[item.tone]} size={20} />
      </span>
      <div className="qt-toast__text">
        <p className="qt-toast__title">{item.title}</p>
        {item.description ? (
          <p className="qt-toast__description">{item.description}</p>
        ) : null}
      </div>
      {item.action ? (
        <button
          type="button"
          className="qt-toast__action"
          onPointerEnter={() => setPaused(true)}
          onPointerLeave={() => setPaused(false)}
          onClick={() => {
            item.action?.onAction()
            dismissToast(item.id)
          }}
        >
          {item.action.label}
        </button>
      ) : null}
    </div>
  )
}
