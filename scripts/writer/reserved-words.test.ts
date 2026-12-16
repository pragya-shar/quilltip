/**
 * A reserved word with no page of its own reaches the writer page, and is
 * never a writer: it goes home, temporarily. Read from the reserved list,
 * so a word reserved later is covered with no new line.
 */
import { describe, expect, it } from 'vitest'
import { reservedWordRedirect } from '@/lib/routing/reservedWordRedirect'
import { reservedWordsWithoutPage } from './reservedWords'

describe('reserved words without a page', () => {
  const words = reservedWordsWithoutPage()

  it('finds some, read from the reserved list and the route tree', () => {
    expect(words.length).toBeGreaterThan(0)
    expect(words).not.toContain('shelf')
  })

  it('sends each one home, in any case', () => {
    for (const word of words) {
      expect(reservedWordRedirect(word), word).toBe('/')
      expect(reservedWordRedirect(word.toUpperCase()), word).toBe('/')
    }
  })

  it('leaves framework and route-handler paths to the not-found', () => {
    for (const path of ['api', 'API', '_next', '_vercel'])
      expect(reservedWordRedirect(path), path).toBeNull()
  })

  it('leaves a writer’s handle to the writer page', () => {
    expect(reservedWordRedirect('noor')).toBeNull()
    expect(reservedWordRedirect('today-writer')).toBeNull()
  })
})
