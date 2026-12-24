// Login, and photos for the owner of this copy. The Worker swaps GitHub's one-time
// code for a token, because that needs the app's secret. Journal text goes straight
// from the browser to GitHub and never passes through here. No sessions are stored:
// each person's session is an encrypted cookie in their own browser.
import { photos, type Bucket } from './photos'

export interface Env {
  ASSETS?: { fetch(req: Request): Promise<Response> }
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  GITHUB_APP_SLUG?: string
  /** 32 random bytes, base64. */
  SESSION_KEY?: string
  /** Private storage for the photos of the people in PHOTO_OWNERS. */
  PHOTOS?: Bucket
  /** GitHub user ids, separated by commas. */
  PHOTO_OWNERS?: string
  /** The main address of this copy. Other addresses ask people to move there. */
  HOME_URL?: string
}

interface Session {
  access: string
  /** When the access token ends, in ms. */
  until: number
  refresh?: string
  /** GitHub user id. */
  user?: number
}

const TOKEN_URL = 'https://github.com/login/oauth/access_token'
const HALF_YEAR = 15_552_000

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)))

const keyOf = (env: Env) => crypto.subtle.importKey('raw', unb64(env.SESSION_KEY!), 'AES-GCM', false, ['encrypt', 'decrypt'])

export async function seal(env: Env, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyOf(env), new TextEncoder().encode(JSON.stringify(value)))
  return `${b64(iv)}.${b64(new Uint8Array(data))}`
}

export async function unseal<T>(env: Env, text: string | undefined): Promise<T | undefined> {
  if (!text) return
  try {
    const [iv, data] = text.split('.')
    const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await keyOf(env), unb64(data))
    return JSON.parse(new TextDecoder().decode(out)) as T
  } catch {
    return
  }
}

function cookie(req: Request, name: string) {
  for (const part of (req.headers.get('Cookie') ?? '').split(';')) {
    const at = part.indexOf('=')
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
}

function setCookie(url: URL, name: string, value: string, age: number) {
  // Safari refuses Secure cookies on http://localhost, the only place http is used.
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return `${name}=${value}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`
}

function reply(body: unknown, status = 200, cookies: string[] = []) {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  cookies.forEach((c) => headers.append('Set-Cookie', c))
  return new Response(JSON.stringify(body), { status, headers })
}

function redirect(to: string, cookies: string[] = []) {
  const headers = new Headers({ Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  cookies.forEach((c) => headers.append('Set-Cookie', c))
  return new Response(null, { status: 302, headers })
}

/** Returns a session, 'refused' if GitHub says no, or 'down' if it can't be reached. */
async function askGitHub(env: Env, params: Record<string, string>): Promise<Session | 'refused' | 'down'> {
  let res: Response
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'mySB' },
      body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID!, client_secret: env.GITHUB_CLIENT_SECRET!, ...params }),
    })
  } catch {
    return 'down'
  }
  if (res.status >= 500 || res.status === 429) return 'down'
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string }
  if (!data.access_token) return 'refused'
  return {
    access: data.access_token,
    until: Date.now() + (data.expires_in ?? HALF_YEAR) * 1000,
    refresh: data.refresh_token,
  }
}

async function whoIs(access: string): Promise<number | undefined> {
  try {
    const res = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${access}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mySB' },
    })
    return res.ok ? ((await res.json()) as { id: number }).id : undefined
  } catch {
    return
  }
}

const ownsPhotos = (env: Env, user: number | undefined) => !!env.PHOTOS && !!user && (env.PHOTO_OWNERS ?? '').split(',').includes(String(user))

async function auth(req: Request, env: Env, url: URL): Promise<Response> {
  const ready = !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.GITHUB_APP_SLUG && env.SESSION_KEY)
  const callback = `${url.origin}/auth/callback`

  if (url.pathname.startsWith('/auth/photos/')) {
    // Browsers leave Origin out of plain reads, and say where those come from instead.
    const own = req.method === 'GET' ? req.headers.get('Sec-Fetch-Site') === 'same-origin' : req.headers.get('Origin') === url.origin
    if (!own) return reply({ error: 'forbidden' }, 403)
    const s = ready ? await unseal<Session>(env, cookie(req, 'mysb_session')) : undefined
    if (!s || s.until < Date.now() || !s.user) return reply({ error: 'signed_out' }, 401)
    if (!ownsPhotos(env, s.user)) return reply({ error: 'forbidden' }, 403)
    return photos(req, env.PHOTOS!, s.user, url.pathname.slice('/auth/photos/'.length))
  }

  if (req.method === 'GET') {
    switch (url.pathname) {
      case '/auth/login': {
        if (!ready) return redirect('/#/settings/not-ready')
        const state = random()
        const verifier = random()
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
        const to = new URL('https://github.com/login/oauth/authorize')
        to.search = new URLSearchParams({
          client_id: env.GITHUB_CLIENT_ID!,
          redirect_uri: callback,
          state,
          code_challenge: b64(hash),
          code_challenge_method: 'S256',
        }).toString()
        return redirect(to.href, [setCookie(url, 'mysb_login', await seal(env, { state, verifier }), 900)])
      }
      case '/auth/callback': {
        const done = setCookie(url, 'mysb_login', '', 0)
        const code = url.searchParams.get('code')
        if (!ready || !code) return redirect('/#/settings/cancelled', [done])
        const login = await unseal<{ state: string; verifier: string }>(env, cookie(req, 'mysb_login'))
        if (!login || login.state !== url.searchParams.get('state')) return redirect('/#/settings/failed', [done])
        const s = await askGitHub(env, { code, redirect_uri: callback, code_verifier: login.verifier })
        if (typeof s === 'string') return redirect('/#/settings/failed', [done])
        return redirect('/#/settings/connected', [done, setCookie(url, 'mysb_session', await seal(env, s), HALF_YEAR)])
      }
      case '/auth/installed':
        // GitHub sends people here after they choose which repository to share.
        return redirect('/#/settings/connected')
    }
  }

  if (req.method === 'POST') {
    // Only this site's own pages may use a session.
    if (req.headers.get('Origin') !== url.origin) return reply({ error: 'forbidden' }, 403)
    switch (url.pathname) {
      case '/auth/token': {
        if (!ready) return reply({ error: 'not_ready' }, 503)
        const s = await unseal<Session>(env, cookie(req, 'mysb_session'))
        if (!s) return reply({ error: 'signed_out' }, 401)
        const { stale } = (await req.json().catch(() => ({}))) as { stale?: string }
        const answer = (x: Session) => ({
          token: x.access,
          until: x.until,
          app: env.GITHUB_APP_SLUG,
          photos: ownsPhotos(env, x.user),
          home: env.HOME_URL,
        })
        const keep = async (x: Session) => [setCookie(url, 'mysb_session', await seal(env, x), HALF_YEAR)]
        if (s.until - Date.now() > 120_000 && s.access !== stale) {
          if (s.user || !env.PHOTOS) return reply(answer(s))
          const user = await whoIs(s.access)
          // Guessing "no storage" here would send photos to the wrong place.
          if (!user) return reply({ error: 'github_down' }, 502)
          return reply(answer({ ...s, user }), 200, await keep({ ...s, user }))
        }
        const next = s.refresh ? await askGitHub(env, { grant_type: 'refresh_token', refresh_token: s.refresh }) : 'refused'
        if (next === 'down') return reply({ error: 'github_down' }, 502)
        if (next === 'refused') return reply({ error: 'signed_out' }, 401, [setCookie(url, 'mysb_session', '', 0)])
        next.user = s.user ?? (env.PHOTOS && (await whoIs(next.access)))
        // The old refresh token is used up, so the new session is kept in any case.
        if (env.PHOTOS && !next.user) return reply({ error: 'github_down' }, 502, await keep(next))
        return reply(answer(next), 200, await keep(next))
      }
      case '/auth/logout':
        return reply({ ok: true }, 200, [setCookie(url, 'mysb_session', '', 0)])
    }
  }
  return reply({ error: 'not_found' }, 404)
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname.startsWith('/auth/')) return auth(req, env, url)
    return env.ASSETS ? env.ASSETS.fetch(req) : new Response('Not found', { status: 404 })
  },
}
