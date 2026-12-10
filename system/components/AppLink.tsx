'use client'

import Link from 'next/link'
import type { ComponentProps } from 'react'
import { crossesRootLayout, linkPrefetch } from '@/lib/routing/legacyRoutes'
import { noteLeaving } from '@/shell/address'

type AppLinkProps = Omit<ComponentProps<typeof Link>, 'href' | 'prefetch'> & {
  href: string
  /** false: never prefetch. true: the whole page ahead, where the shell's
   * rule allows a prefetch at all (a page with no loading state, such as
   * Search, otherwise waits for the server on the press). Without it, the
   * shell's rule decides. */
  prefetch?: boolean
}

/**
 * Every link of the shell and the design system. The shell decides how it
 * prefetches (`linkPrefetch` in lib/routing/legacyRoutes.ts): never a
 * legacy page, a writer's page or an article (each prefetch would run the
 * proxy's route check and read the page); the shell's own places as
 * Next.js does.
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
  const { onNavigate } = rest
  return (
    <Link
      {...rest}
      href={href}
      onNavigate={(event) => {
        let prevented = false
        onNavigate?.({
          preventDefault: () => {
            prevented = true
            event.preventDefault()
          },
        })
        // A navigation the router starts: renames of this page wait
        // (shell/address.ts).
        if (!prevented) noteLeaving(href)
      }}
      prefetch={policy === 'default' ? prefetch || undefined : false}
      onPointerEnter={onPointerEnter}
      onTouchStart={onTouchStart}
      onFocus={onFocus}
    >
      {children}
    </Link>
  )
}
