'use client'

import { AppLink as Link } from '@/system/components/AppLink'
import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { Icon } from '@/system/components/Icon'
import { BalanceItem } from './BalanceItem'
import { PLACES, isActive } from './navigation'
import { NavPending } from './NavPending'

/**
 * The phone bar: Today, Shelf, Write and the balance, floating in thumb
 * reach above the home indicator and a wallet browser's toolbar. Real links
 * in the server HTML, so it works before scripts load. Hidden on pushed
 * screens and while the on-screen keyboard is up (shell.css).
 *
 * Zoomed in, the bar wraps to two or three rows (shell.css). Its measured
 * height is `--qt-nav-room` on the root, which the toasts and the page's
 * scroll padding clear (overlay.css, base.css); a hidden bar keeps the
 * last height it had.
 */
export function NavBar() {
  const pathname = usePathname() ?? '/'
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    const node = list.current
    if (!node) return
    const root = document.documentElement.style
    const measure = () => {
      if (node.offsetHeight)
        root.setProperty('--qt-nav-room', `${node.offsetHeight}px`)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      observer.disconnect()
      root.removeProperty('--qt-nav-room')
    }
  }, [])
  return (
    <nav className="qt-navbar" aria-label="Main">
      <ul ref={list} className="qt-navbar__list">
        {PLACES.map((place) => (
          <li key={place.id}>
            <Link
              href={place.href}
              className="qt-navbar__item"
              aria-current={isActive(place, pathname) ? 'page' : undefined}
            >
              <Icon icon={place.icon} size={24} />
              <span className="qt-nav__label">{place.label}</span>
              <NavPending />
            </Link>
          </li>
        ))}
        <li>
          <BalanceItem className="qt-navbar__item" />
        </li>
      </ul>
    </nav>
  )
}
