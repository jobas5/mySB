import { strFromU8, strToU8, unzip, zip, type AsyncZippable } from 'fflate'
import { db } from './db'
import { filePath, fromMarkdown, toMarkdown } from './markdown'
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

export interface ImportResult {
  added: number
  updated: number
  unchanged: number
  skippedFiles: number
}

/** Merge a backup in. The newer version of an entry wins; nothing is deleted. */
export async function importZip(file: Blob): Promise<ImportResult> {
  const input = new Uint8Array(await file.arrayBuffer())
  const files = await new Promise<Record<string, Uint8Array>>((ok, no) =>
    unzip(input, (err, out) => (err ? no(new Error('This file isn’t a mySB backup.')) : ok(out))),
  )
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
  if (!incoming.size) throw new Error('This file isn’t a mySB backup.')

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
