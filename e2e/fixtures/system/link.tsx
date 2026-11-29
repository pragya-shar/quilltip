import type { AnchorHTMLAttributes, Ref } from 'react'
import { anchorProps, type NEXT_LINK_ONLY_PROPS } from '../nft/link'

type NextLinkOnlyProp = (typeof NEXT_LINK_ONLY_PROPS)[number]

// next/link for the system fixture: a plain link (full page loads), and the
// link status the navigation reads, never pending here. Link's own options
// are taken off before the <a>, as in the legacy fixtures' stub
// (scripts/ui/fixture-link.test.ts).
export default function FixtureLink({
  ref,
  ...linkProps
}: AnchorHTMLAttributes<HTMLAnchorElement> &
  Partial<Record<NextLinkOnlyProp, unknown>> & {
    ref?: Ref<HTMLAnchorElement>
  }) {
  const props = anchorProps(linkProps)
  // Children come through props, as with next/link.
  // eslint-disable-next-line jsx-a11y/anchor-has-content
  return <a ref={ref} {...props} />
}

export const useLinkStatus = () => ({ pending: false })
