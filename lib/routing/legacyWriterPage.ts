import { existsSync } from 'node:fs'
import path from 'node:path'

/** The legacy writer page, until the shell's replaces it. */
export const LEGACY_WRITER_PAGE = 'app/(legacy)/[username]/(writer)/page.tsx'

/** The legacy article page, until the shell's replaces it. */
export const LEGACY_ARTICLE_PAGE = 'app/(legacy)/[username]/[slug]/page.tsx'

/**
 * Whether the legacy writer page serves `/{handle}`, read from the route tree
 * at build (next.config.ts). The proxy sends that page's font preloads only
 * then, so they stop with no edit when the shell's writer page replaces it.
 * Node only; the proxy reads QUILLTIP_LEGACY_WRITER_PAGE.
 */
export function legacyWriterPageServes(root = process.cwd()): boolean {
  return existsSync(path.join(root, LEGACY_WRITER_PAGE))
}

/**
 * Whether the legacy article page serves `/{handle}/{slug}`, read the same
 * way. While it does, the proxy answers an outage on that path itself
 * (lib/outage/outageBody.ts); once the shell's page replaces it, that page
 * shows its own unreachable state. The proxy reads
 * QUILLTIP_LEGACY_ARTICLE_PAGE.
 */
export function legacyArticlePageServes(root = process.cwd()): boolean {
  return existsSync(path.join(root, LEGACY_ARTICLE_PAGE))
}
