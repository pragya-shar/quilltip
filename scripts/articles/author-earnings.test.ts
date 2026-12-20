import { expect, test } from 'vitest'
import { writerShareCents } from '../../convex/lib/authorEarnings'

test('writer share matches the contract split', () => {
  expect(writerShareCents(100)).toBe(97.5)
  expect(writerShareCents(100, '20000000')).toBe(97.5)
  // The contract rounds the 2.5% fee down, so the writer keeps the remainder.
  expect(writerShareCents(1, '420001')).toBe(0.975)
  expect(writerShareCents(40, 'not-a-number')).toBe(39)
})
