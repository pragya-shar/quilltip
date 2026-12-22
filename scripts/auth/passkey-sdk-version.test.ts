import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('requires review of private store and refresh behavior on any Convex Auth change', () => {
  const installed = JSON.parse(
    readFileSync('node_modules/@convex-dev/auth/package.json', 'utf8')
  )
  expect(installed.version).toBe('0.0.100')
})
