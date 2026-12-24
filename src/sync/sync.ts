// Runs the sync engine at the right moments and tells the screens how it's going.
import { useSyncExternalStore } from 'react'
import { db, eraseAll, type Link } from '../lib/db'
import { storePhoto } from '../lib/photos'
import { toMarkdown } from '../lib/markdown'
import { getSnapshot, save, subscribe } from '../lib/store'
import { flushAll } from '../ui/hooks'
import { toast } from '../ui/toast'
import { sync, type Device } from './engine'
import { blobSha, GitHub, request, SyncError, type Problem, type Repo } from './github'
import { WorkerVault } from './vault'

export interface SyncState {
  link?: Link
  busy: boolean
  /** What to show. A quick look that finds nothing new stays silent. */
  progress?: string
  problem?: Problem
  detail?: string
  /** Photos are kept in the owner's own storage instead of the repository. */
  vault?: boolean
  /** The main address, if this copy was opened at another one. */
  home?: string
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

let access: { token: string; until: number; app: string; photos?: boolean; home?: string } | undefined

async function login(stale?: string): Promise<NonNullable<typeof access>> {
  const good = () => access && access.token !== stale && access.until - Date.now() > 60_000
  if (good()) return access!
  // One window at a time: GitHub accepts each refresh only once.
  return navigator.locks.request('mysb-login', async () => {
    if (good()) return access!
    const res = await request(fetch, '/auth/token', { method: 'POST', cache: 'no-store', body: JSON.stringify({ stale }) }, 60_000)
    if (res.status === 401) throw new SyncError('signed-out')
    if (res.status === 502) throw new SyncError('offline')
    if (!res.ok || !res.headers.get('Content-Type')?.includes('json')) throw new SyncError('not-ready')
    access = (await res.json()) as NonNullable<typeof access>
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
    set({ vault: !!access.photos, home: access.home && access.home !== location.origin && !local ? access.home : undefined })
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
  const link: Link = { repo: repo.full_name, repoId: repo.id, branch: repo.default_branch }
  const tx = (await db()).transaction(['base', 'meta'], 'readwrite')
  void tx.objectStore('base').clear()
  void tx.objectStore('meta').put(link, 'link')
  await tx.done
  full = true
  unsure.clear()
  set({ link, problem: undefined, detail: undefined })
  await run(true)
}

/** How many entries GitHub doesn't have in their latest version. */
export async function unsent(): Promise<number> {
  const bases = state.link ? await device(state.link).bases() : new Map<string, never>()
  let n = 0
  for (const e of getSnapshot().all.values()) if (!e.deletedAt && e.kind !== 'category' && bases.get(e.id)?.hash !== (await blobSha(toMarkdown(e)))) n++
  return n
}

/** Ends the GitHub login on this device. */
export async function logout() {
  access = undefined
  await request(fetch, '/auth/logout', { method: 'POST' }, 20_000).catch(() => {})
}

/** Stops syncing. Entries stay on this device and on GitHub. */
export async function disconnect() {
  await navigator.locks.request('mysb-sync', async () => {
    const tx = (await db()).transaction(['base', 'meta'], 'readwrite')
    void tx.objectStore('base').clear()
    void tx.objectStore('meta').delete('link')
    await tx.done
  })
  set({ link: undefined, problem: undefined, detail: undefined })
  await logout()
}

/** Erases the journal on this device only. What is on GitHub stays there. */
export async function eraseDevice() {
  // Not while a sync is writing, or it would put entries back.
  await navigator.locks.request('mysb-sync', eraseAll)
  await logout()
}

// ---- Device ----

const unsure: Device['unsure'] = new Map()

const device = (link: Link): Device => ({
  unsure,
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

export async function run(asked = false): Promise<void> {
  if (asked) set({ progress: 'Syncing…' })
  clearTimeout(timer)
  timer = undefined
  due = Infinity
  if (state.busy) return
  await navigator.locks.request('mysb-sync', { ifAvailable: true }, async (lock) => {
    const link = await (await db()).get('meta', 'link')
    if (!link || !lock) {
      set({ link, progress: undefined })
      if (link) poke(5000)
      return
    }
    set({ link, busy: true })
    try {
      let vault: WorkerVault | undefined
      if ((await login()).photos) {
        if (!link.repoId) {
          link.repoId = (await github.repo(link.repo)).id
          await (await db()).put('meta', link, 'link')
        }
        vault = new WorkerVault(link.repoId, (again) => login(again ? access?.token : undefined))
      }
      const r = await sync(github, device(link), link, full, vault)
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

  // Look for entries from other devices often while someone is here, and less
  // often when the window is just left open.
  let used = Date.now()
  let looked = Date.now()
  for (const ev of ['pointerdown', 'keydown', 'focus']) addEventListener(ev, () => (used = Date.now()), { passive: true })
  setInterval(() => {
    const wait = Date.now() - used < 10 * 60_000 ? 15_000 : 60_000
    if (document.visibilityState !== 'visible' || !navigator.onLine || Date.now() - looked < wait - 500) return
    looked = Date.now()
    poke(0)
  }, 15_000)
  if (state.link) void run()
}
