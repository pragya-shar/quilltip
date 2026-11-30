/**
 * Documents a reader's page cuts differently from the stored document's own
 * text, until both count the same reading form (`sanitizeReadingDoc`): the
 * page reads the sanitised HTML, so the server must count the sanitised
 * document. Each case names the sentences a reader sees.
 *
 * Invisible characters are built from their code points, never written
 * literally, so the source shows what it holds.
 */
type Node = Record<string, unknown>
const p = (...content: Node[]): Node => ({ type: 'paragraph', content })
const t = (text: string, marks?: Node[]): Node =>
  marks ? { type: 'text', text, marks } : { type: 'text', text }
const link = { type: 'link', attrs: { href: 'https://example.com' } }

/** Right-to-left embedding, right-to-left override, pop. */
const RLE = String.fromCharCode(0x202b)
const RLO = String.fromCharCode(0x202e)
const PDF = String.fromCharCode(0x202c)
const ZWSP = String.fromCharCode(0x200b)
const BEL = String.fromCharCode(0x07)
const CR = String.fromCharCode(0x0d)
const LF = String.fromCharCode(0x0a)

export type ReadingCase = {
  name: string
  note: string
  /** The document as stored (before the reading sanitiser). */
  content: { type: 'doc'; content: Node[] }
  /** The sentences a reader sees, in order. */
  sentences: string[]
}

export const readingCases: ReadingCase[] = [
  {
    name: 'bidi controls in link text',
    note: 'Pasted right-to-left text: the sanitiser drops the embedding controls from link text, so every later offset moves by two.',
    content: {
      type: 'doc',
      content: [
        p(
          t(`Go ${RLE}here${PDF}`, [link]),
          t(' now. Second sentence. Third one.')
        ),
      ],
    },
    sentences: ['Go here now.', 'Second sentence.', 'Third one.'],
  },
  {
    name: 'an image inline in a paragraph',
    note: 'The sanitiser takes an inline image out of the paragraph; the text either side reads as one.',
    content: {
      type: 'doc',
      content: [
        p(
          t('First one.'),
          { type: 'image', attrs: { src: '/images/a.png' } },
          t(' Second one.')
        ),
      ],
    },
    sentences: ['First one.', 'Second one.'],
  },
  {
    name: 'an image inline between two sentences with no space',
    note: 'Without the image, "one.Second" has no space after the stop, so the reader sees one sentence (the rule is knowingly crude here); the server must too.',
    content: {
      type: 'doc',
      content: [
        p(
          t('First one.'),
          { type: 'image', attrs: { src: '/images/a.png' } },
          t('Second one.')
        ),
      ],
    },
    sentences: ['First one.Second one.'],
  },
  {
    name: 'an unknown block (a table)',
    note: 'A block the reading view does not show is dropped with its text.',
    content: {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [p(t('Cell text. More.'))] },
              ],
            },
          ],
        },
        p(t('Real line. Next line.')),
      ],
    },
    sentences: ['Real line.', 'Next line.'],
  },
  {
    name: 'text directly inside a blockquote',
    note: 'Loose text in a blockquote is not shown; only its paragraphs are.',
    content: {
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [t('Loose text. '), p(t('Quoted line.'))],
        },
        p(t('Body line. Last.')),
      ],
    },
    sentences: ['Quoted line.', 'Body line.', 'Last.'],
  },
  {
    name: 'bidi controls in plain text',
    note: 'Outside a link the controls stay, and both sides count them.',
    content: {
      type: 'doc',
      content: [p(t(`Plain ${RLO}rtl${PDF} here. Next one.`))],
    },
    sentences: [`Plain ${RLO}rtl${PDF} here.`, 'Next one.'],
  },
  {
    name: 'a zero-width space and a control character',
    note: 'The sanitiser drops C0 controls; a zero-width space stays.',
    content: {
      type: 'doc',
      content: [p(t(`Zero${ZWSP}width here. The bell${BEL} rings. Last.`))],
    },
    sentences: [`Zero${ZWSP}width here.`, 'The bell rings.', 'Last.'],
  },
  {
    name: 'a carriage return and line feed',
    note: 'CRLF becomes one line feed in the reading form.',
    content: {
      type: 'doc',
      content: [p(t(`Line one.${CR}${LF}Line two. End.`))],
    },
    sentences: ['Line one.', 'Line two.', 'End.'],
  },
]
