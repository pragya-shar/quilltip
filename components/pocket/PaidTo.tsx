import type { ActivityItem } from '@/lib/pocket/types'

/**
 * Who a tip was paid to and what for, under a receipt's figure: "to Theo
 * Park for this line". For a text Quilltip put up itself Quilltip is paid,
 * and its author is named only as the one who wrote it: "to Quilltip for a
 * line by Joseph Conrad". Every stored name is isolated from the words.
 */
export function PaidTo({ item }: { item: ActivityItem }) {
  const { counterparty, credit, passage } = item
  return (
    <>
      to <bdi>{counterparty.name}</bdi> for{' '}
      {credit?.kind === 'library' ? (
        <>
          {passage ? 'a line' : 'the article'} by <bdi>{credit.author}</bdi>
        </>
      ) : passage ? (
        'this line'
      ) : (
        'the article'
      )}
    </>
  )
}
