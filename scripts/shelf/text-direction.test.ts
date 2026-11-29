// @vitest-environment node
/**
 * `directionOf` gives stored text the direction `dir="auto"` would: that of
 * its first strong character, a letter or a direction mark.
 */
import { expect, test } from 'vitest'
import { directionOf } from '../../lib/text/direction'

test('the first letter decides, as dir="auto" does', () => {
  expect(directionOf('مرحبا Hello')).toBe('rtl')
  expect(directionOf('Hello مرحبا')).toBe('auto')
  expect(directionOf('2024: עולם')).toBe('rtl')
  expect(directionOf('“Quote”, then text')).toBe('auto')
  expect(directionOf('')).toBe('auto')
})

test('a direction mark first decides', () => {
  expect(directionOf('‏Hello')).toBe('rtl')
  expect(directionOf('؜Hello')).toBe('rtl')
  expect(directionOf('‎مرحبا')).toBe('auto')
})

test('right-to-left scripts beyond Arabic and Hebrew', () => {
  // Adlam, Syriac, Thaana, N'Ko.
  expect(directionOf('\u{1E922}\u{1E923} text')).toBe('rtl')
  expect(directionOf('ܐܒ')).toBe('rtl')
  expect(directionOf('ހށ')).toBe('rtl')
  expect(directionOf('ߊߋ')).toBe('rtl')
})
