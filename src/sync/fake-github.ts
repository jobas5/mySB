// A small GitHub for tests: real Git rules, in memory.
type Files = Map<string, string>

export class FakeGitHub {
  blobs = new Map<string, Uint8Array>()
  trees = new Map<string, Files>()
  commits = new Map<string, { tree: string; parent?: string; message: string }>()
  head?: string
  calls: string[] = []
  /** Answer the next requests with these instead. */
  fail: ((path: string, method: string) => Response | undefined) | undefined
  beforeMove?: () => void

  async put(data: Uint8Array): Promise<string> {
    const head = new TextEncoder().encode(`blob ${data.length}\0`)
    const all = new Uint8Array([...head, ...data])
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('')
    this.blobs.set(sha, data)
    return sha
  }
  private id = 0
  private add(files: Files, parent: string | undefined, message: string) {
    const tree = `t${++this.id}`
    this.trees.set(tree, files)
    const c = `c${this.id}`
    this.commits.set(c, { tree, parent, message })
    return c
  }
  files(c = this.head): Files {
    return c ? this.trees.get(this.commits.get(c)!.tree)! : new Map()
  }
  text(path: string) {
    const sha = this.files().get(path)
    return sha && new TextDecoder().decode(this.blobs.get(sha))
  }
  /** Someone edits the repository by hand. */
  async edit(changes: Record<string, string | null>) {
    const files = new Map(this.files())
    for (const [p, t] of Object.entries(changes)) {
      if (t === null) files.delete(p)
      else files.set(p, await this.put(new TextEncoder().encode(t)))
    }
    this.head = this.add(files, this.head, 'by hand')
  }
  private ancestors(c?: string) {
    const out = new Set<string>()
    for (; c; c = this.commits.get(c)?.parent) out.add(c)
    return out
  }

  fetch = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url)
    const method = init.method ?? 'GET'
    const path = u.pathname.replace('/repos/me/journal', '')
    this.calls.push(`${method} ${path}`)
    const broken = this.fail?.(path, method)
    if (broken) return broken
    const body = init.body ? JSON.parse(String(init.body)) : {}
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status })
    let m: RegExpExecArray | null
    if (path === '/graphql') {
      const repository: Record<string, unknown> = {}
      for (const [, k, sha] of body.query.matchAll(/(f\d+):object\(oid:"(\w+)"\)/g))
        repository[k] = { text: new TextDecoder().decode(this.blobs.get(sha)), isTruncated: false, isBinary: false }
      return json({ data: { repository } })
    }
    if (path === '/git/ref/heads/main') return this.head ? json({ object: { sha: this.head } }) : json({ message: 'Git Repository is empty.' }, 409)
    if (path === '/contents/README.md') {
      const sha = await this.put(Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0)))
      this.head = this.add(new Map([['README.md', sha]]), undefined, body.message)
      return json({ commit: { sha: this.head } }, 201)
    }
    if ((m = /^\/compare\/(\w+)\.\.\.(\w+)$/.exec(path))) {
      if (!this.commits.has(m[1])) return json({ message: 'Not Found' }, 404)
      return json({ status: m[1] === m[2] ? 'identical' : this.ancestors(m[2]).has(m[1]) ? 'ahead' : this.ancestors(m[1]).has(m[2]) ? 'behind' : 'diverged' })
    }
    if ((m = /^\/git\/trees\/(\w+)$/.exec(path)))
      return json({ truncated: false, tree: [...this.files(m[1])].map(([p, sha]) => ({ path: p, sha, type: 'blob' })) })
    if ((m = /^\/git\/commits\/(\w+)$/.exec(path))) return json({ tree: { sha: this.commits.get(m[1])!.tree } })
    if ((m = /^\/git\/blobs\/(\w+)$/.exec(path))) return new Response(this.blobs.get(m[1]) as Uint8Array<ArrayBuffer>)
    if (path === '/git/blobs') return json({ sha: await this.put(Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0))) }, 201)
    if (path === '/git/trees') {
      const files = new Map(this.trees.get(body.base_tree))
      for (const f of body.tree) {
        if (f.sha === null) {
          if (!files.delete(f.path)) return json({ message: 'GitRPC::BadObjectState' }, 422)
        } else files.set(f.path, f.sha ?? (await this.put(new TextEncoder().encode(f.content))))
      }
      const t = `t${++this.id}`
      this.trees.set(t, files)
      return json({ sha: t }, 201)
    }
    if (path === '/git/commits') {
      const c = `c${++this.id}`
      this.commits.set(c, { tree: body.tree, parent: body.parents[0], message: body.message })
      return json({ sha: c }, 201)
    }
    if (path === '/git/refs/heads/main') {
      const meanwhile = this.beforeMove
      this.beforeMove = undefined
      await meanwhile?.()
      if (!this.ancestors(body.sha).has(this.head!)) return json({ message: 'Update is not a fast forward' }, 422)
      this.head = body.sha
      return json({})
    }
    return json({ message: `Not Found: ${path}` }, 404)
  }) as typeof fetch
}
