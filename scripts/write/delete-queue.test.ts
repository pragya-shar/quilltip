import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeleteQueue } from '../../lib/drafts/deleteQueue'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

function queue() {
  const finished: string[] = []
  let answer!: () => void
  let refuse!: (error: unknown) => void
  const q = new DeleteQueue<{ key: string }>({
    undoMs: 5_000,
    finish: (item) => {
      finished.push(item.key)
      return new Promise<void>((resolve, reject) => {
        answer = resolve
        refuse = reject
      }).catch(() => {})
    },
    onChange: () => {},
  })
  return {
    q,
    finished,
    answer: () => answer(),
    refuse: (e: unknown) => refuse(e),
  }
}

describe('deleting from the desk', () => {
  it('Undo inside the window brings the draft back and deletes nothing', async () => {
    const { q, finished } = queue()
    q.remove({ key: 'a' })
    expect(q.list()).toEqual([{ item: { key: 'a' }, phase: 'undo' }])
    await vi.advanceTimersByTimeAsync(4_999)
    expect(q.undo('a')).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(finished).toEqual([])
    expect(q.list()).toEqual([])
  })

  it('once the window ends, Undo is no longer offered while the account deletes', async () => {
    const { q, finished, answer } = queue()
    q.remove({ key: 'a' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(finished).toEqual(['a'])
    // The account has not answered: the draft is going, not undoable.
    expect(q.list()).toEqual([{ item: { key: 'a' }, phase: 'going' }])
    expect(q.undo('a')).toBe(false)
    expect(q.has('a')).toBe(true)
    answer()
    await vi.advanceTimersByTimeAsync(0)
    expect(q.list()).toEqual([])
  })

  it('a refused deletion returns the draft to the list', async () => {
    const { q, refuse } = queue()
    q.remove({ key: 'a' })
    await vi.advanceTimersByTimeAsync(5_000)
    refuse(new Error('Not deleted'))
    await vi.advanceTimersByTimeAsync(0)
    expect(q.has('a')).toBe(false)
  })

  it('leaving the desk deletes what is still in its window, once', async () => {
    const { q, finished } = queue()
    q.remove({ key: 'a' })
    q.flush()
    q.flush()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(finished).toEqual(['a'])
  })
})
