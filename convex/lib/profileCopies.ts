import { ConvexError } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { LEGACY_KEY_CEILING } from '../../lib/profile/storedFieldLimits'
import {
  PROFILE_AVATAR_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
} from '../../lib/profile/profileRules'

/** Bound a display name, including a stored handle used as the name. */
export function presentationName(value: string | undefined) {
  if (value === undefined || value.length <= PROFILE_NAME_MAX_LENGTH) {
    return value
  }
  // A supplementary character beginning at the last unit needs both units.
  const limit = PROFILE_NAME_MAX_LENGTH
  const end = (value.codePointAt(limit - 1) ?? 0) > 0xffff ? limit - 1 : limit
  return value.slice(0, end)
}

export function presentationAvatar(value: string | undefined) {
  return value !== undefined && value.length <= PROFILE_AVATAR_MAX_LENGTH
    ? value
    : undefined
}

/**
 * Who a tip names as paid: the account's name as it is now, or its handle when
 * it has none. Null without an account, never an empty text.
 */
export function accountName(
  account: Pick<Doc<'users'>, 'name' | 'username'> | null
): string | null {
  const name = account?.name?.trim() || account?.username.trim()
  return presentationName(name) || null
}

/** A repeated link copy preserves the stored handle exactly within its ceiling. */
export function isCopyableLinkHandle(storedHandle: string): boolean {
  return storedHandle.length <= LEGACY_KEY_CEILING
}

export function copyLinkHandle(storedHandle: string) {
  if (!isCopyableLinkHandle(storedHandle)) {
    throw new ConvexError({
      code: 'legacy-handle-too-long',
      message: 'The writer needs to choose a new handle.',
    })
  }
  return storedHandle
}

export function articleProfileCopies(
  storedHandle: string,
  storedName: string | undefined,
  storedAvatar: string | undefined
) {
  return {
    authorUsername: copyLinkHandle(storedHandle),
    authorName: presentationName(storedName),
    authorAvatar: presentationAvatar(storedAvatar),
  }
}

export function tipPresentationCopies(fields: {
  tipperName?: string
  tipperAvatar?: string
  authorName?: string
  authorAvatar?: string
}) {
  return {
    tipperName: presentationName(fields.tipperName),
    tipperAvatar: presentationAvatar(fields.tipperAvatar),
    authorName: presentationName(fields.authorName),
    authorAvatar: presentationAvatar(fields.authorAvatar),
  }
}
