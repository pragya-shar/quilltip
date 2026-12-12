import { EMAIL_MAX_LENGTH } from '../../convex/lib/email'
import { HANDLE_MAX_LENGTH } from './handleRules'
import {
  PROFILE_AVATAR_MAX_LENGTH,
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
} from './profileRules'

/** Handles copied repeatedly into link-bearing rows keep this hard ceiling. */
export const LEGACY_KEY_CEILING = EMAIL_MAX_LENGTH

export const USER_FIELD_LIMITS = {
  avatar: PROFILE_AVATAR_MAX_LENGTH,
  name: PROFILE_NAME_MAX_LENGTH,
  bio: PROFILE_BIO_MAX_LENGTH,
  username: HANDLE_MAX_LENGTH,
  usernameLower: HANDLE_MAX_LENGTH,
  email: EMAIL_MAX_LENGTH,
}

export const COPY_FIELD_LIMITS = {
  avatar: PROFILE_AVATAR_MAX_LENGTH,
  name: PROFILE_NAME_MAX_LENGTH,
  handle: HANDLE_MAX_LENGTH,
  email: EMAIL_MAX_LENGTH,
}

const tipCopies = {
  tipperAvatar: 'avatar',
  authorAvatar: 'avatar',
  tipperName: 'name',
  authorName: 'name',
} as const

export const COPY_FIELDS = {
  articles: {
    authorAvatar: 'avatar',
    authorName: 'name',
    authorUsername: 'handle',
  },
  readingRoomArticles: { authorName: 'name', authorUsername: 'handle' },
  highlights: {
    userAvatar: 'avatar',
    userName: 'name',
    articleAuthor: 'handle',
  },
  usernameHistory: { username: 'handle', usernameLower: 'handle' },
  articleTipIntents: tipCopies,
  highlightTipIntents: tipCopies,
  tips: tipCopies,
  highlightTips: tipCopies,
  authAccounts: {
    providerAccountId: 'email',
    emailVerified: 'email',
    emailKey: 'email',
  },
} as const

/** A verified address is an email for any provider. Credential IDs are not. */
export function countsAsStoredCopy(
  table: string,
  field: string,
  provider: unknown
) {
  return (
    table !== 'authAccounts' ||
    field === 'emailVerified' ||
    provider === 'password'
  )
}
