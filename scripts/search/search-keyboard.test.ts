import { describe, expect, it } from 'vitest'
import {
  KEYBOARD_DROP,
  ON_SCREEN_KEYBOARD,
  follow,
  keyboardOpened,
  screenHeight,
  type ScreenSize,
} from '@/system/screenKeyboard'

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

// Screen sizes in points: an iPhone 18 Pro upright (402 wide) and on its
// side (874 wide), with the heights measured above.
const upright = (height: number): ScreenSize => ({ width: 402, height })
const side = (height: number): ScreenSize => ({ width: 874, height })
const readings = (sizes: ScreenSize[]) =>
  sizes.reduce<ReturnType<typeof follow> | null>(follow, null)!

describe('following the screen through a turn of the phone', () => {
  it('does not read turning the phone on its side as a keyboard', () => {
    expect(readings([upright(714), side(402)]).up).toBe(false)
    expect(readings([upright(714), side(402), side(330)]).up).toBe(false)
  })

  it('starts the tallest again at the new width', () => {
    // On its side the bars alone move it by less than a keyboard.
    expect(readings([upright(836), side(402), side(293)]).tallest).toBe(402)
  })

  it('still sees a keyboard that comes up after the turn', () => {
    expect(readings([upright(714), side(402), side(110)]).up).toBe(true)
  })

  it('keeps a keyboard that was up through the turn, until it closes', () => {
    const turned = readings([upright(714), upright(384), side(110)])
    expect(turned.up).toBe(true)
    expect(follow(turned, side(4)).up).toBe(true)
    expect(follow(turned, side(402)).up).toBe(false)
  })

  it('sees the keyboard at one width as before', () => {
    expect(readings([upright(714), upright(484)]).up).toBe(true)
    expect(readings([upright(836), upright(796)]).up).toBe(false)
  })

  it('reads zoom as the same width (its CSS width times its scale)', () => {
    // 200 percent: 201 CSS px at scale 2 is 402 points.
    const zoomed = { width: 201 * 2, height: 357 * 2 }
    expect(readings([upright(714), zoomed]).tallest).toBe(714)
    expect(readings([upright(714), { width: 201.4 * 2, height: 714 }]).up).toBe(
      false
    )
  })
})
