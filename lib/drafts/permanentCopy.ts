import {
  CANONICAL_ARTICLE_SCHEMA,
  type TipsArticleRow,
} from '@/lib/passkey/tipsArticle'

type CopyEdition = {
  _id: string
  authorId: string
  published: boolean
  arweaveStatus?: string
}

export function permanentCopyOffer(
  enabled: boolean | undefined,
  edition: CopyEdition | null | undefined,
  writerId: string | undefined
): string | null {
  // Match the storage gate in write.publish. The mutation checks the
  // current edition and deployment again before it schedules anything.
  if (
    enabled !== true ||
    !edition ||
    edition.authorId !== writerId ||
    edition.published ||
    (edition.arweaveStatus && edition.arweaveStatus !== 'failed')
  ) {
    return null
  }
  return edition._id
}

export function permanentCopyWords(status: string | undefined): string | null {
  switch (status) {
    case 'pending':
    case 'uploaded':
      return 'Your permanent copy is being stored.'
    case 'verified':
      // Only what Quilltip did: a gateway answered for the copy's number, and
      // nobody has read its bytes back.
      return 'We sent your permanent copy to Arweave.'
    case 'failed':
      return 'We couldn’t confirm your permanent copy.'
    default:
      return null
  }
}

/**
 * Where the writer can open a finished copy, or null while there is none.
 * `current` is false for a copy that is not known to be of the article as it
 * is now: of an earlier edition, or stored before copies carried their hash.
 */
export function permanentCopyLink(
  row: Pick<
    TipsArticleRow,
    | 'arweaveStatus'
    | 'arweaveTxId'
    | 'arweaveContentHash'
    | 'contentHash'
    | 'contentHashSchema'
  >
): { href: string; current: boolean } | null {
  const id = row.arweaveTxId
  if (
    row.arweaveStatus !== 'verified' ||
    !id ||
    !/^[A-Za-z0-9_-]{43}$/.test(id)
  )
    return null
  return {
    href: `https://arweave.net/${id}`,
    current:
      row.contentHashSchema === CANONICAL_ARTICLE_SCHEMA &&
      !!row.contentHash &&
      row.arweaveContentHash === row.contentHash,
  }
}
