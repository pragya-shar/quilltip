'use client'

import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { PassageMark } from '@/system/components/PassageMark'
import { Skeleton } from '@/system/components/Skeleton'
import { sheetStack } from '@/shell/sheetStack'
import type { ShelfTipsView } from './types'
import { dayLabel } from './when'

/** The balance sheet's receipt (declared by the Pocket; opened by id). */
const RECEIPT_SHEET = 'pocket-receipt'

/**
 * Your tips: lines and articles the reader tipped, newest first. Each opens
 * its receipt, the Pocket's sheet, over the Shelf. Skeleton rows while the
 * account answers; a failure is said once, above the Shelf's sections. Amounts are the money
 * layer's text, shown by MoneyFigure.
 */
export function TipsSection({
  view,
  signedIn,
  now,
}: {
  view: ShelfTipsView
  signedIn: boolean
  now: number
}) {
  return (
    <section className="qt-shelf__section" aria-labelledby="shelf-tips">
      <Heading level={2} variant="section" id="shelf-tips">
        Your tips
      </Heading>
      {!signedIn ? (
        <p className="qt-shelf__empty">
          Lines you tip land here, each with its receipt.
        </p>
      ) : view.status === 'not-connected' ? (
        <div className="qt-shelf__empty">
          <p>Your tips are listed in your balance for now.</p>
          <Button variant="quiet" onClick={() => sheetStack.open('pocket')}>
            Open your balance
          </Button>
        </div>
      ) : view.status === 'unavailable' ? null : view.status === 'loading' ? (
        <div className="qt-shelf__loading" aria-busy="true">
          <Skeleton shape="block" height="5rem" />
          <Skeleton shape="block" height="5rem" />
        </div>
      ) : view.items.length === 0 ? (
        <p className="qt-shelf__empty">
          Lines you tip land here, each with its receipt.
        </p>
      ) : (
        <ul className="qt-shelf__list">
          {view.items.map((tip) => (
            <li key={tip.id} className="qt-shelf__item">
              <button
                type="button"
                className="qt-shelf__link"
                aria-haspopup="dialog"
                onClick={() =>
                  sheetStack.open(RECEIPT_SHEET, view.receiptProps(tip.id))
                }
              >
                <span className="qt-shelf__line">
                  {tip.passage ? (
                    <PassageMark state="mine">{tip.passage}</PassageMark>
                  ) : (
                    <span className="qt-shelf__whole">
                      The whole article: {tip.article.title}
                    </span>
                  )}
                </span>
                <span className="qt-shelf__meta">
                  <MoneyFigure
                    value={tip.amount}
                    size="s"
                    tone={tip.status === 'not-paid' ? 'muted' : 'default'}
                  />{' '}
                  to {tip.counterparty.name}
                  <span aria-hidden="true"> · </span>
                  <span className="qt-visually-hidden">, </span>
                  {dayLabel(tip.at, now)}
                </span>
                {tip.status === 'not-paid' ? (
                  <span className="qt-shelf__note">
                    This tip could not complete. The money went back to your
                    balance.
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
