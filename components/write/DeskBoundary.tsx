'use client'

import type { ReactNode } from 'react'
import { ErrorBoundary } from '@/components/error/ErrorBoundary'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { Notice } from '@/system/components/Notice'

/**
 * Around the desk: a read of the account's lists that failed is said as a
 * failure, with Try again, never shown as an empty desk.
 */
export function DeskBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      fallback={({ reset }) => (
        <div className="qt-page qt-write-desk">
          <div className="qt-write-desk__head">
            <Heading level={1} variant="title">
              Write
            </Heading>
          </div>
          <Notice
            tone="failure"
            live
            action={
              <Button variant="secondary" onClick={reset}>
                Try again
              </Button>
            }
          >
            Your writing could not be loaded.
          </Notice>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  )
}
