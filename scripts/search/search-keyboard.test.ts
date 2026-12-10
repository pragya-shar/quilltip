import { describe, expect, it } from 'vitest'
import {
  KEYBOARD_DROP,
  ON_SCREEN_KEYBOARD,
  keyboardOpened,
  screenHeight,
} from '@/components/search/keyboard'

// Visual viewport heights in CSS pixels and scales. Rows marked "measured"
// were read in iOS Safari on production builds; the others say where they
// come from.
const screen = (height: number, scale = 1) => screenHeight({ height, scale })

describe('whether the on-screen keyboard opened', () => {
  it('sees it on a phone on its side at 100 percent (measured)', () => {
    expect(keyboardOpened(screen(402), screen(110))).toBe(true)
    expect(keyboardOpened(screen(402), screen(4))).toBe(true)
  })

  it('sees it on its side at 200 percent (146 before, measured; the 4 pt strip of 100 percent)', () => {
    expect(keyboardOpened(screen(146, 2), screen(2, 2))).toBe(true)
  })

  it('sees it on its side at 300 percent, where the view is under 100 CSS px (the 200 percent screen heights at scale 3)', () => {
    expect(keyboardOpened(screen(97, 3), screen(1.4, 3))).toBe(true)
  })

  it('sees it upright at 100 percent and at Page Zoom (measured)', () => {
    expect(keyboardOpened(screen(714), screen(384))).toBe(true)
    // The keyboard without its suggestion bar.
    expect(keyboardOpened(screen(714), screen(484))).toBe(true)
    expect(keyboardOpened(screen(423, 1.689), screen(227.3, 1.689))).toBe(true)
    expect(keyboardOpened(screen(423, 1.689), screen(296.4, 1.689))).toBe(true)
  })

  it("does not see Safari's bars on its side (measured, iPhone 18 Pro Max and 18 Pro)", () => {
    expect(keyboardOpened(screen(293, 1.5), screen(220, 1.5))).toBe(false)
    expect(keyboardOpened(screen(220, 2), screen(165, 2))).toBe(false)
    expect(keyboardOpened(screen(402), screen(146, 2))).toBe(false)
  })

  it("does not see Safari's bars upright (measured)", () => {
    expect(keyboardOpened(screen(836), screen(796))).toBe(false)
    expect(keyboardOpened(screen(377, 2), screen(357, 2))).toBe(false)
  })

  it("does not see an iPad hardware keyboard's shortcut bar (about 55 pt; not measured)", () => {
    expect(keyboardOpened(screen(1032), screen(977))).toBe(false)
  })

  it('does not see a pinch zoom that halves the height', () => {
    expect(keyboardOpened(screen(714), screen(357, 2))).toBe(false)
  })

  it('does not see a desktop focus, where nothing changes', () => {
    expect(keyboardOpened(screen(720), screen(720))).toBe(false)
  })

  it('keeps 160 pt between the bars (at most 110) and a keyboard (at least 214)', () => {
    expect(KEYBOARD_DROP).toBeGreaterThan(110)
    expect(KEYBOARD_DROP).toBeLessThan((423 - 296.4) * 1.689)
  })

  it('counts a keyboard only where the primary pointer is coarse', () => {
    expect(ON_SCREEN_KEYBOARD).toBe('(pointer: coarse)')
  })
})
