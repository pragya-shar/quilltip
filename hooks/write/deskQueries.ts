/**
 * The desk's two paged reads: the writer's drafts and published articles,
 * from a summary row per article (no article bodies), as many pages as the
 * writer asks for. The only place that names them.
 */
import { api } from '@/convex/_generated/api'

/** The most recently updated first. */
export const deskDraftsQuery = api.write.deskDrafts
/** The most recently published first. */
export const deskPublishedQuery = api.write.deskPublished

/** Rows the desk asks for at first, and again at each Show more. */
export const DESK_PAGE = 20
