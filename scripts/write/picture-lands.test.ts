// @vitest-environment happy-dom
/**
 * A picture that lands never takes the writer's next letter: the letter goes
 * to a line of its own, and the picture stays. So too where a draft that ends
 * with a picture opens again. A selection the writer made stays as it is.
 */
import { Editor, type JSONContent } from '@tiptap/core'
import { GapCursor } from '@tiptap/pm/gapcursor'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusBox } from '@/components/write/editor/viewportFit'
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
  vi.unstubAllGlobals()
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

    /** Lays the blocks out: each 100 px high with 20 px between them. */
    const laidOut = (blocks: Iterable<Element>) => {
      let top = 0
      for (const el of blocks) {
        if (el.matches('.ProseMirror-gapcursor, .qt-write__gap-line')) continue
        const box = { top, bottom: top + 100 } as DOMRect
        el.getBoundingClientRect = () => box
        top += 120
      }
      return top - 20
    }
    /**
     * A press as WebKit gives it: the press begins, WebKit puts its own caret
     * into the words above, the editor hears of it, and the press ends. The
     * place it gives the press is above the picture, not the caret's. All of
     * it as measured there. Then the caret's place, or the words chosen.
     */
    const pressAt = (
      e: Editor,
      clientY: number,
      {
        times = 1,
        to = clientY,
        during = () => {},
        shiftKey = false,
        button = 0,
      } = {}
    ) => {
      const root = e.view.dom
      e.view.focus()
      const was = e.state.selection.head
      const words = root.querySelector('p')?.firstChild
      // With no words above, the place above the picture.
      const figures = root.querySelectorAll(':scope > .qt-write__figure')
      const above = [...root.children].indexOf([...figures].at(-1)!)
      const given = e.state.selection.head ? e.state.selection.head - 1 : 2
      e.view.posAtCoords = () => ({ pos: given, inside: -1 })
      const send = (type: string, y: number) =>
        root.dispatchEvent(
          // The editor reads x and y for a drag: happy-dom has no such names.
          Object.assign(
            new MouseEvent(type, {
              clientX: 10,
              clientY: y,
              button,
              buttons: type === 'mouseup' ? 0 : 1,
              shiftKey,
              bubbles: true,
              cancelable: true,
            }),
            { x: 10, y }
          )
        )
      const heard = () => document.dispatchEvent(new Event('selectionchange'))
      for (let i = 0; i < times; i++) {
        // A press kept from the browser does not move its caret.
        if (send('mousedown', clientY)) {
          document.getSelection()!.collapse(words ?? root, words ? 4 : above)
          heard()
          expect(e.state.selection.head).not.toBe(was)
        }
        during()
        if (words && to !== clientY) {
          send('mousemove', to)
          document.getSelection()!.setBaseAndExtent(words, 4, words, 1)
          heard()
        }
        send('mouseup', to)
      }
      const { selection } = e.state
      return selection instanceof GapCursor && selection.head === was
    }

    it.each([1, 2, 3])(
      'a press in the space under the picture, %i in a row: the caret stays there, and so does the next letter',
      (times) => {
        const at = (from: 'foot' | 'top', y: number) => {
          const e = landed()
          const foot = laidOut(e.view.dom.children)
          return [
            e,
            pressAt(e, (from === 'foot' ? foot : 0) + y, { times }),
          ] as const
        }
        const [e, kept] = at('foot', 14)
        expect(kept).toBe(true)
        expect(document.getSelection()!.anchorNode).toBe(e.view.dom)
        letter(e)
        expect(stored(e)).toEqual(['One.', '[p]', 'x'])
        expect(at('foot', 900)[1]).toBe(true)
        // On the picture near its foot, and in the words above it.
        expect(at('foot', -4)[1]).toBe(false)
        expect(at('top', 50)[1]).toBe(false)
      }
    )

    // Above these a caret between blocks can stand too, and the editor would
    // take a press for that place: this rule has to be asked before its own.
    it.each([
      ['a picture that begins the article', [''], ['[p]', 'x']],
      ['two pictures in a row', ['[a]', ''], ['[a]', '[p]', 'x']],
      [
        'a picture under a divider',
        [{ type: 'horizontalRule' }, ''],
        ['', '[p]', 'x'],
      ],
    ] as [string, (string | JSONContent)[], string[]][])(
      'a press under %s: the caret does not go above it',
      (_name, blocks, typed) => {
        for (const times of [1, 2, 3]) {
          const e = open(...blocks)
          e.commands.setTextSelection(e.state.doc.content.size - 1)
          choose(e)
          land(e, 'p')
          const foot = laidOut(e.view.dom.children)
          expect(pressAt(e, foot + 14, { times })).toBe(true)
          letter(e)
          expect(stored(e)).toEqual(typed)
        }
      }
    )

    it('a press that moves on from there chooses words, as ever', () => {
      const e = landed()
      const foot = laidOut(e.view.dom.children)
      expect(pressAt(e, foot + 14, { to: 50 })).toBe(false)
      const { from, to } = e.state.selection
      expect(e.state.doc.textBetween(from, to)).toBe('ne.')
    })

    it('with Shift, or with the other button, a press there is the browser’s', () => {
      for (const how of [{ shiftKey: true }, { button: 2 }]) {
        const e = landed()
        expect(pressAt(e, laidOut(e.view.dom.children) + 14, how)).toBe(false)
      }
    })

    it('where the text changed during the press, the caret is not set back', () => {
      const e = landed()
      const foot = laidOut(e.view.dom.children)
      const during = () => e.view.dispatch(e.state.tr.insertText('Zero ', 1))
      expect(pressAt(e, foot + 14, { during })).toBe(false)
    })

    it('between two pictures the space ends where the next one begins', () => {
      for (const [y, kept] of [
        [230, true],
        [215, false],
        [245, false],
      ] as const) {
        const e = open('One.', '[a]', '[b]')
        const at = e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize
        e.view.dispatch(
          e.state.tr.setSelection(new GapCursor(e.state.doc.resolve(at)))
        )
        laidOut(e.view.dom.children)
        expect(pressAt(e, y)).toBe(kept)
      }
    })

    // The divider is a line 1 px high: its edge is most of what can be pressed.
    it('above a divider the space ends before the divider’s own edge', () => {
      for (const [y, edge, kept] of [
        [220, 240, true],
        [239, 240, true],
        [240, 240, false],
        [241, 240, false],
        // A press given in whole pixels, on an edge between two of them.
        [239, 240.4, true],
        [240, 240.4, false],
      ] as const) {
        const e = open('One.', '[a]', { type: 'horizontalRule' }, 'Two.')
        const at = e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize
        e.view.dispatch(
          e.state.tr.setSelection(new GapCursor(e.state.doc.resolve(at)))
        )
        laidOut(e.view.dom.children)
        e.view.dom.querySelector('hr')!.getBoundingClientRect = () =>
          ({ top: edge, bottom: edge + 1 }) as DOMRect
        expect(pressAt(e, y)).toBe(kept)
      }
    })

    it('above a first picture the space begins with the text', () => {
      for (const [y, kept] of [
        [-10, true],
        [-40, false],
        [50, false],
      ] as const) {
        const e = open('[a]', 'One.')
        e.view.dispatch(
          e.state.tr.setSelection(new GapCursor(e.state.doc.resolve(0)))
        )
        laidOut(e.view.dom.children)
        e.view.dom.getBoundingClientRect = () =>
          ({ top: -20, bottom: 900 }) as DOMRect
        expect(pressAt(e, y)).toBe(kept)
      }
    })

    it('in a quote the space ends with the quote', () => {
      for (const [y, kept] of [
        [14, true],
        [40, false],
      ] as const) {
        const e = open('One.', {
          type: 'blockquote',
          content: [block('Two.'), block('')],
        })
        e.commands.setTextSelection(e.state.doc.content.size - 2)
        choose(e)
        land(e, 'p')
        expect(e.state.selection.$head.parent.type.name).toBe('blockquote')
        const quote = e.view.dom.querySelector('blockquote')!
        const foot = laidOut(quote.children)
        quote.getBoundingClientRect = () =>
          ({ top: 0, bottom: foot + 30 }) as DOMRect
        expect(pressAt(e, foot + y)).toBe(kept)
        if (kept) expect(document.getSelection()!.anchorNode).toBe(quote)
      }
    })

    it.each(['in the text', 'in a quote'])(
      'the page keeps the caret’s mark in view, not only the picture’s foot: %s',
      (place) => {
        const quoted = place === 'in a quote'
        const e = quoted
          ? open('One.', {
              type: 'blockquote',
              content: [block('Two.'), block('')],
            })
          : open('One.', '')
        e.commands.setTextSelection(e.state.doc.content.size - (quoted ? 2 : 1))
        choose(e)
        land(e, 'p')
        e.view.focus()
        const mark = e.view.dom.querySelector('.ProseMirror-gapcursor')!
        const around = mark.parentElement!
        expect(around.matches('blockquote')).toBe(quoted)
        const box = (el: Element, top: number, bottom: number) => {
          el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect
        }
        box(around, -900, 520)
        box(mark, 500, 500)
        const own = [...around.children].filter(
          (c) => !c.matches('.ProseMirror-gapcursor, .qt-write__gap-line')
        )
        box(own.at(-1)!, 100, 500)
        const real = window.getComputedStyle
        vi.stubGlobal('getComputedStyle', (el: Element, part?: string) =>
          el === mark && part === '::after'
            ? { top: '9px', borderTopWidth: '2px' }
            : real(el)
        )
        expect(focusBox()).toEqual({ top: 500, bottom: 511 })
      }
    )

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
