/**
 * Every condition the account checks when an article is published, checked
 * here first and said to the writer in plain words before they tap, so the
 * account refusing is the exception. Mirrors `articles.publishArticle`:
 * a real title, a body with words, a writer with a name and a link, a
 * confirmed receiving address for tips; and two rules of this screen: the
 * reader must be able to show the document exactly as it is, and nothing
 * is published permanently by default.
 */
import type { JSONContent } from '@tiptap/core'
import { isGeneratedHandle } from '@/lib/profile/handleRules'
import {
  DocumentTooLarge,
  sanitizeReadingDoc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { canonicalJson } from './record'
import { withoutDerivedAttrs } from './session'
import { checkLimits, limitReason } from './limits'
import { wordCount } from './documentText'

export type PublishRefusal =
  | 'title'
  | 'body'
  | 'not-readable'
  | 'too-large'
  | 'no-address'
  | 'permanent-copy'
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
  /** Whether this deployment stores every published article permanently
   * (undefined while the answer is on its way). */
  permanentStorage: boolean | undefined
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
  /** Still waiting on an answer needed to decide. */
  waiting: boolean
}

/** A title the account accepts for publishing. */
export function realTitle(title: string): boolean {
  const t = title.trim()
  return t.length > 0 && t.toLowerCase() !== 'untitled'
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
    say('title', 'Add a title. It is the first thing readers see.')
  if (wordCount(input.doc) === 0)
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
      'Readers can tip as soon as an article is live, so publishing needs a receiving address for your tips that you have confirmed. Your account does not have one yet.'
    )
  if (input.permanentStorage)
    say(
      'permanent-copy',
      'Publishing here would also store a permanent copy, which can never be deleted, even by you. Publishing waits until you can choose that for each article.'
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
    waiting: input.permanentStorage === undefined,
  }
}
