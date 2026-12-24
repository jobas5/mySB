import { useRef, useState } from 'react'
import { addPhoto, removeUnusedPhoto } from '../lib/photos'
import { parse, restore, trash } from '../lib/store'
import { blankEntry, MOODS } from '../lib/types'
import { formatDay } from './Card'
import { Badge, CategoryPicker } from './Categories'
import { Editor, tools, type EditorHandle } from './Editor'
import { back, entryHref, pageHref, startIn, useDraft, useStore, type SaveState } from './hooks'
import { Icon, MoodFace, moodName } from './icons'
import { PhotoStrip } from './Photos'
import { failed, toast } from './toast'

export function Status({ state }: { state: SaveState }) {
  const words = { idle: '', saving: 'Saving…', saved: 'Saved', failed: 'Not saved' }[state]
  return <span className={`status ${state}`}>{words}</span>
}

export function Toolbar({ editor, onPhotos }: { editor: React.RefObject<EditorHandle | null>; onPhotos?: (f: File[]) => void }) {
  const file = useRef<HTMLInputElement>(null)
  return (
    <div className="tools" role="toolbar" aria-label="Formatting">
      {onPhotos && (
        <>
          <button aria-label="Add photos" title="Add photos" onClick={() => file.current?.click()}>
            <Icon name="photo" />
          </button>
          <input
            ref={file}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(ev) => {
              onPhotos([...(ev.target.files ?? [])])
              ev.target.value = ''
            }}
          />
        </>
      )}
      {tools.map((t) => (
        // Keep the phone keyboard open while a tool is used.
        <button key={t.icon} aria-label={t.label} title={t.label} onPointerDown={(ev) => ev.preventDefault()} onClick={() => editor.current?.run(t)}>
          <Icon name={t.icon} />
        </button>
      ))}
    </div>
  )
}

export function EntryView({ id }: { id: string }) {
  const { all, mentions } = useStore()
  const [isNew] = useState(() => !all.has(id))
  const { draft, update, flush, state, stored } = useDraft(() => all.get(id) ?? { ...blankEntry(id), category: startIn.get(id) })
  const [picking, setPicking] = useState(false)
  const editor = useRef<EditorHandle>(null)
  const photos = useRef(draft.photos)
  photos.current = draft.photos
  const [adding, setAdding] = useState(0)

  const setPhotos = (next: string[]) => {
    photos.current = next
    update({ photos: next })
  }

  async function add(files: File[]) {
    for (const f of files) {
      setAdding((n) => n + 1)
      try {
        setPhotos([...photos.current, await addPhoto(f)])
      } catch (err) {
        failed(err, `“${f.name}” wasn’t added.`)
      } finally {
        setAdding((n) => n - 1)
      }
    }
    void flush()
  }

  function remove(name: string) {
    const at = photos.current.indexOf(name)
    setPhotos(photos.current.filter((p) => p !== name))
    let undone = false
    toast('Photo removed.', {
      action: 'Undo',
      run: () => {
        undone = true
        setPhotos(photos.current.toSpliced(at, 0, name))
        void flush()
      },
    })
    setTimeout(() => {
      if (!undone) void removeUnusedPhoto(name)
    }, 9000)
  }

  async function del() {
    await flush()
    const e = { ...draft, updatedAt: Date.now() }
    try {
      await trash(e)
    } catch (err) {
      return failed(err, 'This entry couldn’t be deleted.')
    }
    toast('Moved to Recently Deleted.', { action: 'Undo', run: () => void restore(e).catch((err) => failed(err, 'This entry couldn’t be restored.')) })
    back()
  }

  if (stored?.deletedAt)
    return (
      <div className="empty">
        <h1>This entry was deleted</h1>
        <p>It’s still in Recently Deleted, so you can bring it back.</p>
        <button className="primary" onClick={() => void restore(stored).catch((err) => failed(err, 'This entry couldn’t be restored.'))}>
          Restore entry
        </button>
      </div>
    )

  const links = [...parse(draft).links].map(([key, title]) => ({
    key,
    title: mentions.get(key)?.title ?? title,
    others: (mentions.get(key)?.entries ?? []).filter((e) => e.id !== id),
  }))

  return (
    <div className={links.length ? 'split' : 'column'}>
      <div className="sheet">
        <header className="bar">
          <button aria-label="Back" title="Back" onClick={back}>
            <Icon name="back" />
          </button>
          <Status state={state} />
          {stored && (
            <button aria-label="Delete entry" title="Delete entry" onClick={del}>
              <Icon name="trash" />
            </button>
          )}
        </header>
        <div className="facts">
        <label className="when">
          <span>{formatDay(draft.date, true)}</span>
          <input
            type="datetime-local"
            aria-label="Date and time"
            value={draft.date}
            onChange={(ev) => ev.target.value && update({ date: ev.target.value.slice(0, 16) })}
          />
        </label>
          <button className="category" aria-haspopup="dialog" onClick={() => setPicking(true)}>
            {draft.category ? <Badge name={draft.category} /> : <i className="badge none" />}
            <span>{draft.category ?? 'Add category'}</span>
          </button>
        </div>
        {picking && <CategoryPicker title="Category" now={draft.category} onPick={(category) => update({ category })} onClose={() => setPicking(false)} />}
        <input
          className="title"
          placeholder="Title"
          aria-label="Title"
          value={draft.title}
          onChange={(ev) => update({ title: ev.target.value })}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter' && !ev.nativeEvent.isComposing) {
              ev.preventDefault()
              editor.current?.focus()
            }
          }}
        />
        <PhotoStrip names={draft.photos} onRemove={remove} />
        {adding > 0 && <p className="quiet">Adding photo…</p>}
        <Editor
          ref={editor}
          value={draft.body}
          onChange={(body) => update({ body })}
          onFiles={add}
          autoFocus={isNew}
          label="Entry"
          hint="What happened today?"
        />
        <div className="dock">
          <div className="moods" role="group" aria-label="Mood">
            {MOODS.map((m) => (
              <button key={m} aria-pressed={draft.mood === m} title={moodName[m]} onClick={() => update({ mood: draft.mood === m ? undefined : m })}>
                <MoodFace mood={m} />
                <span>{moodName[m]}</span>
              </button>
            ))}
          </div>
          <Toolbar editor={editor} onPhotos={add} />
        </div>
      </div>
      {links.length > 0 && (
        <aside aria-label="Connections">
          <h2>Connections</h2>
          {links.map((l) => (
            <section key={l.key}>
              <a className="md-link" href={pageHref(l.title)}>
                {l.title}
              </a>
              {l.others.length === 0 && <p>First mention</p>}
              <ul>
                {l.others.slice(0, 3).map((e) => (
                  <li key={e.id}>
                    <a href={entryHref(e)}>
                      {e.kind === 'journal' ? formatDay(e.date, true) : e.title}
                      {e.kind === 'journal' && e.title && <small>{e.title}</small>}
                    </a>
                  </li>
                ))}
              </ul>
              {l.others.length > 3 && <a href={pageHref(l.title)}>{`See all ${l.others.length}`}</a>}
            </section>
          ))}
        </aside>
      )}
    </div>
  )
}
