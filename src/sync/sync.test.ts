import { beforeEach, expect, test } from 'vitest'
import type { Base, Link } from '../lib/db'
import { toMarkdown } from '../lib/markdown'
import { blankEntry, type Entry } from '../lib/types'
import { sync, type Device } from './engine'
import { FakeGitHub } from './fake-github'
import { blobSha, GitHub, SyncError } from './github'
import { mergeText } from './merge'
import type { Vault } from './vault'

class Phone implements Device {
  all = new Map<string, Entry>()
  base = new Map<string, Base>()
  pics = new Map<string, Blob>()
  unsure = new Map<string, Set<string>>()
  link: Link = { repo: 'me/journal', branch: 'main' }
  onFlush?: () => void
  constructor(private hub: FakeGitHub) {}
  entries = () => this.all
  flush = async () => {}
  async save(entries: Entry[], drop: string[]) {
    const next = new Map(this.all)
    entries.forEach((e) => next.set(e.id, e))
    drop.forEach((id) => next.delete(id))
    this.all = next
  }
  bases = async () => new Map(this.base)
  async mark(put: Base[], drop: string[], head: string) {
    put.forEach((b) => this.base.set(b.id, b))
    drop.forEach((id) => this.base.delete(id))
    this.link = { ...this.link, head }
  }
  photoNames = async () => new Set(this.pics.keys())
  photo = async (n: string) => this.pics.get(n)
  addPhoto = async (n: string, b: Blob) => void this.pics.set(n, b)

  gh = () => new GitHub(async () => 't', this.hub.fetch)
  vault?: Vault
  sync = (full = false) => sync(this.gh(), this, this.link, full, this.vault)
  write(id: string, patch: Partial<Entry>) {
    const now = Date.now()
    const old = this.all.get(id) ?? { ...blankEntry(id), date: '2026-12-24T09:00', createdAt: now }
    this.all = new Map(this.all).set(id, { ...old, ...patch, updatedAt: old.updatedAt + 1000 })
  }
  live = () => [...this.all.values()].filter((e) => !e.deletedAt)
  body = (id: string) => this.all.get(id)?.body
}

const PIC = '11111111-2222-3333-4444-555555555555.webp'
let hub: FakeGitHub, mac: Phone, phone: Phone
beforeEach(() => {
  hub = new FakeGitHub()
  mac = new Phone(hub)
  phone = new Phone(hub)
})
const settle = async () => {
  for (const d of [mac, phone, mac, phone]) expect((await d.sync()).done).toBe(true)
  const view = (d: Phone) => d.live().map((e) => toMarkdown(e)).sort()
  expect(view(mac)).toEqual(view(phone))
}

test('knows Git’s name for a text', async () => {
  expect(await blobSha('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a')
})

test('an entry with a photo written on the phone appears on the Mac', async () => {
  phone.pics.set(PIC, new Blob(['pixels']))
  phone.write('a', { body: 'Halo dari HP 🌴', photos: [PIC], mood: 'good' })
  await settle()
  expect(mac.all.get('a')).toEqual(phone.all.get('a'))
  expect(await mac.pics.get(PIC)?.text()).toBe('pixels')
  expect([...hub.files().keys()].sort()).toEqual(['README.md', 'journal/2026/2026-12-24-a.md', `photos/${PIC}`])
})

test('nothing to do costs one request and makes no commit', async () => {
  mac.write('a', { body: 'x' })
  await settle()
  const { head } = hub
  hub.calls = []
  await mac.sync()
  expect(hub.calls).toEqual(['GET /git/ref/heads/main'])
  expect(hub.head).toBe(head)
})

test('edits to different parts are merged', async () => {
  mac.write('a', { body: 'one\ntwo\nthree\nfour' })
  await settle()
  mac.write('a', { body: 'ONE\ntwo\nthree\nfour', mood: 'low' })
  phone.write('a', { body: 'one\ntwo\nthree\nFOUR', title: 'T' })
  await settle()
  expect(mac.live()).toHaveLength(1)
  expect(mac.all.get('a')).toMatchObject({ body: 'ONE\ntwo\nthree\nFOUR', mood: 'low', title: 'T' })
})

test('edits to the same words keep both versions', async () => {
  mac.write('a', { body: 'same line' })
  await settle()
  mac.write('a', { body: 'mac line' })
  phone.write('a', { body: 'phone line' })
  await mac.sync()
  expect((await phone.sync()).conflicts).toBe(1)
  await settle()
  expect(mac.live().map((e) => [e.title, e.body]).sort()).toEqual([
    ['', 'phone line'],
    ['Untitled (other version)', 'mac line'],
  ])
})

test('lines added at the end on both devices are all kept', () => {
  expect(mergeText('a', 'a\nmine', 'a\ntheirs')).toBe('a\ntheirs\nmine')
  expect(mergeText('a\nb', 'a\nb\nx', 'a\nb\nx')).toBe('a\nb\nx')
  expect(mergeText('a', 'b', 'c')).toBeUndefined()
  // Neighbouring lines, each changed on one device.
  expect(mergeText('a\nb', 'a\nB', 'A\nb')).toBe('A\nB')
  expect(mergeText('a\nb', 'x\nB', 'A\nb')).toBeUndefined()
})

test('deleting moves it to Recently Deleted elsewhere, and restoring brings it back', async () => {
  mac.pics.set(PIC, new Blob(['p']))
  mac.write('a', { body: 'x', photos: [PIC] })
  await settle()
  mac.write('a', { deletedAt: 5 })
  await settle()
  expect(phone.all.get('a')?.deletedAt).toBeGreaterThan(0)
  expect([...hub.files().keys()]).toEqual(['README.md'])
  phone.write('a', { deletedAt: undefined })
  await settle()
  expect(mac.live().map((e) => e.body)).toEqual(['x'])
  expect(hub.files().has(`photos/${PIC}`)).toBe(true)
})

test('an edit beats a deletion, whichever syncs first', async () => {
  for (const [first, second] of [[mac, phone], [phone, mac]]) {
    const id = first === mac ? 'a' : 'b'
    mac.write(id, { body: 'x' })
    await settle()
    first.write(id, { deletedAt: 5 })
    second.write(id, { body: 'edited' })
    await settle()
    await second.sync()
    await settle()
    expect([mac.body(id), mac.all.get(id)?.deletedAt]).toEqual(['edited', undefined])
    mac.write(id, { body: 'x2' })
    await settle()
    first.write(id, { deletedAt: 5 })
    second.write(id, { body: 'edited again' })
    await second.sync()
    await settle()
    expect([mac.body(id), mac.all.get(id)?.deletedAt]).toEqual(['edited again', undefined])
  }
})

test('deleting for good also removes it from GitHub', async () => {
  mac.write('a', { body: 'x' })
  await settle()
  mac.all = new Map()
  await mac.sync()
  expect([...hub.files().keys()]).toEqual(['README.md'])
})

test('notes started for one page on both devices are joined', async () => {
  mac.write('m', { kind: 'page', title: 'Bali', body: 'from mac', date: '' })
  phone.write('p', { kind: 'page', title: 'bali', body: 'from phone', date: '' })
  await settle()
  expect(mac.live()).toHaveLength(1)
  expect(mac.live()[0].body).toContain('from mac')
  expect(mac.live()[0].body).toContain('from phone')
  expect([...hub.files().keys()].filter((p) => p.startsWith('pages/'))).toHaveLength(1)
})

test('renaming moves the file, also when only capitals change', async () => {
  mac.write('m', { kind: 'page', title: 'Bali', body: 'x', date: '' })
  await settle()
  mac.write('m', { title: 'BALI' })
  await settle()
  mac.write('m', { title: 'Lombok' })
  phone.write('m', { body: 'x\ny' })
  await settle()
  expect([...hub.files().keys()].filter((p) => p.startsWith('pages/'))).toEqual(['pages/Lombok.md'])
  expect(phone.all.get('m')).toMatchObject({ title: 'Lombok', body: 'x\ny' })
})

test('titles that need the same file name both survive', async () => {
  mac.write('1', { kind: 'page', title: 'Q?', body: 'one', date: '' })
  mac.write('2', { kind: 'page', title: 'Q*', body: 'two', date: '' })
  await settle()
  expect(phone.live().map((e) => e.title).sort()).toEqual(['Q*', 'Q?'])
})

test('a commit made in the meantime is picked up, not overwritten', async () => {
  mac.write('a', { body: 'a' })
  phone.write('b', { body: 'b' })
  await mac.sync()
  hub.beforeMove = () => hub.edit({ 'notes.md': 'hand made' })
  await phone.sync()
  await settle()
  expect(hub.text('notes.md')).toBe('hand made')
  expect(mac.live().map((e) => e.body).sort()).toEqual(['a', 'b'])
})

test('edits made in Obsidian arrive, and moved files stay where they were put', async () => {
  mac.write('a', { body: 'hello' })
  await settle()
  const path = 'journal/2026/2026-12-24-a.md'
  const text = hub.text(path)!
  await hub.edit({ [path]: null, 'old/note.md': text.replace('hello', 'hello\r\nfrom Obsidian').replace('kind: journal', "kind: 'journal'\ntags: [x]") })
  await settle()
  expect(phone.all.get('a')).toMatchObject({ body: 'hello\nfrom Obsidian', extra: 'tags: [x]' })
  phone.write('a', { body: 'more' })
  await settle()
  expect(hub.text('old/note.md')).toContain('more')
  expect(hub.files().has(path)).toBe(false)
})

test('a broken header is not a deletion', async () => {
  mac.write('a', { body: 'hello' })
  await settle()
  await hub.edit({ 'journal/2026/2026-12-24-a.md': 'oops' })
  expect((await mac.sync()).done).toBe(false)
  expect(mac.live().map((e) => e.body)).toEqual(['hello'])
  expect(hub.text('journal/2026/2026-12-24-a.md')).toBe('oops')
})

test('an old answer from GitHub or a replaced history never deletes entries', async () => {
  mac.write('a', { body: 'a' })
  await mac.sync()
  const old = hub.head
  mac.write('b', { body: 'b' })
  await mac.sync()
  const now = hub.head
  hub.head = old
  expect((await mac.sync()).done).toBe(false)
  expect(mac.live()).toHaveLength(2)
  hub.head = now
  await settle()

  hub.head = undefined
  await hub.edit({ 'README.md': 'new start' })
  await settle()
  expect(mac.live()).toHaveLength(2)
  expect([...hub.files().keys()].filter((p) => p.startsWith('journal/'))).toHaveLength(2)
})

test('stopping at any point loses and duplicates nothing', async () => {
  for (let stop = 1; stop < 16; stop++) {
    hub = new FakeGitHub()
    mac = new Phone(hub)
    phone = new Phone(hub)
    mac.write('a', { body: 'l1\nl2\nl3' })
    mac.write('x', { body: 'x' })
    await settle()
    mac.write('a', { body: 'L1\nl2\nl3' })
    phone.pics.set(PIC, new Blob(['p']))
    phone.write('a', { body: 'l1\nl2\nL3', photos: [PIC] })
    phone.write('x', { deletedAt: 5 })
    phone.write('n', { body: 'new' })
    await mac.sync()
    let n = 0
    hub.fail = () => (++n === stop ? new Response('{"message":"no"}', { status: 400 }) : undefined)
    await phone.sync().catch((e) => expect(e).toBeInstanceOf(SyncError))
    hub.fail = undefined
    await settle()
    expect(mac.live().map((e) => e.body).sort()).toEqual(['L1\nl2\nL3', 'new'])
    expect(mac.pics.has(PIC)).toBe(true)
  }
})

test('an edit made while syncing is kept', async () => {
  mac.write('a', { body: 'l1\nl2\nl3' })
  await settle()
  mac.write('a', { body: 'L1\nl2\nl3' })
  await mac.sync()
  phone.write('a', { body: 'l1\nl2\nl' })
  hub.fail = (path, method) => {
    // The merge has already read the entry when it asks for the older version.
    if (path.startsWith('/git/blobs/') && method === 'GET') phone.write('a', { body: 'l1\nl2\nL3' })
    return undefined
  }
  expect((await phone.sync()).done).toBe(false)
  hub.fail = undefined
  expect(phone.body('a')).toBe('l1\nl2\nL3')
  await phone.sync(true)
  await settle()
  expect(mac.body('a')).toBe('L1\nl2\nL3')
})

test('a big first upload goes in several commits', async () => {
  for (let i = 0; i < 450; i++) mac.write(`e${i}`, { body: `entry ${i}`, photos: i < 45 ? [PIC.replace('1111', String(1000 + i))] : [] })
  for (let i = 0; i < 45; i++) mac.pics.set(PIC.replace('1111', String(1000 + i)), new Blob([`${i}`]))
  await settle()
  expect(phone.live()).toHaveLength(450)
  expect(phone.pics.size).toBe(45)
  expect(hub.calls.filter((c) => c === 'PATCH /git/refs/heads/main').length).toBeLessThan(8)
})

test('problems are named', async () => {
  const say = async (r: Response | 'offline') => {
    const gh = new GitHub(async () => 't', (async () => {
      if (r === 'offline') throw new TypeError('x')
      return r.clone()
    }) as typeof fetch)
    return gh.user().catch((e: SyncError) => [e.problem, e.waitMs])
  }
  expect(await say('offline')).toEqual(['offline', 0])
  expect(await say(new Response('{}', { status: 401 }))).toEqual(['signed-out', 0])
  expect(await say(new Response('{}', { status: 404 }))).toEqual(['no-access', 0])
  expect(await say(new Response('{}', { status: 403, headers: { 'retry-after': '30' } }))).toEqual(['slow-down', 30000])
  expect(await say(new Response('{}', { status: 403 }))).toEqual(['no-access', 0])
})

class FakeVault implements Vault {
  files = new Map<string, { blob: Blob; at: number }>()
  full = false
  puts = 0
  list = async () => new Map([...this.files].map(([n, f]) => [n, f.at]))
  get = async (n: string) => this.files.get(n)?.blob
  async put(n: string, blob: Blob) {
    this.puts++
    if (!this.full) this.files.set(n, { blob, at: Date.now() })
    return !this.full
  }
  remove = async (n: string) => void this.files.delete(n)
  age = (n: string) => (this.files.get(n)!.at = 0)
}
const photosOnGitHub = () => [...hub.files().keys()].filter((p) => p.startsWith('photos/'))

test('with a vault, photos travel through it and not through GitHub', async () => {
  const vault = (mac.vault = phone.vault = new FakeVault())
  phone.pics.set(PIC, new Blob(['pixels']))
  phone.write('a', { body: 'x', photos: [PIC] })
  await settle()
  expect(await mac.pics.get(PIC)?.text()).toBe('pixels')
  expect([photosOnGitHub(), vault.files.size]).toEqual([[], 1])
  phone.write('a', { body: 'y' })
  await settle()
  expect(vault.puts).toBe(1)
})

test('photos already on GitHub move to the vault, many at a time', async () => {
  const name = (i: number) => PIC.replace('1111', String(1000 + i))
  for (let i = 0; i < 45; i++) {
    mac.pics.set(name(i), new Blob([`${i}`]))
    mac.write(`e${i}`, { body: `${i}`, photos: [name(i)] })
  }
  await mac.sync()
  expect(photosOnGitHub()).toHaveLength(45)
  // The phone moves them without having them, and a lost connection does no harm.
  const vault = (phone.vault = mac.vault = new FakeVault())
  let n = 0
  hub.fail = (path) => (path === '/git/trees' && ++n === 1 ? new Response('{}', { status: 400 }) : undefined)
  await phone.sync(true).catch(() => {})
  expect(photosOnGitHub()).toHaveLength(45)
  hub.fail = undefined
  for (let i = 0; i < 4; i++) await phone.sync(true)
  await settle()
  expect([photosOnGitHub(), vault.files.size, phone.pics.size]).toEqual([[], 45, 45])
  expect(await phone.pics.get(name(7))?.text()).toBe('7')
})

test('a full vault leaves photos on GitHub', async () => {
  const vault = (mac.vault = phone.vault = new FakeVault())
  vault.full = true
  mac.pics.set(PIC, new Blob(['p']))
  mac.write('a', { photos: [PIC] })
  await settle()
  await mac.sync(true)
  expect(photosOnGitHub()).toHaveLength(1)
  expect(phone.pics.has(PIC)).toBe(true)
})

test('the vault is cleaned up late and never of photos in use', async () => {
  const vault = (mac.vault = phone.vault = new FakeVault())
  mac.pics.set(PIC, new Blob(['p']))
  mac.write('a', { photos: [PIC] })
  await settle()
  vault.age(PIC)
  await mac.sync(true)
  expect(vault.files.size).toBe(1)
  // Just uploaded by a device that hasn't sent its entry yet.
  const other = PIC.replace('1111', '9999')
  await vault.put(other, new Blob(['q']))
  mac.write('a', { deletedAt: 5 })
  // Restored on the phone right before the Mac cleans up.
  await settle()
  phone.write('a', { deletedAt: undefined })
  await phone.sync()
  await mac.sync(true)
  expect(vault.files.size).toBe(2)
  mac.write('a', { deletedAt: 5 })
  await settle()
  vault.age(PIC)
  await mac.sync(true)
  expect([...vault.files.keys()]).toEqual([other])
})

test('an answer that never comes, or stops halfway, ends the sync instead of blocking it', async () => {
  const never = () => new Promise<Response>(() => {})
  const halfway = async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) }))
  for (const http of [never, halfway]) {
    const slow = new GitHub(async () => 't', http as typeof fetch, 'https://x', 30)
    await expect(slow.user()).rejects.toMatchObject({ problem: 'offline' })
  }
})

test('changes that arrive although the answer is lost are recognized as our own', async () => {
  for (const id of ['more', 'back', 'gone', 'same']) mac.write(id, { body: `${id} one` })
  await settle()
  for (const id of ['more', 'back', 'gone', 'same', 'new']) mac.write(id, { body: `${id} two` })
  // GitHub moves the branch, but the Mac never hears about it.
  let lost = 0
  const deaf = (async (url: string, init?: RequestInit) => {
    const res = await hub.fetch(url, init)
    if (init?.method === 'PATCH' && ++lost === 1) throw new TypeError('connection lost')
    return res
  }) as typeof fetch
  await expect(sync(new GitHub(async () => 't', deaf), mac, mac.link, false)).rejects.toMatchObject({ problem: 'offline' })
  expect(hub.files().size).toBe(6)
  // The Mac goes on before the next sync.
  mac.write('more', { body: 'more two and three' })
  mac.write('back', { body: 'back one' })
  mac.write('gone', { deletedAt: 5 })
  mac.write('new', { body: 'new three' })
  await settle()
  expect(phone.live().map((e) => e.body).sort()).toEqual(['back one', 'more two and three', 'new three', 'same two'])
  expect(mac.unsure.size).toBe(0)
})

test('a real edit elsewhere still counts after a lost answer', async () => {
  mac.write('a', { body: 'one' })
  await settle()
  mac.write('a', { body: 'mac' })
  hub.fail = (_, method) => (method === 'PATCH' ? new Response('{}', { status: 400 }) : undefined)
  await expect(mac.sync()).rejects.toThrow()
  hub.fail = undefined
  phone.write('a', { body: 'phone' })
  await phone.sync()
  await settle()
  expect(mac.live().map((e) => e.body).sort()).toEqual(['mac', 'phone'])
})

test('a category set on one device and words written on the other are combined', async () => {
  mac.write('a', { body: 'one' })
  await settle()
  mac.write('a', { category: 'Work' })
  phone.write('a', { body: 'one\ntwo' })
  await settle()
  expect(phone.live()).toHaveLength(1)
  expect(mac.all.get('a')).toMatchObject({ category: 'Work', body: 'one\ntwo' })
})

test('categories sync with their icon, and disappear everywhere when removed', async () => {
  const make = (d: Phone, id: string) => (d.all = new Map(d.all).set(id, { ...blankEntry(id), kind: 'category', title: 'Work', date: '', icon: '💼' }))
  make(mac, 'k1')
  await settle()
  expect(phone.all.get('k1')).toMatchObject({ kind: 'category', title: 'Work', icon: '💼' })
  expect([...hub.files().keys()]).toContain('categories/Work.md')
  await phone.save([], ['k1'])
  await settle()
  expect(mac.live()).toEqual([])
  expect([...hub.files().keys()]).toEqual(['README.md'])
})

test('a category renamed on two devices stays one category', async () => {
  const put = (d: Phone, patch: object) => (d.all = new Map(d.all).set('k1', { ...blankEntry('k1'), kind: 'category', date: '', ...d.all.get('k1'), ...patch }))
  put(mac, { title: 'Work' })
  await settle()
  put(mac, { title: 'Office', updatedAt: 9e12 })
  put(phone, { title: 'Job', icon: '💼', updatedAt: 8e12 })
  await settle()
  for (const d of [mac, phone]) expect(d.live().map((e) => [e.title, e.icon])).toEqual([['Office', '💼']])
})
