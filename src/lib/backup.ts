import { strFromU8, strToU8, unzip, zip, type AsyncZippable } from 'fflate'
import { readAppleEntry } from './apple'
import { db } from './db'
import { filePath, fromMarkdown, toMarkdown } from './markdown'
import { addPhoto } from './photos'
import { freeTitle, getSnapshot, save } from './store'
import { titleKey } from './text'
import type { Entry, Photo } from './types'

const TYPES: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }

/** A zip of Markdown files and photos that Obsidian can open as a vault. */
export async function exportZip(): Promise<Blob> {
  const files: AsyncZippable = {}
  const taken = new Set<string>()
  const wanted = new Set<string>()
  for (const e of getSnapshot().all.values()) {
    if (e.deletedAt) continue
    let path = filePath(e)
    if (taken.has(path.toLowerCase())) path = path.replace(/\.md$/, ` ${e.id}.md`)
    taken.add(path.toLowerCase())
    files[path] = strToU8(toMarkdown(e))
    e.photos.forEach((p) => wanted.add(p))
  }
  const d = await db()
  for (const name of wanted) {
    const p = await d.get('photos', name)
    if (p) files[`photos/${name}`] = [new Uint8Array(await p.blob.arrayBuffer()), { level: 0 }]
  }
  const data = await new Promise<Uint8Array>((ok, no) => zip(files, (err, out) => (err ? no(err) : ok(out))))
  return new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}

type Files = Record<string, Uint8Array>

const open = async (file: Blob): Promise<Files> => {
  const input = new Uint8Array(await file.arrayBuffer())
  return new Promise((ok, no) => unzip(input, (err, out) => (err ? no(new Error('This isn’t a mySB backup or an Apple Journal export.')) : ok(out))))
}

/** An Apple Journal export that has been read but not saved yet. */
export interface AppleImport {
  entries: { entry: Entry; images: string[]; other: number; secret: boolean }[]
  /** Entries imported earlier. They are left as they are now. */
  known: number
  unreadable: number
  /** Photos in Apple's HEIC format that this browser can't open. */
  heic: number
  files: Files
}

/** A steady id, so importing the same export again adds nothing twice. */
async function steadyId(name: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`apple-journal:${name.normalize('NFC')}`)))
  const hex = [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

const bytes = (s: string) => new TextEncoder().encode(s)
/** Some zip tools don't mark names as UTF-8, and emoji then arrive as separate bytes. */
function realName(name: string): string {
  if (/[^\0-\xff]/.test(name) || !/[\x80-\xff]/.test(name)) return name
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(name, (c) => c.charCodeAt(0)))
  } catch {
    return name
  }
}
const garbled = (name: string) => String.fromCharCode(...bytes(name))

/** The files of an Apple Journal export, or nothing if it's something else. */
export async function readImport(file: Blob): Promise<{ apple: AppleImport } | { backup: Files }> {
  const files = await open(file)
  const paths = Object.keys(files).filter((p) => /(^|\/)Entries\/[^/]+\.html$/i.test(p) && !p.startsWith('__MACOSX/') && !/\/\._[^/]*$/.test(p))
  if (!paths.length) return { backup: files }

  const { all } = getSnapshot()
  const base = (p: string) => realName(p.split('/').pop()!)
  // The index lists the newest entry first. That gives the order within a day.
  const index = Object.keys(files).find((p) => /(^|\/)index\.html$/i.test(p) && !p.startsWith('__MACOSX/'))
  const order = new Map(
    [...(index ? strFromU8(files[index]) : '').matchAll(/href="Entries\/([^"]+)"/g)].map((m, i) => {
      let name = m[1].replace(/&amp;/g, '&')
      try {
        name = decodeURIComponent(name)
      } catch {
        // Not encoded.
      }
      return [name.normalize('NFC'), i] as const
    }),
  )
  const place = (p: string) => order.get(base(p).normalize('NFC')) ?? Infinity
  paths.sort((a, b) => (place(b) === place(a) ? (a < b ? -1 : 1) : place(b) > place(a) ? 1 : -1))

  const out: AppleImport = { entries: [], known: 0, unreadable: 0, heic: 0, files }
  const perDay = new Map<string, number>()
  const now = Date.now()
  for (const p of paths) {
    const a = readAppleEntry(strFromU8(files[p]), base(p))
    if (!a) {
      out.unreadable++
      continue
    }
    const n = perDay.get(a.day) ?? 0
    perDay.set(a.day, n + 1)
    const id = await steadyId(base(p))
    // Imports made before names were repaired used the garbled name.
    if (all.has(id) || all.has(await steadyId(garbled(base(p))))) {
      out.known++
      continue
    }
    const { day, title, body, images, other, secret } = a
    // The export has no times, so entries start at noon.
    const date = `${day}T12:${String(Math.min(n, 59)).padStart(2, '0')}`
    out.entries.push({ entry: { id, kind: 'journal', title, date, body, photos: [], createdAt: new Date(date).getTime(), updatedAt: now }, images, other, secret })
  }
  const pictures = picturesIn(files)
  const heic = out.entries.flatMap((e) => e.images).flatMap((n) => (pictures.has(n) && isHeic(files[pictures.get(n)!]) ? [pictures.get(n)!] : []))
  if (heic.length && !(await opens(files[heic[0]]))) out.heic = heic.length
  return { apple: out }
}

const picturesIn = (files: Files) =>
  new Map(Object.keys(files).flatMap((p) => (/(^|\/)Resources\//i.test(p) && !p.startsWith('__MACOSX/') ? [[p.split('/').pop()!, p] as const] : [])))

/** Apple Journal gives HEIC pictures the ending .jpeg, so look at the contents. */
export const isHeic = (d: Uint8Array) => /^ftyp(hei|hev|mif1|msf1)/.test(String.fromCharCode(...d.subarray(4, 12)))

async function opens(data: Uint8Array): Promise<boolean> {
  try {
    ;(await createImageBitmap(new Blob([data as Uint8Array<ArrayBuffer>]))).close()
    return true
  } catch {
    return false
  }
}

/** Saves the chosen entries. Returns the days with an attachment that couldn't be kept. */
export async function saveApple(from: AppleImport, ids: Set<string>): Promise<{ added: number; lost: string[] }> {
  const pictures = picturesIn(from.files)
  const lost: string[] = []
  const write: Entry[] = []
  for (const { entry, images, other } of from.entries) {
    if (!ids.has(entry.id)) continue
    const photos: string[] = []
    for (let i = 0; i < other; i++) lost.push(entry.date)
    for (const name of images) {
      const path = pictures.get(name)
      try {
        if (!path) throw new Error('missing')
        photos.push(await addPhoto(new Blob([from.files[path] as Uint8Array<ArrayBuffer>])))
      } catch {
        lost.push(entry.date)
      }
    }
    write.push({ ...entry, photos })
  }
  await save(write)
  return { added: write.length, lost }
}

export interface ImportResult {
  added: number
  updated: number
  unchanged: number
  skippedFiles: number
}

/** Merge a backup in. The newer version of an entry wins; nothing is deleted. */
export async function importZip(file: Blob | Files): Promise<ImportResult> {
  const files = file instanceof Blob ? await open(file) : file
  const result: ImportResult = { added: 0, updated: 0, unchanged: 0, skippedFiles: 0 }
  const incoming = new Map<string, Entry>()
  const photos: Photo[] = []
  for (const [path, data] of Object.entries(files)) {
    if (path.endsWith('/') || path.startsWith('__MACOSX/')) continue
    const name = path.split('/').pop()!
    if (name.startsWith('.')) continue
    const type = TYPES[/\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? '']
    if (type) photos.push({ name, blob: new Blob([data as Uint8Array<ArrayBuffer>], { type }), width: 0, height: 0 })
    else {
      const e = name.endsWith('.md') ? fromMarkdown(strFromU8(data)) : undefined
      if (e) incoming.set(e.id, e)
      else result.skippedFiles++
    }
  }
  if (!incoming.size) throw new Error('This isn’t a mySB backup or an Apple Journal export.')

  const { all, pages } = getSnapshot()
  const write: Entry[] = []
  const titles = new Set<string>()
  for (const e of incoming.values()) {
    const mine = all.get(e.id)
    if (mine && !mine.deletedAt && mine.updatedAt >= e.updatedAt) {
      result.unchanged++
      continue
    }
    let entry = e
    const category = e.kind === 'category' && getSnapshot().categories.get(titleKey(e.title))
    if (category && category.made.some((m) => m.id !== e.id)) {
      result.unchanged++
      continue
    }
    if (e.kind === 'page') {
      const same = pages.get(titleKey(e.title))
      if (same && same.id !== e.id) {
        if (same.body === e.body) {
          result.unchanged++
          continue
        }
        entry = { ...e, title: freeTitle(`${e.title} (imported)`) }
      }
      if (titles.has(titleKey(entry.title))) entry = { ...entry, title: `${entry.title} ${e.id.slice(0, 8)}` }
      titles.add(titleKey(entry.title))
    }
    write.push(entry)
    if (mine) result.updated++
    else result.added++
  }

  // Photos first, so no entry ever points at a photo that isn't there yet.
  const needed = new Set(write.flatMap((e) => e.photos))
  const d = await db()
  for (const p of photos) if (needed.has(p.name) && !(await d.getKey('photos', p.name))) await d.put('photos', p)
  await save(write)
  return result
}
