'use client'

import { useLayoutEffect, type RefObject } from 'react'
import { rescueFocus } from '@/system/focusRescue'

/** A press that goes away once it is answered gives its focus to the
 * answer. */
export function useFocusToAnswer(
  press: RefObject<HTMLElement | null>,
  answer: RefObject<HTMLElement | null>
) {
  useLayoutEffect(() => {
    const node = press.current
    return () => rescueFocus(node, answer.current)
  }, [press, answer])
}

/** A part that goes away with focus in it leaves the focus in the section
 * it was in. */
export function useFocusToSection(part: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const node = part.current
    return () => {
      const section = node?.parentElement?.closest('section') ?? null
      if (section && !section.hasAttribute('tabindex')) section.tabIndex = -1
      rescueFocus(node, section)
    }
  }, [part])
}
