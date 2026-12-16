import { describe, expect, it } from 'vitest'
import { articleViewStatus } from '@/hooks/read/useArticleView'

const server = { _id: 'a1', updatedAt: 100, contentVersion: 3 }

describe('the server copy against the live article', () => {
  it('is the server copy until the live answer arrives', () => {
    expect(articleViewStatus(server, undefined)).toBe('server')
  })
  it('is current when nothing changed', () => {
    expect(articleViewStatus(server, { ...server })).toBe('current')
  })
  it('is changed after an edit', () => {
    expect(articleViewStatus(server, { ...server, contentVersion: 4 })).toBe(
      'changed'
    )
  })
  it('is current when only updatedAt moved (a tip, storage, a collectible)', () => {
    expect(articleViewStatus(server, { ...server, updatedAt: 200 })).toBe(
      'current'
    )
  })
  it('is gone when unpublished, deleted or replaced', () => {
    expect(articleViewStatus(server, null)).toBe('gone')
    expect(articleViewStatus(server, { ...server, _id: 'a2' })).toBe('gone')
  })
})
