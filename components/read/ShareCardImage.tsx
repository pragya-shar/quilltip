import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ImageResponse } from 'next/og'
import { shareCodeOfSegment, type ResolvedShare } from '@/lib/share/landing'
import { readShare } from '@/lib/share/readShare'
import {
  cardCredit,
  cardSizeStep,
  cardTextRun,
  shareCardContent,
  wrapCardText,
} from './shareCardModel'
import { PREVIEW_CARD_SIZE } from './shareCardSize'

const layout = {
  ...PREVIEW_CARD_SIZE,
  inset: 90,
  lift: 34,
  type: [104, 76, 56, 46],
  lines: [2, 3, 5, 7],
  byline: 26,
  wordmark: 25,
} as const

type Palette = { paper: string; ink: string; byline: string; marker: string }

/** Convert the CSS tokens to sRGB for the image renderer. */
function rgbFromOklch(lightness: number, chroma: number, hue: number) {
  const angle = (hue * Math.PI) / 180
  const a = chroma * Math.cos(angle)
  const b = chroma * Math.sin(angle)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  const channels = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((linear) => {
    const channel = Math.max(0, Math.min(1, linear))
    const srgb =
      channel <= 0.0031308
        ? 12.92 * channel
        : 1.055 * channel ** (1 / 2.4) - 0.055
    return Math.round(srgb * 255)
  })
  return `rgb(${channels.join(', ')})`
}

async function cardPalette(): Promise<Palette> {
  const tokens = await readFile(
    join(process.cwd(), 'system/tokens.css'),
    'utf8'
  )
  function lightToken(name: string) {
    const value = tokens.match(
      new RegExp(`--qt-${name}:\\s*oklch\\(([^)]+)\\);`)
    )?.[1]
    if (!value) throw new Error(`Missing card color token: ${name}`)
    const [lightness, chroma, hue] = value.trim().split(/\s+/).map(Number)
    return rgbFromOklch(lightness!, chroma!, hue!)
  }
  return {
    paper: lightToken('paper'),
    ink: lightToken('ink'),
    byline: lightToken('ink-2'),
    marker: lightToken('marker'),
  }
}

function localFont(name: string, bytes: Promise<Buffer>) {
  return bytes.then((data) => ({
    name,
    data,
    weight: 400 as const,
    style: 'normal' as const,
  }))
}

let palette: Promise<Palette> | undefined
let latin: ReturnType<typeof localFont> | undefined
let extended: ReturnType<typeof localFont> | undefined
let devanagari: ReturnType<typeof localFont> | undefined
let emoji: ReturnType<typeof localFont> | undefined

function cardFonts() {
  const fonts = [
    (latin ??= localFont(
      'Literata',
      readFile(join(process.cwd(), 'system/fonts/cards/literata.woff'))
    )),
  ]
  fonts.push(
    (extended ??= localFont(
      'Literata Extended',
      readFile(join(process.cwd(), 'system/fonts/cards/literata-extended.woff'))
    )),
    (devanagari ??= localFont(
      'Noto Sans Devanagari',
      readFile(join(process.cwd(), 'system/fonts/cards/noto-devanagari.woff'))
    )),
    (emoji ??= localFont(
      'Noto Emoji',
      readFile(join(process.cwd(), 'system/fonts/cards/noto-emoji.woff'))
    ))
  )
  return Promise.all(fonts)
}

const fontFamily =
  'Literata, Literata Extended, Noto Sans Devanagari, Noto Emoji'

export async function renderShareCard(
  share: NonNullable<ResolvedShare>
): Promise<ImageResponse> {
  const content = shareCardContent(share)
  const { width, height, inset } = layout
  const measure = width - 2 * inset
  const step = content.text ? cardSizeStep(content.text) : 0
  const fontSize = layout.type[step]
  const lines = content.text
    ? wrapCardText(content.text, measure / fontSize, layout.lines[step])
    : ['Quilltip']
  const [colors, fonts] = await Promise.all([
    (palette ??= cardPalette()),
    cardFonts(),
  ])
  const credit = {
    maxWidth: measure,
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    fontSize: layout.byline,
    lineHeight: 1.32,
  } as const
  // Keep the renderer's ESM bridge out of Turbopack, which otherwise adds
  // an async-module runtime to every browser entry.
  const { ImageResponse: NextImageResponse } = await import(
    /* webpackIgnore: true */
    /* turbopackIgnore: true */
    'next/og.js'
  )
  return new NextImageResponse(
    <div
      style={{
        display: 'flex',
        position: 'relative',
        width,
        height,
        backgroundColor: colors.paper,
        color: colors.ink,
        fontFamily,
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          justifyContent: 'center',
          position: 'absolute',
          left: inset,
          top: 0,
          width: measure,
          height: height - layout.lift,
        }}
      >
        {lines.map((line, index) => (
          <div
            key={index}
            style={{
              display: 'flex',
              position: 'relative',
              whiteSpace: 'nowrap',
              fontSize,
              lineHeight: 1.19,
            }}
          >
            {content.marked && (
              <div
                style={{
                  position: 'absolute',
                  left: -5,
                  right: -5,
                  top: '53%',
                  bottom: '11%',
                  backgroundColor: colors.marker,
                  borderRadius: 3,
                }}
              />
            )}
            <span>{cardTextRun(line)}</span>
          </div>
        ))}
        {(content.writer || content.title) && (
          <div
            style={{ display: 'flex', flexDirection: 'column', marginTop: 24 }}
          >
            {content.writer && (
              <div style={credit}>
                {cardTextRun(
                  cardCredit(content.writer, measure / layout.byline)
                )}
              </div>
            )}
            {content.title && (
              <div style={{ ...credit, color: colors.byline }}>
                {cardTextRun(
                  cardCredit(content.title, measure / layout.byline)
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {content.text && (
        <div
          style={{
            position: 'absolute',
            right: inset,
            bottom: 33,
            fontSize: layout.wordmark,
            color: colors.byline,
          }}
        >
          Quilltip
        </div>
      )}
    </div>,
    {
      width,
      height,
      fonts,
      headers: {
        // Give crawlers a short cache. A share can change or be removed.
        'Cache-Control': 'public, max-age=0, s-maxage=60, must-revalidate',
      },
    }
  )
}

export async function shareCardResponse(segment: string) {
  const code = shareCodeOfSegment(segment)
  const share = code ? await readShare(code) : { kind: 'missing' as const }
  if (share.kind === 'found') return renderShareCard(share.resolved)
  return new Response(null, {
    status: share.kind === 'missing' ? 404 : 503,
    headers: { 'Cache-Control': 'no-store' },
  })
}
