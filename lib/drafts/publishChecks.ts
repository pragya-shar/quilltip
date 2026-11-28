/**
 * Every condition the account checks when an article is published, checked
 * here first and said to the writer in plain words before they tap, so the
 * account refusing is the exception. Mirrors `articles.publishArticle`:
 * a real title, a body with words, a writer with a name and a link, a
 * confirmed receiving address for tips; and a rule of this screen: the
 * reader must be able to show the document exactly as it is. Publishing
 * here never makes a permanent copy (`write.publish` with `permanentCopy`
 * false).
 */
import type { JSONContent } from '@tiptap/core'
import {
  MIN_PUBLISHABLE_TITLE_LENGTH,
  isPlaceholderArticleTitle,
  isPublishBlockedArticleTitle,
} from '@/convex/lib/articleTitle'
import { tiptapJsonHasNonEmptyText } from '@/convex/lib/tiptapContent'
import { isGeneratedHandle } from '@/lib/profile/handleRules'
import {
  DocumentTooLarge,
  sanitizeReadingDoc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { canonicalJson } from './record'
import { withoutDerivedAttrs } from './session'
import { checkLimits, limitReason } from './limits'

export type PublishRefusal =
  | 'title'
  | 'body'
  | 'not-readable'
  | 'too-large'
  | 'no-address'
  | 'not-saved'
  | 'held'

export type PublishInput = {
  title: string
  doc: JSONContent
  sources: ReadingSources
  /** The writer, as the account has them. */
  user: { name?: string | null; username?: string | null }
  /** Whether the account has a receiving address the writer confirmed. */
  addressConfirmed: boolean
  /** The account holds the editor's latest words. */
  saved: boolean
  /** Part of the draft cannot be edited here. */
  held: boolean
}

export type PublishCheck = {
  /** Reasons the Publish button cannot work now, in the order to say them. */
  refusals: { reason: PublishRefusal; words: string }[]
  /** The writer has no name or no link yet: the first-article form shows. */
  needsNameAndLink: boolean
}

/** A title the account accepts for publishing (its own rule). */
export function realTitle(title: string): boolean {
  return !isPublishBlockedArticleTitle(title)
}

/** Whether the reader shows this document exactly as stored. */
export function readerShowsExactly(
  doc: JSONContent,
  sources: ReadingSources
): boolean | 'too-large' {
  try {
    const shown = withoutDerivedAttrs(sanitizeReadingDoc(doc, sources))
    return canonicalJson(shown) === canonicalJson(doc)
  } catch (error) {
    if (error instanceof DocumentTooLarge) return 'too-large'
    throw error
  }
}

export function publishCheck(input: PublishInput): PublishCheck {
  const refusals: PublishCheck['refusals'] = []
  const say = (reason: PublishRefusal, words: string) =>
    refusals.push({ reason, words })

  if (input.held)
    say(
      'held',
      'Part of this draft cannot be edited here, so it cannot be published from here.'
    )
  if (!realTitle(input.title))
    say(
      'title',
      isPlaceholderArticleTitle(input.title)
        ? 'Add a title. It is the first thing readers see.'
        : `Make the title at least ${MIN_PUBLISHABLE_TITLE_LENGTH} characters long. It is the first thing readers see.`
    )
  if (!tiptapJsonHasNonEmptyText(input.doc))
    say('body', 'Write something first. The article has no words yet.')

  const limits = checkLimits(input.title, input.doc, input.sources)
  if (limits.over) say('too-large', limitReason(limits.over))
  else {
    const exact = readerShowsExactly(input.doc, input.sources)
    if (exact === 'too-large') say('too-large', limitReason('nodes'))
    else if (!exact)
      say(
        'not-readable',
        'Part of this article cannot be shown to readers as it is. Open Read it to see what they would get.'
      )
  }

  if (!input.addressConfirmed)
    say(
      'no-address',
      'Publishing needs a receiving address for your tips that you have confirmed: you turn tips on right after publishing, and they go there. Your account does not have one yet.'
    )
  if (!input.saved && !input.held)
    say(
      'not-saved',
      'Your latest words are not saved to your account yet. Publishing waits until they are.'
    )

  const name = input.user.name?.trim() ?? ''
  const handle = input.user.username?.trim() ?? ''
  return {
    refusals,
    needsNameAndLink: !name || !handle || isGeneratedHandle(handle),
  }
}

/**
 * `write.publish`'s refusals, each in the writer's words (null for a code
 * it does not give). The checks above say the same before the tap; these
 * are for when the account refuses anyway (a change made elsewhere since).
 */
export function publishRefusalWords(
  refusal: { code: string; minLength?: number } | null
): string | null {
  switch (refusal?.code) {
    case 'not-signed-in':
      return 'You are signed out. Sign in, then publish. Nothing was published.'
    case 'draft-not-found':
      return 'This draft is not in your account. Nothing was published.'
    case 'already-published':
      return 'This article is already published.'
    case 'draft-changed':
      return 'Your latest words were still being saved. Nothing was published. Try again in a moment.'
    case 'document-too-large':
      return `${limitReason('size')} Nothing was published.`
    case 'document-not-readable':
      return 'Part of this article cannot be shown to readers as it is. Open Read it to see what they would get. Nothing was published.'
    case 'wallet-not-verified':
      return 'Publishing needs a receiving address for your tips that you have confirmed. Nothing was published.'
    case 'title-required':
      return `Add a title of at least ${refusal.minLength ?? MIN_PUBLISHABLE_TITLE_LENGTH} characters. Nothing was published.`
    case 'body-empty':
      return 'Write something first. Nothing was published.'
    case 'username-required':
      return 'Choose your link, then publish. Nothing was published.'
    default:
      return null
  }
}
