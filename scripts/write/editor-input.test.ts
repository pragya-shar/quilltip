// @vitest-environment happy-dom
/**
 * What the writer can do by typing and by keys: every input rule and every
 * shortcut gives a document the reader shows exactly as it is. And the
 * editor never puts an address the reader refuses into the page, a paste
 * with words is pasted as words, and a picture keeps its place while the
 * writer types.
 */
import { Editor, type JSONContent } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'
import { sanitizeReadingDoc } from '@/lib/tiptap/sanitizeReadingDoc'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'
import { withoutDerivedAttrs, DraftSession } from '@/lib/drafts/session'
import { writingExtensions } from '@/lib/editor/writingExtensions'
import { editableDoc, storedDoc } from '@/lib/editor/storedDoc'
import { pictureFile } from '@/lib/editor/pictureFile'
import { markRefusedPictures } from '@/lib/editor/extensions/MissingPictures'
import {
  clearPicturePlace,
  markPicturePlace,
  picturePlace,
} from '@/lib/editor/extensions/PicturePlace'
import { documentWords } from '@/lib/drafts/documentText'
import { checkLimits } from '@/lib/drafts/limits'
import { readerShowsExactly } from '@/lib/drafts/publishChecks'
import { EMPTY_DOC, newLocalId } from '@/lib/drafts/record'
import { MemoryStorage, freshStore } from './helpers'

const sources = { storageOrigin: 'https://quiet-river-123.convex.cloud' }

if (!('rules' in CSSStyleSheet.prototype))
  Object.defineProperty(CSSStyleSheet.prototype, 'rules', {
    get(this: CSSStyleSheet) {
      return this.cssRules
    },
  })

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})

function editor(content?: JSONContent): Editor {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const made = new Editor({
    element,
    extensions: writingExtensions({ sources }),
    content,
  })
  editors.push(made)
  return made
}

/** What the reader would show, the renderer's own attributes aside. */
const readerVersion = (doc: JSONContent) =>
  withoutDerivedAttrs(sanitizeReadingDoc(doc, sources))

function expectReaderShowsExactly(e: Editor) {
  const doc = storedDoc(e.getJSON())
  expect(readerVersion(doc)).toEqual(doc)
  expect(renderReadingHtml(doc, sources).html).toBeTruthy()
  return doc
}

/** Types text one character at a time, as the keyboard does, so input
 * rules run. */
function type(e: Editor, text: string) {
  for (const ch of text) {
    const { from, to } = e.state.selection
    const handled = e.view.someProp('handleTextInput', (f) =>
      f(e.view, from, to, ch, () => e.state.tr.insertText(ch, from, to))
    )
    if (!handled) e.view.dispatch(e.state.tr.insertText(ch, from, to))
  }
}

const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform)

/** Presses a shortcut written as ProseMirror names it ("Mod-b"). */
function press(e: Editor, keys: string) {
  const parts = keys.split('-')
  const key = parts.pop()!
  const has = (name: string) => parts.includes(name)
  const event = new KeyboardEvent('keydown', {
    key,
    shiftKey: has('Shift'),
    altKey: has('Alt'),
    ctrlKey: has('Ctrl') || (has('Mod') && !mac),
    metaKey: has('Meta') || (has('Mod') && mac),
    bubbles: true,
    cancelable: true,
  })
  return e.view.someProp('handleKeyDown', (f) => f(e.view, event)) ?? false
}

const firstNode = (doc: JSONContent) => doc.content?.[0]

describe('input rules, typed', () => {
  const rules: [string, (doc: JSONContent) => void][] = [
    [
      '## Heading',
      (d) =>
        expect(firstNode(d)).toMatchObject({
          type: 'heading',
          attrs: { level: 2 },
        }),
    ],
    [
      '### Subheading',
      (d) =>
        expect(firstNode(d)).toMatchObject({
          type: 'heading',
          attrs: { level: 3 },
        }),
    ],
    ['#### Small', (d) => expect(firstNode(d)?.type).toBe('heading')],
    ['# One', (d) => expect(readerVersion(d)).toEqual(d)],
    ['###### Six', (d) => expect(readerVersion(d)).toEqual(d)],
    ['> quoted', (d) => expect(firstNode(d)?.type).toBe('blockquote')],
    ['- item', (d) => expect(firstNode(d)?.type).toBe('bulletList')],
    ['* item', (d) => expect(firstNode(d)?.type).toBe('bulletList')],
    ['+ item', (d) => expect(firstNode(d)?.type).toBe('bulletList')],
    ['1. first', (d) => expect(firstNode(d)?.type).toBe('orderedList')],
    [
      '7. seventh',
      (d) =>
        expect(firstNode(d)).toMatchObject({
          type: 'orderedList',
          attrs: { start: 7 },
        }),
    ],
    ['``` code', (d) => expect(firstNode(d)?.type).toBe('codeBlock')],
    ['```js code', (d) => expect(firstNode(d)?.type).toBe('codeBlock')],
    ['--- after', (d) => expect(readerVersion(d)).toEqual(d)],
    ['**bold** ', (d) => expect(JSON.stringify(d)).toContain('"bold"')],
    ['*italic* ', (d) => expect(JSON.stringify(d)).toContain('"italic"')],
    ['_italic_ ', (d) => expect(JSON.stringify(d)).toContain('"italic"')],
    ['__bold__ ', (d) => expect(JSON.stringify(d)).toContain('"bold"')],
    ['`code` ', (d) => expect(JSON.stringify(d)).toContain('"code"')],
    ['~~gone~~ ', (d) => expect(readerVersion(d)).toEqual(d)],
    ['==marked== ', (d) => expect(readerVersion(d)).toEqual(d)],
    ['"quotes" -- dash... (c) ', (d) => expect(readerVersion(d)).toEqual(d)],
  ]
  for (const [text, check] of rules)
    it(`"${text}" gives what the reader shows`, () => {
      const e = editor()
      e.commands.focus('end')
      type(e, text)
      const doc = expectReaderShowsExactly(e)
      check(doc)
    })

  it('rules typed inside lists and quotes nest only as the reader shows', () => {
    const e = editor()
    e.commands.focus('end')
    type(e, '> - 1. ## deep')
    expectReaderShowsExactly(e)
  })
})

describe('shortcuts', () => {
  const shortcuts = [
    'Mod-b',
    'Mod-i',
    'Mod-u',
    'Mod-e',
    'Mod-Shift-s',
    'Mod-Shift-x',
    'Mod-Shift-h',
    'Mod-Shift-7',
    'Mod-Shift-8',
    'Mod-Shift-9',
    'Mod-Shift-b',
    'Mod-Alt-0',
    'Mod-Alt-1',
    'Mod-Alt-2',
    'Mod-Alt-3',
    'Mod-Alt-4',
    'Mod-Alt-5',
    'Mod-Alt-6',
    'Mod-Alt-c',
    'Mod-Shift-l',
    'Mod-Shift-e',
    'Mod-Shift-r',
    'Mod-Shift-j',
    'Shift-Enter',
    'Mod-Enter',
    'Enter',
    'Tab',
    'Shift-Tab',
    'Mod-z',
    'Mod-Shift-z',
    'Mod-y',
    'Mod-a',
    'Backspace',
    'Delete',
  ]
  for (const keys of shortcuts)
    it(`${keys} on selected words gives what the reader shows`, () => {
      const e = editor({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'One line.' }] },
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
                ],
              },
              {
                type: 'listItem',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
                ],
              },
            ],
          },
        ],
      })
      e.commands.setTextSelection({ from: 1, to: 5 })
      press(e, keys)
      expectReaderShowsExactly(e)
      // Inside the second list item too (Tab nests, Shift-Tab lifts).
      e.commands.setTextSelection(e.state.doc.content.size - 3)
      press(e, keys)
      expectReaderShowsExactly(e)
    })

  it('bold and italic by keys are the same commands the menu runs', () => {
    const byKeys = editor()
    byKeys.commands.setContent('<p>Words</p>')
    byKeys.commands.selectAll()
    press(byKeys, 'Mod-b')
    press(byKeys, 'Mod-i')
    const byMenu = editor()
    byMenu.commands.setContent('<p>Words</p>')
    byMenu.commands.selectAll()
    byMenu.chain().focus().toggleBold().run()
    byMenu.chain().focus().toggleItalic().run()
    expect(storedDoc(byKeys.getJSON())).toEqual(storedDoc(byMenu.getJSON()))
    expect(JSON.stringify(storedDoc(byKeys.getJSON()))).toContain('"bold"')
  })
})

describe('the page the editor draws', () => {
  it('never carries a picture or link address the reader refuses, even from a document opened as stored', () => {
    const e = editor()
    // Straight into the editor, as a draft past the reading limits opens.
    e.commands.setContent({
      type: 'doc',
      content: [
        { type: 'resizableImage', attrs: { src: 'javascript:alert(1)' } },
        {
          type: 'resizableImage',
          attrs: { src: 'https://elsewhere.example/x.png', alt: 'x' },
        },
        {
          type: 'resizableImage',
          attrs: { src: 'data:image/png;base64,AAAA' },
        },
        {
          type: 'resizableImage',
          attrs: { src: `${sources.storageOrigin}/api/storage/ok`, alt: 'ok' },
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'link',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        },
        { type: 'youtube', attrs: { src: 'javascript:alert(1)' } },
      ],
    })
    const dom = e.view.dom
    const srcs = [...dom.querySelectorAll('img')].map((img) =>
      img.getAttribute('src')
    )
    expect(srcs).toEqual([`${sources.storageOrigin}/api/storage/ok`])
    expect(dom.querySelectorAll('[data-refused]')).toHaveLength(3)
    expect(
      [...dom.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    ).toEqual([''])
    expect(dom.innerHTML).not.toContain('javascript:')
    expect(dom.innerHTML).not.toContain('data:image')
  })
})

describe('a paste or a drop with a picture', () => {
  const png = new File([new Uint8Array([1, 2, 3])], 'p.png', {
    type: 'image/png',
  })
  const text = new File(['x'], 'x.txt', { type: 'text/plain' })
  const data = (types: string[], files: File[]) => ({
    types,
    files: files as unknown as FileList,
  })

  it('a paste with words is words: the picture of them is not added', () => {
    expect(pictureFile(data(['text/html', 'Files'], [png]), 'paste')).toBeNull()
    expect(
      pictureFile(data(['text/plain', 'Files'], [png]), 'paste')
    ).toBeNull()
  })

  it('a paste of a picture alone is a picture', () => {
    expect(pictureFile(data(['Files'], [png]), 'paste')).toBe(png)
  })

  it('a drop of a file that is not a picture is not a picture', () => {
    expect(pictureFile(data(['Files'], [text]), 'drop')).toBeNull()
    expect(pictureFile(data(['Files'], [text, png]), 'drop')).toBe(png)
    expect(pictureFile(null, 'drop')).toBeNull()
  })
})

describe('a picture being added', () => {
  it('keeps its place while the writer types before it, and stores nothing of it', () => {
    const e = editor()
    e.commands.setContent('<p>One two.</p>')
    // The caret after "One".
    e.view.dispatch(markPicturePlace(e.state, 'p1', 4))
    const before = storedDoc(e.getJSON())
    e.commands.insertContentAt(1, 'Zero ')
    expect(picturePlace(e.state, 'p1')).toBe(9)
    expect(storedDoc(e.getJSON())).toEqual({
      ...before,
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Zero One two.' }],
        },
      ],
    })
    expect(JSON.stringify(e.getJSON())).not.toContain('picture')
    e.view.dispatch(clearPicturePlace(e.state, 'p1'))
    expect(picturePlace(e.state, 'p1')).toBeNull()
  })

  it('loses its place when the text around it is deleted', () => {
    const e = editor()
    e.commands.setContent('<p>One two.</p>')
    e.view.dispatch(markPicturePlace(e.state, 'p1', 4))
    e.commands.deleteRange({ from: 2, to: 8 })
    expect(picturePlace(e.state, 'p1')).toBeNull()
  })
})

describe('opening a draft the editor would cut short', () => {
  it('a draft past the reading limits whose parse loses words is held, sends nothing and keeps the original', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    // Past the limits (the reader cannot measure it), with a node the
    // editor does not have.
    const many = Array.from({ length: 20_001 }, (_, i) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: `p${i}` }],
    }))
    const stored: JSONContent = {
      type: 'doc',
      content: [
        ...many,
        { type: 'footnote', content: [{ type: 'text', text: 'A note.' }] },
      ],
    }
    const localId = newLocalId()
    await store.write(
      {
        localId,
        serverId: null,
        ownerId: null,
        title: 'Long',
        doc: stored,
        rev: 3,
        baseUpdatedAt: null,
        baseFingerprint: null,
        shareLine: null,
        savedAt: 1,
        syncedRev: null,
      },
      null
    )
    const session = await DraftSession.open(
      { store, storage, userId: null, account: null },
      { kind: 'local', localId }
    )
    expect(session.held).toBe(false)
    const e = editor(session.editorDoc)
    session.editorParsed(storedDoc(e.getJSON()))
    expect(session.held).toBe(true)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'held',
    })
    session.change({ doc: { type: 'doc', content: [] } })
    await session.close()
    const kept = await store.get(localId)
    expect(kept?.doc).toEqual(stored)
    expect(documentWords(kept!.doc)).toContain('A note.')
  })
})

describe('links the reader would refuse', () => {
  it('are refused when set, so the stored link is always one the reader keeps', () => {
    const e = editor()
    e.commands.setContent('<p>word</p>')
    for (const href of [
      // Longer than the reader keeps once its letters are written out.
      `https://example.com/${'é'.repeat(400)}`,
      // Same-site addresses that read as another host.
      '/..//evil.example/x',
      '/.//evil.example/x',
      '//evil.example/x',
      'javascript:alert(1)',
    ]) {
      e.commands.selectAll()
      expect(e.chain().focus().setLink({ href }).run(), href).toBe(false)
      expect(JSON.stringify(storedDoc(e.getJSON())), href).not.toContain('link')
    }
    e.commands.selectAll()
    expect(
      e
        .chain()
        .focus()
        .setLink({ href: `https://example.com/${'é'.repeat(10)}` })
        .run()
    ).toBe(true)
    expectReaderShowsExactly(e)
  })
})

describe('nesting the account stores', () => {
  const list = (inner: JSONContent): JSONContent => ({
    type: 'bulletList',
    content: [{ type: 'listItem', content: [inner] }],
  })
  const para = (text: string): JSONContent => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })
  function guarded(content: JSONContent) {
    const element = document.createElement('div')
    document.body.appendChild(element)
    const said: string[] = []
    const e = new Editor({
      element,
      extensions: writingExtensions({
        sources,
        onTooDeep: () => said.push('too deep'),
      }),
      content,
    })
    editors.push(e)
    return { e, said }
  }
  const textEnd = (e: Editor, word: string) => {
    let at = -1
    e.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === word) at = pos + word.length
    })
    return at
  }

  it('a link in a list nested twice is refused, and the writer is told; plain text there is kept', () => {
    const { e, said } = guarded({
      type: 'doc',
      content: [list(list(para('deep')))],
    })
    const before = storedDoc(e.getJSON())
    const end = textEnd(e, 'deep')
    e.commands.setTextSelection({ from: end - 4, to: end })
    e.chain().setLink({ href: 'https://example.com' }).run()
    expect(storedDoc(e.getJSON())).toEqual(before)
    expect(said).toEqual(['too deep'])
    // Bold there is within the limit (15).
    e.commands.setTextSelection({ from: end - 4, to: end })
    e.chain().toggleBold().run()
    expect(JSON.stringify(storedDoc(e.getJSON()))).toContain('"bold"')
    expect(checkLimits('T', storedDoc(e.getJSON()), sources).over).toBeNull()
  })

  it('indenting a list a third level is refused; two levels are fine', () => {
    const { e, said } = guarded({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                para('one'),
                {
                  type: 'bulletList',
                  content: [
                    { type: 'listItem', content: [para('two')] },
                    { type: 'listItem', content: [para('three')] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    e.commands.setTextSelection(textEnd(e, 'three'))
    const before = storedDoc(e.getJSON())
    e.chain().sinkListItem('listItem').run()
    expect(storedDoc(e.getJSON())).toEqual(before)
    expect(said).toEqual(['too deep'])
    expect(checkLimits('T', before, sources).over).toBeNull()
  })

  it('a document loaded or replaced as a whole is never refused', () => {
    const deep = { type: 'doc', content: [list(list(list(para('deep'))))] }
    const { e, said } = guarded(deep)
    expect(documentWords(storedDoc(e.getJSON()))).toBe('deep')
    e.commands.setContent(
      { type: 'doc', content: [list(list(list(para('again'))))] },
      { emitUpdate: false }
    )
    expect(documentWords(storedDoc(e.getJSON()))).toBe('again')
    expect(said).toEqual([])
  })

  it('a deep paste is lifted to what the account stores, its words kept', () => {
    const { e } = guarded({ type: 'doc', content: [para('')] })
    const nested =
      '<ul><li><ul><li><ul><li><ul><li><p><a href="https://example.com">linked</a> words</p></li></ul></li></ul></li></ul></li></ul>'
    ;(e.view as unknown as { pasteHTML: (h: string) => boolean }).pasteHTML(
      nested
    )
    const stored = storedDoc(e.getJSON())
    expect(documentWords(stored)).toContain('linked words')
    expect(checkLimits('T', stored, sources).over).toBeNull()
  })
})

describe('a new draft', () => {
  it('opens with one empty paragraph, where the caret and "Start writing" go', () => {
    const e = editor(editableDoc(EMPTY_DOC))
    const first = e.view.dom.querySelector('p')
    expect(first).not.toBeNull()
    expect(first!.classList.contains('is-editor-empty')).toBe(true)
    expect(first!.getAttribute('data-placeholder')).toBe('Start writing')
    // Nothing a reader would see: the opening check finds no difference.
    expect(documentWords(storedDoc(e.getJSON()))).toBe('')
  })

  it('leaves a document with blocks as it is', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }],
    }
    expect(editableDoc(doc)).toBe(doc)
  })
})

describe('a pasted web address', () => {
  const paste = (e: Editor, data: Record<string, string>) => {
    const event = {
      clipboardData: { getData: (type: string) => data[type] ?? '' },
      preventDefault: () => {},
    } as unknown as ClipboardEvent
    return e.view.someProp('handlePaste', (f) =>
      f(e.view, event, e.state.doc.slice(0, 0))
    )
  }
  const links = (e: Editor) =>
    storedDoc(e.getJSON()).content![0]!.content!.map((n) => [
      n.text,
      n.marks?.[0]?.attrs?.href ?? null,
    ])

  it('on its own: a link whose text is the address, and the next words are not linked', () => {
    const e = editor({ type: 'doc', content: [{ type: 'paragraph' }] })
    e.commands.setTextSelection(1)
    expect(paste(e, { 'text/plain': 'https://example.org/archive' })).toBe(true)
    type(e, ' then')
    expect(links(e)).toEqual([
      ['https://example.org/archive', 'https://example.org/archive'],
      [' then', null],
    ])
    expectReaderShowsExactly(e)
  })

  it('over selected words: links them', () => {
    const e = editor({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'the archive' }] },
      ],
    })
    e.commands.setTextSelection({ from: 5, to: 12 })
    paste(e, {
      'text/plain': 'https://example.org/a?x=1&y=2',
      'text/html':
        '<a href="https://example.org/a?x=1&amp;y=2">https://example.org/a?x=1&amp;y=2</a>',
    })
    expect(links(e)).toEqual([
      ['the ', null],
      ['archive', 'https://example.org/a?x=1&y=2'],
    ])
  })

  it('anything more than one web address is pasted as it is', () => {
    const e = editor({ type: 'doc', content: [{ type: 'paragraph' }] })
    expect(paste(e, { 'text/plain': 'see https://example.org' })).toBeFalsy()
    expect(paste(e, { 'text/plain': 'javascript:alert(1)' })).toBeFalsy()
    expect(
      paste(e, {
        'text/plain': 'https://example.org',
        'text/html': '<p>A title</p><p>https://example.org</p>',
      })
    ).toBeFalsy()
  })
})

describe('a pasted picture from another site', () => {
  const lines = (e: Editor) =>
    Array.from(e.view.dom.querySelectorAll('[data-missing-picture]'))

  it('is never dropped without a word: one line where it was, nothing of it stored', () => {
    const e = editor({ type: 'doc', content: [{ type: 'paragraph' }] })
    e.view.pasteHTML(
      '<p>Before the picture.</p><img src="https://example.com/cat.jpg" alt="A cat"><p>After it.</p>'
    )
    const doc = storedDoc(e.getJSON())
    expect(documentWords(doc)).toBe('Before the picture. After it.')
    expect(JSON.stringify(doc)).not.toMatch(/example\.com|/)
    expectReaderShowsExactly(e)
    const shown = lines(e)
    expect(shown).toHaveLength(1)
    expect(shown[0]!.textContent).toContain(
      'This image was not added. Upload it from your device.'
    )
    // In its place: after the first paragraph, before the second.
    const before = e.view.dom.querySelectorAll('p')[0]!
    expect(before.nextElementSibling).toBe(shown[0])
  })

  it('a picture inside a line of text: the words stay joined, the line stands in it', () => {
    const e = editor({ type: 'doc', content: [{ type: 'paragraph' }] })
    e.view.pasteHTML('<p>Look <img src="data:image/png;base64,AAAA"> here.</p>')
    expect(documentWords(storedDoc(e.getJSON()))).toBe('Look here.')
    expect(lines(e)).toHaveLength(1)
  })

  it('a picture from this deployment is kept as a picture, with no line', () => {
    const e = editor({ type: 'doc', content: [{ type: 'paragraph' }] })
    e.view.pasteHTML(
      `<p>Mine:</p><img src="${sources.storageOrigin}/api/storage/abc">`
    )
    expect(JSON.stringify(storedDoc(e.getJSON()))).toContain('resizableImage')
    expect(lines(e)).toHaveLength(0)
  })

  it('the HTML change alone: only refused pictures are replaced', () => {
    expect(markRefusedPictures('<p>No pictures.</p>', sources)).toBe(
      '<p>No pictures.</p>'
    )
    const out = markRefusedPictures(
      '<figure><img src="https://example.com/a.png"><figcaption>A</figcaption></figure>',
      sources
    )
    expect(out).toBe('<p></p>')
  })
})

describe('what Publish checks is the stored form', () => {
  it('a numbered list and a resized upload pass the reader-shows-exactly check once stored', () => {
    const made = editor()
    made.commands.setContent('<p>One</p>')
    made.commands.selectAll()
    made.commands.toggleOrderedList()
    made.commands.insertContentAt(made.state.doc.content.size, {
      type: 'resizableImage',
      attrs: {
        src: `${sources.storageOrigin}/api/storage/abc`,
        alt: 'The ferry',
        width: 320,
        height: 200,
      },
    })
    const raw = made.getJSON()
    // The editor's own JSON holds defaults and nulls (start: 1,
    // title: null); the session is handed the stored form, without them.
    expect(readerShowsExactly(raw, sources)).toBe(false)
    const stored = storedDoc(raw)
    expect(stored.content?.[0]).toEqual({
      type: 'orderedList',
      content: [
        {
          type: 'listItem',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'One' }] },
          ],
        },
      ],
    })
    expect(readerShowsExactly(stored, sources)).toBe(true)
    // Content the reader would drop is still refused once stored.
    const lost = storedDoc({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Kept.' }] },
        { type: 'iframe', attrs: { src: 'https://elsewhere.example/' } },
      ],
    })
    expect(readerShowsExactly(lost, sources)).toBe(false)
  })
})
