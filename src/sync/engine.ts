// Two-way sync between this device and a GitHub repository.
//
// For every entry there are three versions: this device's, GitHub's, and the
// `Base` they last agreed on. Comparing each side with the base tells who changed
// what. The rule throughout: when in doubt, keep both; never drop someone's words.
import type { Base, Link } from '../lib/db'
import { filePath, fromMarkdown, toMarkdown } from '../lib/markdown'
import { titleKey } from '../lib/text'
import type { Entry } from '../lib/types'
import { blobSha, SyncError, type Change, type GitHub, type TreeItem } from './github'
import { merge, otherVersion, sameContent } from './merge'

/** What the engine needs from the device. Tests use a simple in-memory one. */
export interface Device {
  entries(): Map<string, Entry>
  /** Finish writing anything still being typed. */
  flush(): Promise<unknown>
  /** Must update entries() before it first waits. */
  save(entries: Entry[], drop: string[]): Promise<void>
  bases(): Promise<Map<string, Base>>
  /** Record agreement with GitHub, all at once. */
  mark(put: Base[], drop: string[], head: string): Promise<void>
  photoNames(): Promise<Set<string>>
  photo(name: string): Promise<Blob | undefined>
  addPhoto(name: string, blob: Blob): Promise<void>
  progress?(text: string): void
}

export interface Result {
  /** False if something was left for the next run. */
  done: boolean
  /** Entries changed in both places at once, now kept as two. */
  conflicts: number
}

const OURS = /^photos\/([0-9a-f]{8}-[0-9a-f-]{27}\.(?:webp|jpg))$/
const PHOTOS_PER_COMMIT = 20
const FILES_PER_COMMIT = 200
const isLive = (e: Entry | undefined): e is Entry => !!e && !e.deletedAt

const hashes = new WeakMap<Entry, Promise<string>>()
function hashOf(e: Entry): Promise<string> {
  let h = hashes.get(e)
  if (!h) hashes.set(e, (h = blobSha(toMarkdown(e))))
  return h
}

/** Only a version that is truly gone may be skipped. A lost connection must stop the sync. */
const missing = (err: unknown) => {
  if (err instanceof SyncError && err.problem === 'no-access') return ''
  throw err
}

/** Markdown files that aren't mySB entries: left alone, but their photos count as used. */
const foreign = new Map<string, string>()

export async function sync(gh: GitHub, device: Device, link: Link, full: boolean): Promise<Result> {
  let conflicts = 0
  let known = link.head
  for (let tries = 0; tries < 5; tries++) {
    if (tries) await new Promise((r) => setTimeout(r, 200 * tries + Math.random() * 300))
    const r = await attempt(gh, device, { ...link, head: known }, full || tries > 0)
    conflicts += r.conflicts
    known = r.head ?? known
    if (r.status !== 'retry') return { done: r.status === 'done', conflicts }
  }
  return { done: false, conflicts }
}

interface Attempt {
  /** 'retry': someone else committed meanwhile. 'later': something was in use. */
  status: 'done' | 'retry' | 'later'
  conflicts: number
  head?: string
}

async function attempt(gh: GitHub, device: Device, link: Link, full: boolean): Promise<Attempt> {
  const { repo, branch } = link
  await device.flush()
  const head = (await gh.head(repo, branch)) ?? (await gh.start(repo, branch))

  let trustDeletions = !!link.head
  if (link.head && head !== link.head) {
    const rel = await gh.relation(repo, link.head, head)
    // GitHub can briefly answer with an older state. Acting on it would look
    // like our newest entries had been deleted.
    if (rel === 'behind') return { status: 'later', conflicts: 0 }
    // History was replaced: a missing file says nothing about what people deleted.
    if (rel === 'diverged') trustDeletions = false
  }

  let bases = await device.bases()
  const have = await device.photoNames()
  if (!full && head === link.head) {
    const waiting = [...device.entries().values()].some((e) => isLive(e) && e.photos.some((p) => !have.has(p)))
    if (!waiting && !(await changedHere(device, bases))) return { status: 'done', conflicts: 0 }
  }

  const tree = await gh.tree(repo, head)
  const pulled = await pull(gh, device, repo, tree, bases, trustDeletions, head)
  bases = await device.bases()

  const pushed = await push(gh, device, link, tree, bases, pulled.held, head, trustDeletions || !link.head)
  if (pushed.retry) return { status: 'retry', conflicts: pulled.conflicts, head: pushed.head }

  await fetchPhotos(gh, device, repo, tree)
  return { status: pulled.held.size ? 'later' : 'done', conflicts: pulled.conflicts, head: pushed.head }
}

async function changedHere(device: Device, bases: Map<string, Base>): Promise<boolean> {
  const entries = device.entries()
  for (const id of bases.keys()) if (!isLive(entries.get(id))) return true
  for (const e of entries.values()) if (isLive(e) && bases.get(e.id)?.hash !== (await hashOf(e))) return true
  return false
}

// ---- GitHub to this device ----

interface Remote {
  entry: Entry
  path: string
  sha: string
}

async function pull(gh: GitHub, device: Device, repo: string, tree: TreeItem[], bases: Map<string, Base>, trustDeletions: boolean, head: string) {
  const byPath = new Map([...bases.values()].map((b) => [b.path, b]))
  const files = tree.filter((f) => f.path.endsWith('.md') && !/(^|\/)\./.test(f.path))
  const same = new Set<string>()
  const read: TreeItem[] = []
  for (const f of files) {
    const b = byPath.get(f.path)
    if (b?.sha === f.sha) same.add(b.id)
    else if (!foreign.has(f.sha)) read.push(f)
  }
  if (read.length > 50) device.progress?.(`Getting ${read.length} entries…`)
  const texts = await gh.texts(repo, [...new Set(read.map((f) => f.sha))])

  const changed = new Map<string, Remote>()
  /** Entries to leave alone this time. */
  const held = new Set<string>()
  // A file at its usual place wins over a copy of it somewhere else.
  read.sort((a, b) => Number(byPath.has(b.path)) - Number(byPath.has(a.path)))
  for (const f of read) {
    const text = texts.get(f.sha)!
    const entry = fromMarkdown(text)
    if (!entry) {
      const b = byPath.get(f.path)
      // Someone broke the header of an entry. That isn't a deletion.
      if (b) held.add(b.id)
      else foreign.set(f.sha, text)
    } else if (!same.has(entry.id) && !changed.has(entry.id)) changed.set(entry.id, { entry, path: f.path, sha: f.sha })
  }

  const before = device.entries()
  interface Step {
    id: string
    save: Entry[]
    base?: Base
    forget?: boolean
    conflict?: boolean
  }
  const steps: Step[] = []
  const agreed = async (r: Remote): Promise<Base> => ({
    id: r.entry.id,
    path: r.path,
    want: filePath(r.entry),
    sha: r.sha,
    hash: await hashOf(r.entry),
  })

  for (const [id, r] of changed) {
    if (held.has(id)) continue
    const mine = before.get(id)
    const base = bases.get(id)
    const next = await agreed(r)
    if (!isLive(mine)) steps.push({ id, save: [r.entry], base: next })
    else {
      const hash = await hashOf(mine)
      if (hash === next.hash) steps.push({ id, save: [], base: next })
      else if ((base && hash === base.hash) || sameContent(mine, r.entry)) steps.push({ id, save: [r.entry], base: next })
      else {
        const origin = base && fromMarkdown(await gh.blob(repo, base.sha).then((x) => x.text(), missing))
        const both = origin && merge(origin, mine, r.entry)
        if (both) steps.push({ id, save: [both], base: next })
        // This one stays open as it is, since someone may be writing in it.
        else steps.push({ id, save: [otherVersion(r.entry)], base: next, conflict: true })
      }
    }
  }
  if (trustDeletions)
    for (const [id, base] of bases) {
      if (same.has(id) || changed.has(id) || held.has(id)) continue
      const mine = before.get(id)
      const edited = isLive(mine) && (await hashOf(mine)) !== base.hash
      // Deleted there but edited here: the edit wins, and goes back up as new.
      steps.push({ id, save: isLive(mine) && !edited ? [{ ...mine, deletedAt: Date.now() }] : [], forget: true })
    }
  else for (const id of bases.keys()) if (!same.has(id) && !changed.has(id) && !held.has(id)) steps.push({ id, save: [], forget: true })

  // Nothing waits between this check and the save, so no edit can slip in unseen.
  const now = device.entries()
  const safe = steps.filter((s) => {
    const ok = now.get(s.id) === before.get(s.id)
    if (!ok) held.add(s.id)
    return ok
  })
  const twins = joinTwins(now, safe.flatMap((s) => s.save), (id) => bases.has(id) || changed.has(id))
  await device.save(twins.save, twins.drop)
  await device.mark(
    safe.flatMap((s) => s.base ?? []),
    safe.filter((s) => s.forget).map((s) => s.id),
    head,
  )
  return { held, conflicts: safe.filter((s) => s.conflict).length }
}

/** Two devices can each start notes for one page. Join them under one title. */
function joinTwins(now: Map<string, Entry>, incoming: Entry[], onGitHub: (id: string) => boolean) {
  const save = new Map(incoming.map((e) => [e.id, e]))
  const drop: string[] = []
  const pages = new Map<string, Entry>()
  for (const e of new Map([...now, ...save]).values()) {
    if (!isLive(e) || e.kind !== 'page') continue
    const key = titleKey(e.title)
    const other = pages.get(key)
    if (!other) {
      pages.set(key, e)
      continue
    }
    // Every device must pick the same one to keep.
    const order = (x: Entry) => [onGitHub(x.id) ? 0 : 1, x.createdAt, x.id] as const
    const [a, b] = [order(e), order(other)]
    const first = a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : 1)
    const [keep, lose] = first < 0 ? [e, other] : [other, e]
    const body = keep.body.includes(lose.body.trim()) ? keep.body : lose.body.includes(keep.body.trim()) ? lose.body : `${keep.body}\n\n${lose.body}`
    const joined = { ...keep, body, photos: [...new Set([...keep.photos, ...lose.photos])], updatedAt: Date.now() }
    save.set(keep.id, joined)
    save.delete(lose.id)
    drop.push(lose.id)
    pages.set(key, joined)
  }
  return { save: [...save.values()], drop }
}

// ---- This device to GitHub ----

async function push(
  gh: GitHub,
  device: Device,
  link: Link,
  tree: TreeItem[],
  bases: Map<string, Base>,
  held: Set<string>,
  head: string,
  tidy: boolean,
): Promise<{ retry: boolean; head: string }> {
  const { repo, branch } = link
  const entries = device.entries()
  const onGitHub = new Set(tree.map((f) => f.path))
  const taken = new Set([...onGitHub].map((p) => p.toLowerCase()))

  const puts: { entry: Entry; text: string; base: Base; old?: string }[] = []
  for (const e of entries.values()) {
    if (!isLive(e) || held.has(e.id)) continue
    const base = bases.get(e.id)
    const hash = await hashOf(e)
    if (base?.hash === hash) continue
    const want = filePath(e)
    let path = base?.path ?? ''
    if (!base || base.want !== want) {
      path = want
      const free = path.toLowerCase() === base?.path.toLowerCase() || !taken.has(path.toLowerCase())
      if (!free) path = path.replace(/\.md$/, ` ${e.id}.md`)
      taken.add(path.toLowerCase())
    }
    puts.push({ entry: e, text: toMarkdown(e), base: { id: e.id, path, want, sha: hash, hash }, old: base && base.path !== path ? base.path : undefined })
  }
  const gone = [...bases.values()].filter((b) => !held.has(b.id) && !isLive(entries.get(b.id)))

  // Photos nobody shows any more, unless a file we can't read might use them.
  const unused: string[] = []
  if (tidy && !held.size) {
    const used = new Set<string>()
    let bodies = ''
    for (const e of entries.values())
      if (isLive(e)) {
        e.photos.forEach((p) => used.add(p))
        if (e.body.includes('![')) bodies += e.body
      }
    for (const f of tree) if (foreign.has(f.sha)) bodies += foreign.get(f.sha)
    for (const p of onGitHub) {
      const name = OURS.exec(p)?.[1]
      if (name && !used.has(name) && !bodies.includes(name)) unused.push(p)
    }
  }

  // Each commit holds whole entries together with their photos.
  let at = head
  let sent = 0
  let batch: typeof puts = []
  let photos: string[] = []
  const send = async (last: boolean) => {
    const changes: Change[] = []
    for (const name of photos) {
      const blob = await device.photo(name)
      if (!blob) continue
      changes.push({ path: `photos/${name}`, sha: await gh.upload(repo, blob) })
      onGitHub.add(`photos/${name}`)
    }
    const writes = new Set(batch.map((p) => p.base.path))
    for (const p of batch) changes.push({ path: p.base.path, text: p.text })
    const removed = new Set(batch.flatMap((p) => p.old ?? []))
    if (last) for (const x of [...gone.map((b) => b.path), ...unused]) removed.add(x)
    for (const path of removed) if (onGitHub.has(path) && !writes.has(path)) changes.push({ path, sha: null })
    if (changes.length) {
      const next = await gh.commit(repo, branch, at, describe(batch.length, last ? gone.length : 0), changes)
      if (!next) return false
      at = next
    }
    await device.mark(
      batch.map((p) => p.base),
      last ? gone.map((b) => b.id) : [],
      at,
    )
    sent += batch.length
    if (puts.length > FILES_PER_COMMIT || sent < puts.length) device.progress?.(`Sent ${sent} of ${puts.length} entries…`)
    batch = []
    photos = []
    return true
  }

  for (const p of puts) {
    const extra = p.entry.photos.filter((n) => !onGitHub.has(`photos/${n}`) && !photos.includes(n))
    if (batch.length >= FILES_PER_COMMIT || (batch.length && photos.length + extra.length > PHOTOS_PER_COMMIT))
      if (!(await send(false))) return { retry: true, head: at }
    batch.push(p)
    photos.push(...extra)
  }
  if (batch.length || gone.length || unused.length) if (!(await send(true))) return { retry: true, head: at }
  return { retry: false, head: at }
}

function describe(changed: number, deleted: number): string {
  const n = (x: number) => `${x} ${x === 1 ? 'entry' : 'entries'}`
  if (changed && deleted) return `Update ${n(changed)}, delete ${n(deleted)}`
  if (deleted) return `Delete ${n(deleted)}`
  return changed ? `Update ${n(changed)}` : 'Remove unused photos'
}

// ---- Photos to this device, newest entries first ----

async function fetchPhotos(gh: GitHub, device: Device, repo: string, tree: TreeItem[]) {
  const have = await device.photoNames()
  const shas = new Map(tree.filter((f) => f.path.startsWith('photos/')).map((f) => [f.path.slice(7), f.sha]))
  const live = [...device.entries().values()].filter(isLive).sort((a, b) => (a.date < b.date ? 1 : -1))
  const need = [...new Set(live.flatMap((e) => e.photos))].filter((n) => !have.has(n) && shas.has(n))
  const total = need.length
  let done = 0
  const worker = async () => {
    for (let name = need.shift(); name; name = need.shift()) {
      const type = name.endsWith('.webp') ? 'image/webp' : name.endsWith('.png') ? 'image/png' : 'image/jpeg'
      const data = await gh.blob(repo, shas.get(name)!)
      await device.addPhoto(name, new Blob([data], { type }))
      if (total > 5) device.progress?.(`Getting photo ${++done} of ${total}…`)
    }
  }
  await Promise.all([worker(), worker(), worker()])
}
