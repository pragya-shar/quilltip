import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { AppShell } from '../../../shell/AppShell'
import {
  BalanceSourceContext,
  type BalanceReading,
} from '../../../shell/balance'
import { SheetHost } from '../../../shell/SheetHost'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { ShelfFrame } from '../../../components/shelf/ShelfFrame'
import { ShelfView } from '../../../components/shelf/ShelfView'
import {
  ShelfSourceContext,
  type ShelfSource,
} from '../../../components/shelf/source'
import type { KeptLine, KeptView } from '../../../components/shelf/types'
import {
  KEPT_SECOND_PAGE,
  YOU_NAME,
  fixtureKept,
  keptStatus,
  tipsView,
  type ShelfState,
} from './state'

/**
 * The Shelf in the real application shell, rendered on the server and
 * hydrated in the browser. The account (auth, tips, kept lines) is a fake
 * that answers after `delay`; reading places are the browser's real storage.
 */
export function FixtureApp({ state }: { state: ShelfState }) {
  const source = useMemo((): ShelfSource => {
    const before = tipsView(state)
    const after = tipsView({ ...state, thanks: 'said' })
    let tips = before
    const tipListeners = new Set<() => void>()
    if (typeof window !== 'undefined')
      Object.assign(window, {
        thankNow: () => {
          tips = after
          tipListeners.forEach((listener) => listener())
        },
      })
    // Kept lines the page can remove and restore, as the account would.
    let kept = state.kept === 'empty' ? [] : fixtureKept(state)
    let morePages = state.kept === 'more'
    const removed = new Map<string, KeptLine>()
    const listeners = new Set<() => void>()
    const emit = () => listeners.forEach((l) => l())
    const useAnswered = () => {
      const [answered, setAnswered] = useState(false)
      useEffect(() => {
        if (state.auth === 'loading') return
        const t = setTimeout(() => setAnswered(true), state.delay)
        return () => clearTimeout(t)
      }, [])
      return answered
    }
    return {
      useAuth: () => {
        const answered = useAnswered()
        return !answered
          ? 'loading'
          : state.auth === 'signed-in'
            ? 'signed-in'
            : 'signed-out'
      },
      useTips: () =>
        useSyncExternalStore(
          (listener) => {
            tipListeners.add(listener)
            return () => tipListeners.delete(listener)
          },
          () => tips,
          () => before
        ),
      useKept: (signedIn): KeptView => {
        const items = useSyncExternalStore(
          (l) => {
            listeners.add(l)
            return () => listeners.delete(l)
          },
          () => kept,
          () => kept
        )
        const page = {
          canLoadMore: signedIn && morePages,
          loadingMore: false,
          loadMore: () => {
            morePages = false
            kept = [...kept, KEPT_SECOND_PAGE]
            emit()
          },
        }
        if (!signedIn) return { status: 'ready', items: [], ...page }
        // As a live query that fails: it throws while rendering, until a
        // test sets `window.__shelfKeptFails` to false (the account is back).
        if (
          state.kept === 'throw' &&
          (window as { __shelfKeptFails?: boolean }).__shelfKeptFails !== false
        )
          throw new Error('Kept lines failed')
        const status = keptStatus(state)
        return status === 'ready' ? { status, items, ...page } : { status }
      },
      useYou: (signedIn) => {
        const answered = useAnswered()
        if (!signedIn) return null
        if (!answered) return undefined
        return {
          name: state.you === 'named' ? YOU_NAME(state) : null,
          avatar: state.you === 'picture' ? '/images/fixture-avatar.png' : null,
        }
      },
      useRemoveKept: () => ({
        remove: async (id) => {
          const line = kept.find((k) => k.id === id)
          if (line) removed.set(id, line)
          kept = kept.filter((k) => k.id !== id)
          emit()
        },
        restore: async (id) => {
          const line = removed.get(id)
          if (line) kept = [...kept, line].sort((a, b) => b.at - a.at)
          emit()
        },
      }),
    }
  }, [state])
  const balance: BalanceReading =
    state.auth === 'signed-in'
      ? {
          auth: 'signed-in',
          available: { cents: 1840, display: '$18.40' },
          status: 'ready',
        }
      : { auth: 'signed-out', available: null, status: 'unavailable' }
  return (
    <BalanceSourceContext.Provider value={() => balance}>
      <ShelfSourceContext.Provider value={source}>
        <AppShell
          beside={
            <>
              <SheetHost />
              <ToastRegion />
            </>
          }
        >
          <ShelfFrame>
            <ShelfView />
          </ShelfFrame>
        </AppShell>
      </ShelfSourceContext.Provider>
    </BalanceSourceContext.Provider>
  )
}
