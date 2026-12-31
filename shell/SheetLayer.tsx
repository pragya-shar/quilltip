'use client'

import { Sheet } from '@/system/components/Sheet'
import { PocketBodyPart, PocketPanelPart } from './pocket/pocketFrame'
import { sheetFor } from './sheetRegistry'
import { declaredSheet } from './sheets'
import { LazySheet } from './sheets/LazySheet'
import { RegisteredSheet } from './sheets/RegisteredSheet'
import { sheetStack } from './sheetStack'
import type { useSheets } from './useSheets'

type Entries = ReturnType<typeof useSheets>

/**
 * The open sheets, drawn: each entry stays mounted through its exit
 * animation. On a desktop the Pocket is a right panel instead of a sheet.
 * A sheet of an account leaves with it (./sheets/sheetOwner).
 * Loaded after the page (./sheetLayerPart); SheetHost keeps the stack,
 * the history and the focus rules.
 */
export function SheetLayer({
  entries,
  wide,
}: {
  entries: Entries
  wide: boolean
}) {
  return (
    <>
      {entries.map((entry) => {
        const close = () => sheetStack.close(entry.id)
        switch (entry.id) {
          case 'pocket':
            return wide ? (
              <PocketPanelPart.Part
                key={entry.key}
                open={entry.open}
                onClose={close}
              />
            ) : (
              <Sheet
                key={entry.key}
                open={entry.open}
                onClose={close}
                title="Balance"
              >
                <PocketBodyPart.Part />
              </Sheet>
            )
          default: {
            // A sheet registered by loaded code, else one declared to load
            // on demand (shell/sheets), else nothing.
            const Registered = sheetFor(entry.id)
            if (Registered)
              return (
                <RegisteredSheet
                  key={entry.key}
                  id={entry.id}
                  of={Registered}
                  open={entry.open}
                  onClose={close}
                  props={entry.props}
                />
              )
            return declaredSheet(entry.id) ? (
              <LazySheet
                key={entry.key}
                openingKey={entry.key}
                id={entry.id}
                open={entry.open}
                onClose={close}
                props={entry.props}
              />
            ) : null
          }
        }
      })}
    </>
  )
}
