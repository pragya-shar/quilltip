/**
 * What passes from Publish to the article's arrival, in the writer's own
 * tab only. The token is the article view's own (one definition, read
 * there; a minute at most); the line is Write's, read once by the arrival.
 */
export { JUST_PUBLISHED_KEY } from '@/components/read/liveArrival'
export const JUST_PUBLISHED_LINE_KEY = 'quilltip:just-published-line:v1'

export type JustPublishedLine = {
  articleId: string
  line: string | null
  handle: string
  name: string
  title: string
}
