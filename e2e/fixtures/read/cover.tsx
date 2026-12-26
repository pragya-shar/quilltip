/* eslint-disable @next/next/no-head-element -- a whole page of the fixture server's, not one of Next's */
import { CoverImage } from '../../../components/read/CoverImage'

export type CoverPageProps = {
  stylesheet: string
  src: string
  small: string | null
}

/** `/cover`: an article's cover, on a page of its own (server.mjs). */
export function CoverPage({ stylesheet, src, small }: CoverPageProps) {
  return (
    <html lang="en">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="stylesheet" href={stylesheet} />
      </head>
      <body>
        <CoverImage src={src} small={small} />
        <p>The first words.</p>
      </body>
    </html>
  )
}
