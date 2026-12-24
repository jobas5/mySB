import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { matches, titleKey } from '../lib/text'
import { MOODS, type Entry, type Mood } from '../lib/types'
import { Card, formatMonth } from './Card'
import { CategoryList, CategoryTools, useSelection } from './Categories'
import { go, newEntry, pageHref, tagHref, useStore } from './hooks'
import { MoodFace, moodName } from './icons'

const STEP = 30
const lengths = new Map<string, number>()

/** Shows long lists a screenful at a time, and remembers how far you got. */
function Cards({ id, entries, children }: { id: string; entries: Entry[]; children: (shown: Entry[]) => ReactNode }) {
  const [n, setN] = useState(lengths.get(id) ?? STEP)
  const end = useRef<HTMLDivElement>(null)
  const more = n < entries.length
  useEffect(() => {
    lengths.set(id, n)
    if (!more) return
    const io = new IntersectionObserver((x) => x.some((y) => y.isIntersecting) && setN(n + STEP), { rootMargin: '1200px' })
    io.observe(end.current!)
    return () => io.disconnect()
  }, [id, n, more])
  return (
    <>
      {children(entries.slice(0, n))}
      {more && <div ref={end} />}
    </>
  )
}

/** The journal, one category of it, or (`null`) the entries without a category. */
export function Timeline({ category }: { category?: string | null }) {
  const { journal, categories } = useStore()
  const found = category ? categories.get(titleKey(category)) : undefined
  const none = useMemo(() => journal.filter((e) => !e.category), [journal])
  const entries = category === undefined ? journal : category === null ? none : (found?.entries ?? [])
  const { button, bar, props } = useSelection(entries)
  if (!journal.length && !categories.size)
    return (
      <div className="empty">
        <h1>Start with today</h1>
        <p>
          Write what happened, add a photo, or note how you feel. Put a person, place or idea in <span className="md-link">[[double brackets]]</span> and
          mySB collects every day you mention it.
        </p>
        <button className="primary" onClick={() => newEntry()}>
          Write your first entry
        </button>
      </div>
    )
  return (
    <div className="column">
      <header className="head">
        <h1>{category === undefined ? (categories.size ? 'All entries' : 'Journal') : category === null ? 'No category' : (found?.name ?? category)}</h1>
        <div className="actions">
          {category && <CategoryTools name={category} />}
          {button}
        </div>
      </header>
      <CategoryList at={category} row />
      {!entries.length && <p className="quiet">{category ? 'Nothing here yet. Write a new entry, or select entries in your journal and set their category.' : 'Every entry has a category.'}</p>}
      <Cards id={`journal/${category}`} entries={entries}>
        {(shown) => {
          const months = Map.groupBy(shown, (e) => e.date.slice(0, 7))
          return [...months.values()].map((list) => (
            <section key={list[0].date.slice(0, 7)}>
              <h2 className="month">{formatMonth(list[0].date)}</h2>
              {list.map((e) => (
                <Card key={e.id} entry={e} {...props(e)} />
              ))}
            </section>
          ))
        }}
      </Cards>
      {bar}
    </div>
  )
}

export function Pages() {
  const { pages, mentions, tags } = useStore()
  const list = useMemo(() => {
    const all = new Map<string, { title: string; count: number; notes: boolean }>()
    for (const [k, m] of mentions) all.set(k, { title: m.title, count: m.entries.length, notes: pages.has(k) })
    for (const [k, p] of pages) if (!all.has(k)) all.set(k, { title: p.title, count: 0, notes: true })
    return [...all.values()].sort((a, b) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base', numeric: true }))
  }, [pages, mentions])
  const tagList = [...tags.values()].sort((a, b) => b.entries.length - a.entries.length || a.tag.localeCompare(b.tag))

  if (!list.length && !tagList.length)
    return (
      <div className="empty">
        <h1>No pages yet</h1>
        <p>
          Pages appear when you link to them. Type <span className="md-link">[[</span> in an entry and add a name, such as a person, a place or a project.
        </p>
        <button className="primary" onClick={() => newEntry()}>
          New entry
        </button>
      </div>
    )
  return (
    <div className="column">
      <h1>Pages</h1>
      {list.length > 0 && (
        <ul className="rows">
          {list.map((p) => (
            <li key={titleKey(p.title)}>
              <a href={pageHref(p.title)}>
                <span>{p.title}</span>
                <small>{p.count ? `${p.count} ${p.count === 1 ? 'mention' : 'mentions'}` : 'Notes only'}</small>
              </a>
            </li>
          ))}
        </ul>
      )}
      {tagList.length > 0 && (
        <>
          <h2 className="month">Tags</h2>
          <div className="chips">
            {tagList.map((t) => (
              <a key={t.tag} href={tagHref(t.tag)}>
                #{t.tag} <small>{t.entries.length}</small>
              </a>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export function TagView({ tag }: { tag: string }) {
  const entries = useStore().tags.get(tag.toLowerCase())?.entries ?? []
  return (
    <div className="column">
      <h1>#{tag}</h1>
      {!entries.length && <p className="quiet">Nothing uses this tag anymore.</p>}
      <Cards id={'tag/' + tag} entries={entries}>
        {(shown) => shown.map((e) => <Card key={e.id} entry={e} year around={'#' + tag} />)}
      </Cards>
    </div>
  )
}

export function Search({ query }: { query: string }) {
  const { journal, pages, mentions } = useStore()
  const [q, setQ] = useState(query)
  const [mood, setMood] = useState<Mood>()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  const typed = q.trim()
  const found = useMemo(() => {
    if (!typed && !mood) return []
    return [...journal, ...pages.values()].filter((e) => (!mood || e.mood === mood) && (!typed || matches(e, typed)))
  }, [journal, pages, typed, mood])
  // Linked names without notes of their own are worth finding too.
  const names = typed && !mood ? [...mentions.values()].filter((m) => !pages.has(m.key) && matches({ title: m.title, body: '' }, typed)) : []
  const total = found.length + names.length
  const { button, bar, props } = useSelection(found)

  return (
    <div className="column">
      <header className="head">
        <h1>Search</h1>
        <div className="actions">{button}</div>
      </header>
      <input
        ref={input}
        type="search"
        className="find"
        placeholder="Words or #tags"
        aria-label="Search your journal"
        value={q}
        onChange={(ev) => {
          setQ(ev.target.value)
          go('/search/' + encodeURIComponent(ev.target.value), true)
        }}
      />
      <div className="moods" role="group" aria-label="Filter by mood">
        {MOODS.map((m) => (
          <button key={m} aria-pressed={mood === m} onClick={() => setMood(mood === m ? undefined : m)}>
            <MoodFace mood={m} />
            {moodName[m]}
          </button>
        ))}
      </div>
      {(typed || mood) && (
        <p className="quiet" role="status">
          {total ? `${total} ${total === 1 ? 'result' : 'results'}` : 'Nothing found. Try fewer or shorter words.'}
        </p>
      )}
      {names.length > 0 && (
        <ul className="rows">
          {names.map((m) => (
            <li key={m.key}>
              <a href={pageHref(m.title)}>
                <span>{m.title}</span>
                <small>{`${m.entries.length} ${m.entries.length === 1 ? 'mention' : 'mentions'}`}</small>
              </a>
            </li>
          ))}
        </ul>
      )}
      <Cards key={typed + mood} id={`search/${typed}/${mood}`} entries={found}>
        {(shown) => shown.map((e) => <Card key={e.id} entry={e} year around={typed.split(/\s+/)[0]} {...props(e)} />)}
      </Cards>
      {bar}
    </div>
  )
}
