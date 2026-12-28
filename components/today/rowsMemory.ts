import { ROWS_MEMORY_KEY } from '@/lib/auth/rowsMemoryKey'
import { SESSION_ATTR } from '@/shell/prePaint'
import {
  COOKIE_ID_LIMIT,
  FINISHED_COOKIE,
  OPENED_COOKIE,
  skipListHere,
} from './finished'

/**
 * What the signed-in person's row had to say last time in this browser, so
 * its space is reserved before the first paint and filling it moves nothing
 * (CLS). The pre-paint script (`reserveScript`) reads the same key and sets
 * the same attributes; the rows island keeps both current. Each kind is kept
 * so that what this browser knows is over (an article opened since) reserves
 * nothing. It is one account's: a sign-in and a sign-out clear it, and the
 * island drops a record of another account than the one that answers.
 */
export { ROWS_MEMORY_KEY }

/** Attributes on <html> that reserve each row's space (see today.css):
 * "Your place", and the signed-in person's one row. */
export const RESERVE_ATTR = {
  place: 'data-today-place',
  own: 'data-today-own',
} as const

export type RowKind = keyof typeof RESERVE_ATTR
export type Reserved = Record<RowKind, boolean>

/** A thanks the reader has not seen: when it was said, and the receipt it was
 * said for (null where the server or an earlier record did not say). */
export type ThanksWaiting = { at: number; tip: string | null }

export type RowsMemory = {
  /** Whose row it was; null in a record from before it said. */
  account: string | null
  draft: boolean
  /** The followed writer's article the row offered, by id. */
  latest: string | null
  /** Tips the writer had not seen; cleared when Balance shows them. */
  tips: boolean
  /** The thanks the reader had not seen; cleared once that one, or a later
   * one, has shown. */
  thanks: ThanksWaiting | false
  /** When the person last followed a writer in this browser. */
  followed: number | null
}

/** How long a follow keeps a row on Today, whatever the reader opened. */
export const FOLLOWED_MS = 24 * 60 * 60 * 1000

export const justFollowed = (at: number | null, now: number) =>
  at !== null && now - at < FOLLOWED_MS

const NONE: RowsMemory = {
  account: null,
  draft: false,
  latest: null,
  tips: false,
  thanks: false,
  followed: null,
}

/** A record from before it kept the time says only `true`: any thanks shown
 * clears it, as it did then. */
function waitingThanks(value: unknown): ThanksWaiting | false {
  if (value === true) return { at: 0, tip: null }
  const { at, tip } = (value ?? {}) as { at?: unknown; tip?: unknown }
  if (typeof at !== 'number') return false
  return { at, tip: typeof tip === 'string' && tip ? tip : null }
}

export function readRowsMemory(storage: Storage): RowsMemory {
  try {
    const value = JSON.parse(storage.getItem(ROWS_MEMORY_KEY) ?? 'null') as {
      account?: unknown
      draft?: unknown
      latest?: unknown
      tips?: unknown
      thanks?: unknown
      followed?: unknown
    } | null
    if (!value || typeof value !== 'object') return NONE
    return {
      account: typeof value.account === 'string' ? value.account : null,
      draft: value.draft === true,
      tips: value.tips === true,
      thanks: waitingThanks(value.thanks),
      latest:
        typeof value.latest === 'string' && value.latest ? value.latest : null,
      followed: typeof value.followed === 'number' ? value.followed : null,
    }
  } catch {
    return NONE
  }
}

/** What is remembered for `account`; another's record is dropped. */
export function rowsMemoryOf(storage: Storage, account: string): RowsMemory {
  const memory = readRowsMemory(storage)
  if (memory.account === account) return memory
  writeRowsMemory(storage, NONE)
  return { ...NONE, account }
}

const listeners = new Set<() => void>()

/** Told when the record changes, here or in another tab. */
export function onRowsMemory(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

export function writeRowsMemory(storage: Storage, memory: RowsMemory) {
  try {
    if (
      !memory.draft &&
      !memory.latest &&
      !memory.tips &&
      !memory.thanks &&
      memory.followed === null
    )
      storage.removeItem(ROWS_MEMORY_KEY)
    else storage.setItem(ROWS_MEMORY_KEY, JSON.stringify(memory))
  } catch {
    // Storage blocked: rows still show after navigation; nothing breaks.
  }
  for (const listener of listeners) listener()
}

/**
 * A follow made here: Today holds the row's space from the next visit, the
 * first one after it too. A stop gives up that promise.
 */
export function noteFollow(account: string, on: boolean, now = Date.now()) {
  try {
    writeRowsMemory(localStorage, {
      ...rowsMemoryOf(localStorage, account),
      followed: on ? now : null,
    })
  } catch {
    // Storage blocked: the row shows from the visit after the next.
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
 * opened since (`cookies`, where opened and finished articles are kept), or
 * the person followed a writer today: that always gives a row.
 * One source for "signed in before paint".
 */
export function reservation(
  sessionHeld: boolean,
  storage: Storage,
  hasPlace: boolean,
  cookies: string,
  now = Date.now()
): Reserved {
  const { draft, latest, tips, thanks, followed } = readRowsMemory(storage)
  return {
    place: hasPlace,
    own:
      sessionHeld &&
      (tips ||
        !!thanks ||
        draft ||
        justFollowed(followed, now) ||
        (!!latest && !skipListHere(cookies).includes(latest))),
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
 * title and a path, not in `notOffered`"), in plain ES5, and never throws.
 */
export function reserveScript(
  readingKey: string,
  notOffered: readonly string[] = []
): string {
  const j = JSON.stringify
  return (
    // k(l): whether the article is in the skip list (skipListHere).
    `try{var k=function(l){for(var c=document.cookie.split(/;\\s*/),n=[${j(FINISHED_COOKIE)},${j(OPENED_COOKIE)}],a=0;a<2;a++)for(var b=0;b<c.length;b++)if(c[b].indexOf(n[a]+'=')===0){for(var p=c[b].slice(n[a].length+1).split(','),g=[],q=0;q<p.length&&g.length<${COOKIE_ID_LIMIT};q++){var v;try{v=decodeURIComponent(p[q]).trim()}catch(x){continue}if(/^[0-9a-z]{16,64}$/.test(v)&&g.indexOf(v)<0)g.push(v)}if(g.indexOf(l)>=0)return true;break}return false};` +
    // o(h): the same test as isSitePath in readingPlace.ts.
    `var o=function(h){if(typeof h!=='string'||h.charAt(0)!=='/'||h.charAt(1)==='/')return false;for(var j=0;j<h.length;j++){var c=h.charCodeAt(j);if(c<32||c===127||c===92)return false}try{return new URL(h,'https://site.invalid').origin==='https://site.invalid'}catch(x){return false}};` +
    `var s=localStorage,r=document.documentElement,h=false,i,n,p=JSON.parse(s.getItem(${j(readingKey)})||'[]');` +
    `if(p&&p.length)for(i=0,n=0;i<p.length&&n<20;i++){var e=p[i];if(!(e&&typeof e==='object'&&typeof e.articleId==='string'&&e.articleId&&o(e.href)&&typeof e.title==='string'&&typeof e.percent==='number'&&isFinite(e.percent)&&typeof e.updatedAt==='number'&&isFinite(e.updatedAt)))continue;n++;if(e.finished!==true&&e.percent>0&&e.title.replace(/\\s/g,'')${notOffered.length > 0 ? `&&${j(notOffered)}.indexOf(e.articleId)<0` : ''}){h=true;break}}` +
    `if(h)r.setAttribute(${j(RESERVE_ATTR.place)},'');` +
    `var m=JSON.parse(s.getItem(${j(ROWS_MEMORY_KEY)})||'null')||{},l=m.latest;` +
    `if(r.getAttribute(${j(SESSION_ATTR)})==='held'&&(m.tips===true||m.thanks===true||(m.thanks&&typeof m.thanks.at==='number')||m.draft===true||(typeof m.followed==='number'&&Date.now()-m.followed<${FOLLOWED_MS})||(typeof l==='string'&&l&&!k(l))))r.setAttribute(${j(RESERVE_ATTR.own)},'')}catch(e){}`
  )
}
