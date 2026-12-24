// Reads the HTML files that Apple Journal exports (Entries/*.html).

export interface AppleEntry {
  /** YYYY-MM-DD */
  day: string
  title: string
  body: string
  /** Picture file names in Resources, in the order they appear. */
  images: string[]
  /** Videos, audio and other attachments mySB can't show. */
  other: number
  /** The text mentions a password, PIN, key or account. */
  secret: boolean
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, d, x, n) => (d || x ? String.fromCodePoint(d ? Number(d) : parseInt(x, 16)) : (NAMED[n] ?? all)))
const clean = (s: string) => decode(s).replace(/[\u200b\ufeff]/g, '').replace(/[\s\u00a0]/g, ' ')

const SECRET = /pass ?(word|code)|kata ?sandi|\bpass\b|\bpwd?\b|\bpin\b|\botp\b|recovery (key|code)|seed phrase|api[ _-]?key|secret|token|\b(sk-|ghp_|akia|aiza)\w{10}|\b(\d{4}[ -]?){3}\d{4}\b/i
const SECRET_TITLE = /account|akun|log ?in|user ?name/i

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'ma[yi]', 'jun', 'jul', 'a[ug][gut]', 'sep', 'o[ck]t', 'nov', 'de[cs]']
/** Apple uses the date as the title of entries that have none. */
function isJustTheDate(title: string, day: string) {
  const [y, m, d] = day.split('-').map(Number)
  const month = `${MONTHS[m - 1]}\\p{L}*\\.?`
  return new RegExp(`^(0?${d} ${month} ${y}|${month} 0?${d},? ${y})$`, 'iu').test(title)
}

interface Look {
  bold?: boolean
  italic?: boolean
  strike?: boolean
  href?: string
}
interface Run extends Look {
  text: string
}

/** The export describes bold and italic in a style sheet, as classes. */
function looks(html: string): Map<string, Look> {
  const map = new Map<string, Look>()
  for (const [, tag, name, css] of html.matchAll(/\b(span|p|li)\.([\w-]+)\s*\{([^}]*)\}/g))
    map.set(`${tag}.${name}`, {
      bold: /font(-weight)?:[^;]*\b(bold|[6-9]00)\b/.test(css) || undefined,
      italic: /font(-style)?:[^;]*\bitalic\b/.test(css) || undefined,
      strike: /line-through/.test(css) || undefined,
    })
  return map
}

function toLine(runs: Run[]): string {
  const same = (a: Run, b: Run) => a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.href === b.href
  const joined: Run[] = []
  for (const r of runs) {
    const last = joined.at(-1)
    if (last && (same(last, r) || !r.text.trim())) last.text += r.text
    else joined.push({ ...r })
  }
  return joined
    .map(({ text, bold, italic, strike, href }) => {
      const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!
      if (!core) return text
      let t = core
      if (href && href !== core && /^(https?|mailto):/i.test(href)) t = `[${core.replace(/[[\]]/g, '\\$&')}](${href.replace(/[()\s]/g, encodeURIComponent)})`
      if (strike) t = `~~${t}~~`
      if (italic) t = `*${t}*`
      if (bold) t = `**${t}**`
      return before + t + after
    })
    .join('')
}

export function readAppleEntry(html: string, fileName: string): AppleEntry | undefined {
  const day = /^(\d{4}-\d\d-\d\d)/.exec(fileName)?.[1]
  const start = html.search(/<body[\s>]/i)
  if (!day || start < 0) return
  const classes = looks(html.slice(0, start))
  const images: string[] = []
  const lines: string[] = []
  let other = 0
  let title = ''
  let where: 'before' | 'title' | 'body' = 'before'
  let runs: Run[] | undefined
  let prefix = ''
  const open: { tag: string; look: Look }[] = []
  const lists: { ordered: boolean; next: number }[] = []
  // An attachment: its captions and controls aren't part of the text.
  let divs = 0
  let item: { depth: number; images: number } | undefined

  const endLine = () => {
    if (!runs) return
    const text = toLine(runs).replace(/\n$/, '')
    lines.push(...(prefix ? [prefix + text.trim().replace(/\n/g, ' ')] : text.split('\n').map((l) => l.replace(/^ {4,}/, '   ').trimEnd())))
    runs = undefined
    prefix = ''
  }

  for (const [all, slash, name, attrs] of html.slice(start).matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</gi)) {
    if (!name) {
      if (all.startsWith('<!--') || item) continue
      if (where === 'title') title += clean(all)
      else if (where === 'body' && runs) {
        const look: Look = Object.assign({}, ...open.map((o) => o.look))
        runs.push({ ...look, text: clean(all) })
      }
      continue
    }
    const tag = name.toLowerCase()
    const attr = (n: string) => {
      const m = new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs)
      return m ? decode(m[1] ?? m[2]) : ''
    }
    if (tag === 'div') {
      if (slash) {
        if (item && divs === item.depth) {
          if (images.length === item.images) other++
          item = undefined
        }
        divs--
        if (where === 'title') where = 'before'
      } else {
        divs++
        const cls = ` ${attr('class')} `
        if (cls.includes(' gridItem ') && !item) item = { depth: divs, images: images.length }
        else if (cls.includes(' title ')) where = 'title'
        else if (cls.includes(' bodyText ')) where = 'body'
      }
      continue
    }
    if (tag === 'img' && item) {
      const file = decodeURIComponent(attr('src')).split('/').pop()
      if (file) images.push(file)
      continue
    }
    if (item || where !== 'body') continue

    if (tag === 'br') runs?.push({ text: '\n' })
    else if (tag === 'ul' || tag === 'ol') {
      if (slash) lists.pop()
      else lists.push({ ordered: tag === 'ol', next: Number(attr('start')) || 1 })
    } else if (slash) {
      const at = open.findLastIndex((o) => o.tag === tag)
      if (at >= 0) open.splice(at)
      if (tag === 'p' || tag === 'li') endLine()
    } else {
      if (tag === 'p' || tag === 'li') {
        endLine()
        runs = []
        const list = lists.at(-1)
        if (tag === 'li') prefix = '    '.repeat(Math.max(0, lists.length - 1)) + (list?.ordered ? `${list.next++}. ` : '- ')
      }
      const look: Look = { ...classes.get(`${tag}.${attr('class')}`) }
      if (tag === 'b' || tag === 'strong') look.bold = true
      if (tag === 'i' || tag === 'em') look.italic = true
      if (tag === 'a') look.href = attr('href')
      open.push({ tag, look: Object.fromEntries(Object.entries(look).filter(([, v]) => v)) })
    }
  }
  endLine()

  title = title.replace(/\s+/g, ' ').trim()
  const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '')
  return {
    day,
    title: isJustTheDate(title, day) ? '' : title,
    body,
    images,
    other,
    secret: SECRET.test(`${title}\n${body}`) || SECRET_TITLE.test(title),
  }
}
