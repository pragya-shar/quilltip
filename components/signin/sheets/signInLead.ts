import type { SignInIntent } from '@/lib/auth/intent'
import { writerLink } from '@/lib/drafts/writerLink'
import { cleanProfileText } from '@/lib/profile/profileRules'

/**
 * A newcomer's Publish carries the name and link typed before signing up:
 * creating the account in this sheet publishes the draft under them, with
 * no other press. The sheet says so, and shows both, while it creates.
 */
export function publishesOnCreate(
  intent: SignInIntent | null
): { name: string; handle: string } | null {
  if (intent?.kind !== 'publish') return null
  const { name, handle } = intent
  return name !== undefined && handle !== undefined ? { name, handle } : null
}

/** The sheet's line over the form, for what the person was doing. */
export function lead(
  intent: SignInIntent | null,
  mode: 'sign-in' | 'create'
): string | null {
  const publishes = publishesOnCreate(intent)
  if (publishes && mode === 'create')
    // The name as the account saves it: no direction or other controls
    // that could turn the sentence around on screen.
    return `Creating your account publishes this draft as ${cleanProfileText(publishes.name)}, at ${writerLink(publishes.handle)}.`
  switch (intent?.kind) {
    case 'tip':
      return 'First, sign in or create a Quilltip account. Nothing is sent until you tap Tip again.'
    case 'keep':
      return 'Sign in to keep this line on every device.'
    case 'publish':
      return 'Sign in to publish. Your draft stays where it is.'
    case 'draft':
      return 'Sign in and it goes to your account. Until then it stays on this device.'
    case 'follow':
      return 'Sign in to follow. You can stop following at any time.'
    default:
      return null
  }
}
