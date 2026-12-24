import 'fake-indexeddb/auto'
import { beforeEach, expect, test } from 'vitest'
import { exportZip, importZip } from './backup'
import { db } from './db'
import { filePath, fromMarkdown, toMarkdown } from './markdown'
import { addCategory, editCategory, getSnapshot, load, purge, removeCategory, renamePage, restore, save, setCategory, trash, undoCategory } from './store'
import { blankEntry, type Entry } from './types'

const entry = (id: string, patch: Partial<Entry> = {}): Entry => ({ ...blankEntry(id), date: '2026-12-24T09:00', ...patch })
const page = (id: string, title: string, body = '') => entry(id, { kind: 'page', title, body, date: '' })

async function wipe() {
  const d = await db()
  await d.clear('entries')
  await d.clear('photos')
  await load()
}
beforeEach(wipe)

test('markdown round trip keeps everything', () => {
  const e = entry('abc', {
    title: 'A "quoted": title\\',
    mood: 'good',
    photos: ['a.webp', 'b.jpg'],
    body: '\n---\nid: fake\n---\n\nHello  \n[[Bali]]\n',
    extra: 'aliases:\n  - one\ncssclass: wide',
  })
  expect(fromMarkdown(toMarkdown(e))).toEqual(e)
  expect(fromMarkdown(toMarkdown(page('p1', 'Bali: day/1', 'x')))).toMatchObject({ kind: 'page', title: 'Bali: day/1', body: 'x' })
  expect(filePath(page('p1', 'Bali: day/1'))).toBe('pages/Bali- day-1.md')
  expect(filePath(page('p1', '../../x')).split('/')).toEqual(['pages', '-..-x.md'])
  expect(fromMarkdown('just text')).toBeUndefined()
})

test('mentions, tags and order', async () => {
  await save([
    entry('1', { body: '[[Bali trip]] #travel', date: '2026-01-01T10:00' }),
    entry('2', { body: '[[bali trip]] twice [[Bali Trip]]', date: '2026-02-01T10:00' }),
    page('3', 'Bali Trip', 'see [[Ayu]]'),
  ])
  const s = getSnapshot()
  expect(s.journal.map((e) => e.id)).toEqual(['2', '1'])
  expect(s.mentions.get('bali trip')).toMatchObject({ title: 'Bali Trip', entries: [{ id: '2' }, { id: '1' }] })
  expect(s.mentions.get('ayu')?.entries.map((e) => e.id)).toEqual(['3'])
  expect(s.tags.get('travel')?.entries).toHaveLength(1)
})

test('changes survive a reload', async () => {
  await save([entry('1', { body: 'kept' })])
  await load()
  expect(getSnapshot().all.get('1')?.body).toBe('kept')
})

test('a failed save is not shown as saved', async () => {
  await save([entry('1', { body: 'old' })])
  const bad = { ...entry('1', { body: 'new' }), oops: () => {} } as unknown as Entry
  await expect(save([bad])).rejects.toThrow()
  expect(getSnapshot().all.get('1')?.body).toBe('old')
})

test('rename updates every link and refuses a taken title', async () => {
  await save([entry('1', { body: '[[Bali]]' }), page('2', 'Bali', 'self [[bali]]'), page('3', 'Ayu')])
  await expect(renamePage('Bali', 'ayu')).rejects.toThrow('already exists')
  expect(await renamePage('Bali', ' Bali [2026] ')).toBe('Bali 2026')
  const s = getSnapshot()
  expect(s.all.get('1')?.body).toBe('[[Bali 2026]]')
  expect(s.all.get('2')).toMatchObject({ title: 'Bali 2026', body: 'self [[Bali 2026]]' })
})

test('trash, restore and purge', async () => {
  const d = await db()
  for (const name of ['own.webp', 'shared.webp']) await d.put('photos', { name, blob: new Blob(['x']), width: 1, height: 1 })
  await save([entry('1', { photos: ['own.webp', 'shared.webp'] }), entry('2', { photos: ['shared.webp'] }), page('3', 'Bali')])
  await trash(getSnapshot().all.get('3')!)
  expect(getSnapshot().pages.size).toBe(0)
  await save([page('4', 'Bali')])
  await restore(getSnapshot().all.get('3')!)
  expect(getSnapshot().all.get('3')?.title).toBe('Bali (2)')
  await trash(getSnapshot().all.get('1')!)
  await purge(getSnapshot().deleted)
  expect(getSnapshot().all.has('1')).toBe(false)
  expect(await d.getAllKeys('photos')).toEqual(['shared.webp'])
})

test('backup restores entries and photos on an empty device', async () => {
  const d = await db()
  await d.put('photos', { name: 'a.webp', blob: new Blob(['picture'], { type: 'image/webp' }), width: 1, height: 1 })
  const before = [entry('1', { body: 'hi', photos: ['a.webp'], mood: 'great' }), page('2', 'Q?', 'one'), page('3', 'Q*', 'two')]
  await save(before)
  await save([entry('9', { deletedAt: 1 })])
  const zip = await exportZip()
  await wipe()
  expect(await importZip(zip)).toEqual({ added: 3, updated: 0, unchanged: 0, skippedFiles: 0 })
  for (const e of before) expect(getSnapshot().all.get(e.id)).toEqual(e)
  expect(await (await d.get('photos', 'a.webp'))!.blob.text()).toBe('picture')
  expect(await importZip(zip)).toMatchObject({ added: 0, unchanged: 3 })
})

test('importing keeps newer local edits and both pages with one title', async () => {
  await save([entry('1', { body: 'old', updatedAt: 1000 }), page('2', 'Bali', 'theirs')])
  const zip = await exportZip()
  await wipe()
  await save([entry('1', { body: 'newer', updatedAt: 2000 }), page('5', 'Bali', 'mine')])
  await importZip(zip)
  const s = getSnapshot()
  expect(s.all.get('1')?.body).toBe('newer')
  expect(Object.fromEntries([...s.pages.values()].map((p) => [p.title, p.body]))).toEqual({
    Bali: 'mine',
    'Bali (imported)': 'theirs',
  })
  await expect(importZip(new Blob(['nope']))).rejects.toThrow('isn’t a mySB backup')
})

test('categories: make, assign, rename, combine, remove, undo', async () => {
  const mk = (id: string, category?: string): Entry => entry(id, { category, body: id })
  const list = () => [...getSnapshot().categories.values()].map((c) => [c.name, c.icon, c.entries.length])
  await addCategory('  Work   stuff ', '💼')
  await addCategory('Empty')
  await save([mk('c1', 'Work stuff'), mk('c2'), mk('c3', 'Travel'), page('c4', 'P4')])
  expect(list()).toEqual([['Work stuff', '💼', 1], ['Empty', undefined, 0], ['Travel', undefined, 1]])
  await expect(addCategory('empty')).rejects.toThrow('already exists')
  await setCategory(['c2', 'c4'], 'work STUFF')
  expect(getSnapshot().all.get('c2')!.category).toBe('Work stuff')
  expect(getSnapshot().all.get('c4')!.category).toBeUndefined()

  expect(await editCategory('Work stuff', 'Office', '🏢')).toBe('Office')
  expect(await editCategory('Travel', 'Travel', '✈️')).toBe('Travel')
  expect(list()).toEqual([['Office', '🏢', 2], ['Empty', undefined, 0], ['Travel', '✈️', 1]])
  await load()
  expect(list()).toEqual([['Office', '🏢', 2], ['Empty', undefined, 0], ['Travel', '✈️', 1]])

  const before = await removeCategory('Office')
  expect(getSnapshot().all.get('c1')!.category).toBeUndefined()
  expect(getSnapshot().deleted).toEqual([])
  await undoCategory(before)
  expect(list()[0]).toEqual(['Office', '🏢', 2])
  expect(await editCategory('Office', 'travel')).toBe('Travel')
  expect(list()).toEqual([['Empty', undefined, 0], ['Travel', '✈️', 3]])
})

test('categories are kept in a backup', async () => {
  await addCategory('Kuliah: S1/S2', '🎓')
  await save([entry('b1', { category: 'Kuliah: S1/S2', body: 'x' })])
  const zip = await exportZip()
  await wipe()
  await load()
  await importZip(zip)
  await importZip(zip)
  const c = [...getSnapshot().categories.values()]
  expect(c.map((x) => [x.name, x.icon, x.entries.length, x.made.length])).toEqual([['Kuliah: S1/S2', '🎓', 1, 1]])
})

test('a category survives a device with an older mySB', async () => {
  const e: Entry = { ...blankEntry('old1'), body: 'x', category: 'Kuliah: "S1"', extra: 'weather: sunny' }
  const text = toMarkdown(e)
  expect(fromMarkdown(text)).toMatchObject({ category: 'Kuliah: "S1"', extra: 'weather: sunny' })
  // The older version puts lines it doesn't know in `extra`, and that is what it stored.
  await save([{ ...e, category: undefined, extra: 'category: "Kuliah: \\"S1\\""\nweather: sunny' }])
  expect(toMarkdown(getSnapshot().all.get('old1')!)).toBe(text)
  await load()
  expect(getSnapshot().all.get('old1')).toMatchObject({ category: 'Kuliah: "S1"', extra: 'weather: sunny' })
  expect(toMarkdown(getSnapshot().all.get('old1')!)).toBe(text)
})
