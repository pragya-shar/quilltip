'use client'

import { Button } from '@/system/components/Button'
import { ShareIcon } from '@/system/icons'
import { sheetStack } from '@/shell/sheetStack'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import { SHARE_SHEET, type ShareLineProps } from './shareLine'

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
    <Button
      className="qt-read__share"
      icon={ShareIcon}
      onClick={() => {
        const props: ShareLineProps = {
          articleId: article.id,
          passage: {
            startOffset: line.startOffset,
            endOffset: line.endOffset,
            text: line.text,
          },
          writerName: article.writer.name,
          articleTitle: article.title,
          fallbackHref: line.anchor
            ? `${article.href}#${line.anchor}`
            : article.href,
        }
        sheetStack.open(SHARE_SHEET, props)
      }}
    >
      Share
    </Button>
  )
}
