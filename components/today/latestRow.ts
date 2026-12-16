import { firstName } from '@/system/money/firstName'

/** What the "Latest from Tomás" row shows. */
export type LatestSummary = {
  articleId: string
  title: string
  href: string
  /** The writer as a tip's words name them ("Tomás", "the writer"). */
  writer: string
}

/** What `today.followedNew` answers, as far as the row reads it. */
type Followed = {
  articleId: string
  title: string
  href: string
  writer: { name: string }
}

export function latestToShow(
  answer: Followed | null | undefined
): LatestSummary | null | undefined {
  return (
    answer && {
      articleId: answer.articleId,
      title: answer.title,
      href: answer.href,
      writer: firstName(answer.writer.name),
    }
  )
}
