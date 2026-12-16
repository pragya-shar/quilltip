'use client'

import { TextLink } from '@/system/components/TextLink'
import { prepareReadSignIn } from './signInPress'

/**
 * What a signed-out press on a chosen line agrees to, read before it: that
 * press may go straight to the system's passkey sheet, so it does only while
 * this is on screen (TipBar `signInWith`). With it, the way in for a reader
 * who has an account. Loaded after the page, for a signed-out reader.
 */
export function ColdNote({
  id,
  held,
  asked,
}: {
  id: string
  /** The press is under way: the way in is away, and its room stays. */
  held: boolean
  asked: () => Parameters<typeof prepareReadSignIn>[0]
}) {
  return (
    <p id={id} className="qt-read__dock-note qt-read__cold">
      A passkey makes your account and pays this tip in practice money, on these{' '}
      <TextLink href="/terms">Terms</TextLink>.{' '}
      <button
        type="button"
        className="qt-read__cold-act"
        style={held ? { visibility: 'hidden' } : undefined}
        onClick={() => prepareReadSignIn(asked()).toSignIn()}
      >
        I have an account
      </button>
    </p>
  )
}
