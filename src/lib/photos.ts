import { db } from './db'
import type { Photo } from './types'

const MAX = 2048

/** Shrinks a picture for storage. Re-encoding also drops its GPS location. */
export async function addPhoto(file: Blob): Promise<string> {
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('This picture format can’t be opened here. Try a JPEG or PNG.')
  }
  const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height))
  const width = Math.max(1, Math.round(bmp.width * scale))
  const height = Math.max(1, Math.round(bmp.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const encode = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.85))
  ctx.drawImage(bmp, 0, 0, width, height)
  let blob = await encode('image/webp')
  if (blob?.type !== 'image/webp') {
    // Safari can't write WebP. JPEG has no transparency, so paint white behind.
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    blob = await encode('image/jpeg')
  }
  bmp.close()
  if (!blob) throw new Error('This picture couldn’t be saved.')
  const name = `${crypto.randomUUID()}.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`
  await (await db()).put('photos', { name, blob, width, height })
  return name
}

const arrivals = new Set<(name: string) => void>()
/** Called when a photo from another device has been stored here. */
export const onPhoto = (f: (name: string) => void) => {
  arrivals.add(f)
  return () => void arrivals.delete(f)
}

export async function storePhoto(name: string, blob: Blob) {
  await (await db()).put('photos', { name, blob, width: 0, height: 0 })
  arrivals.forEach((f) => f(name))
}

const urls = new Map<string, Promise<string | undefined>>()

/** Object URL for a stored photo, kept for as long as the app is open. */
export function photoUrl(name: string): Promise<string | undefined> {
  let u = urls.get(name)
  if (!u) {
    u = db()
      .then((d) => d.get('photos', name))
      .then((p: Photo | undefined) => {
        if (!p) urls.delete(name)
        return p && URL.createObjectURL(p.blob)
      })
    u.catch(() => urls.delete(name))
    urls.set(name, u)
  }
  return u
}

/** Erase a removed photo, unless an entry (or a deleted one) still uses it. */
export async function removeUnusedPhoto(name: string) {
  const rows = await (await db()).getAll('entries')
  if (rows.some((e) => e.photos.includes(name))) return
  await (await db()).delete('photos', name)
  const url = await urls.get(name)
  urls.delete(name)
  if (url) URL.revokeObjectURL(url)
}
