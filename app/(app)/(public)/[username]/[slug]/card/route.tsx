import { loadArticle } from '@/components/read/loadArticle'
import { renderShareCard } from '@/components/read/ShareCardImage'
import { creditBy } from '@/lib/library/credit'
import { getPublishedArticle } from '@/lib/seo/publicContent'
import { articlePath } from '@/lib/seo/siteMetadata'

/**
 * The link preview image of an article with no cover: its title and its
 * writer on the card a shared line uses. Only a public article has one; a
 * moved handle is not followed, since the page gives its current address.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ username: string; slug: string }> }
) {
  const { username, slug } = await params
  const load = await loadArticle(username, slug, {
    article: getPublishedArticle,
    moved: async () => null,
    proxyMissing: async () => false,
  })
  if (load.kind !== 'found')
    return new Response(null, {
      status: load.kind === 'unreachable' ? 503 : 404,
      headers: { 'Cache-Control': 'no-store' },
    })
  const { article } = load
  return renderShareCard({
    status: 'changed',
    article: {
      id: article._id,
      slug: article.slug,
      title: article.title,
      writerName: article.credit
        ? creditBy(article.credit)
        : article.author.name || article.author.username,
      library: article.credit?.kind === 'library' || undefined,
      href: articlePath(article.author.username, article.slug),
    },
    passage: null,
  })
}
