// Pure text helpers: wiki links, tags, search and excerpts.

export interface WikiLink {
  target: string
  label: string
  from: number
  to: number
}

const LINK = /(!?)\[\[([^[\]\n|#]+)(#[^[\]\n|]*)?(?:\|([^[\]\n]*))?\]\]/g
const TAG = /(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_][\p{L}\p{N}_/-]*)/gu

/** Blank out code (same length) so links and tags inside it are ignored. */
export function maskCode(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  return text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|$(?![\s\S]))/gm, blank).replace(/`[^`\n]+`/g, blank)
}

export function normTitle(title: string): string {
  return title.normalize('NFC').trim().replace(/\s+/g, ' ')
}

/** Key used to decide whether two titles are the same page. */
export function titleKey(title: string): string {
  return normTitle(title).toLowerCase()
}

export function findLinks(text: string): WikiLink[] {
  const out: WikiLink[] = []
  for (const m of maskCode(text).matchAll(LINK)) {
    if (m[1]) continue // ![[embed]]
    const target = normTitle(m[2])
    if (!target) continue
    out.push({ target, label: m[4]?.trim() || target, from: m.index, to: m.index + m[0].length })
  }
  return out
}

export function findTags(text: string): string[] {
  // Links are blanked too, so [[Page#heading]] never counts as a tag.
  const clean = maskCode(text).replace(LINK, (s) => ' '.repeat(s.length))
  const seen = new Map<string, string>()
  for (const m of clean.matchAll(TAG)) {
    const tag = m[2].replace(/[/-]+$/, '')
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag)
  }
  return [...seen.values()]
}

/** Point every link at `from` to `to`, keeping headings and custom labels. */
export function renameLinks(text: string, from: string, to: string): string {
  const key = titleKey(from)
  let out = ''
  let at = 0
  for (const m of maskCode(text).matchAll(LINK)) {
    if (m[1] || titleKey(m[2]) !== key) continue
    const start = m.index + 2
    out += text.slice(at, start) + to
    at = start + m[2].length
  }
  return out + text.slice(at)
}

/** Titles can't contain characters that would break a [[link]]. */
export function cleanTitle(title: string): string {
  return normTitle(title.replace(/[[\]|#\n]/g, ' '))
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export interface Searchable {
  title: string
  body: string
}

/** Every word must match somewhere. `#tag` words must match a tag. */
export function matches(entry: Searchable, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return false
  const text = fold(entry.title + '\n' + entry.body)
  let tags: string[] | undefined
  return words.every((w) => {
    if (w.length > 1 && w[0] === '#') {
      tags ??= findTags(entry.body).map(fold)
      return tags.some((t) => t.startsWith(w.slice(1)))
    }
    return text.includes(w)
  })
}

/** Remove Markdown markers for previews. Links and tags stay as typed. */
export function plain(body: string): string {
  return body
    .replace(/^(```|~~~).*$/gm, '')
    .replace(/!\[\[[^\]\n]*\]\]/g, '')
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/(^|[^[])\[([^[\]\n]+)\]\([^)\n]*\)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?/gm, '$1• ')
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[\s(])([*_])(?=\S)([^*_\n]+?)(?<=\S)\2(?=$|[\s).,!?;:])/gm, '$1$3')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Cut a preview to about `max` characters, without cutting through a link. */
export function excerpt(body: string, max = 320, around?: string): string {
  const text = plain(body)
  if (text.length <= max) return text
  let start = 0
  if (around) {
    const hit = text.toLowerCase().indexOf(around.toLowerCase())
    if (hit > max * 0.6) start = text.lastIndexOf(' ', hit - max * 0.3) + 1
  }
  let end = start + max
  for (const l of findLinks(text)) {
    if (l.from < start && l.to > start) start = l.from
    if (l.from < end && l.to > end) end = l.to
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end)
    if (space > start + max * 0.6 && !findLinks(text).some((l) => l.from < space && l.to > space)) end = space
  }
  return (start > 0 ? '… ' : '') + text.slice(start, end).trim() + (end < text.length ? ' …' : '')
}

export type Piece = { kind: 'text' | 'tag'; text: string } | { kind: 'link'; text: string; target: string }

/** Split preview text into plain text, links and tags for rendering. */
export function pieces(text: string): Piece[] {
  const marks: { from: number; to: number; piece: Piece }[] = findLinks(text).map((l) => ({
    from: l.from,
    to: l.to,
    piece: { kind: 'link', text: l.label, target: l.target },
  }))
  const noLinks = text.replace(LINK, (s) => ' '.repeat(s.length))
  for (const m of noLinks.matchAll(TAG)) {
    const from = m.index + m[1].length
    marks.push({ from, to: from + 1 + m[2].length, piece: { kind: 'tag', text: m[2] } })
  }
  marks.sort((a, b) => a.from - b.from)
  const out: Piece[] = []
  let at = 0
  for (const m of marks) {
    if (m.from > at) out.push({ kind: 'text', text: text.slice(at, m.from) })
    out.push(m.piece)
    at = m.to
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) })
  return out
}

/** Titles matching what was typed: starts with it, then a word does, then contains it. */
export function rankTitles(titles: string[], typed: string, max = 30): string[] {
  const q = fold(typed.trim())
  const score = (t: string) => {
    const at = fold(t).indexOf(q)
    return at < 0 ? 3 : at === 0 ? 0 : /[\p{L}\p{N}]/u.test(fold(t)[at - 1]) ? 2 : 1
  }
  return titles
    .map((t) => ({ t, s: score(t) }))
    .filter((x) => x.s < 3)
    .sort((a, b) => a.s - b.s || a.t.localeCompare(b.t, 'en', { sensitivity: 'base', numeric: true }))
    .slice(0, max)
    .map((x) => x.t)
}
