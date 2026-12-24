import { useEffect, useRef, useState } from 'react'
import { exportZip, importZip } from '../lib/backup'
import { purge, restore } from '../lib/store'
import { localStamp, type Entry } from '../lib/types'
import { formatDay } from './Card'
import { useStore } from './hooks'
import { SyncPanel } from './SyncPanel'
import { useSync } from '../sync/sync'
import { failed, toast } from './toast'

const many = (n: number, one: string, more: string) => `${n.toLocaleString('en')} ${n === 1 ? one : more}`

export function Settings({ note }: { note: string }) {
  const { link } = useSync()
  const { journal, pages, deleted } = useStore()
  const [safe, setSafe] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState<Entry[]>()
  const file = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    void navigator.storage?.persisted?.().then(setSafe)
  }, [journal])
  useEffect(() => {
    if (sure) dialog.current?.showModal()
  }, [sure])

  async function exportAll() {
    setBusy(true)
    try {
      const url = URL.createObjectURL(await exportZip())
      const a = document.createElement('a')
      a.href = url
      a.download = `mySB ${localStamp().slice(0, 10)}.zip`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (err) {
      failed(err, 'The backup couldn’t be made.')
    }
    setBusy(false)
  }

  async function importFile(f?: File) {
    if (!f) return
    setBusy(true)
    try {
      const r = await importZip(f)
      const skipped = r.skippedFiles ? ` ${many(r.skippedFiles, 'file wasn’t', 'files weren’t')} recognized.` : ''
      toast(`Added ${r.added}, updated ${r.updated}, already here ${r.unchanged}.${skipped}`, { stay: true })
    } catch (err) {
      failed(err, 'Nothing was imported.')
    }
    setBusy(false)
  }

  return (
    <div className="column">
      <h1>Settings</h1>
      <section className="panel">
        <h2>Your journal</h2>
        <p>
          {many(journal.length, 'entry', 'entries')} and {many(pages.size, 'page', 'pages')} with notes, stored {link ? 'on this device and in your GitHub repository' : 'only in this browser on this device'}.
        </p>
        {safe === false && !link && (
          <p>This browser may clear them if the disk gets nearly full. Installing mySB as an app makes that less likely. Clearing browsing data for this site always deletes them, so keep a backup.</p>
        )}
      </section>
      <SyncPanel note={note} />
      <section className="panel">
        <h2>Backup</h2>
        <p>A backup is a zip of Markdown files and photos. You can also open the unzipped folder in Obsidian.</p>
        <div className="actions">
          <button className="primary" disabled={busy || !(journal.length + pages.size)} onClick={exportAll}>
            Export backup
          </button>
          <button disabled={busy} onClick={() => file.current?.click()}>
            Import backup
          </button>
          <input
            ref={file}
            type="file"
            accept=".zip,application/zip"
            hidden
            aria-label="Backup file"
            onChange={(ev) => {
              void importFile(ev.target.files?.[0])
              ev.target.value = ''
            }}
          />
        </div>
      </section>
      <section className="panel">
        <h2>Recently Deleted</h2>
        {!deleted.length && <p>Nothing here. Deleted entries stay until you remove them for good.</p>}
        <ul className="trash">
          {deleted.map((e) => (
            <li key={e.id}>
              <span>
                {e.title || e.body.trim().slice(0, 60) || 'Untitled'}
                <small>{e.kind === 'journal' ? formatDay(e.date, true) : 'Page'}</small>
              </span>
              <button onClick={() => void restore(e).catch((err) => failed(err, 'This couldn’t be restored.'))}>Restore</button>
              <button className="danger" onClick={() => setSure([e])}>
                Delete
              </button>
            </li>
          ))}
        </ul>
        {deleted.length > 1 && (
          <button className="danger" onClick={() => setSure(deleted)}>
            Delete all
          </button>
        )}
      </section>
      {sure && (
        <dialog ref={dialog} className="ask" onClose={() => setSure(undefined)} aria-labelledby="ask">
          <h2 id="ask">Delete {sure.length === 1 ? 'this' : `these ${sure.length} items`} for good?</h2>
          <p>
            {link
              ? 'The text and photos are erased from this device and removed from your repository. GitHub still keeps earlier versions in the repository’s history.'
              : 'The text and photos are erased from this device.'}{' '}
            You can’t undo this.
          </p>
          <form method="dialog" className="actions">
            <button autoFocus>Cancel</button>
            <button className="primary danger" onClick={() => void purge(sure).catch((err) => failed(err, 'This couldn’t be deleted.'))}>
              Delete for good
            </button>
          </form>
        </dialog>
      )}
    </div>
  )
}
