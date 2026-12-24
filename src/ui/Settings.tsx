import { useEffect, useRef, useState } from 'react'
import { exportZip, importZip, readImport, saveApple, type AppleImport } from '../lib/backup'
import { purge, restore } from '../lib/store'
import { localStamp, type Entry } from '../lib/types'
import { formatDay } from './Card'
import { LockPanel } from './Lock'
import { useStore } from './hooks'
import { SyncPanel } from './SyncPanel'
import { useSync } from '../sync/sync'
import { failed, toast } from './toast'

const many = (n: number, one: string, more: string) => `${n.toLocaleString('en')} ${n === 1 ? one : more}`

export function Settings({ note }: { note: string }) {
  const { link, vault } = useSync()
  const { journal, pages, deleted } = useStore()
  const [safe, setSafe] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState<Entry[]>()
  const [apple, setApple] = useState<AppleImport>()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const file = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const appleDialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    void navigator.storage?.persisted?.().then(setSafe)
  }, [journal])
  useEffect(() => {
    if (sure) dialog.current?.showModal()
  }, [sure])
  useEffect(() => {
    if (apple) appleDialog.current?.showModal()
  }, [apple])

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
      const read = await readImport(f)
      if ('apple' in read) {
        const a = read.apple
        if (a.entries.length) {
          setPicked(new Set(a.entries.filter((e) => !e.secret).map((e) => e.entry.id)))
          setApple(a)
        } else toast(`Nothing new. ${many(a.known, 'entry is', 'entries are')} already here or in Recently Deleted.`, { stay: true })
        setBusy(false)
        return
      }
      const r = await importZip(read.backup)
      const skipped = r.skippedFiles ? ` ${many(r.skippedFiles, 'file wasn’t', 'files weren’t')} recognized.` : ''
      toast(`Added ${r.added}, updated ${r.updated}, already here ${r.unchanged}.${skipped}`, { stay: true })
    } catch (err) {
      failed(err, 'Nothing was imported.')
    }
    setBusy(false)
  }

  async function importApple(a: AppleImport) {
    setBusy(true)
    try {
      const r = await saveApple(a, picked)
      const left = a.entries.length - r.added
      const days = [...new Set(r.lost)].map((d) => formatDay(d, true)).join('; ')
      toast(
        `Added ${many(r.added, 'entry', 'entries')}.${left ? ` Left out ${left}.` : ''}${r.lost.length ? ` ${many(r.lost.length, 'video or attachment', 'videos or attachments')} couldn’t be added (${days}).` : ''}${a.unreadable ? ` ${many(a.unreadable, 'file', 'files')} couldn’t be read.` : ''}`,
        { stay: true },
      )
    } catch (err) {
      failed(err, 'Nothing was imported.')
    }
    setBusy(false)
  }

  const secrets = apple?.entries.filter((e) => e.secret) ?? []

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
      <LockPanel />
      <section className="panel">
        <h2>Backup and import</h2>
        <p>A backup is a zip of Markdown files and photos. You can also open the unzipped folder in Obsidian.</p>
        <p>To bring in Apple Journal, export your entries there, right-click the exported folder in Finder, choose Compress, and import the zip.</p>
        <div className="actions">
          <button className="primary" disabled={busy || !(journal.length + pages.size)} onClick={exportAll}>
            Export backup
          </button>
          <button disabled={busy} onClick={() => file.current?.click()}>
            Import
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
      {apple && (
        <dialog ref={appleDialog} className="ask wide" onClose={() => setApple(undefined)} aria-labelledby="apple">
          <h2 id="apple">Import {many(apple.entries.length, 'entry', 'entries')} from Apple Journal?</h2>
          {apple.known > 0 && <p>{many(apple.known, 'entry is', 'entries are')} already here and won’t change.</p>}
          {apple.heic > 0 && (
            <p>
              <strong>{many(apple.heic, 'photo', 'photos')} won’t be added,</strong> because this browser can’t open Apple’s HEIC format. To keep them, cancel and import in Safari on your Mac.
            </p>
          )}
          {secrets.length > 0 && (
            <>
              <p>
                {many(secrets.length, 'entry mentions', 'entries mention')} a password, code or account. Entries aren’t encrypted{link ? ', and GitHub keeps old versions even after you delete them' : ''}. Select the ones you want to import anyway.
              </p>
              <ul className="picks">
                {secrets.map(({ entry: e }) => (
                  <li key={e.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={picked.has(e.id)}
                        onChange={(ev) => {
                          const next = new Set(picked)
                          if (ev.target.checked) next.add(e.id)
                          else next.delete(e.id)
                          setPicked(next)
                        }}
                      />
                      <span>
                        {e.title || 'Untitled'}
                        <small>{formatDay(e.date, true)}</small>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
          <form method="dialog" className="actions">
            <button>Cancel</button>
            <button className="primary" disabled={!picked.size} onClick={() => void importApple(apple)}>
              Import {picked.size}
            </button>
          </form>
        </dialog>
      )}
      {sure && (
        <dialog ref={dialog} className="ask" onClose={() => setSure(undefined)} aria-labelledby="ask">
          <h2 id="ask">Delete {sure.length === 1 ? 'this' : `these ${sure.length} items`} for good?</h2>
          <p>
            {link
              ? `The text and photos are erased from this device and removed from your repository. GitHub still keeps earlier versions in the repository’s history.${vault ? ' Photos in your Cloudflare storage are erased a day or more after they were added.' : ''}`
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
