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
      return 'Your permanent copy is stored.'
    case 'failed':
      return 'We couldn’t confirm your permanent copy.'
    default:
      return null
  }
}
