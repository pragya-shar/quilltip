import { AppLink } from '@/system/components/AppLink'

/** A link on a resource page: inside the site, or outside it. */
export type ResourceLink = { label: string; href: string }

/** An outside link opens in a new tab; a mail link opens the mail app. */
export function ResourceAnchor({ link }: { link: ResourceLink }) {
  if (link.href.startsWith('mailto:'))
    return <a href={link.href}>{link.label}</a>
  if (/^https?:/.test(link.href))
    return (
      <a href={link.href} target="_blank" rel="noopener noreferrer">
        {link.label}
      </a>
    )
  return <AppLink href={link.href}>{link.label}</AppLink>
}
