// How an entry is written as a Markdown file. Obsidian can open the result,
// and phase 2 will sync these same files.
import { isMood, type Entry } from './types'

const EMBED = /^!\[\[([^\]\n]+)\]\]$/

export function toMarkdown(e: Entry): string {
  const head = [`id: ${e.id}`, `kind: ${e.kind}`]
  if (e.title) head.push(`title: ${JSON.stringify(e.title)}`)
  if (e.kind === 'journal') head.push(`date: ${e.date}`)
  if (e.mood) head.push(`mood: ${e.mood}`)
  head.push(`created: ${new Date(e.createdAt).toISOString()}`, `updated: ${new Date(e.updatedAt).toISOString()}`)
  // Last, where versions of mySB without categories also keep it.
  if (e.category) head.push(`category: ${JSON.stringify(e.category)}`)
  if (e.icon) head.push(`icon: ${JSON.stringify(e.icon)}`)
  if (e.extra) head.push(e.extra)
  const photos = e.photos.map((p) => `![[${p}]]`).join('\n')
  return `---\n${head.join('\n')}\n---\n${photos ? photos + '\n\n' : ''}${e.body}`
}

function scalar(raw: string): string {
  const v = raw.trim()
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v))
    } catch {
      return v
    }
  }
  if (v.length > 1 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'")
  return v
}

/** Reads a file written by toMarkdown. Returns undefined if it isn't one. */
export function fromMarkdown(text: string): Entry | undefined {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(src)
  if (!m) return
  const known = new Map<string, string>()
  const isCategory = /^kind:\s*category\s*$/m.test(m[1])
  const extra: string[] = []
  let inExtra = false
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z]+):\s*(.*)$/.exec(line)
    if (kv && ['id', 'kind', 'title', 'date', 'mood', 'created', 'updated', isCategory ? 'icon' : 'category'].includes(kv[1])) {
      known.set(kv[1], scalar(kv[2]))
      inExtra = false
    } else if (line.trim() && (inExtra || !/^\s/.test(line))) {
      extra.push(line)
      inExtra = true
    }
  }
  const id = known.get('id')
  if (!id || !/^[A-Za-z0-9-]{1,64}$/.test(id)) return
  const kind = isCategory ? 'category' : known.get('kind') === 'page' ? 'page' : 'journal'
  const title = known.get('title') ?? ''
  const date = known.get('date') ?? ''
  if (kind !== 'journal' && !title) return
  if (kind === 'journal' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(date)) return

  const lines = src.slice(m[0].length).split('\n')
  const photos: string[] = []
  while (lines.length) {
    const p = EMBED.exec(lines[0])
    if (!p) break
    photos.push(p[1])
    lines.shift()
  }
  if (photos.length && lines[0] === '') lines.shift()
  const mood = known.get('mood')
  const created = Date.parse(known.get('created') ?? '') || Date.now()
  return {
    id,
    kind,
    title,
    date: kind === 'journal' ? date : '',
    mood: isMood(mood) ? mood : undefined,
    category: known.get('category') || undefined,
    icon: known.get('icon') || undefined,
    body: lines.join('\n'),
    photos,
    createdAt: created,
    updatedAt: Date.parse(known.get('updated') ?? '') || created,
    extra: extra.length ? extra.join('\n') : undefined,
  }
}

/** Journal files are named by date and id, pages and categories by title. */
export function filePath(e: Entry): string {
  if (e.kind === 'journal') return `journal/${e.date.slice(0, 4)}/${e.date.slice(0, 10)}-${e.id.slice(0, 8)}.md`
  const safe = e.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+|[. ]+$/g, '').slice(0, 120)
  return `${e.kind === 'page' ? 'pages' : 'categories'}/${safe || e.id}.md`
}
