import type { AnchorHTMLAttributes } from 'react'

// Next's router is absent in the isolated boundary fixture; navigation stays real.
export default function FixtureLink({
  children,
  prefetch,
  scroll,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  prefetch?: boolean | null
  scroll?: boolean
}) {
  // Next-only navigation options must not become DOM attributes.
  void prefetch
  void scroll
  return <a {...props}>{children}</a>
}
