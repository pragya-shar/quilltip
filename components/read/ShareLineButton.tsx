'use client'

import { IconButton } from '@/system/components/IconButton'
import { ShareIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import { SHARE_SHEET, type ShareLineProps } from './shareLine'
import { writtenBy } from './writtenBy'

/**
 * Share, beside Keep for a chosen line: opens the line's Share sheet
 * (`SHARE_SHEET`), whose code loads when it first opens.
 */
export function ShareLineButton({
  article,
  line,
}: {
  article: IslandArticle
  line: ChosenLine
}) {
  return (
    <IconButton
      icon={ShareIcon}
      label="Share"
      // Safari's Tab passes over a button that does not say it is a stop.
      tabIndex={0}
      onClick={() => {
        const props: ShareLineProps = {
          articleId: article.id,
          passage: {
            startOffset: line.startOffset,
            endOffset: line.endOffset,
            text: line.text,
          },
          writerName: writtenBy(article),
          credit: article.credit,
          articleTitle: article.title,
          fallbackHref: line.anchor
            ? `${article.href}#${line.anchor}`
            : article.href,
        }
        sheetStack.open(SHARE_SHEET, props)
      }}
    />
  )
}
