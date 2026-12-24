import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getSnapshot, save, subscribe } from '../lib/store'
import { merge, otherVersion } from '../sync/merge'
import type { Entry } from '../lib/types'
import { failed, toast } from './toast'

export const useStore = () => useSyncExternalStore(subscribe, getSnapshot)

// ---- Routes live in the address hash, so Back works and hosting is static ----

const scrolls = new Map<string, number>()
let hash = typeof location === 'undefined' ? '' : location.hash
const routeSubs = new Set<() => void>()
let returning = false

if (typeof window !== 'undefined') {
  history.scrollRestoration = 'manual'
  history.replaceState({ seen: true }, '')
  addEventListener('hashchange', () => {
    scrolls.set(hash, scrollY)
    hash = location.hash
    returning = !!history.state?.seen
    history.replaceState({ seen: true }, '')
    routeSubs.forEach((f) => f())
  })
}

export function go(to: string, replace = false) {
  if (!replace) location.hash = to
  else {
    history.replaceState({ seen: true }, '', '#' + to)
    hash = location.hash
    routeSubs.forEach((f) => f())
  }
}

export function back() {
  if (history.length > 1) history.back()
  else go('/')
}

export function useRoute(): { name: string; arg: string } {
  const h = useSyncExternalStore(
    (f) => (routeSubs.add(f), () => void routeSubs.delete(f)),
    () => hash,
  )
  const [, name = '', ...rest] = h.split('/')
  let arg = rest.join('/')
  try {
    arg = decodeURIComponent(arg)
  } catch {
    // A hand-typed address with a stray %: use it as it is.
  }
  return { name, arg }
}

export function useScroll(key: string) {
  useEffect(() => {
    scrollTo(0, returning ? (scrolls.get(hash) ?? 0) : 0)
  }, [key])
}

export const pageHref = (title: string) => '#/page/' + encodeURIComponent(title)
export const tagHref = (tag: string) => '#/tag/' + encodeURIComponent(tag)
export const entryHref = (e: Entry) => (e.kind === 'page' ? pageHref(e.title) : '#/entry/' + e.id)
export const categoryHref = (name: string) => '#/category/' + encodeURIComponent(name)

/** The category a new entry starts in, when it was begun from that category. */
export const startIn = new Map<string, string>()
export const newEntry = (category?: string) => {
  const id = crypto.randomUUID()
  if (category) startIn.set(id, category)
  go('/entry/' + id)
}

// ---- Autosave ----

const hasContent = (e: Entry) => !!(e.body.trim() || e.title.trim() || e.photos.length || e.mood)
export type SaveState = 'idle' | 'saving' | 'saved' | 'failed'
let askedToPersist = false

const open = new Set<() => Promise<void>>()
/** Write every unsaved edit now, before the page is reloaded. */
export const flushAll = () => Promise.all([...open].map((f) => f()))

/** Edits an entry in memory and writes it shortly after typing stops. */
export function useDraft(initial: () => Entry) {
  const { all } = useStore()
  const [draft, setDraft] = useState(initial)
  const [state, setState] = useState<SaveState>('idle')
  const now = useRef(draft)
  const known = useRef<Entry | undefined>(all.get(draft.id))
  const dirty = useRef(false)
  /** What the store goes back to if the write in progress fails. */
  const fallback = useRef<Entry>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    if (!dirty.current) return
    if (!known.current && !hasContent(now.current)) return
    const e = { ...now.current, updatedAt: Date.now() }
    dirty.current = false
    const before = known.current
    known.current = e
    fallback.current = before
    try {
      await save([e])
      setState((s) => (dirty.current ? s : 'saved'))
      if (!askedToPersist) {
        // Ask the browser not to clear the journal when the disk is nearly full.
        askedToPersist = true
        void navigator.storage?.persist?.()
      }
    } catch (err) {
      if (known.current === e) known.current = before
      dirty.current = true
      setState('failed')
      failed(err, 'This entry couldn’t be saved. Keep this window open and try again.')
    } finally {
      fallback.current = undefined
    }
  }, [])

  const update = useCallback(
    (patch: Partial<Entry>) => {
      now.current = { ...now.current, ...patch }
      dirty.current = true
      setDraft(now.current)
      setState('saving')
      clearTimeout(timer.current)
      // Typing is saved in pauses. Single choices, such as a mood, are saved at once.
      if ('body' in patch || 'title' in patch) timer.current = setTimeout(flush, 400)
      else void flush()
    },
    [flush],
  )

  // Take in changes from sync or another window, together with unsaved edits here.
  const { id } = draft
  const stored = all.get(id)
  useEffect(() => {
    const take = () => {
      const other = getSnapshot().all.get(id)
      if (!other || other === known.current || other === fallback.current) return
      const origin = known.current
      known.current = other
      if (dirty.current) {
        // Still writing in an entry that was deleted elsewhere: keep what's written.
        if (other.deletedAt) return
        const both = origin && merge(origin, now.current, other)
        if (!both) {
          queueMicrotask(() => void save([otherVersion(other)]).catch((err) => failed(err, 'The other version couldn’t be kept.')))
          toast('This entry was also changed elsewhere. Both versions were kept.', { stay: true })
          return
        }
        now.current = both
      } else now.current = other
      setDraft(now.current)
    }
    take()
    return subscribe(take)
  }, [id])

  useEffect(() => {
    const leave = () => void flush()
    const hidden = () => document.visibilityState === 'hidden' && leave()
    open.add(flush)
    addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      open.delete(flush)
      removeEventListener('pagehide', leave)
      document.removeEventListener('visibilitychange', hidden)
      leave()
    }
  }, [flush])

  return { draft, update, flush, state, stored }
}
