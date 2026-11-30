/**
 * A draft written signed out says where its words are and what Publish
 * does with them, true for whether a writer is signed in now.
 */
import { describe, expect, it } from 'vitest'
import { statusSentence } from '@/lib/drafts/status'

describe('a draft written signed out', () => {
  it('signed out: Publishing signs you in', () => {
    expect(statusSentence({ kind: 'device' })).toBe(
      'Saved on this device. Publishing signs you in and keeps it in your account.'
    )
  })

  it('signed in since: no sign-in is promised', () => {
    const line = statusSentence({ kind: 'device' }, { signedIn: true })
    expect(line).toBe(
      'Saved on this device. Publishing keeps it in your account.'
    )
    expect(line).not.toMatch(/signs you in/)
  })
})
