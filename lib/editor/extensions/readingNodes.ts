/**
 * The nodes and marks whose stock Tiptap versions carry attributes a reader
 * is never shown (a list's numbering style, a code block's language, a
 * link's target, class and title). These define only what the reading
 * allowlist keeps, so the editor cannot store anything else, even by paste.
 */
import {
  Mark,
  Node,
  mergeAttributes,
  textblockTypeInputRule,
  wrappingInputRule,
} from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import {
  READING_HEADING_LEVELS,
  safeLinkHref,
  safeYoutubeSrc,
} from '@/lib/tiptap/sanitizeReadingDoc'

const MAX_START = 10_000

/** A list start the reader keeps: a whole number from 1 to 10,000. */
export function listStart(value: unknown): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d{1,5}$/.test(value.trim())
        ? Number(value)
        : NaN
  return Number.isInteger(n) && n >= 1 && n <= MAX_START ? n : 1
}

type Level = (typeof READING_HEADING_LEVELS)[number]

// The command names below are the ones the stock heading, code block and
// link extensions declare (their types come with the starter kit), so the
// toolbar calls them the usual way; these versions take only what the
// reader keeps. `toggleLink` is not provided.
declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    orderedList: { toggleOrderedList: () => ReturnType }
  }
}

export const OrderedList = Node.create({
  name: 'orderedList',
  group: 'block list',
  content: 'listItem+',

  addAttributes() {
    return {
      start: {
        default: 1,
        parseHTML: (el) => listStart(el.getAttribute('start')),
        renderHTML: (attrs) =>
          attrs.start === 1 ? {} : { start: listStart(attrs.start) },
      },
    }
  },

  parseHTML() {
    return [{ tag: 'ol' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['ol', HTMLAttributes, 0]
  },

  addCommands() {
    return {
      toggleOrderedList:
        () =>
        ({ commands }) =>
          commands.toggleList(this.name, 'listItem'),
    }
  },

  addKeyboardShortcuts() {
    return { 'Mod-Shift-7': () => this.editor.commands.toggleOrderedList() }
  },

  addInputRules() {
    return [
      wrappingInputRule({
        find: /^(\d+)\.\s$/,
        type: this.type,
        getAttributes: (match) => ({ start: listStart(match[1]) }),
        joinPredicate: (match, node) =>
          node.childCount + node.attrs.start === Number(match[1]),
      }),
    ]
  },
})

/** Code as plain text: no language, no marks inside. */
export const CodeBlock = Node.create({
  name: 'codeBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,

  parseHTML() {
    return [{ tag: 'pre', preserveWhitespace: 'full' }]
  },

  renderHTML() {
    return ['pre', ['code', 0]]
  },

  addCommands() {
    return {
      toggleCodeBlock:
        () =>
        ({ commands }) =>
          commands.toggleNode(this.name, 'paragraph'),
    }
  },

  // Three backticks and a space start a code block; a language named after
  // them is dropped, as the reader drops it.
  addInputRules() {
    return [
      textblockTypeInputRule({ find: /^```([a-z]+)?[\s\n]$/, type: this.type }),
    ]
  },
})

/** A level the reader keeps; any other reads as the first, as the reader does. */
function headingLevel(level: number): Level {
  return READING_HEADING_LEVELS.includes(level as Level)
    ? (level as Level)
    : READING_HEADING_LEVELS[0]
}

/** Headings 2 to 4. A pasted level 1 reads as 2, levels 5 and 6 as 4. */
export const ReadingHeading = Node.create({
  name: 'heading',
  group: 'block',
  content: 'inline*',
  defining: true,

  addAttributes() {
    return { level: { default: READING_HEADING_LEVELS[0], rendered: false } }
  },

  parseHTML() {
    return ([1, 2, 3, 4, 5, 6] as const).map((n) => ({
      tag: `h${n}`,
      attrs: { level: n <= 2 ? 2 : n >= 4 ? 4 : 3 },
    }))
  },

  renderHTML({ node, HTMLAttributes }) {
    const level = READING_HEADING_LEVELS.includes(node.attrs.level)
      ? node.attrs.level
      : READING_HEADING_LEVELS[0]
    return [`h${level}`, HTMLAttributes, 0]
  },

  addCommands() {
    return {
      setHeading:
        (attrs: { level: number }) =>
        ({ commands }) =>
          commands.setNode(this.name, { level: headingLevel(attrs.level) }),
      toggleHeading:
        (attrs: { level: number }) =>
        ({ commands }) =>
          commands.toggleNode(this.name, 'paragraph', {
            level: headingLevel(attrs.level),
          }),
    }
  },

  addKeyboardShortcuts() {
    return Object.fromEntries(
      READING_HEADING_LEVELS.map((level) => [
        `Mod-Alt-${level}`,
        () => this.editor.commands.toggleHeading({ level }),
      ])
    )
  },

  addInputRules() {
    return READING_HEADING_LEVELS.map((level) =>
      textblockTypeInputRule({
        find: new RegExp(`^(#{${level}})\\s$`),
        type: this.type,
        getAttributes: { level },
      })
    )
  },
})

/**
 * A link a reader can follow, stored with the address the reader uses
 * (normalised); nothing else. Links come from Add a link, from pasted
 * links, and from a pasted web address on its own: over selected words it
 * links them, elsewhere it is the link's text. No link is made while
 * typing.
 */
export const Link = Mark.create({
  name: 'link',
  inclusive: false,
  priority: 1000,
  keepOnSplit: false,

  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (el) => safeLinkHref(el.getAttribute('href')),
      },
    }
  },

  parseHTML() {
    return [
      {
        tag: 'a[href]',
        getAttrs: (el) =>
          safeLinkHref((el as HTMLElement).getAttribute('href')) ? null : false,
      },
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'a',
      mergeAttributes(
        { rel: 'noopener noreferrer nofollow ugc' },
        { href: safeLinkHref(HTMLAttributes.href) ?? '' }
      ),
      0,
    ]
  },

  addProseMirrorPlugins() {
    const type = this.type
    return [
      new Plugin({
        key: new PluginKey('pasteAddress'),
        props: {
          handlePaste: (view, event) => {
            const href = pastedAddress(event.clipboardData)
            if (!href) return false
            const { state } = view
            const { from, to, empty } = state.selection
            const mark = type.create({ href })
            const tr = empty
              ? state.tr
                  .insertText(href, from)
                  .addMark(from, from + href.length, mark)
              : state.tr.addMark(from, to, mark)
            view.dispatch(tr.scrollIntoView())
            return true
          },
        },
      }),
    ]
  },

  addCommands() {
    return {
      setLink:
        ({ href }: { href: string }) =>
        ({ chain }) => {
          const safe = safeLinkHref(href)
          if (!safe) return false
          return chain()
            .extendMarkRange(this.name)
            .setMark(this.name, { href: safe })
            .run()
        },
      unsetLink:
        () =>
        ({ chain }) =>
          chain()
            .extendMarkRange(this.name)
            .unsetMark(this.name, { extendEmptyMarkRange: true })
            .run(),
    }
  },
})

/**
 * A video kept from an earlier draft or pasted from an article: the
 * address rebuilt from its id, shown in the editor as a labelled block
 * (no player while writing).
 */
export const VideoEmbed = Node.create({
  name: 'youtube',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    // Set only by the checked parse rules (never the raw address).
    return { src: { default: null, parseHTML: () => null } }
  },

  parseHTML() {
    const read = (value: string | null) => {
      const src = safeYoutubeSrc(value)
      return src ? { src } : false
    }
    return [
      {
        tag: 'div[data-youtube-video] iframe[src]',
        getAttrs: (el) => read((el as HTMLElement).getAttribute('src')),
      },
      {
        tag: 'div[data-video][data-src]',
        getAttrs: (el) => read((el as HTMLElement).getAttribute('data-src')),
      },
    ]
  },

  renderHTML({ node }) {
    const src = safeYoutubeSrc(node.attrs.src) ?? ''
    return [
      'div',
      { class: 'qt-write__video', 'data-video': '', 'data-src': src },
      ['span', {}, 'Video'],
      ['span', { class: 'qt-write__video-src' }, src],
    ]
  },
})

/**
 * A paste that is one web address and nothing else (as text, or as the
 * same address in its HTML): the address a reader can follow, or null.
 */
export function pastedAddress(data: DataTransfer | null): string | null {
  const text = data?.getData('text/plain')?.trim() ?? ''
  if (!/^https?:\/\/\S+$/i.test(text)) return null
  const html = data?.getData('text/html') ?? ''
  // Rich content that is more than the address is pasted as it is.
  if (
    html &&
    new DOMParser()
      .parseFromString(html, 'text/html')
      .body.textContent?.trim() !== text
  )
    return null
  return safeLinkHref(text)
}
