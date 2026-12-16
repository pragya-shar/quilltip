'use client'

import { useState } from 'react'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { Menu } from '../components/Menu'
import { Notice } from '../components/Notice'
import { Choice } from '../components/Choice'
import { Choices } from '../components/Choices'
import { CopyLinkChoice } from '../components/CopyLinkChoice'
import { Sheet } from '../components/Sheet'
import { TestnetNote } from '../components/TestnetNote'
import { TextLink } from '../components/TextLink'
import { LinkIcon, SaveImageIcon, ShareIcon } from '../icons'
import { showToast } from '../toast'
import { GallerySection } from './GallerySection'
import { Specimen } from './Specimen'

/** The sample line's own address, on this page. */
function sampleLineAddress() {
  return typeof location === 'undefined'
    ? '/system/reading#s-p-1'
    : `${location.origin}/system/reading#s-p-1`
}

/** Sheet, dialog, menu, toasts and notices. */
export function OverlaysSection() {
  const [sheet, setSheet] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [choices, setChoices] = useState(false)
  return (
    <GallerySection id="overlays" title="Sheets, dialogs, menus and messages">
      <Specimen name="Sheet">
        <Button variant="secondary" onClick={() => setSheet(true)}>
          Open the sheet
        </Button>
        {/* A page of the app to go to after the sheet: its back control
            comes back here (e2e/sheet-back.spec.ts). */}
        <p>
          Then open{' '}
          <TextLink href="/system/reading">the sample reading page</TextLink>.
        </p>
        <Sheet
          open={sheet}
          onClose={() => setSheet(false)}
          title="Add money to tip $3"
          description="You have $0.40. Tomás gets your $3 as soon as it lands."
          actions={
            <>
              <Button
                variant="primary"
                size="l"
                block
                onClick={() => setSheet(false)}
              >
                Add $10 and tip $3
              </Button>
              <TestnetNote />
            </>
          }
        >
          <p className="qt-gallery__text">
            Drag the top of the sheet down to close it, press Escape, or use the
            close button.
          </p>
        </Sheet>
      </Specimen>
      <Specimen name="Choices">
        <Button variant="secondary" onClick={() => setChoices(true)}>
          Open the choices
        </Button>
        <Sheet
          open={choices}
          onClose={() => setChoices(false)}
          title="Tip this line $1"
          description="to Tomás Reyes"
        >
          <Choices
            note="This browser cannot tip from your balance. Your balance stays as it is, and you can tip from it in a normal window of an updated browser."
            onDismiss={() => setChoices(false)}
          >
            <CopyLinkChoice primary href={sampleLineAddress()}>
              Copy link to this line
            </CopyLinkChoice>
            <Choice
              cost="This spends $1 from your Stellar wallet, not from your Quilltip balance."
              onSelect={() => setChoices(false)}
            >
              Tip $1 from your wallet
            </Choice>
          </Choices>
        </Sheet>
      </Specimen>
      <Specimen name="Dialog">
        <Button variant="secondary" onClick={() => setDialog(true)}>
          Open the dialog
        </Button>
        <Dialog
          open={dialog}
          onClose={() => setDialog(false)}
          title="Sign out?"
          description="Your balance stays. Sign in again to tip."
          actions={
            <>
              <Button variant="primary" onClick={() => setDialog(false)}>
                Sign out
              </Button>
              <Button variant="secondary" onClick={() => setDialog(false)}>
                Stay
              </Button>
            </>
          }
        />
      </Specimen>
      <Specimen name="Menu whose first action is not available">
        <Menu
          label="Article actions"
          items={[
            {
              id: 'download',
              label: 'Download (not available yet)',
              disabled: true,
              onSelect: () => {},
            },
            {
              id: 'copy',
              label: 'Copy link',
              icon: LinkIcon,
              onSelect: () => showToast({ title: 'Link copied', tone: 'done' }),
            },
            {
              id: 'report',
              label: 'Report',
              onSelect: () => showToast({ title: 'Reported' }),
            },
          ]}
        />
      </Specimen>
      <Specimen name="Menu">
        <Menu
          label="Share options"
          icon={ShareIcon}
          items={[
            {
              id: 'copy',
              label: 'Copy link',
              icon: LinkIcon,
              onSelect: () => showToast({ title: 'Link copied', tone: 'done' }),
            },
            {
              id: 'save',
              label: 'Save image',
              icon: SaveImageIcon,
              onSelect: () => {},
            },
            // A link item: the list goes when it is chosen.
            { id: 'top', label: 'Back to the top', href: '#content' },
            {
              id: 'report',
              label: 'Report this article',
              tone: 'danger',
              onSelect: () => {},
            },
          ]}
        />
      </Specimen>
      <Specimen name="Toasts">
        <div className="qt-gallery__row">
          <Button
            variant="secondary"
            onClick={() =>
              showToast({
                tone: 'done',
                title: 'You tipped Tomás $3',
                description: 'You are supporter #88. Only you see this.',
                action: {
                  label: 'Share',
                  onAction: () => showToast({ title: 'Share opens here' }),
                },
              })
            }
          >
            Sent
          </Button>
          <Button
            variant="secondary"
            onClick={() =>
              showToast({
                tone: 'failure',
                title: 'That tip did not go through',
                description: 'The server refused it. You were not charged.',
              })
            }
          >
            Failed
          </Button>
          <Button
            variant="secondary"
            onClick={() => showToast({ title: 'Link copied' })}
          >
            Info
          </Button>
        </div>
      </Specimen>
      <Specimen name="Notice, pending" wide>
        <Notice tone="pending" title="Some tips are taking longer than usual">
          They show as On its way until they arrive or stay with the reader.
        </Notice>
      </Specimen>
      <Specimen name="Notice, failure">
        <Notice
          tone="failure"
          title="This page did not load"
          action={<Button variant="secondary">Try again</Button>}
        >
          Your balance and anything you sent are unaffected.
        </Notice>
      </Specimen>
      <Specimen name="Notice, offline">
        <Notice tone="offline">
          You are offline. Tip again when you are back online.
        </Notice>
      </Specimen>
      <Specimen name="Notice, done">
        <Notice tone="done">Withdrawn to your wallet.</Notice>
      </Specimen>
      <Specimen name="Notice, info">
        <Notice tone="info">You keep 97.5% of every tip.</Notice>
      </Specimen>
    </GallerySection>
  )
}
