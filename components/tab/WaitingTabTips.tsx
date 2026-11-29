'use client'

import { useId, useRef, useState } from 'react'
import { COLLECT } from '@/lib/copy/tab'
import { isPositive } from '@/lib/tab-ui/amounts'
import type { TabServices } from '@/lib/tab-ui/types'
import { WaitingTabTipsList } from './WaitingTabTipsList'

/**
 * The tips behind "Waiting for settlement" (#740): a disclosure that lists
 * the writer's tab tips not settled yet, newest first. Each row has the
 * article or passage, the time, the writer's share with "not paid yet" and
 * the testnet label, and the state in words. Nothing about the reader.
 *
 * The toggle shows while something waits, and stays while the list is open
 * even when the last tip settles, so focus never falls off the page.
 */
export function WaitingTabTips({
  services,
  pendingNet,
}: {
  services: TabServices
  pendingNet: string
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const toggleRef = useRef<HTMLButtonElement>(null)
  if (!open && !isPositive(pendingNet)) return null
  const listId = `${id}-list`
  return (
    <div className="tab-waiting">
      <h3 className="tab-waiting-heading">
        <button
          ref={toggleRef}
          type="button"
          id={`${id}-toggle`}
          className="tab-link tab-waiting-toggle"
          aria-expanded={open}
          {...(open ? { 'aria-controls': listId } : {})}
          onClick={() => setOpen((value) => !value)}
        >
          {COLLECT.waitingList}
          <span className="tab-waiting-chevron" aria-hidden="true" />
        </button>
      </h3>
      {open ? (
        <WaitingTabTipsList
          id={listId}
          labelledBy={`${id}-toggle`}
          services={services}
          pendingNet={pendingNet}
          toggleRef={toggleRef}
        />
      ) : null}
    </div>
  )
}
