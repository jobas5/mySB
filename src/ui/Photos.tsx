import { useEffect, useRef, useState } from 'react'
import { onPhoto, photoUrl } from '../lib/photos'
import { useSync } from '../sync/sync'
import { Icon } from './icons'

function usePhoto(name: string) {
  const [url, setUrl] = useState<string | null>()
  useEffect(() => {
    let on = true
    const look = () =>
      photoUrl(name).then(
        (u) => on && setUrl(u ?? null),
        () => on && setUrl(null),
      )
    void look()
    const stop = onPhoto((n) => n === name && void look())
    return () => {
      on = false
      stop()
    }
  }, [name])
  return url
}

function Picture({ name, alt }: { name: string; alt: string }) {
  const url = usePhoto(name)
  const { link } = useSync()
  if (url === null) return <span className="gone">{link ? 'Photo not downloaded yet' : 'Photo missing'}</span>
  return url ? <img src={url} alt={alt} draggable={false} /> : null
}

/** A small mosaic for cards: up to three pictures, then a count. */
export function Mosaic({ names, alt }: { names: string[]; alt: string }) {
  const shown = names.slice(0, 3)
  return (
    <div className={`mosaic n${shown.length}`}>
      {shown.map((n, i) => (
        <div key={n}>
          <Picture name={n} alt={i ? '' : alt} />
          {i === 2 && names.length > 3 && <span className="more">+{names.length - 3}</span>}
        </div>
      ))}
    </div>
  )
}

export function PhotoStrip({ names, onRemove }: { names: string[]; onRemove: (n: string) => void }) {
  const [open, setOpen] = useState<string>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (open) dialog.current?.showModal()
  }, [open])
  if (!names.length) return null
  return (
    <div className="strip">
      {names.map((n, i) => (
        <div key={n}>
          <button className="shot" onClick={() => setOpen(n)} aria-label={`View photo ${i + 1} of ${names.length}`}>
            <Picture name={n} alt="" />
          </button>
          <button className="remove" onClick={() => onRemove(n)} aria-label={`Remove photo ${i + 1}`}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      {open && (
        <dialog ref={dialog} className="lightbox" onClose={() => setOpen(undefined)} onClick={() => dialog.current?.close()} aria-label="Photo">
          <Picture name={open} alt="Photo" />
          <button aria-label="Close photo">
            <Icon name="close" />
          </button>
        </dialog>
      )}
    </div>
  )
}
