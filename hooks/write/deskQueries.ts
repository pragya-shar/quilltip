/**
 * The desk's two paged reads: the writer's drafts and published articles,
 * from a summary row per article (no article bodies), as many pages as the
 * writer asks for. The only place that names them.
 *
 * The account's functions are `write.deskDrafts` and `write.deskPublished`;
 * until they are in `convex/write.ts` these references name them by path,
 * with the shape the desk reads. Then each becomes `api.write.<name>`.
 */
import {
  makeFunctionReference,
  type PaginationOptions,
  type PaginationResult,
} from 'convex/server'
import type { Id } from '@/convex/_generated/dataModel'
import type { DeskTips } from '@/lib/drafts/deskTips'

export type DeskDraftRow = {
  _id: Id<'articles'>
  /** As stored: empty for an untitled draft. */
  title: string
  firstLine: string
  words: number
  updatedAt: number
}

export type DeskPublishedRow = {
  _id: Id<'articles'>
  title: string
  slug: string
  authorUsername: string
  publishedAt: number | null
  tips: DeskTips
}

type Paged<Row> = {
  args: { paginationOpts: PaginationOptions }
  result: PaginationResult<Row>
}

const paged = <Row>(name: string) =>
  makeFunctionReference<'query', Paged<Row>['args'], Paged<Row>['result']>(name)

/** The most recently updated first. */
export const deskDraftsQuery = paged<DeskDraftRow>('write:deskDrafts')
/** The most recently published first. */
export const deskPublishedQuery = paged<DeskPublishedRow>('write:deskPublished')

/** Rows the desk asks for at first, and again at each Show more. */
export const DESK_PAGE = 20
