import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { addPasskey, canUsePasskey, checkPin, goodPin, idleMinutes, lockNow, lockState, onLock, removePasskey, setAfter, turnOff, turnOn, unlock, unlockWithPasskey, waitLeft } from '../lib/lock'
import { eraseDevice, unsent, useSync } from '../sync/sync'
import { Icon } from './icons'
import { failed, toast } from './toast'

export const useLock = () => useSyncExternalStore(onLock, lockState)

const PinField = ({ value, onChange, label, isNew, ...more }: { value: string; onChange: (v: string) => void; label: string; isNew?: boolean; autoFocus?: boolean; disabled?: boolean }) => (
  <input
    {...more}
    className="field pin"
    type="password"
    inputMode="numeric"
    autoComplete={isNew ? 'new-password' : 'off'}
    maxLength={12}
    placeholder={label}
    aria-label={label}
    value={value}
    onChange={(ev) => onChange(ev.target.value.replace(/\D/g, ''))}
  />
)

const inWords = (ms: number) => (ms > 90_000 ? `${Math.ceil(ms / 60_000)} minutes` : `${Math.ceil(ms / 1000)} seconds`)

/** Says why a PIN wasn't accepted, and counts down while tries are paused. */
function useTries() {
  const [wait, setWait] = useState(waitLeft)
  const [wrong, setWrong] = useState(false)
  useEffect(() => {
    if (!wait) return
    const t = setInterval(() => setWait(waitLeft()), 500)
    return () => clearInterval(t)
  }, [wait > 0])
  return {
    wait,
    message: wait ? `Too many wrong PINs. Try again in ${inWords(wait)}.` : wrong ? 'That PIN isn’t right.' : '',
    result(ok: boolean) {
      setWrong(!ok)
      setWait(waitLeft())
    },
    typing: () => setWrong(false),
  }
}

export function LockScreen() {
  const { lock } = useLock()
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)
  const tries = useTries()
  const asking = useRef<AbortController>(undefined)

  async function scan() {
    asking.current?.abort()
    asking.current = new AbortController()
    // Cancelled or not recognized: the PIN is still there.
    await unlockWithPasskey(asking.current.signal).catch(() => {})
  }
  useEffect(() => {
    if (!lock?.passkey) return
    const ask = () => document.visibilityState === 'visible' && void scan()
    ask()
    document.addEventListener('visibilitychange', ask)
    return () => {
      document.removeEventListener('visibilitychange', ask)
      asking.current?.abort()
    }
  }, [lock?.passkey])

  return (
    <main className="locked">
      <img src="/icon.svg" alt="" width="64" height="64" />
      <h1>mySB is locked</h1>
      <form
        onSubmit={async (ev) => {
          ev.preventDefault()
          if (!pin || busy) return
          setBusy(true)
          const ok = await unlock(pin)
          setBusy(false)
          if (ok) return
          setPin('')
          tries.result(false)
        }}
      >
        <PinField label="PIN" autoFocus={!lock?.passkey} value={pin} disabled={tries.wait > 0} onChange={(v) => (setPin(v), tries.typing())} />
        <button className="primary" disabled={!pin || busy || tries.wait > 0}>
          Unlock
        </button>
      </form>
      <p className="warn" role="alert">
        {tries.message}
      </p>
      {lock?.passkey && <button onClick={() => void scan()}>Use fingerprint or face</button>}
      <button className="plain" onClick={() => setForgot(true)}>
        Forgot PIN?
      </button>
      {forgot && <Forgot onClose={() => setForgot(false)} />}
    </main>
  )
}

function Forgot({ onClose }: { onClose: () => void }) {
  const { link } = useSync()
  const [lost, setLost] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
    void unsent().then(setLost)
  }, [])
  return (
    <dialog ref={dialog} className="ask" onClose={onClose} aria-labelledby="forgot">
      <h2 id="forgot">Erase mySB on this device?</h2>
      <p>A forgotten PIN can’t be recovered. You can erase the journal on this device and start again without a PIN.</p>
      <p>{link ? 'Your synced entries stay on GitHub and come back when you connect again.' : 'This journal isn’t connected to GitHub, so nothing can bring it back except a backup you exported.'}</p>
      {!!lost && (
        <p className="warn">
          {lost === 1 ? '1 entry is' : `${lost} entries are`} only on this device and will be lost for good.
        </p>
      )}
      {problem && (
        <p className="warn" role="alert">
          This couldn’t be erased. Close other mySB windows and try again.
        </p>
      )}
      <div className="actions">
        <button onClick={() => dialog.current?.close()}>Cancel</button>
        <button
          className="primary danger"
          disabled={lost === undefined || busy}
          onClick={async () => {
            setBusy(true)
            try {
              await eraseDevice()
              turnOff()
              location.replace('/')
            } catch (err) {
              console.error(err)
              setBusy(false)
              setProblem(true)
            }
          }}
        >
          Erase
        </button>
      </div>
    </dialog>
  )
}

const TIMES = [
  [0, 'Immediately'],
  [1, 'After 1 minute'],
  [5, 'After 5 minutes'],
  [15, 'After 15 minutes'],
] as const

export function LockPanel() {
  const { lock } = useLock()
  const [setup, setSetup] = useState(false)
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanner, setScanner] = useState(false)
  const [closing, setClosing] = useState(false)
  useEffect(() => void canUsePasskey().then(setScanner), [])

  if (!lock)
    return (
      <section className="panel">
        <h2>App lock</h2>
        <p>Ask for a PIN when mySB opens on this device. It keeps people who pick up your unlocked phone or laptop out of your journal. It doesn’t encrypt your entries.</p>
        {!setup ? (
          <button className="primary" onClick={() => setSetup(true)}>
            Set a PIN
          </button>
        ) : (
          <form
            className="pins"
            onSubmit={async (ev) => {
              ev.preventDefault()
              setBusy(true)
              try {
                await turnOn(pin)
                setSetup(false)
                toast('App lock is on.')
              } catch (err) {
                failed(err, 'App lock wasn’t turned on.')
              }
              setPin('')
              setAgain('')
              setBusy(false)
            }}
          >
            <PinField isNew autoFocus label="New PIN, 4 to 12 digits" value={pin} onChange={setPin} />
            <PinField isNew label="The same PIN again" value={again} onChange={setAgain} />
            {again.length >= pin.length && again !== pin && <p className="warn">The PINs are different.</p>}
            <div className="actions">
              <button className="primary" disabled={!goodPin(pin) || pin !== again || busy}>
                Turn on
              </button>
              <button type="button" onClick={() => (setSetup(false), setPin(''), setAgain(''))}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>
    )

  return (
    <section className="panel">
      <h2>App lock</h2>
      <p>On for this device. mySB also locks after {idleMinutes(lock.after)} minutes without use.</p>
      <label className="setting">
        <span>Lock when I leave mySB</span>
        <select value={lock.after} onChange={(ev) => setAfter(Number(ev.target.value))}>
          {TIMES.map(([m, label]) => (
            <option key={m} value={m}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {(scanner || lock.passkey) && (
        <label className="setting">
          <span>Unlock with fingerprint or face</span>
          <input
            type="checkbox"
            checked={!!lock.passkey}
            onChange={(ev) => {
              if (ev.target.checked) addPasskey().catch((err) => (err as Error).name !== 'NotAllowedError' && failed(err, 'This couldn’t be turned on.'))
              else removePasskey()
            }}
          />
        </label>
      )}
      <div className="actions">
        <button onClick={lockNow}>
          <Icon name="lock" />
          Lock now
        </button>
        <button onClick={() => setClosing(true)}>Turn off</button>
      </div>
      {closing && <TurnOff onClose={() => setClosing(false)} />}
    </section>
  )
}

function TurnOff({ onClose }: { onClose: () => void }) {
  const [pin, setPin] = useState('')
  const tries = useTries()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} className="ask" onClose={onClose} aria-labelledby="lock-off">
      <h2 id="lock-off">Turn off app lock?</h2>
      <form
        onSubmit={async (ev) => {
          ev.preventDefault()
          if (await checkPin(pin)) {
            dialog.current?.close()
            turnOff()
            toast('App lock is off.')
          } else {
            setPin('')
            tries.result(false)
          }
        }}
      >
        <PinField autoFocus label="Your PIN" value={pin} disabled={tries.wait > 0} onChange={(v) => (setPin(v), tries.typing())} />
        <p className="warn" role="alert">
          {tries.message}
        </p>
        <div className="actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="primary" disabled={!pin || tries.wait > 0}>
            Turn off
          </button>
        </div>
      </form>
    </dialog>
  )
}
