// The few GitHub calls sync needs. Requests go from the browser to GitHub.

export type Problem = 'offline' | 'signed-out' | 'not-ready' | 'no-access' | 'slow-down' | 'failed'

export class SyncError extends Error {
  constructor(
    readonly problem: Problem,
    message = problem as string,
    readonly waitMs = 0,
  ) {
    super(message)
  }
}

/**
 * A request that always ends. Without a limit, one lost answer would keep a sync
 * waiting forever, and every later sync waits for that one. The whole answer is
 * read here, because a connection can also stall halfway.
 */
export async function request(http: typeof fetch, url: string, init: RequestInit, limit: number): Promise<Response> {
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => {
      stop.abort()
      no(new SyncError('offline'))
    }, limit)
  })
  const answer = async () => {
    const res = await http(url, { ...init, signal: stop.signal })
    const body = await res.blob()
    return new Response([204, 205, 304].includes(res.status) ? null : body, { status: res.status, headers: res.headers })
  }
  try {
    return await Promise.race([answer(), late])
  } catch {
    throw new SyncError('offline')
  } finally {
    clearTimeout(timer)
  }
}

export interface Repo {
  id: number
  full_name: string
  default_branch: string
  private: boolean
}

export interface TreeItem {
  path: string
  sha: string
}

export type Change = { path: string; text: string } | { path: string; sha: string | null }

export type TokenSource = (stale?: string) => Promise<string>

export class GitHub {
  constructor(
    private token: TokenSource,
    private http: typeof fetch = (...a) => fetch(...a),
    private base = 'https://api.github.com',
    private limit = 60_000,
  ) {}

  /** Sends one request. `ok` lists the error statuses the caller handles itself. */
  private async send(path: string, init: { method?: string; body?: unknown; ok?: number[]; raw?: boolean } = {}): Promise<Response> {
    let token = await this.token()
    for (let tries = 0; ; tries++) {
      const res = await request(
        this.http,
        this.base + path,
        {
          method: init.method ?? 'GET',
          // Always ask GitHub whether a cached answer is still current.
          cache: init.method ? 'no-store' : 'no-cache',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: init.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: init.body ? JSON.stringify(init.body) : undefined,
        },
        // Photos and large commits take longer on a slow connection.
        init.raw || init.body ? this.limit * 2 : this.limit,
      )
      if (res.ok || init.ok?.includes(res.status)) return res
      if (res.status === 401 && tries === 0) {
        token = await this.token(token)
        continue
      }
      if (res.status === 401) throw new SyncError('signed-out')
      const detail = ((await res.json().catch(() => ({}))) as { message?: string }).message ?? ''
      const after = Number(res.headers.get('retry-after'))
      const spent = res.headers.get('x-ratelimit-remaining') === '0'
      if (res.status === 429 || (res.status === 403 && (after || spent || /rate limit/i.test(detail)))) {
        const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000 - Date.now()
        throw new SyncError('slow-down', detail, after ? after * 1000 : spent && reset > 0 ? reset : 60_000)
      }
      if (res.status === 403 || res.status === 404) throw new SyncError('no-access', detail)
      if (res.status >= 500 && tries < 2) {
        await new Promise((r) => setTimeout(r, 500 * (tries + 1)))
        continue
      }
      throw new SyncError('failed', `GitHub answered ${res.status}. ${detail}`.trim())
    }
  }

  private async json<T>(path: string, init?: Parameters<GitHub['send']>[1]): Promise<T> {
    return (await this.send(path, init)).json() as Promise<T>
  }

  async user(): Promise<string> {
    return (await this.json<{ login: string }>('/user')).login
  }

  /** Repositories the person has shared with mySB. */
  async repos(): Promise<Repo[]> {
    const out: Repo[] = []
    const { installations } = await this.json<{ installations: { id: number }[] }>('/user/installations?per_page=100')
    for (const i of installations)
      for (let page = 1; ; page++) {
        const { repositories } = await this.json<{ repositories: Repo[] }>(`/user/installations/${i.id}/repositories?per_page=100&page=${page}`)
        out.push(...repositories.map(({ id, full_name, default_branch, private: p }) => ({ id, full_name, default_branch, private: p })))
        if (repositories.length < 100) break
      }
    return out
  }

  repo(name: string): Promise<Repo> {
    return this.json(`/repos/${name}`)
  }

  /** The latest commit, or undefined for an empty repository. */
  async head(repo: string, branch: string): Promise<string | undefined> {
    const res = await this.send(`/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`, { ok: [404, 409] })
    if (res.ok) return ((await res.json()) as { object: { sha: string } }).object.sha
    // 404 also means "no access", so make sure the repository is still there.
    if (res.status === 404) await this.repo(repo)
  }

  /** Git needs one commit before trees can be written, so an empty repository gets a readme. */
  async start(repo: string, branch: string): Promise<string> {
    const text = '# My journal\n\nWritten with mySB. Entries are in `journal`, pages in `pages`, pictures in `photos`.\n'
    const r = await this.json<{ commit: { sha: string } }>(`/repos/${repo}/contents/README.md`, {
      method: 'PUT',
      body: { message: 'Start journal', content: btoa(text), branch },
    })
    return r.commit.sha
  }

  /** How `head` relates to a commit we already know. */
  async relation(repo: string, known: string, head: string): Promise<'ahead' | 'behind' | 'identical' | 'diverged'> {
    const res = await this.send(`/repos/${repo}/compare/${known}...${head}?per_page=1`, { ok: [404] })
    if (!res.ok) return 'diverged'
    return ((await res.json()) as { status: 'ahead' | 'behind' | 'identical' | 'diverged' }).status
  }

  async tree(repo: string, commit: string): Promise<TreeItem[]> {
    const t = await this.json<{ truncated: boolean; tree: (TreeItem & { type: string })[] }>(`/repos/${repo}/git/trees/${commit}?recursive=1`)
    // Acting on half a list would look like the other half was deleted.
    if (t.truncated) throw new SyncError('failed', 'This repository has too many files to sync.')
    return t.tree.filter((x) => x.type === 'blob').map(({ path, sha }) => ({ path, sha }))
  }

  /** Many small text files at once, by sha. */
  async texts(repo: string, shas: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    const [owner, name] = repo.split('/')
    for (let at = 0; at < shas.length; at += 50) {
      const part = shas.slice(at, at + 50)
      const query = `query($o:String!,$n:String!){repository(owner:$o,name:$n){${part
        .map((s, i) => `f${i}:object(oid:"${s}"){... on Blob{text isTruncated isBinary}}`)
        .join(' ')}}}`
      type Blob = { text: string | null; isTruncated: boolean; isBinary: boolean | null } | null
      const r = await this.json<{ data?: { repository?: Record<string, Blob> }; errors?: { type?: string; message: string }[] }>('/graphql', {
        method: 'POST',
        body: { query, variables: { o: owner, n: name } },
      })
      if (r.errors?.some((e) => e.type === 'RATE_LIMITED')) throw new SyncError('slow-down', r.errors[0].message, 60_000)
      if (!r.data?.repository) throw new SyncError('failed', r.errors?.[0]?.message ?? 'GitHub sent an empty answer.')
      for (let i = 0; i < part.length; i++) {
        const b = r.data.repository[`f${i}`]
        if (b && !b.isTruncated && !b.isBinary && b.text !== null) out.set(part[i], b.text)
        else out.set(part[i], await (await this.blob(repo, part[i])).text())
      }
    }
    return out
  }

  async blob(repo: string, sha: string): Promise<Blob> {
    return (await this.send(`/repos/${repo}/git/blobs/${sha}`, { raw: true })).blob()
  }

  async upload(repo: string, data: Blob): Promise<string> {
    const bytes = new Uint8Array(await data.arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    const r = await this.json<{ sha: string }>(`/repos/${repo}/git/blobs`, { method: 'POST', body: { content: btoa(s), encoding: 'base64' } })
    return r.sha
  }

  /** One commit with all changes. Returns undefined if someone else committed first. */
  async commit(repo: string, branch: string, parent: string, message: string, changes: Change[]): Promise<string | undefined> {
    const from = await this.json<{ tree: { sha: string } }>(`/repos/${repo}/git/commits/${parent}`)
    const tree = await this.json<{ sha: string }>(`/repos/${repo}/git/trees`, {
      method: 'POST',
      body: {
        base_tree: from.tree.sha,
        tree: changes.map((c) => ({ path: c.path, mode: '100644', type: 'blob', ...('text' in c ? { content: c.text } : { sha: c.sha }) })),
      },
    })
    const made = await this.json<{ sha: string }>(`/repos/${repo}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [parent] } })
    const res = await this.send(`/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: 'PATCH',
      body: { sha: made.sha, force: false },
      ok: [409, 422],
    })
    return res.ok ? made.sha : undefined
  }
}

/** The name Git gives a file with this content. */
export async function blobSha(text: string): Promise<string> {
  const body = new TextEncoder().encode(text)
  const head = new TextEncoder().encode(`blob ${body.length}\0`)
  const all = new Uint8Array(head.length + body.length)
  all.set(head)
  all.set(body, head.length)
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('')
}
