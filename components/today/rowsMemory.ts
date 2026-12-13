import { SESSION_ATTR } from '@/shell/prePaint'

/**
 * What the signed-in person's row had to say last time in this browser, so
 * its space is reserved before the first paint and filling it moves nothing
 * (CLS). The pre-paint script (`reserveScript`) reads the same key and sets
 * the same attributes; the rows island keeps both current. Each kind is kept
 * so that what this browser knows is over (an article opened since) reserves
 * nothing.
 */
export const ROWS_MEMORY_KEY = 'quilltip:today-rows:v1'

/** Attributes on <html> that reserve each row's space (see today.css):
 * "Your place", and the signed-in person's one row. */
export const RESERVE_ATTR = {
  place: 'data-today-place',
  own: 'data-today-own',
} as const

export type RowKind = keyof typeof RESERVE_ATTR
export type Reserved = Record<RowKind, boolean>

export type RowsMemory = {
  draft: boolean
  /** The followed writer's article the row offered, by id. */
  latest: string | null
  /** Tips the writer had not seen; cleared when Balance shows them. */
  tips: boolean
}

const NONE: RowsMemory = { draft: false, latest: null, tips: false }

export function readRowsMemory(storage: Storage): RowsMemory {
  try {
    const value = JSON.parse(storage.getItem(ROWS_MEMORY_KEY) ?? 'null') as {
      draft?: unknown
      latest?: unknown
      tips?: unknown
    } | null
    if (!value || typeof value !== 'object') return NONE
    return {
      draft: value.draft === true,
      tips: value.tips === true,
      latest:
        typeof value.latest === 'string' && value.latest ? value.latest : null,
    }
  } catch {
    return NONE
  }
}

export function writeRowsMemory(storage: Storage, memory: RowsMemory) {
  try {
    if (!memory.draft && !memory.latest && !memory.tips)
      storage.removeItem(ROWS_MEMORY_KEY)
    else storage.setItem(ROWS_MEMORY_KEY, JSON.stringify(memory))
  } catch {
    // Storage blocked: rows still show after navigation; nothing breaks.
  }
}

/** Sets or clears a row's reservation on <html>. */
export function reserve(root: HTMLElement, kind: RowKind, on: boolean) {
  if (on) root.setAttribute(RESERVE_ATTR[kind], '')
  else root.removeAttribute(RESERVE_ATTR[kind])
}

/**
 * What to reserve now. "Your place" belongs to this browser, signed in or
 * not: reserved whenever an unfinished place is stored, which is known
 * before the first paint, so it never moves the page. The person's own row
 * comes from the server after the first paint: reserved when the shell's
 * pre-paint script marked a held session (`data-session="held"` on <html>)
 * and the last visit left something to show that this browser has not
 * opened since (`cookies`, where opened and finished articles are kept).
 * One source for "signed in before paint".
 */
export function reservation(
  sessionHeld: boolean,
  storage: Storage,
  hasPlace: boolean,
  cookies: string
): Reserved {
  const { draft, latest, tips } = readRowsMemory(storage)
  return {
    place: hasPlace,
    own:
      sessionHeld && (tips || draft || (!!latest && !cookies.includes(latest))),
  }
}

/** Whether the shell's pre-paint script marked a held session. */
export function sessionHeld(root: HTMLElement): boolean {
  return root.getAttribute(SESSION_ATTR) === 'held'
}

/**
 * The pre-paint script, as text, run inline before Today's content is
 * parsed, after the shell's pre-paint script in the head. It does what
 * `reservation` and `reserve` do (with `currentPlace`
 * from resume.ts reduced to "an unfinished, started entry with a
 * title and a path"), in plain ES5, and never throws.
 */
export function reserveScript(readingKey: string): string {
  const j = JSON.stringify
  return (
    // o(h): the same test as isSitePath in readingPlace.ts.
    `try{var o=function(h){if(typeof h!=='string'||h.charAt(0)!=='/'||h.charAt(1)==='/')return false;for(var j=0;j<h.length;j++){var c=h.charCodeAt(j);if(c<32||c===127||c===92)return false}try{return new URL(h,'https://site.invalid').origin==='https://site.invalid'}catch(x){return false}};` +
    `var s=localStorage,r=document.documentElement,h=false,i,n,p=JSON.parse(s.getItem(${j(readingKey)})||'[]');` +
    `if(p&&p.length)for(i=0,n=0;i<p.length&&n<20;i++){var e=p[i];if(!(e&&typeof e==='object'&&typeof e.articleId==='string'&&e.articleId&&o(e.href)&&typeof e.title==='string'&&typeof e.percent==='number'&&isFinite(e.percent)&&typeof e.updatedAt==='number'&&isFinite(e.updatedAt)))continue;n++;if(e.finished!==true&&e.percent>0&&e.title.replace(/\\s/g,'')){h=true;break}}` +
    `if(h)r.setAttribute(${j(RESERVE_ATTR.place)},'');` +
    `var m=JSON.parse(s.getItem(${j(ROWS_MEMORY_KEY)})||'null')||{},l=m.latest;` +
    `if(r.getAttribute(${j(SESSION_ATTR)})==='held'&&(m.tips===true||m.draft===true||(typeof l==='string'&&l&&document.cookie.indexOf(l)<0)))r.setAttribute(${j(RESERVE_ATTR.own)},'')}catch(e){}`
  )
}
