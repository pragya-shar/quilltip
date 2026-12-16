import { TextLink } from '@/system/components/TextLink'
import { READ_FINE_ID } from './readIds'

/**
 * What a signed-out press on the tip bar is and agrees to, under its
 * button: the press may go straight to the system's passkey sheet, so it
 * does only while this is on screen (TipBar `signInWith`). Text alone: the
 * article page hands it to the bar from the server (ArticleView), so it is
 * in the first paint and in none of the page's scripts.
 */
export function ColdFine() {
  return (
    <p id={READ_FINE_ID} className="qt-read__cold">
      Practice money on Stellar testnet, no cash value. A passkey makes your
      account, on these <TextLink href="/terms">Terms</TextLink>.
    </p>
  )
}
