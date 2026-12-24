import { useSyncExternalStore } from 'react'

interface Toast {
  id: number
  text: string
  action?: string
  run?: () => void
  stay?: boolean
}

let current: Toast | undefined
let timer: ReturnType<typeof setTimeout>
let count = 0
const subs = new Set<() => void>()
const set = (t?: Toast) => {
  current = t
  subs.forEach((f) => f())
}

export function toast(text: string, opts: Omit<Toast, 'id' | 'text'> = {}) {
  clearTimeout(timer)
  set({ id: ++count, text, ...opts })
  if (!opts.stay) timer = setTimeout(set, opts.action ? 7000 : 4000)
}

export const failed = (err: unknown, what: string) => {
  console.error(err)
  toast(`${what} ${err instanceof Error ? err.message : ''}`.trim(), { stay: true })
}

export function Toasts() {
  const t = useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => current,
  )
  return (
    <div className="toasts" role="status">
      {t && (
        <div className="toast" key={t.id}>
          <span>{t.text}</span>
          {t.action && (
            <button
              onClick={() => {
                set()
                t.run?.()
              }}
            >
              {t.action}
            </button>
          )}
          {!t.action && t.stay && <button onClick={() => set()}>Close</button>}
        </div>
      )}
    </div>
  )
}
