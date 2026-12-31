import { useRef, useState } from 'react'
import { renamePage, trash, restore } from '../lib/store'
import { normTitle, titleKey } from '../lib/text'
import { blankEntry } from '../lib/types'
import { Card } from './Card'
import { Editor, type EditorHandle } from './Editor'
import { Status, Toolbar } from './EntryView'
import { back, go, useDraft, useStore } from './hooks'
import { Icon } from './icons'
import { Title } from './Title'
import { failed, toast } from './toast'

export function PageView({ title: raw }: { title: string }) {
  const { pages, mentions } = useStore()
  const key = titleKey(raw)
  const page = pages.get(key)
  const title = page?.title ?? mentions.get(key)?.title ?? normTitle(raw)
  // Remount when notes appear, are deleted or are restored, so the draft follows them.
  const [made] = useState(() => crypto.randomUUID())
  const id = page?.id ?? made
  return <Notes key={id} id={id} title={title} />
}

function Notes({ id, title }: { id: string; title: string }) {
  const { all, mentions } = useStore()
  const { draft, update, flush, state, stored } = useDraft(() => {
    const e = all.get(id)
    return e ?? { ...blankEntry(id), kind: 'page', title, date: '' }
  })
  const [name, setName] = useState(title)
  const editor = useRef<EditorHandle>(null)
  const from = (mentions.get(titleKey(title))?.entries ?? []).filter((e) => e.id !== id)
  const live = stored && !stored.deletedAt

  async function rename() {
    if (name.trim() === title) return setName(title)
    try {
      await flush()
      const to = await renamePage(title, name)
      setName(to)
      if (to !== title) {
        go('/page/' + encodeURIComponent(to), true)
        toast('Page renamed. Links to it were updated.')
      }
    } catch (err) {
      setName(title)
      failed(err, 'The page wasn’t renamed.')
    }
  }

  async function del() {
    await flush()
    const e = { ...draft, updatedAt: Date.now() }
    try {
      await trash(e)
    } catch (err) {
      return failed(err, 'These notes couldn’t be deleted.')
    }
    toast('Notes moved to Recently Deleted.', { action: 'Undo', run: () => void restore(e).catch((err) => failed(err, 'These notes couldn’t be restored.')) })
    back()
  }

  return (
    <div className="column">
      <div className="sheet page">
        <header className="bar">
          <button aria-label="Back" title="Back" onClick={back}>
            <Icon name="back" />
          </button>
          <Status state={state} />
          {live && (
            <button aria-label="Delete page notes" title="Delete page notes" onClick={del}>
              <Icon name="trash" />
            </button>
          )}
        </header>
        <Title
          aria-label="Page name"
          value={name}
          onText={setName}
          onBlur={() => void rename()}
          onKeyDown={(ev) => {
            if (ev.nativeEvent.isComposing) return
            if (ev.key !== 'Enter') return
            ev.preventDefault()
            ev.currentTarget.blur()
          }}
        />
        <Editor ref={editor} value={draft.body} onChange={(body) => update({ body, title })} label="Page notes" hint="Add notes about this page" />
        <div className="dock">
          <Toolbar editor={editor} />
        </div>
      </div>
      <h2 className="month">{from.length ? `Mentioned ${from.length === 1 ? 'once' : `in ${from.length} entries`}` : 'Not mentioned yet'}</h2>
      {!from.length && <p className="quiet">Link here from any entry by typing [[{title}]].</p>}
      {from.map((e) => (
        <Card key={e.id} entry={e} year linkKey={titleKey(title)} />
      ))}
    </div>
  )
}
