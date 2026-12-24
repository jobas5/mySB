import { afterEach, expect, test, vi } from 'vitest'
import worker, { seal, unseal, type Env } from './index'
import { MAX_TOTAL, type Bucket } from './photos'

const env: Env = {
  GITHUB_CLIENT_ID: 'id',
  GITHUB_CLIENT_SECRET: 'top-secret',
  GITHUB_APP_SLUG: 'mysb-test',
  SESSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
}
const site = 'https://mysb.example'
const go = (path: string, init?: RequestInit) => worker.fetch(new Request(site + path, { redirect: 'manual', ...init }), env)
const jar = (r: Response) => Object.fromEntries(r.headers.getSetCookie().map((c) => c.split(';')[0].split(/=(.*)/s).slice(0, 2)))
const github = (body: unknown, status = 200) => {
  const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', f)
  return f
}
const post = (path: string, session: string, body: unknown = {}, origin = site) =>
  go(path, { method: 'POST', headers: { Origin: origin, Cookie: `mysb_session=${session}` }, body: JSON.stringify(body) })
afterEach(() => vi.unstubAllGlobals())

test('login checks state, uses PKCE and never exposes the secret', async () => {
  const start = await go('/auth/login')
  const to = new URL(start.headers.get('Location')!)
  expect(to.origin + to.pathname).toBe('https://github.com/login/oauth/authorize')
  expect(to.searchParams.get('redirect_uri')).toBe(site + '/auth/callback')
  expect(to.searchParams.get('code_challenge')).toHaveLength(43)
  expect(to.href).not.toContain('top-secret')
  expect(start.headers.getSetCookie()[0]).toMatch(/HttpOnly; SameSite=Lax; .*Secure/)
  const headers = { Cookie: `mysb_login=${jar(start).mysb_login}` }

  const f = github({ access_token: 'a1', expires_in: 28800, refresh_token: 'r1' })
  const forged = await go('/auth/callback?code=c&state=wrong', { headers })
  expect(forged.headers.get('Location')).toBe('/#/settings/failed')
  expect((await go('/auth/callback?code=c&state=' + to.searchParams.get('state'))).headers.get('Location')).toBe('/#/settings/failed')
  expect(f).not.toHaveBeenCalled()

  const ok = await go('/auth/callback?code=c&state=' + to.searchParams.get('state'), { headers })
  expect(ok.headers.get('Location')).toBe('/#/settings/connected')
  expect(String(f.mock.calls[0][1].body)).toContain('code_verifier=')
  const session = jar(ok).mysb_session
  expect(session).not.toContain('a1')
  expect(await unseal(env, session)).toMatchObject({ access: 'a1', refresh: 'r1' })
})

test('hands out a token to this site only, and refreshes when needed', async () => {
  const fresh = await seal(env, { access: 'a1', until: Date.now() + 1e7, refresh: 'r1' })
  const f = github({ access_token: 'a2', expires_in: 28800, refresh_token: 'r2' })
  expect(await (await post('/auth/token', fresh)).json()).toMatchObject({ token: 'a1', app: 'mysb-test' })
  expect((await post('/auth/token', fresh, {}, 'https://evil.example')).status).toBe(403)
  expect(f).not.toHaveBeenCalled()

  const old = await seal(env, { access: 'a1', until: Date.now() + 1000, refresh: 'r1' })
  const r = await post('/auth/token', old)
  expect(await r.json()).toMatchObject({ token: 'a2' })
  expect(await unseal(env, jar(r).mysb_session)).toMatchObject({ access: 'a2', refresh: 'r2' })
  // A token GitHub rejected is replaced even if it should still be valid.
  expect(await (await post('/auth/token', fresh, { stale: 'a1' })).json()).toMatchObject({ token: 'a2' })
})

test('signs out when the refresh is refused, but not when GitHub is down', async () => {
  const old = await seal(env, { access: 'a1', until: 0, refresh: 'r1' })
  github({}, 502)
  const down = await post('/auth/token', old)
  expect([down.status, down.headers.getSetCookie()]).toEqual([502, []])
  github({ error: 'bad_refresh_token' })
  const out = await post('/auth/token', old)
  expect([out.status, jar(out)]).toEqual([401, { mysb_session: '' }])
  expect((await post('/auth/token', 'tampered.cookie')).status).toBe(401)
  expect((await worker.fetch(new Request(site + '/auth/login'), {})).headers.get('Location')).toBe('/#/settings/not-ready')
})

function fakeBucket() {
  const files = new Map<string, { data: ArrayBuffer; type: string; size: number }>()
  const bucket: Bucket = {
    async get(k) {
      const f = files.get(k)
      return f ? { body: new Response(f.data).body, httpMetadata: { contentType: f.type } } : null
    },
    async put(k, v, o) {
      const data = await new Response(v).arrayBuffer()
      files.set(k, { data, type: o.httpMetadata.contentType, size: data.byteLength })
    },
    async delete(k) {
      files.delete(k)
    },
    async list({ prefix = '', cursor = '0' }) {
      const all = [...files].filter(([k]) => k.startsWith(prefix))
      const at = Number(cursor)
      return { objects: all.slice(at, at + 2).map(([key, f]) => ({ key, size: f.size, uploaded: new Date(5) })), truncated: at + 2 < all.length, cursor: String(at + 2) }
    },
  }
  return { files, bucket }
}

test('photos are private to the owner', async () => {
  const { files, bucket } = fakeBucket()
  const mine: Env = { ...env, PHOTOS: bucket, PHOTO_OWNERS: '1,42' }
  const as = async (user: number | undefined, until = Date.now() + 1e6) => `mysb_session=${await seal(mine, { access: 'a', until, user })}`
  const call = async (method: string, path: string, cookie: string, headers: Record<string, string> = {}, body?: string) =>
    worker.fetch(new Request(site + '/auth/photos/' + path, { method, body, headers: { Cookie: cookie, ...(method === 'GET' ? { 'Sec-Fetch-Site': 'same-origin' } : { Origin: site }), ...headers } }), mine)
  const image = { 'Content-Type': 'image/webp', 'Content-Length': '4' }
  const me = await as(42)

  for (const n of ['a.webp', 'b.webp', 'c.webp']) expect((await call('PUT', '7/' + n, me, image, 'data')).status).toBe(200)
  expect([...files.keys()]).toEqual(['42/7/a.webp', '42/7/b.webp', '42/7/c.webp'])
  const got = await call('GET', '7/a.webp', me)
  expect([await got.text(), got.headers.get('Content-Type'), got.headers.get('Cache-Control')]).toEqual(['data', 'image/webp', 'private, no-store'])
  expect(await (await call('GET', '7', me)).json()).toEqual({ photos: [['a.webp', 5], ['b.webp', 5], ['c.webp', 5]] })

  // Another owner sees only their own, and everyone else nothing.
  expect((await call('GET', '7/a.webp', await as(1))).status).toBe(404)
  expect((await call('GET', '7/a.webp', await as(2))).status).toBe(403)
  expect((await call('GET', '7/a.webp', await as(undefined))).status).toBe(401)
  expect((await call('GET', '7/a.webp', await as(42, Date.now() - 1))).status).toBe(401)
  expect((await call('GET', '7/a.webp', 'x=y')).status).toBe(401)
  expect((await call('GET', '7/a.webp', me, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
  expect((await call('DELETE', '7/a.webp', me, { Origin: 'https://evil.example' })).status).toBe(403)

  for (const bad of ['7/..%2F..%2F1%2Fx.webp', '7/a.html', 'x/a.webp', '7/a.webp/b'])
    expect((await call('PUT', bad, me, image, 'data')).status, bad).toBeGreaterThanOrEqual(400)
  expect((await call('PUT', '7/d.webp', me, { ...image, 'Content-Type': 'text/html' }, 'data')).status).toBe(415)
  expect((await call('PUT', '7/d.webp', me, { ...image, 'Content-Length': '99999999' }, 'data')).status).toBe(413)
  files.get('42/7/a.webp')!.size = MAX_TOTAL
  expect((await call('PUT', '7/d.webp', me, image, 'data')).status).toBe(507)
  expect(files.size).toBe(3)
  await call('DELETE', '7/a.webp', me)
  expect(files.size).toBe(2)
})

test('an older session learns who it belongs to', async () => {
  const mine: Env = { ...env, PHOTOS: fakeBucket().bucket, PHOTO_OWNERS: '42' }
  const session = await seal(mine, { access: 'a1', until: Date.now() + 1e7, refresh: 'r1' })
  const ask = (e: Env) => worker.fetch(new Request(site + '/auth/token', { method: 'POST', headers: { Origin: site, Cookie: `mysb_session=${session}` } }), e)
  github({ id: 42 })
  const r = await ask(mine)
  expect(await r.json()).toMatchObject({ token: 'a1', photos: true })
  expect(await unseal(mine, jar(r).mysb_session)).toMatchObject({ user: 42, refresh: 'r1' })
  expect(await (await ask({ ...mine, PHOTO_OWNERS: '4' })).json()).toMatchObject({ photos: false })
  expect(await (await ask(env)).json()).toMatchObject({ photos: false })
  github({}, 500)
  expect((await ask(mine)).status).toBe(502)
})
