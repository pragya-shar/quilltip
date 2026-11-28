import { Heading } from '@/system/components/Heading'
import { Skeleton } from '@/system/components/Skeleton'

/** Skeleton rows for a section whose rows come from the account. */
export function AccountSkeleton({
  id,
  title,
  rows,
}: {
  id: string
  title: string
  rows: number
}) {
  return (
    <section
      className="qt-shelf__section"
      aria-labelledby={id}
      aria-busy="true"
    >
      <Heading level={2} variant="section" id={id}>
        {title}
      </Heading>
      <div className="qt-shelf__loading">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} shape="block" height="5rem" />
        ))}
      </div>
    </section>
  )
}
