import { Node } from '@tiptap/core'
import {
  READING_ATTR_CHECKS,
  safeImageSrc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'

/**
 * The article picture: a block with exactly the five attributes a reader
 * is shown (address, description, caption, width, height). The address
 * must be on this deployment's storage or a site image path, as the reader
 * requires; anything else, including a `data:` address, is never parsed
 * into the document. The node is named for the stored documents that
 * already use it.
 */
export type ImageAttrs = {
  src: string
  alt?: string | null
  title?: string | null
  width?: number | null
  height?: number | null
}

type Options = { sources: ReadingSources }

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    resizableImage: {
      /** Inserts a picture whose address the reader accepts; refuses others. */
      setResizableImage: (attrs: ImageAttrs) => ReturnType
    }
  }
}

const checks = READING_ATTR_CHECKS.resizableImage!

/** The attributes as the reader keeps them, or null when the address is refused. */
export function checkedImageAttrs(
  attrs: Partial<ImageAttrs>,
  sources: ReadingSources
): ImageAttrs | null {
  const walk = { sources } as Parameters<NonNullable<typeof checks.src>>[1]
  const src = safeImageSrc(attrs.src, sources)
  if (!src) return null
  const pick = (name: 'alt' | 'title' | 'width' | 'height') =>
    (checks[name]?.(attrs[name], walk) ?? null) as never
  return {
    src,
    alt: pick('alt'),
    title: pick('title'),
    width: pick('width'),
    height: pick('height'),
  }
}

export const ResizableImage = Node.create<Options>({
  name: 'resizableImage',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addOptions() {
    return { sources: { storageOrigin: null } }
  },

  addAttributes() {
    // Values come only from the checked parse rules below: an attribute's
    // own parse would copy the raw address over the checked one.
    const fromRule = { default: null, parseHTML: () => null }
    return {
      src: fromRule,
      alt: fromRule,
      title: fromRule,
      width: fromRule,
      height: fromRule,
    }
  },

  parseHTML() {
    const sources = this.options.sources
    const read = (img: HTMLImageElement, caption: string | null) =>
      checkedImageAttrs(
        {
          src: img.getAttribute('src') ?? undefined,
          alt: img.getAttribute('alt'),
          title: caption ?? img.getAttribute('title'),
          width: img.getAttribute('width') as never,
          height: img.getAttribute('height') as never,
        },
        sources
      ) ?? false
    return [
      {
        tag: 'figure',
        getAttrs: (el) => {
          const img = (el as HTMLElement).querySelector('img')
          if (!img) return false
          const caption =
            (el as HTMLElement).querySelector('figcaption')?.textContent ?? null
          return read(img, caption)
        },
      },
      { tag: 'img[src]', getAttrs: (el) => read(el as HTMLImageElement, null) },
    ]
  },

  renderHTML({ node }) {
    // Checked again here: a document opened as stored (past the reading
    // limits, held) reaches the page without the parse rules above.
    const checked = checkedImageAttrs(
      node.attrs as Partial<ImageAttrs>,
      this.options.sources
    )
    if (!checked)
      return [
        'figure',
        { class: 'qt-write__figure', 'data-refused': '' },
        ['span', { class: 'qt-write__figure-refused' }, 'Picture not shown'],
      ]
    const { src, alt, title, width, height } = checked
    const img: [string, Record<string, unknown>] = [
      'img',
      {
        src,
        ...(alt ? { alt } : { alt: '' }),
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        draggable: 'false',
      },
    ]
    return title
      ? [
          'figure',
          { class: 'qt-write__figure' },
          img,
          ['figcaption', {}, title],
        ]
      : ['figure', { class: 'qt-write__figure' }, img]
  },

  addCommands() {
    return {
      setResizableImage:
        (attrs) =>
        ({ commands }) => {
          const checked = checkedImageAttrs(attrs, this.options.sources)
          if (!checked) return false
          return commands.insertContent({ type: this.name, attrs: checked })
        },
    }
  },
})
