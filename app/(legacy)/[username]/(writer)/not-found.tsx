import type { Metadata } from 'next'
import { ProfileNotFound } from '@/components/profile/ProfileNotFound'
import { WRITER_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'

// Its own title, not the site default (#731), and noindex: the host that
// serves the prerendered 404 adds no robots tag of its own.
export const metadata: Metadata = {
  title: WRITER_NOT_FOUND_TITLE,
  robots: { index: false },
}

export default function UsernameNotFound() {
  return <ProfileNotFound />
}
