import type { Metadata } from 'next'
import AppNotFound from '../../../not-found'
import { WRITER_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'

// An unknown handle: the writer's not-found title in the first response
// (the page's own metadata streams, and a page read without scripts keeps
// the head's title), never indexed.
export const metadata: Metadata = {
  title: { absolute: WRITER_NOT_FOUND_TITLE },
  robots: { index: false },
}

export default function WriterNotFound() {
  return <AppNotFound />
}
