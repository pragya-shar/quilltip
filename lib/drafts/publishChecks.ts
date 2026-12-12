/**
 * Every condition the account checks when an article is published, checked
 * here first and said to the writer in plain words before they tap, so the
 * account refusing is the exception. Mirrors `write.publish`: a real
 * title, a body with words, a writer with a name and a link; and a rule of
 * this screen: the reader must be able to show the document exactly as it
 * is. Tips never hold publishing back: they are turned on after it. Publishing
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
import { UNREADABLE_PICTURE_REFUSAL } from '@/lib/security/imageSourceRefusal'
import {
  DocumentTooLarge,
  safeImageSrc,
  sanitizeReadingDoc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { canonicalJson } from './record'
import { firstUnseen, readingProblem } from '@/lib/tiptap/readingAtoms'
import { withoutDerivedAttrs } from './session'
import { checkLimits, limitReason } from './limits'

export type PublishRefusal =
  | 'title'
  | 'body'
  | 'not-readable'
  | 'too-large'
  | 'not-saved'
  | 'held'
  | 'cover'

export type PublishInput = {
  title: string
  doc: JSONContent
  sources: ReadingSources
  /** The writer, as the account has them. */
  user: { name?: string | null; username?: string | null }
  /** The account holds the editor's latest words. */
  saved: boolean
  /** Part of the draft cannot be edited here. */
  held: boolean
  /** The cover that would be published (none once removed). */
  cover?: string | null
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

/**
 * The first part of the document readers would not see, in words, by the
 * account's own rule (lib/tiptap/readingAtoms): null when they see it all.
 * Normalising is no loss.
 */
export function unseenPart(
  doc: JSONContent,
  sources: ReadingSources
): ReturnType<typeof firstUnseen> | 'too-large' {
  try {
    return firstUnseen(doc, sanitizeReadingDoc(doc, sources))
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
    const problem = readingProblem(input.doc)
    const unseen = problem ? null : unseenPart(input.doc, input.sources)
    if (problem) say('not-readable', problem)
    else if (unseen === 'too-large') say('too-large', limitReason('nodes'))
    else if (unseen?.sentence)
      say(
        'not-readable',
        `${unseen.sentence} Open Read it to see what they would get.`
      )
    else if (unseen)
      say(
        'not-readable',
        `Readers would not see ${unseen.words}. Remove it, then publish. Open Read it to see what they would get.`
      )
  }

  // The cover by the rule the article page draws it with (as
  // `write.publish` checks it).
  if (input.cover && !safeImageSrc(input.cover, input.sources))
    say(
      'cover',
      'The cover image cannot be shown on Quilltip. Remove it, then publish.'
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
  refusal: {
    code: string
    minLength?: number
    message?: string
    part?: string
    problem?: string
  } | null
): string | null {
  switch (refusal?.code) {
    case 'not-signed-in':
      return 'You are signed out. Sign in, then publish. Nothing was published.'
    case 'draft-not-found':
      return 'This draft is not in your account. Nothing was published.'
    case 'already-published':
      return 'This article is already published.'
    case 'draft-changed':
      return 'This draft was changed somewhere else since it was saved here. Nothing was published.'
    case 'document-too-large':
      return `${limitReason('size')} Nothing was published.`
    case 'storage-not-configured':
      return 'Quilltip cannot publish pictures right now: a setting is missing. Your draft is kept. Nothing was published.'
    case 'image-host':
      return refusal.message
        ? `${refusal.message} Nothing was published.`
        : 'Upload the image and try again. Nothing was published.'
    case 'image-not-allowed':
      return UNREADABLE_PICTURE_REFUSAL
    case 'document-not-readable':
      return refusal.problem
        ? `${refusal.problem} Nothing was published.`
        : `Readers would not see ${refusal.part ?? 'part of this article'}. Remove it, then publish. Open Read it to see what they would get. Nothing was published.`
    case 'title-required':
      return `Add a title of at least ${refusal.minLength ?? MIN_PUBLISHABLE_TITLE_LENGTH} characters. Nothing was published.`
    case 'body-empty':
      return 'Write something first. Nothing was published.'
    case 'legacy-handle-too-long':
      return 'Choose a new handle on You, then publish. Nothing was published.'
    case 'username-required':
      return 'Choose your link, then publish. Nothing was published.'
    default:
      return null
  }
}
