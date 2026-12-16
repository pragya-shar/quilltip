import { firstName } from '@/system/money/firstName'
import { justFollowed } from './rowsMemory'

/** What the "Latest from Tomás" row shows. */
export type LatestSummary = {
  articleId: string
  title: string
  href: string
  /** The writer as a tip's words name them ("Tomás", "the writer"). */
  writer: string
  /** False: the writer has a newer article, which the reader opened. */
  newest: boolean
}

/** What `today.followedNew` answers, as far as the row reads it. */
type Followed = {
  articleId: string
  title: string
  href: string
  writer: { name: string }
  /** Absent from an earlier backend, which gave only the newest. */
  newest?: boolean
  /** Only on an article the reader has opened: when they followed. */
  followedAt?: number
}

/**
 * The row for an answer. An article the reader has opened shows only for a
 * day after the follow, so that a follow always has a row to show for it.
 */
export function latestToShow(
  answer: Followed | null | undefined,
  now = Date.now()
): LatestSummary | null | undefined {
  if (!answer) return answer
  if (answer.followedAt !== undefined && !justFollowed(answer.followedAt, now))
    return null
  return {
    articleId: answer.articleId,
    title: answer.title,
    href: answer.href,
    writer: firstName(answer.writer.name),
    newest: answer.newest !== false,
  }
}
