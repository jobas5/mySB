// All entries live in memory for instant search and links, and every change is
// written to IndexedDB on this device.
import { db, dbNow } from './db'
import { fromMarkdown, toMarkdown } from './markdown'
import { cleanTitle, findLinks, findTags, renameLinks, titleKey } from './text'
import { blankEntry, type Entry } from './types'

export interface Mention {
  key: string
  title: string
  entries: Entry[]
}

export interface Category {
  key: string
  name: string
  icon?: string
  entries: Entry[]
  /** Where the name and icon are kept. Two devices can each have made one. */
  made: Entry[]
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
  /** By category key, in the order they were made. */
  categories: Map<string, Category>
  deleted: Entry[]
}

const EMPTY: Snapshot = {
  all: new Map(),
  journal: [],
  pages: new Map(),
  mentions: new Map(),
  tags: new Map(),
  categories: new Map(),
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
  const categories: Snapshot['categories'] = new Map()
  const made = live.filter((e) => e.kind === 'category').sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  for (const m of made) {
    const key = titleKey(m.title)
    const c = categories.get(key)
    if (c) c.made.push(m)
    else categories.set(key, { key, name: m.title, icon: m.icon, entries: [], made: [m] })
  }
  for (const e of journal) {
    if (!e.category) continue
    const key = titleKey(e.category)
    let c = categories.get(key)
    if (!c) categories.set(key, (c = { key, name: e.category, entries: [], made: [] }))
    c.entries.push(e)
  }
  const deleted = [...all.values()].filter((e) => e.deletedAt && e.kind !== 'category').sort((a, b) => b.deletedAt! - a.deletedAt!)
  return { all, journal, pages, mentions, tags, categories, deleted }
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

/** An older version of mySB kept a category it didn't know among the extra lines. */
const withCategory = (e: Entry): Entry => {
  if (e.category || !e.extra || !/^category:/m.test(e.extra)) return e
  const read = fromMarkdown(toMarkdown(e))
  return read ? { ...e, category: read.category, extra: read.extra } : e
}

export async function load() {
  const rows = await (await db()).getAll('entries')
  snap = index(new Map(rows.map((e) => [e.id, withCategory(e)])))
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

export const cleanCategory = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, 40)

/** Entries as they were before a change to categories. */
export interface Before {
  changed: Entry[]
  dropped: Entry[]
}

/** Makes a category, or gives an existing one an icon. Returns its name. */
export async function addCategory(wanted: string, icon?: string): Promise<string> {
  const name = cleanCategory(wanted)
  const has = snap.categories.get(titleKey(name))
  if (has?.made.length) throw new Error(`“${has.name}” already exists.`)
  const now = Date.now()
  const last = Math.max(0, ...[...snap.categories.values()].flatMap((c) => c.made.map((m) => m.createdAt)))
  await save([{ ...blankEntry(crypto.randomUUID()), kind: 'category', date: '', title: has?.name ?? name, icon, createdAt: Math.max(now, last + 1), updatedAt: now }])
  return has?.name ?? name
}

/** Puts entries in a category, or in none. Returns them as they were, for undo. */
export async function setCategory(ids: Iterable<string>, name?: string): Promise<Before> {
  // Use the spelling that is already there.
  const to = (name && (snap.categories.get(titleKey(name))?.name ?? cleanCategory(name))) || undefined
  const changed = [...ids].flatMap((id) => snap.all.get(id) ?? []).filter((e) => e.kind === 'journal' && !e.deletedAt && e.category !== to)
  await save(changed.map((e) => touch(e, { category: to })))
  return { changed, dropped: [] }
}

/** Gives a category a new name and icon. If the name exists, the two become one. */
export async function editCategory(from: string, wanted: string, icon?: string): Promise<string> {
  const c = snap.categories.get(titleKey(from))
  const name = cleanCategory(wanted)
  if (!c || !name) return from
  const other = titleKey(name) === c.key ? undefined : snap.categories.get(titleKey(name))
  const to = other?.name ?? name
  const entries = c.entries.filter((e) => e.category !== to).map((e) => touch(e, { category: to }))
  if (other) await save(entries, c.made.map((m) => m.id))
  else {
    if (!c.made.length) await addCategory(c.name)
    const made = snap.categories.get(c.key)!.made
    await save([...entries, ...made.map((m) => touch(m, { title: to, icon }))])
  }
  return to
}

/** Removes a category. Its entries stay in the journal. */
export async function removeCategory(name: string): Promise<Before> {
  const c = snap.categories.get(titleKey(name))
  if (!c) return { changed: [], dropped: [] }
  await save(c.entries.map((e) => touch(e, { category: undefined })), c.made.map((m) => m.id))
  return { changed: c.entries, dropped: c.made }
}

/** Gives entries back the category they had, keeping other edits made since. */
export function undoCategory({ changed, dropped }: Before) {
  const back = changed.flatMap((old) => {
    const e = snap.all.get(old.id)
    return e ? [touch(e, { category: old.category })] : []
  })
  return save([...back, ...dropped.map((m) => touch(m, {}))])
}
