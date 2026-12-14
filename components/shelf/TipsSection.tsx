'use client'

import { useMemo } from 'react'
import { TestnetNote } from '@/system/components/TestnetNote'
import { ThanksNews } from '@/components/payments/ThanksNews'
import { directionOf } from '@/lib/text/direction'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { PassageMark } from '@/system/components/PassageMark'
import { Skeleton } from '@/system/components/Skeleton'
import { sheetStack } from '@/shell/sheetStack'
import { SHELF_TIPS, type ShelfTipsView } from './types'
import { dayLabel } from './when'

/** The balance sheet's receipt (declared by the Pocket; opened by id). */
const RECEIPT_SHEET = 'pocket-receipt'

/**
 * Your tips: the three lines and articles the reader tipped last, newest
 * first, then "All in Balance". Each opens its receipt, the Pocket's sheet,
 * over the Shelf. Skeleton rows while the account answers; a failure is
 * said once, above the Shelf's sections. Amounts are the money layer's
 * text, shown by MoneyFigure.
 */
export function TipsSection({
  view,
  now,
}: {
  view: ShelfTipsView
  now: number
}) {
  const items = view.status === 'ready' ? view.items : null
  const thankers = useMemo(
    () =>
      (items ?? [])
        .slice(0, SHELF_TIPS)
        .map(({ id, thankedBy, counterparty }) => ({
          id,
          by: thankedBy,
          writer: counterparty.username ?? counterparty.name,
        })),
    [items]
  )
  // Shown only with rows (or while they load): the empty Shelf speaks for
  // all of them.
  if (view.status === 'ready' && view.items.length === 0) return null
  return (
    <section className="qt-shelf__section" aria-labelledby="shelf-tips">
      <Heading level={2} variant="section" id="shelf-tips">
        Your tips
      </Heading>
      {view.status === 'unavailable' ? null : view.status === 'loading' ? (
        <div className="qt-shelf__loading" aria-busy="true">
          <Skeleton shape="block" height="5rem" />
          <Skeleton shape="block" height="5rem" />
        </div>
      ) : (
        <>
          <ul className="qt-shelf__list">
            {view.items.slice(0, SHELF_TIPS).map((tip) => (
              <li key={tip.id} className="qt-shelf__item">
                <button
                  type="button"
                  className="qt-shelf__link"
                  aria-haspopup="dialog"
                  onClick={() =>
                    sheetStack.open(RECEIPT_SHEET, view.receiptProps(tip.id))
                  }
                >
                  <span
                    className="qt-shelf__line"
                    dir={directionOf(tip.passage ?? tip.article.title)}
                  >
                    {tip.passage ? (
                      <PassageMark state="mine">{tip.passage}</PassageMark>
                    ) : (
                      <span className="qt-shelf__whole">
                        The whole article: <bdi>{tip.article.title}</bdi>
                      </span>
                    )}
                  </span>
                  <span className="qt-shelf__meta">
                    <MoneyFigure
                      value={tip.amount}
                      size="s"
                      tone={tip.status === 'not-paid' ? 'muted' : 'default'}
                    />{' '}
                    to <bdi>{tip.counterparty.name}</bdi>
                    <span aria-hidden="true"> · </span>
                    <span className="qt-visually-hidden">, </span>
                    {dayLabel(tip.at, now)}
                  </span>
                  {tip.thankedBy ? (
                    <span className="qt-shelf__note">
                      <bdi>{tip.thankedBy}</bdi> thanked you
                    </span>
                  ) : null}
                  {tip.note ? (
                    <span className="qt-shelf__note">{tip.note}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
          {/* Amounts on screen: once, that tips have no cash value. */}
          <TestnetNote className="qt-shelf__testnet" />
          <p className="qt-shelf__more">
            <Button variant="quiet" onClick={() => sheetStack.open('pocket')}>
              All in Balance
            </Button>
          </p>
        </>
      )}
      <ThanksNews tips={thankers} ready={items !== null} />
    </section>
  )
}
