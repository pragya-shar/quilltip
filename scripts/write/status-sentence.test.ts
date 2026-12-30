/**
 * A draft that no account has says where its words are and who can see
 * them: one without an owner, everyone who uses this browser; a writer's
 * own, only that writer.
 */
import { describe, expect, it } from 'vitest'
import {
  announcedKind,
  statusSentence,
  type DraftStatus,
} from '@/lib/drafts/status'

const guests: DraftStatus = { kind: 'device' }
const own: DraftStatus = { kind: 'device', own: true }

describe('a draft that no account has', () => {
  it('without an owner: anyone who uses this browser can open it', () => {
    expect(statusSentence(guests)).toBe(
      'Only on this device. Anyone who uses this browser can open it.'
    )
  })

  it("a writer's own: shown when that writer is signed in", () => {
    expect(statusSentence(own)).toBe(
      'Not in your account yet. Quilltip shows it here only when you are signed in.'
    )
  })

  it('a screen reader hears it when the draft becomes the writer’s own', () => {
    expect(announcedKind(guests)).not.toBe(announcedKind(own))
  })
})
