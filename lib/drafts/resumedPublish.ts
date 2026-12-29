import type { PasskeyPublishHooks } from '@/hooks/write/usePasskeyPublish'
import {
  clearIntent,
  markIntentSignedIn,
  publishIntent,
  saveIntent,
} from '@/lib/auth/intent'

/**
 * Back from signing in after a signed-out Publish: what the Publish sheet
 * takes from the kept press. The name and link typed before signing up go
 * with it only when that sign-in made the account (`created`, from
 * useResumedIntentWithOrigin); the account still decides
 * (handles.keepFirstProfile). Any other account presses Publish itself.
 */
export function keptFields(
  resumed: {
    intent: { kind: string; name?: string; handle?: string }
    created: boolean
  } | null
): { name: string; handle: string } | undefined {
  if (!resumed || resumed.created !== true) return undefined
  const { name, handle } = resumed.intent
  return name !== undefined && handle !== undefined
    ? { name, handle }
    : undefined
}

/** The form the sign-in sheet starts with: a newcomer's Publish (with a
 * name and link) makes an account; "I have an account" signs in. */
export function signInModeFor(
  fields: { name: string; handle: string } | null
): 'create' | 'sign-in' {
  return fields ? 'create' : 'sign-in'
}

/**
 * "Create a passkey and publish": the press, the name and the link are kept
 * as for an email sign-up, and only the passkey that made the account marks
 * them as created in this tab, so the publish follows (keptFields) with no
 * second press. Any press that made no account drops what it kept.
 */
export function passkeyPublishHooks(draft: {
  draftId: string
  /** The page's path at the press (the intent is taken back there). */
  path: () => string
  /** Closes the Publish sheet once the account is made. */
  close: () => void
}): PasskeyPublishHooks {
  return {
    keep: (fields) => {
      const intent = publishIntent({
        path: draft.path(),
        draftId: draft.draftId,
        ...fields,
      })
      if (intent) saveIntent(intent)
    },
    made: (account) => {
      markIntentSignedIn(account, undefined, { created: true })
      draft.close()
    },
    drop: clearIntent,
  }
}
