import { useEffect, useState } from 'react'
import { account, connect, disconnect, run, useSync, type Account, type SyncState } from '../sync/sync'
import { SyncError } from '../sync/github'
import { go } from './hooks'
import { failed } from './toast'

const problems: Record<NonNullable<SyncState['problem']>, string> = {
  offline: 'You’re offline. Changes are saved here and sync when you’re back.',
  'signed-out': 'Your GitHub sign-in has ended. Sign in again to keep syncing.',
  'not-ready': 'GitHub login isn’t set up for this copy of mySB.',
  'no-access': 'mySB can’t open your repository. Check that it still exists and is shared with mySB.',
  'slow-down': 'GitHub asked mySB to wait a little. Syncing continues by itself.',
  failed: 'Something went wrong while syncing. mySB will try again.',
}

export function ago(ms: number, now = Date.now()) {
  const m = Math.round((now - ms) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const d = new Date(ms)
  const time = d.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date(now).toDateString() ? `at ${time}` : `on ${d.toLocaleDateString('en', { month: 'long', day: 'numeric' })}`
}

/** One line for the sidebar. */
export function SyncLine() {
  const s = useSync()
  if (!s.link) return null
  const text = s.progress ? 'Syncing…' : s.problem === 'offline' ? 'Offline' : s.problem ? 'Sync needs attention' : s.link.syncedAt ? `Synced ${ago(s.link.syncedAt)}` : 'Not synced yet'
  return (
    <a className="syncline" href="#/settings" data-problem={(!s.progress && s.problem && s.problem !== 'offline') || undefined}>
      <span>{text}</span>
    </a>
  )
}

export function SyncPanel({ note }: { note: string }) {
  const s = useSync()
  const [who, setWho] = useState<Account>()
  const [step, setStep] = useState<'checking' | 'login' | 'choose' | 'not-ready' | 'offline'>('checking')
  const [picked, setPicked] = useState<string>()
  const [message] = useState(note)

  async function check() {
    setStep('checking')
    try {
      const a = await account()
      setWho(a)
      const own = a.repos.filter((r) => r.private)
      setPicked((own.find((r) => /journal|jurnal|mysb/i.test(r.full_name)) ?? own[0])?.full_name)
      setStep('choose')
    } catch (err) {
      const p = err instanceof SyncError ? err.problem : 'failed'
      setStep(p === 'not-ready' ? 'not-ready' : p === 'signed-out' ? 'login' : 'offline')
      if (p === 'failed') console.error(err)
    }
  }

  useEffect(() => {
    if (note) go('/settings', true)
  }, [note])
  useEffect(() => {
    if (!s.link) void check()
    else if (message === 'connected') void run(true)
  }, [!s.link])

  const signIn = (
    <a className="button primary" href="/auth/login">
      {s.link ? 'Sign in again' : 'Connect GitHub'}
    </a>
  )

  if (s.link)
    return (
      <section className="panel">
        <h2>Sync</h2>
        <p>
          Syncing with{' '}
          <a href={`https://github.com/${s.link.repo}`} target="_blank" rel="noreferrer">
            {s.link.repo}
          </a>
          , your private repository.{s.vault && ' Photos are kept in your Cloudflare storage.'}
        </p>
        <p role="status" className={s.problem && s.problem !== 'offline' && !s.progress ? 'warn' : undefined}>
          {s.progress ? s.progress : s.problem ? problems[s.problem] : s.link.syncedAt ? `Last synced ${ago(s.link.syncedAt)}.` : 'Not synced yet.'}
        </p>
        {s.problem === 'failed' && s.detail && !s.progress && <p>{s.detail}</p>}
        <div className="actions">
          {s.problem === 'signed-out' ? (
            signIn
          ) : (
            <button className="primary" disabled={!!s.progress} onClick={() => void run(true)}>
              Sync now
            </button>
          )}
          <button
            disabled={!!s.progress}
            onClick={() => void disconnect().then(() => setStep('login'), (err) => failed(err, 'mySB couldn’t disconnect.'))}
          >
            Disconnect
          </button>
        </div>
      </section>
    )

  const shared = who?.repos ?? []
  const usable = shared.filter((r) => r.private)
  const install = who && `https://github.com/apps/${who.app}/installations/new`
  return (
    <section className="panel">
      <h2>Sync</h2>
      {message === 'failed' && <p className="warn">GitHub login didn’t finish. Please try again.</p>}
      {message === 'cancelled' && <p className="warn">GitHub login was cancelled. Nothing was changed.</p>}
      {step === 'checking' && <p>Checking your GitHub connection…</p>}
      {step === 'not-ready' && <p>{problems['not-ready']} Your journal works on this device without it.</p>}
      {step === 'offline' && (
        <>
          <p>GitHub can’t be reached right now.</p>
          <button onClick={() => void check()}>Try again</button>
        </>
      )}
      {step === 'login' && (
        <>
          <p>Keep your journal in your own private GitHub repository, and see the same entries on your phone and laptop. mySB can only open the repository you choose.</p>
          <div className="actions">{signIn}</div>
        </>
      )}
      {step === 'choose' && who && usable.length > 0 && (
        <>
          <p>Signed in as {who.login}. Choose where to keep your journal. mySB adds folders named journal, pages and photos.</p>
          <div className="choices" role="radiogroup" aria-label="Repository">
            {usable.map((r) => (
              <label key={r.full_name}>
                <input type="radio" name="repo" checked={picked === r.full_name} onChange={() => setPicked(r.full_name)} />
                {r.full_name}
              </label>
            ))}
          </div>
          {shared.length > usable.length && <p>Public repositories aren’t shown, because anyone could read your journal there.</p>}
          <div className="actions">
            <button
              className="primary"
              disabled={!picked}
              onClick={() => void connect(usable.find((r) => r.full_name === picked)!).catch((err) => failed(err, 'mySB couldn’t connect.'))}
            >
              Use this repository
            </button>
            <a className="button" href={install}>
              Share another
            </a>
          </div>
        </>
      )}
      {step === 'choose' && who && usable.length === 0 && (
        <>
          <p>Signed in as {who.login}. Two steps are left:</p>
          <ol>
            <li>
              <a href="https://github.com/new?name=my-journal&visibility=private&description=My+mySB+journal" target="_blank" rel="noreferrer">
                Create a repository on GitHub
              </a>{' '}
              and make sure it’s set to Private.
            </li>
            <li>
              <a href={install}>Share it with mySB</a>. Choose “Only select repositories” and pick the one you made.
            </li>
          </ol>
          {shared.length > 0 && <p className="warn">The repository you shared is public, so anyone could read your journal there. Share a private one.</p>}
          <button onClick={() => void check()}>Check again</button>
        </>
      )}
    </section>
  )
}
