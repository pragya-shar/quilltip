import { unstable_cache } from 'next/cache'

/** An answer that is given to those who asked for it, and not kept. */
class NotKept extends Error {
  constructor(readonly answer: unknown) {
    super('This answer is not kept')
    this.name = 'NotKept'
  }
}

/**
 * Keeps what `read` answers for at most `seconds`, with one read for all who
 * ask in that time. The clock is part of the key: time is cut in windows of
 * `seconds`, and each window has its own entry. So a request never meets an
 * expired entry, which `unstable_cache` would serve while it reads again in the
 * background, and keep when that read throws (as it does once an article is
 * unpublished).
 *
 * `limitMs` is how long the read may take. It is not part of the key, and a
 * read that runs past it must reject, so a late answer is never kept.
 *
 * `unstable_cache` starts a read for each request that meets no entry. Requests
 * that meet a read under way in this server wait for that one instead. If it
 * fails, each of them reads for itself: it may have less time left than they do.
 */
export function cachedFor<Args extends unknown[], Result>(
  read: (limitMs: number, ...args: Args) => Promise<Result>,
  key: string,
  seconds: number
) {
  const underWay = new Map<string, Promise<Result>>()
  return (limitMs: number, ...args: Args): Promise<Result> => {
    const window = Math.floor(Date.now() / (seconds * 1000))
    const name = JSON.stringify([window, args])
    const ask = unstable_cache(() => read(limitMs, ...args), [key, name], {
      revalidate: seconds,
    })
    const same = underWay.get(name)
    if (same)
      return same.catch((error) => {
        if (error instanceof NotKept) throw error
        return ask()
      })
    const started = ask().finally(() => underWay.delete(name))
    underWay.set(name, started)
    return started
  }
}

/**
 * `cachedFor` for an answer that may turn from bad to good at any moment: only
 * a `good` answer is kept, and only while it is good. Any other answer goes to
 * those who asked at that moment, and the next request asks again.
 */
export function goodAnswerFor<Args extends unknown[], Result>(
  read: (limitMs: number, ...args: Args) => Promise<Result>,
  good: (answer: Result) => boolean,
  key: string,
  seconds: number
) {
  const kept = cachedFor(
    async (limitMs: number, ...args: Args) => {
      const answer = await read(limitMs, ...args)
      if (!good(answer)) throw new NotKept(answer)
      return answer
    },
    key,
    seconds
  )
  return async (limitMs: number, ...args: Args): Promise<Result> => {
    try {
      const answer = await kept(limitMs, ...args)
      return good(answer) ? answer : await read(limitMs, ...args)
    } catch (error) {
      if (error instanceof NotKept) return error.answer as Result
      throw error
    }
  }
}
