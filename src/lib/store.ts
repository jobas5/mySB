// All entries live in memory for instant search and links, and every change is
// written to IndexedDB on this device.
import { db, dbNow } from './db'
import { cleanTitle, findLinks, findTags, renameLinks, titleKey } from './text'
import type { Entry } from './types'

export interface Mention {
  key: string
  title: string
  entries: Entry[]
}

export interface Snapshot {
  all: Map<string, Entry>
  /** Newest first, without deleted entries. */
  journal: Entry[]
  /** Pages that have their own notes, by title key. */
  pages: Map<string, Entry>
  /** Every linked title and who links to it, by title key. */
  mentions: Map<string, Mention>
  tags: Map<string, { tag: string; entries: Entry[] }>
  deleted: Entry[]
}

const EMPTY: Snapshot = {
  all: new Map(),
  journal: [],
  pages: new Map(),
  mentions: new Map(),
  tags: new Map(),
  deleted: [],
}

let snap = EMPTY
const listeners = new Set<() => void>()
const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('mysb')
;(channel as { unref?: () => void } | undefined)?.unref?.()

// Links and tags are only re-read for entries that changed.
const parsed = new WeakMap<Entry, { links: Map<string, string>; tags: string[] }>()
export function parse(e: Entry) {
  let p = parsed.get(e)
  if (!p) {
    const links = new Map<string, string>()
    for (const l of findLinks(e.body)) if (!links.has(titleKey(l.target))) links.set(titleKey(l.target), l.target)
    p = { links, tags: findTags(e.body) }
    parsed.set(e, p)
  }
  return p
}

const newest = (a: Entry, b: Entry) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt)

export function index(all: Map<string, Entry>): Snapshot {
  const live = [...all.values()].filter((e) => !e.deletedAt)
  const journal = live.filter((e) => e.kind === 'journal').sort(newest)
  const pageList = live.filter((e) => e.kind === 'page')
  const pages = new Map(pageList.map((e) => [titleKey(e.title), e]))
  const mentions: Snapshot['mentions'] = new Map()
  const tags: Snapshot['tags'] = new Map()
  for (const e of [...journal, ...pageList]) {
    const p = parse(e)
    for (const [key, title] of p.links) {
      let m = mentions.get(key)
      if (!m) mentions.set(key, (m = { key, title: pages.get(key)?.title ?? title, entries: [] }))
      m.entries.push(e)
    }
    for (const tag of p.tags) {
      let t = tags.get(tag.toLowerCase())
      if (!t) tags.set(tag.toLowerCase(), (t = { tag, entries: [] }))
      t.entries.push(e)
    }
  }
  const deleted = [...all.values()].filter((e) => e.deletedAt).sort((a, b) => b.deletedAt! - a.deletedAt!)
  return { all, journal, pages, mentions, tags, deleted }
}

function commit(changed: Entry[], removed: string[] = []) {
  const all = new Map(snap.all)
  for (const e of changed) all.set(e.id, e)
  for (const id of removed) all.delete(id)
  snap = index(all)
  listeners.forEach((f) => f())
}

export const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export const getSnapshot = () => snap

export async function load() {
  const rows = await (await db()).getAll('entries')
  snap = index(new Map(rows.map((e) => [e.id, e])))
  listeners.forEach((f) => f())
}

if (channel)
  channel.onmessage = async (ev: MessageEvent<string[]>) => {
    const d = await db()
    const rows = await Promise.all(ev.data.map((id) => d.get('entries', id)))
    commit(
      rows.filter((e) => e !== undefined),
      ev.data.filter((_, i) => !rows[i]),
    )
  }

/** Save entries together: either all of them are written or none. */
export async function save(entries: Entry[], drop: string[] = []) {
  if (!entries.length && !drop.length) return
  const before = snap.all
  commit(entries, drop)
  try {
    // No waiting before the write: the window may be closing.
    const tx = (dbNow() ?? (await db())).transaction('entries', 'readwrite')
    const puts: Promise<unknown>[] = entries.map((e) => tx.store.put(e))
    for (const id of drop) puts.push(tx.store.delete(id))
    tx.commit()
    await Promise.all([...puts, tx.done])
  } catch (err) {
    // Put back what is really stored, unless a newer edit has replaced it.
    const undo = entries.filter((e) => snap.all.get(e.id) === e)
    commit(
      [...undo.map((e) => e.id), ...drop].flatMap((id) => before.get(id) ?? []),
      undo.filter((e) => !before.has(e.id)).map((e) => e.id),
    )
    throw err
  }
  channel?.postMessage([...entries.map((e) => e.id), ...drop])
}

const touch = (e: Entry, patch: Partial<Entry>): Entry => ({ ...e, ...patch, updatedAt: Date.now() })

export const trash = (e: Entry) => save([touch(e, { deletedAt: Date.now() })])

export function restore(e: Entry) {
  let title = e.title
  // A new page may have taken the title in the meantime.
  if (e.kind === 'page') title = freeTitle(title)
  return save([touch(e, { deletedAt: undefined, title })])
}

export function freeTitle(title: string): string {
  let t = title
  for (let n = 2; snap.pages.has(titleKey(t)); n++) t = `${title} (${n})`
  return t
}

/** Delete for good, along with photos no other entry uses. */
export async function purge(entries: Entry[]) {
  const ids = new Set(entries.map((e) => e.id))
  const used = new Set([...snap.all.values()].filter((e) => !ids.has(e.id)).flatMap((e) => e.photos))
  const tx = (await db()).transaction(['entries', 'photos'], 'readwrite')
  for (const e of entries) {
    void tx.objectStore('entries').delete(e.id)
    for (const p of e.photos) if (!used.has(p)) void tx.objectStore('photos').delete(p)
  }
  await tx.done
  commit([], [...ids])
  channel?.postMessage([...ids])
}

/** Rename a page and every link to it. Returns the title now in use. */
export async function renamePage(from: string, wanted: string): Promise<string> {
  const to = cleanTitle(wanted)
  if (!to || to === from) return from
  const key = titleKey(from)
  if (titleKey(to) !== key && (snap.pages.has(titleKey(to)) || snap.mentions.has(titleKey(to))))
    throw new Error(`A page called “${to}” already exists.`)
  const changed = new Map<string, Entry>()
  for (const e of snap.mentions.get(key)?.entries ?? []) changed.set(e.id, touch(e, { body: renameLinks(e.body, from, to) }))
  const page = snap.pages.get(key)
  if (page) changed.set(page.id, touch(changed.get(page.id) ?? page, { title: to }))
  await save([...changed.values()])
  return to
}
