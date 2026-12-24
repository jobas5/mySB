import { useEffect, useState } from 'react'
import { load } from '../lib/store'
import { newEntry, go, useRoute, useScroll } from './hooks'
import { Icon, type IconName } from './icons'
import { CategoryList } from './Categories'
import { EntryView } from './EntryView'
import { PageView } from './PageView'
import { Pages, Search, TagView, Timeline } from './Lists'
import { LockScreen, useLock } from './Lock'
import { Settings } from './Settings'
import { SyncLine } from './SyncPanel'
import { startSync, useSync } from '../sync/sync'
import { Toasts } from './toast'

const nav: { to: string; names: string[]; label: string; icon: IconName }[] = [
  { to: '#/', names: ['', 'entry', 'category', 'uncategorized'], label: 'Journal', icon: 'journal' },
  { to: '#/pages', names: ['pages', 'page', 'tag'], label: 'Pages', icon: 'pages' },
  { to: '#/search', names: ['search'], label: 'Search', icon: 'search' },
  { to: '#/settings', names: ['settings'], label: 'Settings', icon: 'settings' },
]

export function App() {
  const { locked } = useLock()
  const [ready, setReady] = useState<'no' | 'yes' | 'failed'>('no')
  const start = () => {
    setReady('no')
    load().then(
      () => {
        setReady('yes')
        startSync().catch(console.error)
      },
      (err) => {
        console.error(err)
        setReady('failed')
      },
    )
  }
  useEffect(start, [])
  useEffect(() => sessionStorage.removeItem('mysb-boot'), [])

  if (ready === 'no') return null
  if (ready === 'failed')
    return (
      <div className="empty">
        <h1>Your journal couldn’t be opened</h1>
        <p>This browser is blocking storage on this device. Private windows often do this. Open mySB in a normal window, then try again.</p>
        <button className="primary" onClick={start}>
          Try again
        </button>
      </div>
    )
  // Nothing of the journal is on the page while it's locked.
  return locked ? <LockScreen /> : <Shell />
}

function Shell() {
  const { name, arg } = useRoute()
  const writing = name === 'entry'
  const category = name === 'category' ? arg : undefined
  const { problem, home } = useSync()
  useScroll(name === 'search' || name === 'settings' ? name : `${name}/${arg}`)

  useEffect(() => {
    if (name === 'new') go('/entry/' + crypto.randomUUID(), true)
  }, [name])

  useEffect(() => {
    const keys = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.code === 'KeyK') go('/search')
      else if (ev.altKey && !ev.metaKey && !ev.ctrlKey && ev.code === 'KeyN') newEntry(category)
      else return
      ev.preventDefault()
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [category])

  return (
    <div className={`app${writing ? ' writing' : ''}`}>
      <nav className="nav" aria-label="Main">
        <a className="brand" href="#/">
          <img src="/icon.svg" alt="" width="28" height="28" />
          mySB
        </a>
        {nav.map((n) => (
          <a key={n.to} href={n.to} data-problem={(n.to === '#/settings' && problem && problem !== 'offline') || undefined} aria-current={n.names.includes(name) ? 'page' : undefined} title={n.label === 'Search' ? 'Search (⌘K or Ctrl+K)' : undefined}>
            <Icon name={n.icon} />
            <span>{n.label}</span>
          </a>
        ))}
        <button className="new" onClick={() => newEntry(category)} title="New entry (Alt+N)">
          <Icon name="plus" />
          <span>New entry</span>
        </button>
        <CategoryList at={name === '' ? undefined : name === 'uncategorized' ? null : (category ?? '')} />
        <SyncLine />
      </nav>
      <main>
        {home && !writing && (
          <p className="moved">
            mySB has a new address. Your entries here are synced, so you can connect GitHub there and continue: <a href={home}>{new URL(home).host}</a>
          </p>
        )}
        {name === '' && <Timeline key="all" />}
        {category && <Timeline key={category.toLowerCase()} category={category} />}
        {name === 'uncategorized' && <Timeline key="none" category={null} />}
        {name === 'entry' && <EntryView key={arg} id={arg} />}
        {name === 'pages' && <Pages />}
        {name === 'page' && <PageView key={arg.toLowerCase()} title={arg} />}
        {name === 'tag' && <TagView tag={arg} />}
        {name === 'search' && <Search query={arg} />}
        {name === 'settings' && <Settings note={arg} />}
      </main>
      <Toasts />
    </div>
  )
}
