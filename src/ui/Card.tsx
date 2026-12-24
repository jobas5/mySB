import { excerpt, findLinks, pieces, titleKey } from '../lib/text'
import type { Entry } from '../lib/types'
import { Badge } from './Categories'
import { categoryHref, entryHref, pageHref, tagHref } from './hooks'
import { Icon, MoodFace, moodName } from './icons'
import { Mosaic } from './Photos'

const day = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric' })
const dayYear = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
const month = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' })
export const formatDay = (date: string, year = false) => (year ? dayYear : day).format(new Date(date))
export const formatMonth = (date: string) => month.format(new Date(date))

export function Inline({ text }: { text: string }) {
  return pieces(text).map((p, i) =>
    p.kind === 'text' ? (
      p.text
    ) : p.kind === 'link' ? (
      <a key={i} className="md-link" href={pageHref(p.target)}>
        {p.text}
      </a>
    ) : (
      <a key={i} className="md-tag" href={tagHref(p.text)}>
        #{p.text}
      </a>
    ),
  )
}

/** The first link to a page, as typed, so a preview can show that part. */
const linkText = (e: Entry, key?: string) => {
  const l = key && findLinks(e.body).find((x) => titleKey(x.target) === key)
  return l ? e.body.slice(l.from, l.to) : undefined
}

interface CardProps {
  entry: Entry
  year?: boolean
  around?: string
  linkKey?: string
  /** While selecting: whether this entry is chosen, and what a click does. */
  chosen?: boolean
  onChoose?: (range: boolean) => void
}

export function Card({ entry, year, around, linkKey, chosen, onChoose }: CardProps) {
  const when = entry.kind === 'journal' ? formatDay(entry.date, year) : 'Page'
  const text = excerpt(entry.body, 320, linkText(entry, linkKey) ?? around)
  return (
    <article className={`card${onChoose ? ' choosing' : ''}`}>
      {onChoose ? (
        <button className="cover" aria-pressed={chosen} aria-label={`Select ${entry.title || when}`} onClick={(ev) => onChoose(ev.shiftKey)}>
          <Icon name="check" />
        </button>
      ) : (
        <a className="cover" href={entryHref(entry)} aria-label={`Open ${entry.title || when}`} />
      )}
      {entry.photos.length > 0 && <Mosaic names={entry.photos} alt={`Photo from ${when}`} />}
      {(entry.title || text) && (
        <div className="words">
          {entry.title && <h3>{entry.title}</h3>}
          {text && (
            <p>
              <Inline text={text} />
            </p>
          )}
        </div>
      )}
      <footer>
        {entry.kind === 'journal' ? <time dateTime={entry.date}>{when}</time> : <span>{when}</span>}
        <span className="marks">
          {entry.category && (
            <a className="category" href={categoryHref(entry.category)}>
              <Badge name={entry.category} />
              <span>{entry.category}</span>
            </a>
          )}
          {entry.mood && (
            <span className="felt">
              <MoodFace mood={entry.mood} />
              {moodName[entry.mood]}
            </span>
          )}
        </span>
      </footer>
    </article>
  )
}
