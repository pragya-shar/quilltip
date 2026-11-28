'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { LinkIcon, OpenInBrowserIcon } from '@/system/icons'
import { systemBrowserUrl } from './systemBrowser'
import { words } from './words'

/** In an app's own browser: open the system browser on this line. */
export function InAppBrowser() {
  const [copied, setCopied] = useState(false)
  const href = typeof window === 'undefined' ? '' : window.location.href
  return (
    <>
      <p className="qt-newcomer__notice">
        <strong>{words.inAppLead}</strong>
        {words.inAppRest}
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
            void navigator.clipboard?.writeText(href).then(
              () => setCopied(true),
              () => setCopied(false)
            )
          }}
        >
          {words.copyLink}
        </Button>
        <p className="qt-newcomer__note" role="status">
          {copied ? words.linkCopied : ''}
        </p>
      </div>
    </>
  )
}
