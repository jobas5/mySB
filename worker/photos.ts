// Photos for the owner of this copy of mySB, kept in a private R2 bucket.
// Everyone else's photos stay in their own GitHub repository.

/** The part of Cloudflare's R2 bucket used here. */
export interface Bucket {
  get(key: string): Promise<{ body: ReadableStream | null; httpMetadata?: { contentType?: string } } | null>
  put(key: string, value: ReadableStream | ArrayBuffer | null, options: { httpMetadata: { contentType: string } }): Promise<unknown>
  delete(key: string): Promise<void>
  list(options: { prefix?: string; cursor?: string }): Promise<{
    objects: { key: string; size: number; uploaded: Date }[]
    truncated: boolean
    cursor?: string
  }>
}

const NAME = /^[\w-]{1,80}\.(webp|jpe?g|png)$/
const TYPES = ['image/webp', 'image/jpeg', 'image/png']
const MAX_PHOTO = 15 * 1024 * 1024
/** Stop before R2's free 10 GB is used up, so storage never costs anything. */
export const MAX_TOTAL = 9 * 1024 ** 3

async function each(bucket: Bucket, prefix: string | undefined, f: (o: { key: string; size: number; uploaded: Date }) => void): Promise<boolean> {
  let cursor: string | undefined
  for (let page = 0; page < 100; page++) {
    const r = await bucket.list({ prefix, cursor })
    r.objects.forEach(f)
    if (!r.truncated) return true
    cursor = r.cursor
  }
  return false
}

const say = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

/** `path` is "<repository id>" or "<repository id>/<photo name>". */
export async function photos(req: Request, bucket: Bucket, user: number, path: string): Promise<Response> {
  const [repo, name, extra] = path.split('/')
  if (!/^\d{1,20}$/.test(repo) || extra !== undefined) return say({ error: 'not_found' }, 404)
  // The signed-in person's id comes from their session, never from the address.
  const prefix = `${user}/${repo}/`

  if (name === undefined) {
    if (req.method !== 'GET') return say({ error: 'not_found' }, 404)
    const list: [string, number][] = []
    const all = await each(bucket, prefix, (o) => list.push([o.key.slice(prefix.length), o.uploaded.getTime()]))
    return all ? say({ photos: list }) : say({ error: 'too_many' }, 500)
  }
  if (!NAME.test(name)) return say({ error: 'bad_name' }, 400)
  const key = prefix + name

  switch (req.method) {
    case 'GET': {
      const o = await bucket.get(key)
      if (!o) return say({ error: 'not_found' }, 404)
      const type = o.httpMetadata?.contentType ?? ''
      return new Response(o.body, {
        headers: {
          'Content-Type': TYPES.includes(type) ? type : 'application/octet-stream',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Content-Security-Policy': "default-src 'none'",
        },
      })
    }
    case 'PUT': {
      const type = req.headers.get('Content-Type') ?? ''
      const size = Number(req.headers.get('Content-Length'))
      if (!TYPES.includes(type)) return say({ error: 'bad_type' }, 415)
      if (!size || size > MAX_PHOTO) return say({ error: 'bad_size' }, 413)
      let total = size
      const all = await each(bucket, undefined, (o) => (total += o.size))
      if (!all || total > MAX_TOTAL) return say({ error: 'full' }, 507)
      await bucket.put(key, req.body, { httpMetadata: { contentType: type } })
      return say({ ok: true })
    }
    case 'DELETE':
      await bucket.delete(key)
      return say({ ok: true })
  }
  return say({ error: 'not_found' }, 404)
}
