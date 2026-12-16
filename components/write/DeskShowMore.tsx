import { Button } from '@/system/components/Button'

/** The next page of a desk list: every draft and article stays in reach. */
export function DeskShowMore({
  more,
  children,
}: {
  more: { loading: boolean; load: () => void }
  children: string
}) {
  return (
    <Button
      className="qt-write-desk__more"
      loading={more.loading}
      onClick={more.load}
    >
      {children}
    </Button>
  )
}
