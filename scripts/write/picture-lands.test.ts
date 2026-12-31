// @vitest-environment happy-dom
/**
 * A picture that lands never takes the writer's next letter: the letter goes
 * to a line of its own, and the picture stays. So too where a draft that ends
 * with a picture opens again. A selection the writer made stays as it is.
 */
import { Editor, type JSONContent } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'
import { wordCount } from '@/lib/drafts/documentText'
import { caretNear, caretOf, placeCaret } from '@/lib/editor/caretPlace'
import {
  clearPicturePlace,
  landPicture,
  markPicturePlace,
} from '@/lib/editor/extensions/PicturePlace'
import { storedDoc } from '@/lib/editor/storedDoc'
import { writingExtensions } from '@/lib/editor/writingExtensions'

const OWN = 'https://quiet-river-123.convex.cloud'
const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})

const picture = (name: string): JSONContent => ({
  type: 'resizableImage',
  attrs: { src: `${OWN}/api/storage/${name}`, width: 900, height: 600 },
})
/** One block: words, an empty line, or a picture by its name in brackets. */
const block = (text: string): JSONContent =>
  /^\[.*\]$/.test(text)
    ? picture(text.slice(1, -1))
    : text
      ? { type: 'paragraph', content: [{ type: 'text', text }] }
      : { type: 'paragraph' }

function open(...content: (string | JSONContent)[]): Editor {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const made = new Editor({
    element,
    extensions: writingExtensions({ sources: { storageOrigin: OWN } }),
    content: {
      type: 'doc',
      content: content.map((c) => (typeof c === 'string' ? block(c) : c)),
    },
  })
  editors.push(made)
  return made
}

const say = (node: JSONContent): string =>
  node.type === 'resizableImage'
    ? `[${String(node.attrs?.src).split('/').pop()}]`
    : node.type === 'text'
      ? (node.text ?? '')
      : (node.content ?? []).map(say).join('|')
/** The draft as it is stored, a block to a place. */
const stored = (e: Editor) => (storedDoc(e.getJSON()).content ?? []).map(say)

/** The caret into block `n`, `at` letters in (its end by default). */
function caretIn(e: Editor, n: number, at?: number) {
  let start = 0
  for (let i = 0; i < n; i++) start += e.state.doc.child(i).nodeSize
  const child = e.state.doc.child(n)
  e.commands.setTextSelection(start + 1 + (at ?? child.content.size))
}
const choose = (e: Editor, id = 'a') =>
  e.view.dispatch(markPicturePlace(e.state, id, e.state.selection.from))
const land = (e: Editor, name: string, id = 'a') => {
  expect(landPicture(e, id, picture(name).attrs!)).toBe(true)
  e.view.dispatch(clearPicturePlace(e.state, id))
}
/** One letter, as a key gives it to the editor. */
function letter(e: Editor, ch = 'x') {
  const event = new KeyboardEvent('keypress', {
    key: ch,
    bubbles: true,
    cancelable: true,
  })
  for (const name of ['charCode', 'keyCode'])
    Object.defineProperty(event, name, { value: ch.charCodeAt(0) })
  e.view.dom.dispatchEvent(event)
  // Among words the browser writes the letter itself.
  if (!event.defaultPrevented) e.view.dispatch(e.state.tr.insertText(ch))
}

describe('a picture lands on the empty line the caret is on', () => {
  const places: [string, string[], number, string[], string[]][] = [
    ['the last line', ['One.', ''], 1, ['One.', '[p]'], ['One.', '[p]', 'x']],
    ['an empty draft', [''], 0, ['[p]'], ['[p]', 'x']],
    [
      'another picture is next, and no words',
      ['One.', '', '[old]'],
      1,
      ['One.', '[p]', '[old]'],
      ['One.', '[p]', 'x', '[old]'],
    ],
    [
      'another picture is next, and words after it',
      ['One.', '', '[old]', 'Four.'],
      1,
      ['One.', '[p]', '[old]', 'Four.'],
      ['One.', '[p]', 'x', '[old]', 'Four.'],
    ],
    [
      'words are next',
      ['One.', '', 'Three.'],
      1,
      ['One.', '[p]', 'Three.'],
      ['One.', '[p]', 'xThree.'],
    ],
  ]
  it.each(places)(
    '%s: the draft has no line more, and the next letter leaves the pictures',
    (_name, texts, n, landed, typed) => {
      const e = open(...texts)
      caretIn(e, n)
      choose(e)
      land(e, 'p')
      expect(stored(e)).toEqual(landed)
      letter(e)
      expect(stored(e)).toEqual(typed)
    }
  )

  it.each([[['One.', '']], [['']]])(
    'two in a row stand in the order they were chosen: %j',
    (texts) => {
      const e = open(...texts)
      caretIn(e, texts.length - 1)
      choose(e)
      land(e, 'first')
      choose(e, 'b')
      land(e, 'second', 'b')
      const before = texts.filter(Boolean)
      expect(stored(e)).toEqual([...before, '[first]', '[second]'])
      letter(e)
      expect(stored(e)).toEqual([...before, '[first]', '[second]', 'x'])
    }
  )

  it.each(['insertText', 'insertReplacementText', 'insertFromDictation'])(
    'a word that comes whole (%s) begins the line below',
    (inputType) => {
      const e = open('One.', '')
      caretIn(e, 1)
      choose(e)
      land(e, 'p')
      const give = () => {
        const event = new InputEvent('beforeinput', {
          inputType,
          bubbles: true,
          cancelable: true,
        })
        // A replacement brings its words as a paste does.
        const whole = inputType === 'insertReplacementText'
        Object.defineProperty(event, 'data', { value: whole ? null : 'Two' })
        Object.defineProperty(event, 'dataTransfer', {
          value: whole ? { getData: () => 'Two' } : null,
        })
        e.view.dom.dispatchEvent(event)
        return event.defaultPrevented
      }
      expect(give()).toBe(true)
      expect(stored(e)).toEqual(['One.', '[p]', 'Two'])
      // Among words the browser writes it itself.
      expect(give()).toBe(false)
      expect(stored(e)).toEqual(['One.', '[p]', 'Two'])
    }
  )

  describe('the line the caret stands in under a picture is only drawn', () => {
    const line = (e: Editor) => [
      ...e.view.dom.querySelectorAll('.qt-write__gap-line'),
    ]
    const landed = () => {
      const e = open('One.', '')
      caretIn(e, 1)
      choose(e)
      expect(line(e)).toHaveLength(0)
      land(e, 'p')
      expect(line(e)).toHaveLength(1)
      return e
    }
    const press = (e: Editor, key: string) =>
      e.view.dom.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      )

    it('directly after the picture, not read aloud, and locked with the page', () => {
      const e = landed()
      const [only] = line(e)
      expect(only?.previousElementSibling?.querySelector('img')).toBeTruthy()
      expect(only?.nextElementSibling?.className).toContain('gapcursor')
      // The browser's own caret is between the two.
      expect(e.view.domAtPos(e.state.selection.head, -1)).toEqual({
        node: e.view.dom,
        offset: [...e.view.dom.childNodes].indexOf(only!),
      })
      expect(only?.getAttribute('aria-hidden')).toBe('true')
      // It has no word of its own on writing: it follows the editor.
      expect(only?.hasAttribute('contenteditable')).toBe(false)
      e.setEditable(false)
      expect(e.view.dom.getAttribute('contenteditable')).toBe('false')
      expect(line(e)[0]?.hasAttribute('contenteditable')).toBe(false)
    })

    it('not in the draft, the words counted, a copy, Undo or Redo', () => {
      const e = landed()
      expect(stored(e)).toEqual(['One.', '[p]'])
      expect(wordCount(storedDoc(e.getJSON()))).toBe(1)
      const { dom, text } = e.view.serializeForClipboard(
        e.state.doc.slice(0, e.state.doc.content.size)
      )
      expect(dom.querySelectorAll('img')).toHaveLength(1)
      expect(dom.innerHTML).not.toContain('gap-line')
      expect(dom.querySelectorAll('br')).toHaveLength(0)
      expect(text.trim()).toBe('One.')
      e.commands.undo()
      expect(line(e)).toHaveLength(0)
      expect(stored(e)).toEqual(stored(open('One.', '')))
      e.commands.redo()
      expect(stored(e)).toEqual(['One.', '[p]'])
    })

    it('gone with the first letter, when the caret leaves, and with the page', () => {
      const typed = landed()
      letter(typed)
      expect(line(typed)).toHaveLength(0)
      const moved = landed()
      caretIn(moved, 0)
      expect(line(moved)).toHaveLength(0)
      landed()
      const drawn = () => document.querySelectorAll('.qt-write__gap-line')
      expect(drawn()).toHaveLength(1)
      while (editors.length) editors.pop()!.destroy()
      expect(drawn()).toHaveLength(0)
    })

    it('Backspace selects the picture first, and only the next one takes it', () => {
      const e = landed()
      press(e, 'Backspace')
      expect(e.state.selection).toBeInstanceOf(NodeSelection)
      expect(line(e)).toHaveLength(0)
      expect(stored(e)).toEqual(['One.', '[p]'])
      press(e, 'Backspace')
      expect(JSON.stringify(stored(e))).not.toContain('[p]')
    })
  })

  it('in a quote: the letter leaves the picture', () => {
    const e = open('One.', {
      type: 'blockquote',
      content: [block('Two.'), block('')],
    })
    e.commands.setTextSelection(e.state.doc.content.size - 2)
    choose(e)
    land(e, 'p')
    letter(e)
    expect(JSON.stringify(stored(e))).toContain('[p]')
    expect(JSON.stringify(stored(e))).toContain('x')
  })

  it('Undo gives the empty line back, with the caret on it', () => {
    const e = open('One.', '')
    caretIn(e, 1)
    choose(e)
    land(e, 'p')
    e.commands.undo()
    expect(stored(e)).toEqual(stored(open('One.', '')))
    letter(e)
    expect(stored(e)).toEqual(['One.', 'x'])
  })
})

describe('a selection the writer made stays', () => {
  it('a picture they selected while the other one was on its way', () => {
    const e = open('[old]', 'Two.', '')
    caretIn(e, 2)
    choose(e)
    e.commands.setNodeSelection(0)
    land(e, 'p')
    const { selection } = e.state
    expect(selection).toBeInstanceOf(NodeSelection)
    expect(say((selection as NodeSelection).node.toJSON())).toBe('[old]')
    expect(stored(e)).toEqual(['[old]', 'Two.', '[p]'])
  })

  it('a caret they moved, and words they selected', () => {
    for (const to of [3, 6]) {
      const e = open('One two.', '')
      caretIn(e, 1)
      choose(e)
      e.commands.setTextSelection({ from: 3, to })
      land(e, 'p')
      const { selection } = e.state
      expect(selection).toBeInstanceOf(TextSelection)
      expect([selection.from, selection.to]).toEqual([3, to])
    }
  })
})

describe('the caret put back beside a picture', () => {
  it('a draft that ends with the picture opens again: the next letter leaves it', () => {
    const e = open('One.', '')
    caretIn(e, 1)
    choose(e)
    land(e, 'p')
    const caret = caretOf(e.state.doc, e.state.selection.head, 4)
    const again = open('One.', '[p]')
    const place = placeCaret(again.state.doc, caret, 4)!
    again.view.dispatch(again.state.tr.setSelection(place))
    letter(again)
    expect(stored(again)).toEqual(['One.', '[p]', 'x'])
  })

  it('a caret kept inside words is there again', () => {
    const e = open('One two.', '[p]', 'Three.')
    for (const at of [1, 4, 9, 13]) {
      const place = placeCaret(e.state.doc, caretOf(e.state.doc, at, 4), 4)!
      expect(place).toBeInstanceOf(TextSelection)
      expect(place.head).toBe(at)
    }
  })

  it('between words and a picture, the caret is at the end of the words', () => {
    const e = open('One.', '[p]')
    const near = caretNear(e.state.doc.resolve(6))
    expect(near).toBeInstanceOf(TextSelection)
    expect(near.head).toBe(5)
  })

  it('the words changed elsewhere, and only pictures are left: they stay', () => {
    const caret = caretOf(open('One.', 'Two.').state.doc, 9, 4)
    const again = open('[p]', '[q]')
    const place = placeCaret(again.state.doc, caret, 5)!
    again.view.dispatch(again.state.tr.setSelection(place))
    letter(again)
    expect(stored(again).filter((b) => b !== 'x')).toEqual(['[p]', '[q]'])
    expect(stored(again)).toHaveLength(3)
  })

  it('Upload under a picture: the new one lands after it, and both stay', () => {
    const e = open('One.', '[first]')
    const end = e.state.doc.content.size
    e.view.dispatch(
      e.state.tr.setSelection(caretNear(e.state.doc.resolve(end)))
    )
    choose(e)
    land(e, 'second')
    letter(e)
    expect(stored(e)).toEqual(['One.', '[first]', '[second]', 'x'])
  })
})

describe('a paste that ends with a picture', () => {
  const own = (name: string) => `<img src="${OWN}/api/storage/${name}">`
  const places: [string, string[], number, string, string[]][] = [
    [
      'under a line',
      ['One.', ''],
      1,
      `<p>Two.</p>${own('p')}`,
      ['One.', 'Two.', '[p]', 'x'],
    ],
    ['alone, in an empty draft', [''], 0, own('p'), ['[p]', 'x']],
    [
      'two pictures',
      ['One.', ''],
      1,
      own('p') + own('q'),
      ['One.', '[p]', '[q]', 'x'],
    ],
    [
      'above another picture',
      ['One.', '', '[old]'],
      1,
      own('p'),
      ['One.', '[p]', 'x', '[old]'],
    ],
    [
      'above words',
      ['One.', '', 'Three.'],
      1,
      own('p'),
      ['One.', '[p]', 'xThree.'],
    ],
    [
      'and one from another site after it',
      ['One.', ''],
      1,
      `<p>Two.</p>${own('p')}<img src="https://example.com/1.jpg">`,
      ['One.', 'Two.', '[p]', 'x'],
    ],
    ['words only', ['One.', ''], 1, '<p>Two.</p>', ['One.', 'Two.x']],
  ]
  it.each(places)(
    '%s: the next letter leaves what was pasted',
    (_name, texts, n, html, typed) => {
      const e = open(...texts)
      caretIn(e, n)
      e.view.pasteHTML(html)
      letter(e)
      expect(stored(e)).toEqual(typed)
    }
  )

  it('Undo takes the whole paste back', () => {
    const e = open('One.', '')
    caretIn(e, 1)
    e.view.pasteHTML(own('p'))
    e.commands.undo()
    expect(stored(e)).toEqual(stored(open('One.', '')))
  })

  it('a picture the writer selects afterwards is selected', () => {
    const e = open('One.', '')
    caretIn(e, 1)
    e.view.pasteHTML(own('p'))
    e.commands.setNodeSelection(e.state.doc.child(0).nodeSize)
    expect(e.state.selection).toBeInstanceOf(NodeSelection)
  })
})
