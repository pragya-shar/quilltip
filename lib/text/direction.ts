/** Letters of right-to-left scripts: Hebrew, Arabic, Syriac, Thaana, NKo
 * and their presentation forms. */
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/
const LETTER = /\p{L}/u

/**
 * The direction `dir="auto"` gives a piece of stored text: that of its first
 * letter. Set as the attribute itself, so a stylesheet can select
 * right-to-left text (WebKit does not match `:dir()` on every element, and
 * lays out a clamped `display: -webkit-box` box left to right whatever its
 * direction).
 */
export function directionOf(text: string): 'rtl' | 'auto' {
  for (const ch of text)
    if (LETTER.test(ch)) return RTL.test(ch) ? 'rtl' : 'auto'
  return 'auto'
}
