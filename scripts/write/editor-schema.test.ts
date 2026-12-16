import { getSchema, type JSONContent } from '@tiptap/core'
import type { NodeType } from '@tiptap/pm/model'
import { describe, expect, it } from 'vitest'
import {
  READING_HEADING_LEVELS,
  READING_MARKS,
  READING_NODES,
  sanitizeReadingDoc,
  type ReadingNodeName,
} from '@/lib/tiptap/sanitizeReadingDoc'
import { withoutDerivedAttrs } from '@/lib/drafts/session'
import {
  MENU_HEADING_LEVELS,
  writingExtensions,
  writingSchemaExtensions,
} from '@/lib/editor/writingExtensions'

// The editor's schema is the reader's allowlist. Every node and mark the
// editor has survives the reader unchanged, and every node and mark the
// reader keeps is in the editor, with the same attributes, children and
// marks. A change to the allowlist fails here until both sides agree.

const sources = { storageOrigin: 'https://quiet-river-123.convex.cloud' }
const schema = getSchema(writingSchemaExtensions(sources))
const full = getSchema(writingExtensions({ sources }))

/** Every node type a content expression allows, from its automaton. */
function childTypes(type: NodeType): string[] {
  const seen = new Set<string>()
  const visited = new Set<unknown>()
  const walk = (match: typeof type.contentMatch) => {
    if (visited.has(match)) return
    visited.add(match)
    for (let i = 0; i < match.edgeCount; i++) {
      const edge = match.edge(i)
      seen.add(edge.type.name)
      walk(edge.next)
    }
  }
  walk(type.contentMatch)
  return [...seen].sort()
}

const attrNames = (spec: { attrs?: object | null }) =>
  Object.keys(spec.attrs ?? {}).sort()

describe('the editor schema equals the reading allowlist', () => {
  it('adds no node or mark beyond the schema extensions when fully configured', () => {
    expect(Object.keys(full.nodes).sort()).toEqual(
      Object.keys(schema.nodes).sort()
    )
    expect(Object.keys(full.marks).sort()).toEqual(
      Object.keys(schema.marks).sort()
    )
  })

  it('has exactly the reader’s nodes and marks', () => {
    expect(Object.keys(schema.nodes).sort()).toEqual(
      Object.keys(READING_NODES).sort()
    )
    expect(Object.keys(schema.marks).sort()).toEqual(
      Object.keys(READING_MARKS).sort()
    )
  })

  it('gives each node exactly the reader’s attributes', () => {
    for (const [name, rule] of Object.entries(READING_NODES))
      expect(attrNames(schema.nodes[name]!.spec), name).toEqual(
        [...rule.attrs].sort()
      )
    for (const [name, rule] of Object.entries(READING_MARKS))
      expect(attrNames(schema.marks[name]!.spec), name).toEqual(
        [...rule.attrs].sort()
      )
  })

  it('allows each node exactly the reader’s children', () => {
    for (const [name, rule] of Object.entries(READING_NODES)) {
      if (name === 'text') continue
      expect(childTypes(schema.nodes[name]!), name).toEqual(
        [...rule.children].sort()
      )
    }
  })

  it('allows marks exactly where the reader keeps them', () => {
    const marks = Object.values(schema.marks)
    for (const [name, rule] of Object.entries(READING_NODES)) {
      const type = schema.nodes[name]!
      if (!type.inlineContent) continue
      for (const mark of marks)
        expect(type.allowsMarkType(mark), `${name} > ${mark.name}`).toBe(
          rule.marks
        )
    }
  })

  it('makes code exclude every other mark, as the reader does', () => {
    for (const [name, rule] of Object.entries(READING_MARKS)) {
      const type = schema.marks[name]!
      const others = Object.values(schema.marks).filter((m) => m !== type)
      const excludesAll = others.every((other) => type.excludes(other))
      expect(excludesAll, name).toBe(rule.excludesOthers)
    }
  })

  it('offers headings 2 and 3, and keeps 4', () => {
    expect(MENU_HEADING_LEVELS).toEqual([2, 3])
    expect(READING_HEADING_LEVELS).toEqual([2, 3, 4])
    for (const level of READING_HEADING_LEVELS) {
      const doc = schema.nodeFromJSON({
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level },
            content: [{ type: 'text', text: 'H' }],
          },
        ],
      })
      expect(doc.firstChild!.attrs.level).toBe(level)
    }
  })
})

/** A document holding one node of the given type, with attributes filled. */
function sample(name: ReadingNodeName): JSONContent | null {
  const text = (t: string): JSONContent => ({ type: 'text', text: t })
  const para: JSONContent = { type: 'paragraph', content: [text('Words.')] }
  const item: JSONContent = { type: 'listItem', content: [para] }
  const one = (node: JSONContent): JSONContent => ({
    type: 'doc',
    content: [node],
  })
  switch (name) {
    case 'doc':
    case 'paragraph':
    case 'text':
      return one(para)
    case 'heading':
      return one({ type: 'heading', attrs: { level: 3 }, content: [text('H')] })
    case 'blockquote':
      return one({ type: 'blockquote', content: [para] })
    case 'bulletList':
    case 'listItem':
      return one({ type: 'bulletList', content: [item] })
    case 'orderedList':
      return one({ type: 'orderedList', attrs: { start: 3 }, content: [item] })
    case 'codeBlock':
      return one({ type: 'codeBlock', content: [text('let a = 1')] })
    case 'hardBreak':
      return one({
        type: 'paragraph',
        content: [text('a'), { type: 'hardBreak' }, text('b')],
      })
    case 'horizontalRule':
      return one({ type: 'horizontalRule' })
    case 'resizableImage':
      return one({
        type: 'resizableImage',
        attrs: {
          src: `${sources.storageOrigin}/api/storage/abc`,
          alt: 'A shelf',
          title: 'The shelf',
          width: 800,
          height: 600,
        },
      })
    case 'youtube':
      return one({
        type: 'youtube',
        attrs: { src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ' },
      })
  }
}

describe('documents with every node and mark', () => {
  it('survive the reader unchanged, node by node', () => {
    for (const name of Object.keys(schema.nodes) as ReadingNodeName[]) {
      const doc = sample(name)
      expect(doc, name).not.toBeNull()
      // The editor accepts it as is.
      expect(schema.nodeFromJSON(doc!).toJSON(), name).toBeTruthy()
      expect(
        withoutDerivedAttrs(sanitizeReadingDoc(doc!, sources)),
        name
      ).toEqual(doc)
    }
  })

  it('survive the reader unchanged, mark by mark', () => {
    for (const name of Object.keys(schema.marks)) {
      const mark =
        name === 'link'
          ? { type: 'link', attrs: { href: 'https://example.com/' } }
          : { type: name }
      const doc: JSONContent = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'marked', marks: [mark] }],
          },
        ],
      }
      expect(
        withoutDerivedAttrs(sanitizeReadingDoc(doc, sources)),
        name
      ).toEqual(doc)
    }
  })
})
