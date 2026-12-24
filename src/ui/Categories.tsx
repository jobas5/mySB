import { useEffect, useRef, useState } from 'react'
import { addCategory, cleanCategory, editCategory, removeCategory, setCategory, undoCategory, type Category } from '../lib/store'
import { titleKey } from '../lib/text'
import type { Entry } from '../lib/types'
import { categoryHref, go, useStore } from './hooks'
import { Icon } from './icons'
import { failed, toast } from './toast'

const count = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`
const ICONS = [...new Intl.Segmenter().segment('📔🦋🗂️🔑🛏️⚛️🎓🌷🎈🚲💃📷🏆📚🧳⛳✈️💼🏠❤️🌱💡🎯📝🧠💻🎵🎨🎮🍜☕🏃🏋️⚽🙏💰🛒🎉🐾🌙☀️🌊⛰️👥👶💬🔬🩺🚗⭐')].map((x) => x.segment)
/** The first whole character, so an emoji made of several parts stays in one piece. */
const firstOf = (s: string) => [...new Intl.Segmenter().segment(s.trim())][0]?.segment

/** The same name always gets the same colour, on every device. */
function hue(name: string): number {
  let h = 0
  for (const c of titleKey(name)) h = (h * 31 + c.codePointAt(0)!) >>> 0
  return (h % 12) * 30
}

/** A category's icon, or its first letter until it has one. */
export function Badge({ name, icon }: { name: string; icon?: string }) {
  const { categories } = useStore()
  const shown = icon ?? categories.get(titleKey(name))?.icon
  return (
    <i className={`badge${shown ? '' : ' letter'}`} aria-hidden="true" style={{ '--hue': hue(name) } as React.CSSProperties}>
      {shown ?? firstOf(name)?.toUpperCase()}
    </i>
  )
}

/** Name and icon, for a new category or an existing one. */
function CategoryForm({ of, onDone, onCancel }: { of?: Category; onDone: (name: string) => void; onCancel: () => void }) {
  const { categories } = useStore()
  const [name, setName] = useState(of?.name ?? '')
  const [icon, setIcon] = useState(of?.icon)
  const [error, setError] = useState('')
  const clean = cleanCategory(name)
  const other = categories.get(titleKey(clean))
  const joins = of && other && other.key !== of.key
  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault()
        if (!clean) return
        ;(of ? editCategory(of.name, clean, icon) : addCategory(clean, icon)).then(onDone, (err) => setError(err instanceof Error ? err.message : String(err)))
      }}
    >
      <div className="add">
        <Badge name={clean || '·'} icon={icon} />
        <input className="field" autoFocus value={name} maxLength={40} placeholder="Name" aria-label="Category name" onChange={(ev) => (setName(ev.target.value), setError(''))} />
      </div>
      <div className="icons" role="group" aria-label="Icon">
        {ICONS.map((i) => (
          <button type="button" key={i} aria-pressed={icon === i} onClick={() => setIcon(icon === i ? undefined : i)}>
            {i}
          </button>
        ))}
      </div>
      <label className="other">
        Another emoji
        <input className="field" value={icon && !ICONS.includes(icon) ? icon : ''} onChange={(ev) => setIcon(firstOf(ev.target.value))} />
      </label>
      {joins && <p>“{other.name}” already exists. The two will be combined, and you can’t undo this.</p>}
      {error && <p className="warn" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="primary" disabled={!clean}>
          {joins ? 'Combine' : of ? 'Save' : 'Add category'}
        </button>
      </div>
    </form>
  )
}

export function CategoryDialog({ of, onDone, onClose }: { of?: Category; onDone?: (name: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} className="ask" onClose={onClose} aria-labelledby="category-dialog">
      <h2 id="category-dialog">{of ? 'Edit category' : 'New category'}</h2>
      <CategoryForm
        of={of}
        onCancel={() => dialog.current?.close()}
        onDone={(name) => {
          dialog.current?.close()
          onDone?.(name)
        }}
      />
    </dialog>
  )
}

/** `now`: the category in use, undefined for none, `null` when the chosen entries differ. */
export function CategoryPicker({ now, title, onPick, onClose }: { now?: string | null; title: string; onPick: (name?: string) => void; onClose: () => void }) {
  const { categories } = useStore()
  const [adding, setAdding] = useState(!categories.size)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  const pick = (to?: string) => {
    dialog.current?.close()
    onPick(to)
  }
  return (
    <dialog ref={dialog} className="ask" onClose={onClose} aria-labelledby="pick-category">
      <h2 id="pick-category">{adding ? 'New category' : title}</h2>
      {adding ? (
        <CategoryForm onDone={pick} onCancel={() => (categories.size ? setAdding(false) : dialog.current?.close())} />
      ) : (
        <>
          <ul className="options">
            {[...categories.values()].map((c) => {
              const on = !!now && titleKey(now) === c.key
              return (
                <li key={c.key}>
                  <button aria-pressed={on} onClick={() => pick(c.name)}>
                    <Badge name={c.name} />
                    <span>{c.name}</span>
                    {on && <Icon name="check" />}
                  </button>
                </li>
              )
            })}
            <li>
              <button aria-pressed={now === undefined} onClick={() => pick()}>
                <i className="badge none" />
                <span>No category</span>
                {now === undefined && <Icon name="check" />}
              </button>
            </li>
          </ul>
          <div className="actions">
            <button onClick={() => dialog.current?.close()}>Cancel</button>
            <button className="primary" onClick={() => setAdding(true)}>
              New category
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}

/** Every category: a list in the sidebar, or a row above the journal on a phone. */
export function CategoryList({ at, row }: { at?: string | null; row?: boolean }) {
  const { categories, journal } = useStore()
  const [adding, setAdding] = useState(false)
  const list = useRef<HTMLElement>(null)
  useEffect(() => {
    const here = list.current?.querySelector<HTMLElement>('[aria-current]')
    if (row && list.current && here) list.current.scrollLeft = here.offsetLeft - list.current.clientWidth / 2 + here.clientWidth / 2
  }, [at, row])
  const none = journal.filter((e) => !e.category).length
  const here = (on: boolean) => (on ? 'page' : undefined)
  return (
    <section className={row ? 'categories row' : 'categories'} aria-label="Categories" ref={list}>
      {!row && (
        <header>
          <h2>Categories</h2>
          <button aria-label="New category" title="New category" onClick={() => setAdding(true)}>
            <Icon name="plus" />
          </button>
        </header>
      )}
      {categories.size > 0 && (
        <a href="#/" aria-current={here(at === undefined)}>
          <Icon name="journal" />
          <span>All entries</span>
          <small>{journal.length}</small>
        </a>
      )}
      {[...categories.values()].map((c) => (
        <a key={c.key} href={categoryHref(c.name)} title={c.name} aria-current={here(!!at && titleKey(at) === c.key)}>
          <Badge name={c.name} />
          <span>{c.name}</span>
          <small>{c.entries.length}</small>
        </a>
      ))}
      {categories.size > 0 && none > 0 && (
        <a href="#/uncategorized" aria-current={here(at === null)}>
          <i className="badge none" />
          <span>No category</span>
          <small>{none}</small>
        </a>
      )}
      {row && (
        <button onClick={() => setAdding(true)} aria-label="New category">
          <Icon name="plus" />
          {!categories.size && <span>Add a category</span>}
        </button>
      )}
      {adding && <CategoryDialog onDone={(name) => go('/category/' + encodeURIComponent(name))} onClose={() => setAdding(false)} />}
    </section>
  )
}

export function CategoryTools({ name }: { name: string }) {
  const c = useStore().categories.get(titleKey(name))
  const [editing, setEditing] = useState(false)
  if (!c) return null

  async function remove() {
    try {
      const before = await removeCategory(name)
      go('/', true)
      const n = before.changed.length
      toast(`“${c!.name}” was removed.${n ? ` Its ${count(n)} stayed in your journal.` : ''}`, {
        action: 'Undo',
        run: () => void undoCategory(before).catch((err) => failed(err, 'The category couldn’t be restored.')),
      })
    } catch (err) {
      failed(err, 'The category couldn’t be removed.')
    }
  }

  return (
    <>
      <button onClick={() => setEditing(true)}>Edit</button>
      <button onClick={() => void remove()}>Remove</button>
      {editing && <CategoryDialog of={c} onDone={(now) => go('/category/' + encodeURIComponent(now), true)} onClose={() => setEditing(false)} />}
    </>
  )
}

/** Choose several entries in a list and give them one category. */
export function useSelection(entries: Entry[]) {
  const [ids, setIds] = useState<Set<string>>()
  const [picking, setPicking] = useState(false)
  const last = useRef<string>(undefined)
  const usable = entries.filter((e) => e.kind === 'journal')
  const chosen = usable.filter((e) => ids?.has(e.id))

  function toggle(id: string, range: boolean) {
    const next = new Set(ids)
    const [a, b] = [usable.findIndex((e) => e.id === last.current), usable.findIndex((e) => e.id === id)]
    const on = !next.has(id)
    const some = range && a >= 0 ? usable.slice(Math.min(a, b), Math.max(a, b) + 1).map((e) => e.id) : [id]
    for (const x of some)
      if (on) next.add(x)
      else next.delete(x)
    last.current = id
    setIds(next)
  }

  async function move(to?: string) {
    try {
      const before = await setCategory(chosen.map((e) => e.id), to)
      const n = before.changed.length
      setIds(new Set())
      if (!n) return toast('Nothing to change.')
      toast(`${count(n)} ${to ? `moved to “${to}”` : 'now without a category'}.`, {
        action: 'Undo',
        run: () => void undoCategory(before).catch((err) => failed(err, 'This couldn’t be undone.')),
      })
    } catch (err) {
      failed(err, 'The category wasn’t changed.')
    }
  }

  const same = chosen.length > 0 && chosen.every((e) => e.category === chosen[0].category)
  const all = usable.length > 0 && chosen.length === usable.length
  return {
    button: usable.length > 0 && !ids && <button onClick={() => setIds(new Set())}>Select</button>,
    props: (e: Entry) => (ids && e.kind === 'journal' ? { chosen: ids.has(e.id), onChoose: (range: boolean) => toggle(e.id, range) } : {}),
    bar: ids && (
      <div className="selection" role="toolbar" aria-label="Selected entries">
        <span role="status">{chosen.length ? `${chosen.length} selected` : 'Choose entries'}</span>
        <button onClick={() => setIds(new Set(all ? [] : usable.map((e) => e.id)))}>{all ? 'Clear' : `All ${usable.length}`}</button>
        <button className="primary" disabled={!chosen.length} onClick={() => setPicking(true)}>
          Set category
        </button>
        <button aria-label="Stop selecting" title="Stop selecting" onClick={() => setIds(undefined)}>
          <Icon name="close" />
        </button>
        {picking && <CategoryPicker title={`Category for ${count(chosen.length)}`} now={same ? chosen[0].category : null} onPick={(to) => void move(to)} onClose={() => setPicking(false)} />}
      </div>
    ),
  }
}
