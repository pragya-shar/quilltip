/**
 * What passes from Publish to the article's arrival, in the writer's own
 * tab only. The token is the article view's own (one definition, read
 * there; a minute at most); the line is Write's, read once by the arrival.
 */
import type { PublishedSentence } from './shareLine'
export {
  JUST_PUBLISHED_KEY,
  JUST_PUBLISHED_LINE_KEY,
} from '@/components/read/liveArrival'

export type JustPublishedLine = {
  articleId: string
  contentVersion: number
  line: string | null
  passage?: PublishedSentence | null
  handle: string
  name: string
  title: string
}
