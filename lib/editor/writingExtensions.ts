/**
 * The editor's schema is the reader's allowlist: the same nodes, marks and
 * attributes `sanitizeReadingDoc` keeps (`READING_NODES`, `READING_MARKS`),
 * so a writer can make nothing a reader would refuse, and can keep
 * everything a reader would show. `scripts/write/editor-schema.test.ts`
 * fails when the two differ; a new node or mark goes into the reader's
 * allowlist first, then here.
 *
 * Editor code only: loaded after the editor screen's first paint.
 */
import type { Extensions } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import {
  READING_HEADING_LEVELS,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { AccountDepth } from './extensions/AccountDepth'
import { EditorKeymap } from './extensions/EditorKeymap'
import { MissingPictures } from './extensions/MissingPictures'
import { PicturePlace } from './extensions/PicturePlace'
import { ResizableImage } from './extensions/ResizableImage'
import {
  CodeBlock,
  Link,
  OrderedList,
  ReadingHeading,
  VideoEmbed,
} from './extensions/readingNodes'
import { FocusMode, WritingGuards } from './extensions/writingGuards'

/** The heading levels the Text style menu offers; 4 is kept when loaded. */
export const MENU_HEADING_LEVELS = [
  2, 3,
] as const satisfies readonly (typeof READING_HEADING_LEVELS)[number][]

export type WritingOptions = {
  /** Where pictures may come from: this deployment's storage. */
  sources: ReadingSources
  /** Shown in an empty body. */
  placeholder?: string
  /** Mod-K: opens Add a link. */
  onLink?: () => void
  /** An edit was refused: it would nest text deeper than the account
   * stores. */
  onTooDeep?: () => void
  /** Upload pressed where a pasted picture was not added. */
  onUploadPicture?: (pos: number, id: string) => void
}

/** The nodes and marks only: the schema, with no behaviour beyond parsing. */
export function writingSchemaExtensions(sources: ReadingSources): Extensions {
  return [
    StarterKit.configure({
      // Defined in readingNodes with only the reader's attributes.
      heading: false,
      orderedList: false,
      codeBlock: false,
      link: false,
      // No paragraph is added after a picture at the end; the gap cursor
      // reaches the space after it.
      trailingNode: false,
    }),
    ReadingHeading,
    OrderedList,
    CodeBlock,
    Link,
    ResizableImage.configure({ sources }),
    VideoEmbed,
    WritingGuards,
  ]
}

/** Everything the editor runs with. */
export function writingExtensions(options: WritingOptions): Extensions {
  return [
    ...writingSchemaExtensions(options.sources),
    Placeholder.configure({
      placeholder: options.placeholder ?? 'Start writing',
      showOnlyWhenEditable: true,
    }),
    FocusMode,
    PicturePlace,
    MissingPictures.configure({
      sources: options.sources,
      onUpload: options.onUploadPicture ?? null,
    }),
    AccountDepth.configure({ onTooDeep: options.onTooDeep ?? null }),
    EditorKeymap.configure({ onLink: options.onLink ?? null }),
  ]
}
