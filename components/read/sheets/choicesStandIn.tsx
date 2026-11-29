'use client'

// A stand-in with the API of the system's choices sheet
// (`system/components/Choices`), until it is in the base. Replace the
// import in NoKeyTip.tsx and delete this file then.
import { useId, useState, type ReactNode } from 'react'
import { Button } from '@/system/components/Button'
import { showToast } from '@/system/toast'

export function Choices(props: {
  lead: ReactNode
  note: ReactNode
  dismissLabel?: string
  onDismiss: () => void
  children: ReactNode
}) {
  return (
    <div className="qt-choices" style={{ display: 'grid', gap: 12 }}>
      {props.lead}
      <p>{props.note}</p>
      {props.children}
      <Button block onClick={props.onDismiss}>
        {props.dismissLabel ?? 'Keep reading'}
      </Button>
    </div>
  )
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function CopyLinkChoice(props: {
  href: string
  primary?: boolean
  toast?: { title?: string; description?: string }
  onCopied?: (ok: boolean) => void
  children: ReactNode
}) {
  const [failed, setFailed] = useState(false)
  const id = useId()
  return (
    <>
      <Button
        variant={props.primary ? 'primary' : 'secondary'}
        block
        onClick={async () => {
          const ok = await copyText(props.href)
          props.onCopied?.(ok)
          if (ok)
            showToast({
              title: props.toast?.title ?? 'Link copied',
              description: props.toast?.description ?? 'It opens on this line.',
              tone: 'done',
            })
          else setFailed(true)
        }}
      >
        {props.children}
      </Button>
      {failed ? (
        <>
          <label htmlFor={id}>Copy this link</label>
          <input
            id={id}
            readOnly
            value={props.href}
            ref={(el) => {
              el?.focus()
              el?.select()
            }}
          />
        </>
      ) : null}
    </>
  )
}
