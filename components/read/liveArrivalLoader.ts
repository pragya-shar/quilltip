import type { ComponentType } from 'react'
import type { Id } from '@/convex/_generated/dataModel'

/**
 * What the article view gives the Write package's arrival, the moment
 * after a first publish (`liveArrival.ts` decides when it runs).
 */
export type LiveArrivalProps = {
  articleId: Id<'articles'>
  contentVersion?: number
  /** A single-use selection from this tab, available only to the writer. */
  selectedLine?: string | null
  /** The server-rendered title, `#read-title`: animate it, never its text. */
  title: HTMLElement
  /** The canonical article URL, `/{username}/{slug}`. */
  href: string
  /** The link to one line: `${href}#s-{p}-{k}`. */
  lineHref: (paragraph: number, sentence: number) => string
  /** Call when the arrival is over; the view unmounts it. */
  done: () => void
}

export type LiveArrivalModule = { default: ComponentType<LiveArrivalProps> }

// The reader never downloads Write. Only an author with a fresh publish
// token and a matching article reaches this import.
export const loadLiveArrival = (): Promise<LiveArrivalModule> =>
  import('@/components/write/liveArrival')
