'use client'

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { Icon } from '@/system/components/Icon'
import type { MenuItem } from '@/system/components/Menu'
import { TextStyleIcon } from '@/system/icons'
import { readViewport, visibleBand } from './viewportFit'

/** The hold under a closed list (system/menuHold.ts), loaded when the menu
 * first opens. */
let holdUnder: ((list: HTMLElement | null) => void) | undefined

/** The gap kept between the open list and the visible part's top, in px. */
const MENU_MARGIN = 8

/**
 * The menu behind Text style. A press opens it and leaves focus in the
 * text: the caret stays, a phone keeps its keyboard, and nothing scrolls.
 * Its items take no focus from a press either, so a style applies where the
 * caret is. From the keyboard (Enter, Space, the arrows) it opens on its
 * first item, and arrows, Home, End, Escape and Tab work as in any menu. It
 * opens upward: the toolbar is at the screen's foot, over the keyboard.
 */
export function ToolMenu({
  label,
  items,
}: {
  label: string
  items: readonly MenuItem[]
}) {
  const menuId = useId()
  const [open, setOpen] = useState<false | 'press' | 'first' | 'last'>(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const entries = () =>
    Array.from(
      list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []
    )

  useLayoutEffect(() => {
    if (open !== 'first' && open !== 'last') return
    const all = entries()
    ;(open === 'last' ? all.at(-1) : all[0])?.focus({ preventScroll: true })
  }, [open])

  // Upward, the list ends at the toolbar and starts no higher than the
  // visible part's top (a short screen, large text, the keyboard up): what
  // does not fit scrolls inside the list.
  useLayoutEffect(() => {
    const node = list.current
    if (!open || !node) return
    const viewport = window.visualViewport
    const fit = () => {
      const reading = readViewport()
      const top = reading ? visibleBand(reading).top : 0
      const room = node.getBoundingClientRect().bottom - top - MENU_MARGIN
      node.style.maxHeight = `${Math.max(Math.floor(room), 0)}px`
    }
    fit()
    // The toolbar moves on the same events, after a render: measure on the
    // next frame.
    let frame = 0
    const later = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(fit)
    }
    viewport?.addEventListener('resize', later)
    viewport?.addEventListener('scroll', later)
    return () => {
      cancelAnimationFrame(frame)
      viewport?.removeEventListener('resize', later)
      viewport?.removeEventListener('scroll', later)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    if (!holdUnder)
      void import('@/system/menuHold').then((module) => {
        holdUnder = module.holdUnder
      })
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    // Opened by a press, focus is still in the text: Escape there closes.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const close = () => {
    const keyed = list.current?.contains(document.activeElement)
    setOpen(false)
    if (keyed) trigger.current?.focus({ preventScroll: true })
  }

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = entries()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const go = (index: number) =>
      all[(index + all.length) % all.length]?.focus()
    if (event.key === 'ArrowDown') go(at + 1)
    else if (event.key === 'ArrowUp') go(at - 1)
    else if (event.key === 'Home') go(0)
    else if (event.key === 'End') go(all.length - 1)
    else if (event.key === 'Escape') close()
    else if (event.key === 'Tab') {
      setOpen(false)
      return
    } else return
    event.preventDefault()
  }

  // A press keeps focus where it is (in the text).
  const keepFocus = (event: { preventDefault: () => void }) =>
    event.preventDefault()

  return (
    <div className="qt-menu qt-write__tool" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="qt-icon-button"
        data-variant="plain"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={Boolean(open)}
        aria-controls={open ? menuId : undefined}
        onMouseDown={keepFocus}
        onClick={(event) =>
          setOpen((now) => (now ? false : event.detail > 0 ? 'press' : 'first'))
        }
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(event.key === 'ArrowUp' ? 'last' : 'first')
          }
        }}
      >
        <Icon icon={TextStyleIcon} size={24} />
      </button>
      {open ? (
        <div
          ref={list}
          id={menuId}
          role="menu"
          tabIndex={-1}
          aria-label={label}
          className="qt-menu__list"
          data-side="top"
          onKeyDown={onListKey}
          onMouseDown={keepFocus}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="qt-menu__item"
              data-tone={item.tone ?? 'default'}
              onClick={(event) => {
                // The list goes: the rest of a doubled press reaches
                // nothing that was under it.
                if (event.detail > 0) holdUnder?.(list.current)
                close()
                item.onSelect?.()
              }}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
