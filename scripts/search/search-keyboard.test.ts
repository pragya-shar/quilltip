import { describe, expect, it } from 'vitest'
import {
  KEYBOARD_SHARE,
  keyboardOpened,
  screenHeight,
} from '@/components/search/keyboard'

// Visual viewport heights in CSS pixels and scales. Rows marked "measured"
// were read in Safari 27.2 on an iPhone 18 Pro simulator (a production
// build); the others say where they come from.
const screen = (height: number, scale = 1) => screenHeight({ height, scale })

describe('whether the on-screen keyboard opened', () => {
  it('sees it on a phone on its side at 100 percent (measured)', () => {
    expect(keyboardOpened(screen(402), screen(110))).toBe(true)
    expect(keyboardOpened(screen(402), screen(4))).toBe(true)
  })

  it('sees it on its side at 200 percent (146 before, measured; the 4 px strip of 100 percent)', () => {
    expect(keyboardOpened(screen(146, 2), screen(2, 2))).toBe(true)
  })

  it('sees it on its side at 300 percent, where the view is under 100 px (the 200 percent screen heights at scale 3)', () => {
    expect(keyboardOpened(screen(97, 3), screen(1.4, 3))).toBe(true)
    // A fixed drop of 100 CSS px could not see it here.
    expect(97 - 1.4).toBeLessThan(100)
  })

  it('sees it upright at 100 and at 200 percent (measured)', () => {
    expect(keyboardOpened(screen(714), screen(384))).toBe(true)
    expect(keyboardOpened(screen(714), screen(484))).toBe(true)
    expect(keyboardOpened(screen(423, 1.689), screen(227.3, 1.689))).toBe(true)
    expect(keyboardOpened(screen(423, 1.689), screen(296.4, 1.689))).toBe(true)
  })

  it('does not see a desktop focus, where nothing changes', () => {
    expect(keyboardOpened(screen(720), screen(720))).toBe(false)
  })

  it("does not see Safari's bars collapse or expand alone (measured: 357 and 377 at 200 percent)", () => {
    expect(keyboardOpened(screen(377, 2), screen(357, 2))).toBe(false)
    expect(keyboardOpened(screen(357, 2), screen(377, 2))).toBe(false)
  })

  it("does not see an iPad hardware keyboard's shortcut bar (about 55 px; not measured)", () => {
    expect(keyboardOpened(screen(1032), screen(977))).toBe(false)
  })

  it('does not see a pinch zoom, which keeps the screen height', () => {
    expect(keyboardOpened(screen(714), screen(357, 2))).toBe(false)
  })

  it('keeps every measured keyboard below the share and the bars above it', () => {
    const keyboards = [110 / 402, 4 / 402, 384 / 714, 484 / 714, 296.4 / 423]
    for (const left of keyboards) expect(left).toBeLessThan(KEYBOARD_SHARE)
    expect(714 / 754).toBeGreaterThan(KEYBOARD_SHARE)
  })
})
