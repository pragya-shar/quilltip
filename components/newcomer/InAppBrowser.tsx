'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { LinkIcon, OpenInBrowserIcon } from '@/system/icons'
import { systemBrowserUrl } from './systemBrowser'
import { words } from './words'

/**
 * In an app's own browser: open the system browser on this article, or on
 * this line when its anchor is known (`s-{p}-{k}`). The address is this
 * page's own, with only the hash set.
 */
export function inAppHref(location: string, anchor: string | null): string {
  if (!anchor) return location
  try {
    const url = new URL(location)
    url.hash = anchor
    return url.href
  } catch {
    return location
  }
}

export function InAppBrowser({ anchor = null }: { anchor?: string | null }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no')
  const href =
    typeof window === 'undefined' ? '' : inAppHref(window.location.href, anchor)
  return (
    <>
      <p className="qt-newcomer__notice">
        <strong>{words.inAppLead}</strong>
        {anchor ? words.inAppRestLine : words.inAppRest}
      </p>
      <div className="qt-newcomer__actions">
        <Button
          variant="primary"
          size="l"
          block
          icon={OpenInBrowserIcon}
          data-autofocus
          onClick={() => window.location.assign(systemBrowserUrl(href))}
        >
          {words.openInBrowser}
        </Button>
        <Button
          variant="quiet"
          size="l"
          block
          icon={LinkIcon}
          onClick={() => {
            const copying = navigator.clipboard?.writeText(href)
            if (!copying) return setCopied('failed')
            void copying.then(
              () => setCopied('yes'),
              () => setCopied('failed')
            )
          }}
        >
          {words.copyLink}
        </Button>
        <p className="qt-newcomer__note" role="status">
          {copied === 'yes'
            ? words.linkCopied
            : copied === 'failed'
              ? words.copyFailed
              : ''}
        </p>
        {copied === 'failed' ? (
          // The link to copy by hand, selected at once.
          <input
            className="qt-newcomer__link-field"
            readOnly
            value={href}
            aria-label={words.copyLink}
            ref={(field) => field?.select()}
            onFocus={(event) => event.currentTarget.select()}
          />
        ) : null}
      </div>
    </>
  )
}
