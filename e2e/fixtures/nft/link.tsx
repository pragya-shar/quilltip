import type { LinkProps } from 'next/dist/client/app-dir/link'
import type { AnchorHTMLAttributes } from 'react'

/**
 * The one `next/link` stand-in: every fixture server that resolves
 * `next/link` points here, and so do the unit tests that mock it. There is
 * no Next router here, so navigation stays real, except for the profile
 * pagination state, which stays mounted like Next Link keeps it.
 *
 * Link's own options are not anchor attributes. Spread onto `<a>`, React
 * logs an error for each one in a development build (`prefetch={false}`
 * from #630 did), so they are taken off first. The list is Link's own props
 * in the installed Next (`scripts/ui/fixture-link.test.ts` compares them),
 * typed as Next's App Router Link types them. The type import is erased, so
 * the bundle never loads Next's Link.
 */
export const NEXT_LINK_ONLY_PROPS = [
  'as',
  'replace',
  'scroll',
  'shallow',
  'passHref',
  'prefetch',
  'unstable_dynamicOnHover',
  'locale',
  'legacyBehavior',
  'onNavigate',
  'transitionTypes',
] as const

type NextLinkOnlyProp = (typeof NEXT_LINK_ONLY_PROPS)[number]

/** The props with Link's own options taken off: what `<a>` may receive. */
export function anchorProps<Props extends object>(
  props: Props
): Omit<Props, NextLinkOnlyProp> {
  const rest = { ...props } as Record<string, unknown>
  for (const name of NEXT_LINK_ONLY_PROPS) delete rest[name]
  return rest as Omit<Props, NextLinkOnlyProp>
}

export default function FixtureLink({
  children,
  href,
  onClick,
  ...linkProps
}: AnchorHTMLAttributes<HTMLAnchorElement> &
  Partial<Pick<LinkProps, NextLinkOnlyProp>>) {
  const props = anchorProps(linkProps)
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event)
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          props.target ||
          props.download
        )
          return
        const next = new URL(event.currentTarget.href)
        if (
          next.origin === location.origin &&
          next.pathname === location.pathname &&
          next.searchParams.get('state') === 'profile-pagination'
        ) {
          event.preventDefault()
          history.pushState(null, '', next)
          window.dispatchEvent(new PopStateEvent('popstate'))
        }
      }}
    >
      {children}
    </a>
  )
}
