/**
 * The desk shows a draft once while this device sends it: the account's
 * new row can arrive before the device learns the article's id, and it
 * carries the id this device gave the draft (`clientId`), so the two are
 * one row from the first moment. Only this device's own copies are
 * matched.
 */
import { describe, expect, it } from 'vitest'
import { deskDrafts, type AccountDraft } from '../../lib/drafts/desk'
import { newLocalId, type DraftRecord } from '../../lib/drafts/record'
import { doc } from './helpers'

const record = (over: Partial<DraftRecord> = {}): DraftRecord => ({
  localId: newLocalId(),
  serverId: null,
  ownerId: 'u1',
  title: 'Private words',
  doc: doc('Not yet in the account.'),
  rev: 1,
  baseUpdatedAt: null,
  baseFingerprint: null,
  shareLine: null,
  savedAt: 1,
  syncedRev: null,
  ...over,
})
const row = (over: Partial<AccountDraft> = {}): AccountDraft => ({
  _id: 'a00001',
  title: 'Private words',
  firstLine: 'Not yet in the account.',
  words: 5,
  updatedAt: 2,
  ...over,
})
const titled = (rows: { title: string }[]) =>
  rows.filter((r) => r.title === 'Private words')

describe('a draft this device is sending, listed by the account first', () => {
  it('the row arrives before the push returns: one row, by its device id', () => {
    const sending = record()
    const rows = deskDrafts(
      [row({ clientId: sending.localId })],
      [sending],
      'u1'
    )
    expect(titled(rows)).toHaveLength(1)
  })

  it('before the row arrives, and after the device learns the id: one row each time', () => {
    const sending = record()
    expect(titled(deskDrafts([], [sending], 'u1'))).toHaveLength(1)
    const learned = { ...sending, serverId: 'a00001', syncedRev: 1 }
    expect(
      titled(deskDrafts([row({ clientId: sending.localId })], [learned], 'u1'))
    ).toHaveLength(1)
  })

  it('with no device id on the row, the copy and the row were two (the old gap)', () => {
    const sending = record()
    expect(titled(deskDrafts([row()], [sending], 'u1'))).toHaveLength(2)
  })

  it("another device's id meets nothing here: this device's own draft still shows", () => {
    const mine = record()
    const rows = deskDrafts(
      [row({ _id: 'a00002', clientId: newLocalId(), title: 'Theirs' })],
      [mine],
      'u1'
    )
    expect(rows.map((r) => r.title).sort()).toEqual(['Private words', 'Theirs'])
  })

  it("a copy this device does not show (another account's) is never matched", () => {
    const theirs = record({ ownerId: 'u2' })
    const rows = deskDrafts(
      [row({ clientId: theirs.localId, title: 'Listed' })],
      [theirs],
      'u1'
    )
    expect(rows.map((r) => r.title)).toEqual(['Listed'])
    expect(rows[0]?.localId).toBeNull()
  })
})
