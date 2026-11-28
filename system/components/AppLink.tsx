'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type {
  ComponentProps,
  FocusEvent,
  PointerEvent,
  TouchEvent,
} from 'react'
import { crossesRootLayout, linkPrefetch } from '@/lib/routing/legacyRoutes'

type AppLinkProps = Omit<ComponentProps<typeof Link>, 'href' | 'prefetch'> & {
  href: string
  /** false: never prefetch. Without it, the shell's rule decides. */
  prefetch?: false
}

/**
 * Every link of the shell and the design system. The shell decides how it
 * prefetches (`linkPrefetch` in lib/routing/legacyRoutes.ts): never a
 * legacy page; a writer's page or an article only on intent (pointer over,
 * touch start, focus), because each prefetch runs the proxy's route check;
 * the shell's own places as Next.js does.
 *
 * A link to a page a legacy layout serves (`crossesRootLayout`) is a plain
 * link. Crossing root layouts is a full page load: next/link would first
 * fetch the page's RSC payload, one more request through the proxy's route
 * check, and then load the document anyway. The caller's handlers still run
 * first and may prevent the default. Two cases keep next/link: `replace`,
 * so the history entry is replaced and not pushed, and an href the rule
 * cannot read (a relative path, a hash, another origin), which costs only
 * the second request.
 */
export function AppLink({
  href,
  prefetch,
  onPointerEnter,
  onTouchStart,
  onFocus,
  children,
  ...rest
}: AppLinkProps) {
  const router = useRouter()
  if (!rest.replace && crossesRootLayout(href)) {
    // The props only next/link reads stay off the plain link.
    const {
      as,
      replace,
      scroll,
      shallow,
      locale,
      legacyBehavior,
      passHref,
      onNavigate,
      transitionTypes,
      ...anchor
    } = rest
    return (
      <a
        {...anchor}
        href={href}
        onPointerEnter={onPointerEnter}
        onTouchStart={onTouchStart}
        onFocus={onFocus}
      >
        {children}
      </a>
    )
  }
  const policy = prefetch === false ? 'never' : linkPrefetch(href)
  const intent = () => {
    if (policy === 'intent') router.prefetch(href)
  }
  return (
    <Link
      {...rest}
      href={href}
      prefetch={policy === 'default' ? undefined : false}
      onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => {
        intent()
        onPointerEnter?.(event)
      }}
      onTouchStart={(event: TouchEvent<HTMLAnchorElement>) => {
        intent()
        onTouchStart?.(event)
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        intent()
        onFocus?.(event)
      }}
    >
      {children}
    </Link>
  )
}
