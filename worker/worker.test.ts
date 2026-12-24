import { afterEach, expect, test, vi } from 'vitest'
import worker, { seal, unseal, type Env } from './index'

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
