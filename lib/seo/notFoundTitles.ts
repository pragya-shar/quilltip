import { SITE_NAME } from '@/lib/seo/siteMetadata'

/**
 * Page titles of the not-found pages (#731), with the separator and brand of
 * the site's other titles. The site 404 is prerendered and served for every
 * missing URL, so the server gives the general title and the writer screen
 * sets its own once it knows the address was a writer's.
 */
export const PAGE_NOT_FOUND_TITLE = `Page not found · ${SITE_NAME}`
export const WRITER_NOT_FOUND_TITLE = `Writer not found · ${SITE_NAME}`
