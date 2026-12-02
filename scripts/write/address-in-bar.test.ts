import { describe, expect, it } from 'vitest'
import { addressInBar } from '@/hooks/write/useDraft'
import { newLocalId } from '@/lib/drafts/record'

// A page drawn as `new` on a history entry the editor renamed in place:
// Back or Forward draws it from the router's saved tree, which says `new`.
describe('addressInBar', () => {
  const localId = newLocalId()

  it('opens the draft the address bar names', () => {
    expect(addressInBar({ kind: 'new' }, `/write/${localId}`)).toEqual({
      kind: 'local',
      localId,
    })
  })

  it('opens a new draft on /write/new, or on an address it cannot read', () => {
    expect(addressInBar({ kind: 'new' }, '/write/new')).toEqual({
      kind: 'new',
    })
    expect(addressInBar({ kind: 'new' }, '/write/new/extra')).toEqual({
      kind: 'new',
    })
    expect(addressInBar({ kind: 'new' }, '/write/not-an-id')).toEqual({
      kind: 'new',
    })
  })

  it('opens the article the address bar names', () => {
    expect(addressInBar({ kind: 'new' }, '/write/k17abc')).toEqual({
      kind: 'account',
      serverId: 'k17abc',
    })
  })

  it('keeps the address of a page drawn for a draft', () => {
    const drawn = { kind: 'local', localId } as const
    expect(addressInBar(drawn, '/write/new')).toBe(drawn)
  })
})
