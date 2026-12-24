// The app lock hides the journal on this device behind a PIN, or the device's own
// fingerprint or face check. It's a closed door, not encryption: the entries are
// still stored as they are.

export interface Lock {
  salt: string
  hash: string
  rounds: number
  /** Minutes away from mySB before it locks. 0 locks at once. */
  after: number
  /** The device's fingerprint or face check, if it was turned on. */
  passkey?: string
}

const KEY = 'mysb-lock'
const FAILS = 'mysb-lock-fails'
const LEFT = 'mysb-lock-left'
const MINUTE = 60_000
/** Also locks while the window stays open, after this long without use. */
export const idleMinutes = (after: number) => Math.max(after, 5)

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)))
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

function read(): Lock | undefined {
  try {
    const l = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Lock | null
    return l?.hash ? l : undefined
  } catch {
    return undefined
  }
}

// ---- State shared with the screens ----

let state: { lock?: Lock; locked: boolean } = { locked: false }
const subs = new Set<() => void>()
const set = (s: Partial<typeof state>) => {
  state = { ...state, ...s }
  subs.forEach((f) => f())
}
export const lockState = () => state
export const onLock = (f: () => void) => {
  subs.add(f)
  return () => void subs.delete(f)
}

// ---- PIN ----

export const goodPin = (pin: string) => /^\d{4,12}$/.test(pin)

async function derive(pin: string, salt: string, rounds: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'])
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(salt), iterations: rounds }, key, 256))
}

function keep(lock?: Lock) {
  if (lock) localStorage.setItem(KEY, JSON.stringify(lock))
  else for (const k of [KEY, FAILS, LEFT]) localStorage.removeItem(k)
  set({ lock })
}

export async function turnOn(pin: string, after = 1, rounds = 600_000) {
  if (!goodPin(pin)) throw new Error('Use 4 to 12 digits.')
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)))
  localStorage.removeItem(FAILS)
  keep({ salt, hash: await derive(pin, salt, rounds), rounds, after })
}

/** Milliseconds until another PIN may be tried. */
export function waitLeft(now = Date.now()): number {
  const { until = 0 } = JSON.parse(localStorage.getItem(FAILS) ?? '{}') as { until?: number }
  return Math.max(0, until - now)
}

/** After five wrong PINs, each further try has to wait twice as long, up to an hour. */
export async function checkPin(pin: string): Promise<boolean> {
  const { lock } = state
  if (!lock) return true
  if (waitLeft()) return false
  if ((await derive(pin, lock.salt, lock.rounds)) === lock.hash) {
    localStorage.removeItem(FAILS)
    return true
  }
  const { n = 0 } = JSON.parse(localStorage.getItem(FAILS) ?? '{}') as { n?: number }
  const until = n + 1 >= 5 ? Date.now() + Math.min(60 * MINUTE, 30_000 * 2 ** (n + 1 - 5)) : 0
  localStorage.setItem(FAILS, JSON.stringify({ n: n + 1, until }))
  return false
}

export async function unlock(pin: string): Promise<boolean> {
  const ok = await checkPin(pin)
  if (ok) opened()
  return ok
}

export const turnOff = () => keep()
export const setAfter = (after: number) => state.lock && keep({ ...state.lock, after })

// ---- Fingerprint or face ----

export const canUsePasskey = async () =>
  typeof PublicKeyCredential !== 'undefined' && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false))

export async function addPasskey() {
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'mySB' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'mySB app lock', displayName: 'mySB app lock' },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: MINUTE,
    },
  })) as PublicKeyCredential | null
  if (made && state.lock) keep({ ...state.lock, passkey: b64(made.rawId) })
}

export const removePasskey = () => state.lock && keep({ ...state.lock, passkey: undefined })

/** True if the device confirmed that its owner is there. */
export async function unlockWithPasskey(signal?: AbortSignal): Promise<boolean> {
  const id = state.lock?.passkey
  if (!id) return false
  const got = (await navigator.credentials.get({
    signal,
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: bytes(id), transports: ['internal'] }],
      userVerification: 'required',
      timeout: MINUTE,
    },
  })) as PublicKeyCredential | null
  const data = got && new Uint8Array((got.response as AuthenticatorAssertionResponse).authenticatorData)
  // Bit 2 says that a person was verified, not just that someone touched the sensor.
  if (!data || !(data[32] & 4)) return false
  localStorage.removeItem(FAILS)
  opened()
  return true
}

// ---- When to lock ----

let used = Date.now()
/** Picking a photo or using the camera hides mySB. That shouldn't lock it at once. */
let busyUntil = 0

function opened() {
  used = Date.now()
  sessionStorage.setItem(KEY, 'open')
  localStorage.removeItem(LEFT)
  set({ locked: false })
}

export function lockNow() {
  if (!state.lock) return
  sessionStorage.removeItem(KEY)
  set({ locked: true })
}

const left = () => localStorage.setItem(LEFT, String(Date.now()))
const away = () => Date.now() - Number(localStorage.getItem(LEFT) ?? 0)

export function startLock() {
  const lock = read()
  // A reload shouldn't ask again when this window was open a moment ago.
  const recent = sessionStorage.getItem(KEY) === 'open' && !!lock && away() < lock.after * MINUTE
  state = { lock, locked: !!lock && !recent }

  document.addEventListener('visibilitychange', () => {
    if (!state.lock || state.locked) return
    const busy = Date.now() < busyUntil
    if (document.visibilityState === 'hidden') {
      left()
      if (!state.lock.after && !busy) lockNow()
    } else {
      if (away() >= (busy ? Math.max(5, state.lock.after) : state.lock.after) * MINUTE) lockNow()
      else used = Date.now()
      busyUntil = 0
    }
  })
  addEventListener('pagehide', () => state.lock && !state.locked && left())
  document.addEventListener('click', (ev) => ev.target instanceof HTMLInputElement && ev.target.type === 'file' && (busyUntil = Date.now() + 5 * MINUTE), true)
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchmove']) addEventListener(ev, () => (used = Date.now()), { passive: true, capture: true })
  setInterval(() => {
    if (state.lock && !state.locked && Date.now() - used >= idleMinutes(state.lock.after) * MINUTE) lockNow()
  }, 15_000)
  // The lock was changed in another window.
  addEventListener('storage', (ev) => {
    if (ev.key !== KEY) return
    const lock = read()
    set({ lock, locked: state.locked && !!lock })
  })
}
