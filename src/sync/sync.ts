// Runs the sync engine at the right moments and tells the screens how it's going.
import { useSyncExternalStore } from 'react'
import { db, type Link } from '../lib/db'
import { storePhoto } from '../lib/photos'
import { getSnapshot, save, subscribe } from '../lib/store'
import { flushAll } from '../ui/hooks'
import { toast } from '../ui/toast'
import { sync, type Device } from './engine'
import { GitHub, SyncError, type Problem, type Repo } from './github'

export interface SyncState {
  link?: Link
  busy: boolean
  progress?: string
  problem?: Problem
  detail?: string
}

let state: SyncState = { busy: false }
const subs = new Set<() => void>()
function set(patch: Partial<SyncState>) {
  state = { ...state, ...patch }
  subs.forEach((f) => f())
}
export const useSync = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => state,
  )

// ---- Login ----

let access: { token: string; until: number; app: string } | undefined

async function login(stale?: string): Promise<NonNullable<typeof access>> {
  const good = () => access && access.token !== stale && access.until - Date.now() > 60_000
  if (good()) return access!
  // One window at a time: GitHub accepts each refresh only once.
  return navigator.locks.request('mysb-login', async () => {
    if (good()) return access!
    let res: Response
    try {
      res = await fetch('/auth/token', { method: 'POST', cache: 'no-store', body: JSON.stringify({ stale }) })
    } catch {
      throw new SyncError('offline')
    }
    if (res.status === 401) throw new SyncError('signed-out')
    if (res.status === 502) throw new SyncError('offline')
    if (!res.ok || !res.headers.get('Content-Type')?.includes('json')) throw new SyncError('not-ready')
    access = (await res.json()) as NonNullable<typeof access>
    return access
  })
}

const github = new GitHub(async (stale) => (await login(stale)).token)

export interface Account {
  login: string
  app: string
  repos: Repo[]
}

export async function account(): Promise<Account> {
  const { app } = await login()
  const [name, repos] = await Promise.all([github.user(), github.repos()])
  return { login: name, app, repos }
}

// ---- Connection ----

export async function connect(repo: Repo) {
  const link: Link = { repo: repo.full_name, branch: repo.default_branch }
  const tx = (await db()).transaction(['base', 'meta'], 'readwrite')
  void tx.objectStore('base').clear()
  void tx.objectStore('meta').put(link, 'link')
  await tx.done
  full = true
  set({ link, problem: undefined, detail: undefined })
  await run()
}

/** Stops syncing. Entries stay on this device and on GitHub. */
export async function disconnect() {
  await navigator.locks.request('mysb-sync', async () => {
    const tx = (await db()).transaction(['base', 'meta'], 'readwrite')
    void tx.objectStore('base').clear()
    void tx.objectStore('meta').delete('link')
    await tx.done
  })
  access = undefined
  set({ link: undefined, problem: undefined, detail: undefined })
  await fetch('/auth/logout', { method: 'POST' }).catch(() => {})
}

// ---- Device ----

const device = (link: Link): Device => ({
  entries: () => getSnapshot().all,
  flush: flushAll,
  save,
  async bases() {
    return new Map((await (await db()).getAll('base')).map((b) => [b.id, b]))
  },
  async mark(put, drop, head) {
    const tx = (await db()).transaction(['base', 'meta'], 'readwrite')
    const now = await tx.objectStore('meta').get('link')
    if (now?.repo !== link.repo) {
      tx.abort()
      await tx.done.catch(() => {})
      throw new SyncError('failed', 'The connection changed during a sync.')
    }
    for (const b of put) void tx.objectStore('base').put(b)
    for (const id of drop) void tx.objectStore('base').delete(id)
    void tx.objectStore('meta').put({ ...now, head }, 'link')
    await tx.done
  },
  async photoNames() {
    return new Set(await (await db()).getAllKeys('photos'))
  },
  async photo(name) {
    return (await (await db()).get('photos', name))?.blob
  },
  addPhoto: storePhoto,
  progress: (progress) => set({ progress }),
})

// ---- When to run ----

/** Compare everything next time, not just what changed. */
let full = true
let timer: ReturnType<typeof setTimeout> | undefined
let due = Infinity
let quietUntil = 0

function poke(delay: number) {
  if (!state.link) return
  const at = Math.max(Date.now() + delay, quietUntil)
  // Typing pushes a sync back a little, but never cancels an earlier one.
  if (timer && due <= at) return
  clearTimeout(timer)
  due = at
  timer = setTimeout(() => void run(), at - Date.now())
}

export async function run(): Promise<void> {
  clearTimeout(timer)
  timer = undefined
  due = Infinity
  if (state.busy) return
  await navigator.locks.request('mysb-sync', { ifAvailable: true }, async (lock) => {
    const link = await (await db()).get('meta', 'link')
    set({ link })
    if (!link) return
    if (!lock) return poke(5000)
    set({ busy: true, progress: undefined })
    try {
      const r = await sync(github, device(link), link, full)
      full = !r.done
      const syncedAt = Date.now()
      const d = await db()
      const now = await d.get('meta', 'link')
      if (now?.repo === link.repo) await d.put('meta', { ...now, syncedAt }, 'link')
      set({ link: now && { ...now, syncedAt }, problem: undefined, detail: undefined })
      if (!r.done) poke(4000)
      if (r.conflicts)
        toast(r.conflicts === 1 ? 'An entry was changed on two devices. Both versions were kept.' : `${r.conflicts} entries were changed on two devices. Both versions were kept.`, { stay: true })
    } catch (err) {
      const e = err instanceof SyncError ? err : new SyncError('failed', err instanceof Error ? err.message : String(err))
      if (e.problem === 'failed') console.error(err)
      full = true
      if (e.waitMs) quietUntil = Date.now() + e.waitMs
      set({ problem: e.problem, detail: e.message === e.problem ? undefined : e.message })
      if (e.problem === 'slow-down') poke(0)
    } finally {
      set({ busy: false, progress: undefined })
    }
  })
}

export async function startSync() {
  set({ link: await (await db()).get('meta', 'link') })
  let last = getSnapshot().all
  subscribe(() => {
    const { all } = getSnapshot()
    if (all !== last && !state.busy) poke(5000)
    last = all
  })
  addEventListener('online', () => poke(0))
  document.addEventListener('visibilitychange', () => {
    // Send the latest words before a phone puts the app to sleep.
    if (state.link && (document.visibilityState === 'visible' || due < Infinity)) void run()
  })
  setInterval(() => document.visibilityState === 'visible' && navigator.onLine && poke(0), 60_000)
  if (state.link) void run()
}
